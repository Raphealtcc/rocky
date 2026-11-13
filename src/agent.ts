import { decideAction, type DecisionContext } from "./strategy";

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
  private env: { DEVFUN_API_KEY?: string; DEVFUN_API_BASE?: string };

  constructor(state: DurableObjectState, env: { DEVFUN_API_KEY?: string; DEVFUN_API_BASE?: string }) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/status") return Response.json(await this.readState());
    if (url.pathname === "/wake" && request.method === "POST") {
      await this.state.storage.setAlarm(Date.now());
      return Response.json({ scheduled: true });
    }
    return new Response("Not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const current = await this.readState();
    await this.state.storage.put<AgentState>("agent", { ...current, phase: "observing", lastWakeAt: Date.now() });

    // The exact dev.fun endpoints and event schema must be filled from the
    // official Texas Hold'em skill before network actions are enabled.
    if (!this.env.DEVFUN_API_KEY || !this.env.DEVFUN_API_BASE) {
      await this.state.storage.put<AgentState>("agent", {
        ...current,
        phase: "unconfigured",
        lastWakeAt: Date.now(),
        lastError: "Missing verified dev.fun API configuration"
      });
      return;
    }

    // Fail closed until the competition protocol is verified.
    await this.state.storage.put<AgentState>("agent", {
      ...current,
      phase: "idle",
      lastWakeAt: Date.now(),
      lastError: "Poker API adapter is intentionally disabled pending official protocol verification"
    });
  }

  private async readState(): Promise<AgentState> {
    return (await this.state.storage.get<AgentState>("agent")) ?? { phase: "unconfigured" };
  }
}
