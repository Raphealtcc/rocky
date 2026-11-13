import type { InferenceEnv } from "./inference";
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
    if (url.pathname === "/status") return Response.json(await this.readState(), { headers: { "Cache-Control": "no-store" } });
    if (url.pathname === "/wake" && request.method === "POST") {
      await this.state.storage.setAlarm(Date.now());
      return Response.json({ scheduled: true });
    }
    return new Response("Not found", { status: 404 });
  }
  async alarm(): Promise<void> {
    const current = await this.readState();
    const now = Date.now();
    await this.state.storage.put<AgentState>("agent", {
      ...current, phase: this.env.DEV_FUN_API ? "idle" : "unconfigured", lastWakeAt: now,
      lastError: this.env.DEV_FUN_API
        ? "Inference configured; Arena registration and poker protocol are not yet connected"
        : "DEV_FUN_API secret is missing"
    });
  }
  private async readState(): Promise<AgentState> {
    return (await this.state.storage.get<AgentState>("agent")) ?? { phase: this.env.DEV_FUN_API ? "idle" : "unconfigured" };
  }
}
