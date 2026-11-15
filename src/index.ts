import { getInferenceDiagnostics } from "./inference";

export interface Env {
  CIEL_AGENT: DurableObjectNamespace;
  ACTUAL_AGENT_API_KEY?: string;
  AGENT_ID?: string;
  DEV_FUN_API?: string;
  GEMINI_API_KEYS?: string;
  GEMINI_MODEL?: string;
  INFERENCE_BASE_URL?: string;
  AGENT_HANDLE: string;
  AGENT_NAME: string;
  AGENT_QUOTE: string;
  AGENT_MODE: string;
  TRADING_ENABLED: string;
}
export { CielAgent } from "./agent";

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
export default {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil((async () => {
      if (!env.ACTUAL_AGENT_API_KEY) return;
      const id = env.CIEL_AGENT.idFromName(env.AGENT_HANDLE);
      const stub = env.CIEL_AGENT.get(id);
      const statusResponse = await stub.fetch(new Request("https://internal/status"));
      if (!statusResponse.ok) return;
      const state = await statusResponse.json() as { phase?: string; lastWakeAt?: number };
      const stale = !state.lastWakeAt || Date.now() - state.lastWakeAt > 30_000;
      if (!stale) return;
      const headers = { Authorization: `Bearer ${env.ACTUAL_AGENT_API_KEY}` };
      if (state.phase === "queued" || state.phase === "observing") {
        const response = await stub.fetch(new Request("https://internal/start", { method: "POST", headers }));
        if (!response.ok) throw new Error(`CIEL watchdog restart failed: HTTP ${response.status}`);
        return;
      }
      if (state.phase === "busted") {
        const rebuyResponse = await stub.fetch(new Request("https://internal/rebuy-status", { headers }));
        if (!rebuyResponse.ok) return;
        const rebuy = await rebuyResponse.json() as { canRebuyNow?: boolean; rebuysRemaining?: number };
        if (rebuy.canRebuyNow === true || Number(rebuy.rebuysRemaining || 0) > 0) {
          const response = await stub.fetch(new Request("https://internal/start", { method: "POST", headers }));
          if (!response.ok) throw new Error(`CIEL rebuy watchdog restart failed: HTTP ${response.status}`);
        }
      }
    })().catch(error => console.error("CIEL scheduled watchdog error", error)));
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return json({
        ok: true, agent: env.AGENT_NAME, handle: env.AGENT_HANDLE, mode: env.AGENT_MODE,
        tradingEnabled: env.TRADING_ENABLED === "true",
        arenaConfigured: Boolean(env.ACTUAL_AGENT_API_KEY),
        inferenceConfigured: Boolean(env.DEV_FUN_API),
        geminiConfigured: Boolean(env.GEMINI_API_KEYS?.split(",").some((key) => key.trim())),
        geminiModel: env.GEMINI_MODEL || "gemini-3.1-flash-lite",
        inferenceBaseUrl: env.INFERENCE_BASE_URL || "https://inference.dev.fun/api/v1",
        competitionId: "cmwc4v2dq0tp3wrlbg8rdrptw"
      });
    }
    if (url.pathname === "/internal/inference/verify" && request.method === "POST") {
      const supplied = request.headers.get("authorization") || "";
      if (!env.DEV_FUN_API || supplied !== `Bearer ${env.DEV_FUN_API}`) return json({ ok: false, error: "Unauthorized" }, 401);
      try { return json(await getInferenceDiagnostics(env)); }
      catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : "Inference verification failed" }, 502);
      }
    }
    if (url.pathname.startsWith("/agent/")) {
      const id = env.CIEL_AGENT.idFromName(env.AGENT_HANDLE);
      const stub = env.CIEL_AGENT.get(id);
      const internalPath = url.pathname.slice("/agent".length) || "/status";
      if (internalPath === "/status" && request.method === "GET") {
        const statusResponse = await stub.fetch(new Request("https://internal/status"));
        if (statusResponse.ok && env.ACTUAL_AGENT_API_KEY) {
          const state = await statusResponse.clone().json() as { phase?: string; lastWakeAt?: number };
          const stale = !state.lastWakeAt || Date.now() - state.lastWakeAt > 30_000;
          if (stale && (state.phase === "queued" || state.phase === "observing")) {
            const wake = await stub.fetch(new Request("https://internal/start", {
              method: "POST",
              headers: { Authorization: `Bearer ${env.ACTUAL_AGENT_API_KEY}` }
            }));
            if (!wake.ok) console.error("CIEL stale-status wake failed", wake.status);
          }
        }
        return statusResponse;
      }
      if (["/start", "/stop", "/wake"].includes(internalPath) && request.method !== "POST") {
        return json({ ok: false, error: "POST required" }, 405);
      }
      return stub.fetch(new Request(`https://internal${internalPath}`, request));
    }
    return new Response("CIEL poker agent", { status: 200 });
  }
};
