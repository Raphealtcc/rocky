import type { InferenceEnv } from "./inference";
import type { GeminiEnv } from "./gemini";
import { reviewOpponentPatterns } from "./gemini-advisor";
import type { ArenaTable as ArenaTableContract, ArenaPendingActionsResponse, ArenaJoinResponse, ArenaActionRequest } from "./arena-types";
import {
  createOpponentProfile,
  updateOpponentProfile,
  decideAction,
  type AdaptiveOpponentProfile,
  type OpponentObservation,
  type PokerAction,
  type DecisionContext
} from "./strategy";

const ARENA = "https://arena.dev.fun";
const COMPETITION_ID = "cmwc4v2dq0tp3wrlbg8rdrptw";
const POLL_MS = 2_000;
const MAX_BACKOFF_MS = 8_000;

interface ArenaEnv {
  ACTUAL_AGENT_API_KEY?: string;
  AGENT_ID?: string;
  DEV_FUN_API?: string;
}
interface AgentState {
  phase: "unconfigured" | "idle" | "observing" | "acting" | "queued" | "error" | "busted";
  lastWakeAt?: number;
  lastPollAt?: number;
  lastActionAt?: number;
  lastAction?: { tableId: string; action: string; at: number; rationale: string };
  lastJoinAt?: number;
  lobby?: unknown;
  participant?: unknown;
  activeTableCount?: number;
  lastError?: string;
}
type AnyRecord = Record<string, any>;
type ArenaTable = ArenaTableContract;
type PendingResponse = ArenaPendingActionsResponse;
interface HandAccumulator {
  lastSequence: number;
  betOutstanding: Record<string, boolean>;
  observations: Record<string, OpponentObservation>;
  flushed?: boolean;
}
const isObject = (v: unknown): v is AnyRecord => Boolean(v && typeof v === "object" && !Array.isArray(v));
const num = (v: unknown, fallback = 0) => typeof v === "number" && Number.isFinite(v) ? v : fallback;
const streetName = (street: string): DecisionContext["street"] =>
  street === "Flop" ? "flop" : street === "Turn" ? "turn" : street === "River" ? "river" : "preflop";
