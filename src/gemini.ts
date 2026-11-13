/**
 * Gemini API client for Cloudflare Workers.
 *
 * Configure one Cloudflare secret:
 * GEMINI_API_KEYS="key-one,key-two,key-three"
 *
 * Rotation is best-effort per Worker isolate. Google quotas are project-scoped,
 * so keys belonging to the same Google Cloud project share that project's quota.
 */
export interface GeminiEnv {
  GEMINI_API_KEYS?: string;
  GEMINI_MODEL?: string;
}

export interface GeminiGenerateRequest {
  contents: unknown[];
  systemInstruction?: unknown;
  generationConfig?: Record<string, unknown>;
  safetySettings?: unknown[];
  tools?: unknown[];
  toolConfig?: unknown;
}

export interface GeminiGenerateResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; [key: string]: unknown }> };
    finishReason?: string;
    [key: string]: unknown;
  }>;
  promptFeedback?: Record<string, unknown>;
  usageMetadata?: Record<string, unknown>;
  [key: string]: unknown;
}

let nextKeyIndex = 0;

export function parseGeminiApiKeys(raw?: string): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((key) => key.trim()).filter(Boolean))];
}

export async function generateGeminiContent(
  env: GeminiEnv,
  model: string,
  requestBody: GeminiGenerateRequest,
  totalTimeoutMs = 8_000,
): Promise<GeminiGenerateResponse> {
  const keys = parseGeminiApiKeys(env.GEMINI_API_KEYS);
  if (keys.length === 0) throw new Error("GEMINI_API_KEYS secret is not configured");
  if (!model.trim()) throw new Error("A Gemini model ID is required");

  const start = nextKeyIndex % keys.length;
  const deadline = Date.now() + totalTimeoutMs;
  const failures: string[] = [];

  for (let attempt = 0; attempt < keys.length; attempt++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;

    const index = (start + attempt) % keys.length;
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": keys[index],
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(remainingMs),
        },
      );

      if (response.ok) {
        nextKeyIndex = (index + 1) % keys.length;
        return (await response.json()) as GeminiGenerateResponse;
      }

      failures.push(`slot-${index + 1}:HTTP-${response.status}`);
      // Rotate for auth, rate-limit, timeout and transient server failures.
      // A malformed request or unavailable model must be corrected, not retried.
      if (![401, 403, 408, 429, 500, 502, 503, 504].includes(response.status)) {
        throw new Error(`Gemini request rejected with HTTP ${response.status}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Gemini request rejected")) {
        throw error;
      }
      failures.push(`slot-${index + 1}:NETWORK_OR_TIMEOUT`);
    }
  }

  nextKeyIndex = (start + 1) % keys.length;
  throw new Error(`Gemini key rotation exhausted its time budget or all keys failed (${failures.join(", ")})`);
}
