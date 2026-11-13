const DEFAULT_BASE_URL = "https://inference.dev.fun/api/v1";

export interface InferenceEnv {
  DEV_FUN_API?: string;
  INFERENCE_BASE_URL?: string;
}

export interface ModelCatalog {
  data?: Array<{ id?: string; object?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

async function api<T>(env: InferenceEnv, path: string): Promise<T> {
  if (!env.DEV_FUN_API) throw new Error("DEV_FUN_API secret is not configured");
  const base = (env.INFERENCE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const response = await fetch(`${base}${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${env.DEV_FUN_API}`, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`dev.fun inference ${path} failed: HTTP ${response.status} ${body.slice(0, 500)}`);
  try { return JSON.parse(body) as T; }
  catch { throw new Error(`dev.fun inference ${path} returned invalid JSON`); }
}

export async function getModels(env: InferenceEnv): Promise<ModelCatalog> {
  return api<ModelCatalog>(env, "/models");
}
export async function getKeyInfo(env: InferenceEnv): Promise<Record<string, unknown>> {
  return api<Record<string, unknown>>(env, "/key");
}
export async function getCredits(env: InferenceEnv): Promise<Record<string, unknown>> {
  return api<Record<string, unknown>>(env, "/credits");
}
export async function getInferenceDiagnostics(env: InferenceEnv) {
  const [models, key, credits] = await Promise.all([getModels(env), getKeyInfo(env), getCredits(env)]);
  return {
    ok: true,
    baseUrl: (env.INFERENCE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    modelCount: Array.isArray(models.data) ? models.data.length : null,
    models: Array.isArray(models.data) ? models.data.map(m => m.id).filter((id): id is string => typeof id === "string") : [],
    key: sanitize(key),
    credits: sanitize(credits)
  };
}
function sanitize(value: Record<string, unknown>): Record<string, unknown> {
  const blocked = /key|secret|token|authorization|credential/i;
  return Object.fromEntries(Object.entries(value).filter(([name]) => !blocked.test(name)));
}
