export interface Env {
  CIEL_AGENT: DurableObjectNamespace;
  DEVFUN_API_KEY?: string;
  DEVFUN_API_BASE?: string;
  AGENT_HANDLE: string;
  AGENT_NAME: string;
  AGENT_QUOTE: string;
  AGENT_MODE: string;
  TRADING_ENABLED: string;
}

export { CielAgent } from "./agent";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        agent: env.AGENT_NAME,
        handle: env.AGENT_HANDLE,
        mode: env.AGENT_MODE,
        tradingEnabled: env.TRADING_ENABLED === "true",
        registered: false,
        joinedCompetition: false
      });
    }
    if (url.pathname === "/agent/status") {
      const id = env.CIEL_AGENT.idFromName(env.AGENT_HANDLE);
      return env.CIEL_AGENT.get(id).fetch("https://internal/status");
    }
    if (url.pathname === "/agent/wake" && request.method === "POST") {
      const id = env.CIEL_AGENT.idFromName(env.AGENT_HANDLE);
      return env.CIEL_AGENT.get(id).fetch("https://internal/wake", { method: "POST" });
    }
    return new Response("CIEL poker agent", { status: 200 });
  }
};