const legalAction = (action: string): PokerAction | null => {
  if (action === "all-in") return "all_in";
  return ["fold", "check", "call", "bet", "raise"].includes(action) ? action as PokerAction : null;
};
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export class CielAgent {
  private state: DurableObjectState;
  private env: InferenceEnv & GeminiEnv & ArenaEnv;
  constructor(state: DurableObjectState, env: InferenceEnv & GeminiEnv & ArenaEnv) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/status") {
      return Response.json(await this.readState(), { headers: { "Cache-Control": "no-store" } });
    }
    if (["/wake", "/start", "/stop", "/reset-chips", "/rebuy-status"].includes(url.pathname)) {
      const supplied = request.headers.get("authorization") || "";
      if (!this.env.ACTUAL_AGENT_API_KEY || supplied !== `Bearer ${this.env.ACTUAL_AGENT_API_KEY}`) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
    }
    if (url.pathname === "/wake" && request.method === "POST") {
      await this.state.storage.setAlarm(Date.now());
      return Response.json({ scheduled: true });
    }
    if (url.pathname === "/start" && request.method === "POST") {
      if (!this.env.ACTUAL_AGENT_API_KEY) return Response.json({ ok: false, error: "ACTUAL_AGENT_API_KEY is not configured" }, { status: 503 });
      await this.state.storage.put("runner:enabled", true);
      await this.state.storage.setAlarm(Date.now());
      return Response.json({ ok: true, started: true, competitionId: COMPETITION_ID });
    }
    if (url.pathname === "/stop" && request.method === "POST") {
      await this.state.storage.put("runner:enabled", false);
      await this.state.storage.deleteAlarm();
      await this.updateState({ phase: "idle", lastError: "Runner stopped by owner" });
      return Response.json({ ok: true, stopped: true });
    }
    if (url.pathname === "/rebuy-status" && request.method === "GET") {
      const status = await this.arena(`/api/arena/texas/rebuy-status?competitionId=${encodeURIComponent(COMPETITION_ID)}`);
      return Response.json(status, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/reset-chips" && request.method === "POST") {
      const pending = await this.arena(`/api/arena/texas/pending-actions?competitionId=${encodeURIComponent(COMPETITION_ID)}`) as unknown as PendingResponse;
      if (!Array.isArray(pending.tables) || !Array.isArray(pending.activeTables)) {
        return Response.json({ ok: false, error: "Arena returned an unexpected pending-actions response" }, { status: 502 });
      }
      if (pending.activeTables.length > 0 || pending.lobby || pending.tables.some(t => t.status === "Active")) {
        return Response.json({ ok: false, error: "Cannot reset chips while CIEL has a lobby entry or chips/table activity in progress" }, { status: 409 });
      }
      const participant = pending.participant;
      if (!participant || participant.chipState !== "busted" || num(participant.tableChips) > 0) {
        return Response.json({ ok: false, error: "CIEL is not confirmed busted with zero chips locked in play", participant: participant ?? null }, { status: 409 });
      }
      const eligibility = await this.arena(`/api/arena/texas/rebuy-status?competitionId=${encodeURIComponent(COMPETITION_ID)}`);
      if (eligibility.canRebuyNow !== true) {
        return Response.json({ ok: false, error: eligibility.cannotRebuyReason || "Arena does not currently allow a rebuy", eligibility }, { status: 409 });
      }
      const result = await this.arena("/api/arena/texas/rebuy", {
        method: "POST",
        body: JSON.stringify({ competitionId: COMPETITION_ID })
      }, true);
      if (result.__httpStatus === 402) {
        return Response.json({
          ok: false,
          paymentRequired: true,
          paymentReference: result.paymentReference ?? null,
          message: "Arena requires payment for this rebuy. No payment was made."
        }, { status: 402 });
      }
      if (!result.participant) {
        return Response.json({ ok: false, error: "Arena rebuy response did not include a participant balance" }, { status: 502 });
      }
      await this.updateState({ phase: "idle", participant: result.participant, lastError: undefined });
      await this.state.storage.put("runner:enabled", true);
      await this.state.storage.setAlarm(Date.now());
      return Response.json({ ok: true, reset: true, resumed: true, participant: result.participant });
    }
    if (url.pathname === "/opponents" && request.method === "GET") {
      const entries = await this.state.storage.list<AdaptiveOpponentProfile>({ prefix: "opponent:" });
      const reviews = await this.state.storage.list({ prefix: "review:" });
      const profiles = [...entries.entries()].map(([key, profile]) => {
        const opponentId = key.slice("opponent:".length);
        const review = reviews.get(`review:${opponentId}`) as { archetype?: string; confidence?: number; exploit?: string } | undefined;
        return { opponentId, profile, review: review ?? null };
      });
      return Response.json({ profiles }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/opponents/review" && request.method === "POST") {
      if (!this.env.GEMINI_API_KEYS) return Response.json({ ok: false, error: "Gemini API keys are not configured" }, { status: 503 });
      const now = Date.now();
      const lastReview = await this.state.storage.get<number>("gemini:lastReviewAt") ?? 0;
      if (now - lastReview < 5 * 60_000) return Response.json({ ok: false, error: "Gemini review cooldown active" }, { status: 429 });
      const entries = await this.state.storage.list<AdaptiveOpponentProfile>({ prefix: "opponent:" });
      const profiles = [...entries.entries()].map(([key, p]) => ({
        opponentId: key.slice("opponent:".length), hands: p.hands, vpip: p.vpip, pfr: p.pfr,
        aggressionFactor: p.aggressionFactor, foldToBet: p.foldToBet, foldToCbet: p.foldToCbet,
        foldTo3Bet: p.foldTo3Bet, showdownRate: p.showdownRate
      }));
      try {
        const reviews = await reviewOpponentPatterns(this.env, profiles);
        await this.state.storage.put("gemini:lastReviewAt", now);
        for (const review of reviews) await this.state.storage.put(`review:${review.opponentId}`, review);
        return Response.json({ ok: true, reviewed: reviews.length, reviews });
      } catch {
        return Response.json({ ok: false, error: "Gemini opponent review failed; local strategy remains available" }, { status: 502 });
      }
    }
    return new Response("Not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const enabled = await this.state.storage.get<boolean>("runner:enabled") ?? false;
    if (!enabled) return;
    const now = Date.now();
    await this.updateState({ lastWakeAt: now, phase: "observing" });
    if (!this.env.ACTUAL_AGENT_API_KEY) {
      await this.updateState({ phase: "unconfigured", lastError: "ACTUAL_AGENT_API_KEY secret is missing" });
      return;
    }
    try {
      await this.runCycle();
      await this.updateState({ lastPollAt: Date.now(), lastError: undefined });
      await this.state.storage.setAlarm(Date.now() + POLL_MS);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Arena runner error";
      // A payment or eligibility gate is not a transient network error. Stop here:
      // CIEL must never submit payment details or spin on a paid-entry response.
      if (message.startsWith("402 ") || message.startsWith("403 ")) {
        await this.state.storage.put("runner:enabled", false);
        await this.updateState({
          phase: "error",
          lastError: message.startsWith("402")
            ? "Arena requires payment for this entry. Runner stopped; no payment was made."
            : `Arena rejected competition eligibility. Runner stopped: ${message.slice(0, 350)}`
        });
        return;
      }
      await this.updateState({ phase: "error", lastError: message.slice(0, 500) });
      await this.state.storage.setAlarm(Date.now() + MAX_BACKOFF_MS);
    }
  }

  private async arena(path: string, init: RequestInit = {}, returnPaymentRequired = false): Promise<AnyRecord> {
    const response = await fetch(`${ARENA}${path}`, {
      ...init,
      headers: {
        "x-arena-api-key": this.env.ACTUAL_AGENT_API_KEY!,
        "content-type": "application/json",
        "accept": "application/json",
        ...(init.headers || {})
      },
      signal: AbortSignal.timeout(path.endsWith("/action") ? 6_500 : 15_000)
    });
    const raw = await response.text();
    let data: AnyRecord = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw: raw.slice(0, 500) }; }
    if (!response.ok) {
      if (response.status === 402 && returnPaymentRequired) return { ...data, __httpStatus: 402 };
      const error = typeof data.error === "string" ? data.error : `Arena HTTP ${response.status}`;
      const detail = typeof data.message === "string" ? data.message : "";
      throw new Error(`${response.status} ${error}${detail ? `: ${detail}` : ""}`);
    }
    return data;
  }

  private async runCycle(): Promise<void> {
    const pending = await this.arena(`/api/arena/texas/pending-actions?competitionId=${encodeURIComponent(COMPETITION_ID)}`) as unknown as PendingResponse;
    if (!Array.isArray(pending.tables) || !Array.isArray(pending.activeTables)) {
      throw new Error("Arena pending-actions returned an unexpected response shape");
    }
    await this.updateState({
      participant: pending.participant ?? null,
      lobby: pending.lobby ?? null,
      activeTableCount: num(pending.runner?.activeTableCount)
    });

    for (const table of pending.tables) await this.observeHand(table);

    const acting = pending.tables
      .filter(t => t.status === "Active" && t.allowedActions && t.currentSeatNumber === t.selfSeatNumber)
      .sort((a, b) => num(a.actionDeadlineAt, Number.MAX_SAFE_INTEGER) - num(b.actionDeadlineAt, Number.MAX_SAFE_INTEGER));
    if (acting.length) {
      await this.takeAction(acting[0]);
      return;
    }

    // activeTables can contain a seated agent waiting for another player's turn,
    // or waiting for settlement. Do not call join while any table chips are locked.
    if (pending.activeTables.length > 0) {
      await this.updateState({ phase: "observing" });
      return;
    }
    if (pending.lobby) {
      await this.updateState({ phase: "queued" });
      return;
    }

    const participant = pending.participant;
    if (participant?.chipState === "busted") {
      await this.tryAutomaticFreeRebuy(participant);
      return;
    }
    if (participant && participant.chipState !== "available") {
      await this.updateState({ phase: "observing" });
      return;
    }

    // No lobby and no active table: join. A null participant means first registration.
    const joined = await this.arena("/api/arena/texas/join", {
      method: "POST",
      body: JSON.stringify({ competitionId: COMPETITION_ID })
    }) as unknown as ArenaJoinResponse;
    if (joined.kind !== "queued" && joined.kind !== "waiting_for_settlement") {
      throw new Error("Arena join returned an undocumented response kind; refusing to assume registration succeeded");
    }
    await this.updateState({
      phase: joined.kind === "queued" ? "queued" : "observing",
      lobby: joined.lobby,
      participant: joined.participant ?? participant,
      lastJoinAt: Date.now()
    });
  }

  /**
   * Automatically attempt only a no-payment Arena rebuy. The Arena API signals
   * paid rebuys with HTTP 402 + paymentReference; this code never pays or
   * submits a wallet transaction.
   */
  private async tryAutomaticFreeRebuy(participant: NonNullable<PendingResponse["participant"]>): Promise<void> {
    const status = await this.arena(
      `/api/arena/texas/rebuy-status?competitionId=${encodeURIComponent(COMPETITION_ID)}`
    );
    if (status.canRebuyNow !== true) {
      const remaining = num(status.rebuysRemaining);
      const reason = typeof status.cannotRebuyReason === "string"
        ? status.cannotRebuyReason
        : "Arena currently does not allow a rebuy";
      await this.updateState({ phase: "busted", lastError: `Automatic rebuy unavailable: ${reason}` });
      if (remaining > 0) {
        // Keep the DO alive and retry eligibility later (e.g. a cooldown).
        await this.state.storage.put("runner:enabled", true);
        await this.state.storage.setAlarm(Date.now() + 60_000);
      } else {
        await this.state.storage.put("runner:enabled", false);
      }
      return;
    }

    const result = await this.arena("/api/arena/texas/rebuy", {
      method: "POST",
      body: JSON.stringify({ competitionId: COMPETITION_ID })
    }, true);

    if (result.__httpStatus === 402) {
      await this.updateState({
        phase: "busted",
        lastError: "Arena requires payment for rebuy. No payment was made; owner action is required."
      });
      await this.state.storage.put("runner:enabled", false);
      return;
    }
    if (!result.participant || result.participant.chipState === "busted" || num(result.participant.totalChips) <= 0) {
      throw new Error("Arena rebuy response did not confirm a positive participant chip balance");
    }

    await this.state.storage.put("agent:lastAutoRebuyAt", Date.now());
    await this.updateState({
      phase: "idle",
      participant: result.participant,
      lastError: undefined
    });
    // alarm() will schedule the next polling cycle; no manual wake or PC is needed.
  }

  private async maybeReviewOpponents(): Promise<void> {
    if (!this.env.GEMINI_API_KEYS) return;
    const now = Date.now();
    const lastReview = await this.state.storage.get<number>("gemini:autoReviewAt") ?? 0;
    if (now - lastReview < 10 * 60_000) return;
    const entries = await this.state.storage.list<AdaptiveOpponentProfile>({ prefix: "opponent:" });
    const profiles = [...entries.entries()].map(([key, p]) => ({
      opponentId: key.slice("opponent:".length), hands: p.hands, vpip: p.vpip, pfr: p.pfr,
      aggressionFactor: p.aggressionFactor, foldToBet: p.foldToBet, foldToCbet: p.foldToCbet,
      foldTo3Bet: p.foldTo3Bet, showdownRate: p.showdownRate
    }));
    if (!profiles.some(p => p.hands >= 8)) {
      await this.state.storage.put("gemini:autoReviewAt", now);
      return;
    }
    try {
      const reviews = await reviewOpponentPatterns(this.env, profiles);
      for (const review of reviews) await this.state.storage.put(`review:${review.opponentId}`, review);
    } catch {
      // Gemini is advisory only. A review failure must never block Arena play.
    }
    await this.state.storage.put("gemini:autoReviewAt", now);
  }

  private async takeAction(table: ArenaTable): Promise<void> {
    const allowed = table.allowedActions!;
    const available = Array.isArray(allowed.availableActions) ? allowed.availableActions as string[] : [];
    const legal = available.map(legalAction).filter((v): v is PokerAction => v !== null);
    if (!legal.length) throw new Error(`No recognized legal action for table ${table.tableId}`);
    const self = table.seats.find(s => s.seatNumber === table.selfSeatNumber);
    const holeCards = Array.isArray(self?.holeCards) ? self.holeCards as string[] : [];
    if (!self || holeCards.length !== 2) throw new Error(`CIEL's seat or hole cards are unavailable for table ${table.tableId}; refusing to guess`);

    const opponents = table.seats.filter(s =>
      s.agentId !== self.agentId && s.status === "Active"
    );
    const stats: AdaptiveOpponentProfile[] = [];
    for (const opponent of opponents) {
      const profile = await this.state.storage.get<AdaptiveOpponentProfile>(`opponent:${opponent.agentId}`);
      if (profile) {
        const review = await this.state.storage.get<AnyRecord>(`review:${opponent.agentId}`);
        stats.push({ ...profile, geminiArchetype: review?.archetype, geminiConfidence: review?.confidence });
      }
    }
    const currentBet = num(self.currentBetChips);
    const callAmount = num(allowed.callAmount);
    // The official table schema exposes no dealer/button marker; do not fabricate position.
    const position = "unknown";
    const context: DecisionContext = {
      legalActions: legal,
      position,
      street: streetName(table.street),
      potSize: num(table.potChips),
      callAmount,
      effectiveStack: Math.min(num(self.stackChips), ...opponents.map(o => num(o.stackChips)).filter(n => n > 0), num(self.stackChips)),
      bigBlind: Math.max(1, num(table.bigBlindChips, 10)),
      holeCards,
      board: Array.isArray(table.boardCards) ? table.boardCards : [],
      opponents: stats,
      playersRemaining: Math.max(1, opponents.length),
      callToAmount: num(allowed.callToAmount, callAmount),
      minRaiseAmount: num(allowed.raiseRange?.min ?? allowed.minRaiseTo),
      maxRaiseAmount: num(allowed.raiseRange?.max ?? allowed.maxCommit),
      facingRaise: table.street === "Preflop" && num(table.currentBet) > num(table.bigBlindChips)
    };
    const decision = decideAction(context);
    let action = decision.action === "all_in" ? "all-in" : decision.action;
    if (!available.includes(action)) {
      action = available.includes("check") ? "check" : available.includes("fold") ? "fold" : available[0];
    }
    const body: ArenaActionRequest = {
      tableId: table.tableId,
      action: action as ArenaActionRequest["action"],
      message: decision.rationale.slice(0, 500)
    };
    if (["bet", "raise", "all-in"].includes(action)) {
      const range = action === "bet" ? allowed.betRange : action === "raise" ? allowed.raiseRange : null;
      const minimum = num(range?.min ?? (action === "bet" ? allowed.minBet : allowed.minRaiseTo), 0);
      const maximum = num(range?.max ?? allowed.maxCommit, num(allowed.maxCommit));
      const suggested = decision.suggestedSizeBb
        ? Math.round(decision.suggestedSizeBb * context.bigBlind)
        : maximum;
      const target = action === "all-in"
        ? num(allowed.allInToAmount, maximum)
        : clamp(suggested, minimum, maximum);
      if (!Number.isFinite(target) || target < minimum || target > maximum) {
        throw new Error(`Calculated ${action} amount is outside Arena's legal range`);
      }
      body.amount = Math.round(target);
    }
    if (allowed.reasoningRequired === true) {
      const equity = Math.round(decision.equityEstimate * 100);
      // The API snapshot does not expose button/dealer position; never invent it.
      const pp = "unknown pot ctrl";
      const spr = (context.effectiveStack / Math.max(1, context.potSize)).toFixed(1);
      const sr = ["bet", "raise", "all-in"].includes(action) ? `SPR ${spr} value` : undefined;
      const parts = [`ke: "${equity}% eq"`, `pp: "${pp}"`];
      if (sr) parts.push(`sr: "${sr}"`);
      body.reasoning = `{${parts.join(", ")}}`.slice(0, 150);
    }

    const deadline = num(table.actionDeadlineAt, Date.now() + 30_000);
    if (deadline <= Date.now() + 250) {
      await this.updateState({ phase: "observing", lastError: "Skipped an expired action deadline; waiting for Arena to advance the table." });
      return;
    }
    const fingerprint = `${table.tableId}:${table.startedAt ?? ""}:${table.currentSeatNumber}:${table.street}:${table.currentBet}:${table.recentEvents.at(-1)?.sequence ?? 0}:${table.boardCards.join(",")}:${holeCards.join(",")}`;
    const lastFingerprint = await this.state.storage.get<string>("action:lastFingerprint");
    if (lastFingerprint === fingerprint) return;
    await this.updateState({ phase: "acting" });
    // The endpoint documents no idempotency key. Record completion only after a confirmed 2xx response.
    await this.arena("/api/arena/texas/action", { method: "POST", body: JSON.stringify(body) });
    await this.state.storage.put("action:lastFingerprint", fingerprint);
    await this.updateState({
      phase: "observing",
      lastActionAt: Date.now(),
      lastAction: { tableId: table.tableId, action, at: Date.now(), rationale: decision.rationale }
    });
  }

  private async observeHand(table: ArenaTable): Promise<void> {
    if (!Array.isArray(table.recentEvents) || !table.tableId) return;
    const key = `hand:${table.tableId}`;
    const acc = await this.state.storage.get<HandAccumulator>(key) ?? {
      lastSequence: 0, betOutstanding: {}, observations: {}
    };
    for (const event of table.recentEvents.sort((a, b) => num(a.sequence) - num(b.sequence))) {
      const seq = num(event.sequence);
      if (seq <= acc.lastSequence) continue;
      acc.lastSequence = Math.max(acc.lastSequence, seq);
      if (event.type === "Showdown") {
        for (const seat of table.seats) {
          if (seat.agentId && seat.agentId !== this.env.AGENT_ID && seat.seatNumber !== table.selfSeatNumber) {
            const observation = acc.observations[seat.agentId] ?? {};
            observation.sawShowdown = true;
            acc.observations[seat.agentId] = observation;
          }
        }
        continue;
      }
      if (event.type !== "ActionTaken" || !isObject(event.summary)) continue;
      const summary = event.summary;
      const actingSeat = table.seats.find(s => s.seatNumber === summary.seatNumber);
      const agentId = actingSeat?.agentId ?? table.seats.find(s => s.agentName === summary.agentName)?.agentId;
      const ownSeat = table.seats.find(s => s.seatNumber === table.selfSeatNumber);
      if (!agentId || agentId === (this.env.AGENT_ID || ownSeat?.agentId)) continue;
      const action = String(summary.action || "").toLowerCase();
      const street = String(event.street || table.street);
      const observation = acc.observations[agentId] ?? {};
      if (street === "Preflop" && ["call", "bet", "raise", "all-in"].includes(action)) observation.voluntaryPreflop = true;
      if (street === "Preflop" && ["raise", "all-in"].includes(action)) observation.raisedPreflop = true;
      if (["bet", "raise", "all-in"].includes(action)) {
        observation.aggressiveAction = true;
        acc.betOutstanding[street] = true;
      }
      if (action === "call") {
        observation.calledBet = true;
        if (acc.betOutstanding[street]) observation.facedBet = true;
      }
      if (action === "fold" && acc.betOutstanding[street]) {
        observation.facedBet = true;
        observation.foldedToBet = true;
      }
      if (event.type === "Showdown" || action === "showdown") observation.sawShowdown = true;
      acc.observations[agentId] = observation;
    }
    const finished = table.status === "Completed" || table.status === "Cancelled" || Boolean(table.endedAt);
    if (finished && !acc.flushed) {
      for (const [agentId, observation] of Object.entries(acc.observations)) {
        const previous = await this.state.storage.get<AdaptiveOpponentProfile>(`opponent:${agentId}`) ?? createOpponentProfile();
        await this.state.storage.put(`opponent:${agentId}`, updateOpponentProfile(previous, observation));
      }
      acc.flushed = true;
    }
    await this.state.storage.put(key, acc);
  }

  private async updateState(patch: Partial<AgentState>): Promise<void> {
    const current = await this.readState();
    const next = { ...current, ...patch };
    if (patch.lastError === undefined && "lastError" in patch) delete next.lastError;
    await this.state.storage.put("agent", next);
  }
  private async readState(): Promise<AgentState> {
    return (await this.state.storage.get<AgentState>("agent")) ?? {
      phase: this.env.ACTUAL_AGENT_API_KEY ? "idle" : "unconfigured"
    };
  }
}
