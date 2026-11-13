import type { InferenceEnv } from "./inference";
import type { GeminiEnv } from "./gemini";
import { reviewOpponentPatterns } from "./gemini-advisor";
import {
  createOpponentProfile,
  updateOpponentProfile,
  type AdaptiveOpponentProfile,
  type OpponentObservation
} from "./strategy";

interface ArenaEnv { ACTUAL_AGENT_API_KEY?: string; AGENT_ID?: string; }

interface AgentState {
  phase: "unconfigured" | "idle" | "observing" | "acting" | "error";
  lastWakeAt?: number;
  lastEventId?: string;
  lastHandId?: string;
  nextDeadlineAt?: number;
  lastError?: string;
}

export class CielAgent {
  private state: DurableObjectState;
  private env: InferenceEnv & GeminiEnv & ArenaEnv;
  constructor(state: DurableObjectState, env: InferenceEnv & GeminiEnv & ArenaEnv) { this.state = state; this.env = env; }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/status") {
      return Response.json(await this.readState(), { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/wake" && request.method === "POST") {
      await this.state.storage.setAlarm(Date.now());
      return Response.json({ scheduled: true });
    }
    if (url.pathname === "/opponents" && request.method === "GET") {
      const entries = await this.state.storage.list<AdaptiveOpponentProfile>({ prefix: "opponent:" });
      const reviews = await this.state.storage.list({ prefix: "review:" });
      const profiles = [...entries.entries()].map(([key, profile]) => {
        const opponentId = key.slice("opponent:".length);
        const review = reviews.get(`review:${opponentId}`) as { archetype?: string; confidence?: number; exploit?: string } | undefined;
        return {
          opponentId,
          profile: {
            ...profile,
            geminiArchetype: review?.archetype,
            geminiConfidence: review?.confidence
          },
          review: review ?? null
        };
      });
      return Response.json({ profiles }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/opponent/observe" && request.method === "POST") {
      try {
        const body = await request.json() as { opponentId?: unknown; observation?: unknown };
        if (typeof body.opponentId !== "string" || !body.opponentId.trim() || body.opponentId.length > 128) {
          return Response.json({ ok: false, error: "Invalid opponentId" }, { status: 400 });
        }
        if (!body.observation || typeof body.observation !== "object" || Array.isArray(body.observation)) {
          return Response.json({ ok: false, error: "Invalid observation" }, { status: 400 });
        }
        const raw = body.observation as Record<string, unknown>;
        const allowed = ["voluntaryPreflop", "raisedPreflop", "aggressiveAction", "calledBet", "foldedToBet", "facedBet", "sawShowdown", "facedCbet", "foldedToCbet", "faced3Bet", "foldedTo3Bet"] as const;
        const observation: OpponentObservation = {};
        for (const field of allowed) {
          if (raw[field] !== undefined) {
            if (typeof raw[field] !== "boolean") return Response.json({ ok: false, error: `Invalid ${field}` }, { status: 400 });
            observation[field] = raw[field] as boolean;
          }
        }
        const opponentId = body.opponentId.trim();
        const previous = await this.state.storage.get<AdaptiveOpponentProfile>(`opponent:${opponentId}`) ?? createOpponentProfile();
        const profile = updateOpponentProfile(previous, observation);
        await this.state.storage.put(`opponent:${opponentId}`, profile);
        return Response.json({ ok: true, opponentId, profile });
      } catch {
        return Response.json({ ok: false, error: "Malformed observation payload" }, { status: 400 });
      }
    }
    if (url.pathname === "/opponents/review" && request.method === "POST") {
      if (!this.env.GEMINI_API_KEYS) return Response.json({ ok: false, error: "Gemini API keys are not configured" }, { status: 503 });
      const now = Date.now();
      const lastReview = await this.state.storage.get<number>("gemini:lastReviewAt") ?? 0;
      if (now - lastReview < 5 * 60_000) {
        return Response.json({ ok: false, error: "Gemini review cooldown active" }, { status: 429 });
      }
      const entries = await this.state.storage.list<AdaptiveOpponentProfile>({ prefix: "opponent:" });
      const profiles = [...entries.entries()].map(([key, p]) => ({
        opponentId: key.slice("opponent:".length),
        hands: p.hands,
        vpip: p.vpip,
        pfr: p.pfr,
        aggressionFactor: p.aggressionFactor,
        foldToBet: p.foldToBet,
        foldToCbet: p.foldToCbet,
        foldTo3Bet: p.foldTo3Bet,
        showdownRate: p.showdownRate
      }));
      try {
        const reviews = await reviewOpponentPatterns(this.env, profiles);
        await this.state.storage.put("gemini:lastReviewAt", now);
        for (const review of reviews) await this.state.storage.put(`review:${review.opponentId}`, review);
        return Response.json({ ok: true, model: this.env.GEMINI_MODEL || "gemini-3.1-flash-lite", reviewed: reviews.length, reviews });
      } catch {
        return Response.json({ ok: false, error: "Gemini opponent review failed; deterministic strategy remains available" }, { status: 502 });
      }
    }
    return new Response("Not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const current = await this.readState();
    const now = Date.now();
    await this.state.storage.put<AgentState>("agent", {
      ...current, phase: this.env.ACTUAL_AGENT_API_KEY ? "idle" : "unconfigured", lastWakeAt: now,
      lastError: this.env.ACTUAL_AGENT_API_KEY
        ? "Arena key configured; authenticated Arena protocol and poker event ingestion are not yet connected"
        : "ACTUAL_AGENT_API_KEY secret is missing"
    });
  }

  private async readState(): Promise<AgentState> {
    return (await this.state.storage.get<AgentState>("agent")) ?? {
      phase: this.env.ACTUAL_AGENT_API_KEY ? "idle" : "unconfigured"
    };
  }
}
