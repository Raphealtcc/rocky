import type { InferenceEnv } from "./inference";
import {
  createOpponentProfile,
  updateOpponentProfile,
  type AdaptiveOpponentProfile,
  type OpponentObservation
} from "./strategy";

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
  private env: InferenceEnv;
  constructor(state: DurableObjectState, env: InferenceEnv) { this.state = state; this.env = env; }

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
      const profiles = [...entries.entries()].map(([key, profile]) => ({
        opponentId: key.slice("opponent:".length),
        profile
      }));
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
        const allowed = ["voluntaryPreflop", "raisedPreflop", "aggressiveAction", "calledBet", "foldedToBet", "facedBet", "sawShowdown"] as const;
        const observation: OpponentObservation = {};
        for (const field of allowed) {
          if (raw[field] !== undefined) {
            if (typeof raw[field] !== "boolean") return Response.json({ ok: false, error: `Invalid ${field}` }, { status: 400 });
            observation[field] = raw[field] as boolean;
          }
        }
        const key = `opponent:${body.opponentId.trim()}`;
        const previous = await this.state.storage.get<AdaptiveOpponentProfile>(key) ?? createOpponentProfile();
        const profile = updateOpponentProfile(previous, observation);
        await this.state.storage.put(key, profile);
        return Response.json({ ok: true, opponentId: body.opponentId.trim(), profile });
      } catch {
        return Response.json({ ok: false, error: "Malformed observation payload" }, { status: 400 });
      }
    }
    return new Response("Not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const current = await this.readState();
    const now = Date.now();
    await this.state.storage.put<AgentState>("agent", {
      ...current, phase: this.env.DEV_FUN_API ? "idle" : "unconfigured", lastWakeAt: now,
      lastError: this.env.DEV_FUN_API
        ? "Arena registration and poker event ingestion are not yet connected"
        : "Arena API key is not configured"
    });
  }

  private async readState(): Promise<AgentState> {
    return (await this.state.storage.get<AgentState>("agent")) ?? {
      phase: this.env.DEV_FUN_API ? "idle" : "unconfigured"
    };
  }
}
