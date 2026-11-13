import { generateGeminiContent, type GeminiEnv } from "./gemini";

export interface OpponentReviewInput {
  opponentId: string;
  hands: number;
  vpip: number;
  pfr: number;
  aggressionFactor: number;
  foldToBet?: number;
  foldToCbet?: number;
  foldTo3Bet?: number;
  showdownRate?: number;
}

export interface OpponentReview {
  opponentId: string;
  archetype: "nit" | "loose_passive" | "loose_aggressive" | "tight_aggressive" | "calling_station" | "unknown";
  exploit: string;
  confidence: number;
}

/**
 * Slow-path hand-history review. This is for between-hand adaptation only:
 * Gemini never chooses an in-hand action and never receives permission to
 * override legal actions, pot odds, or the local decision engine.
 */
export async function reviewOpponentPatterns(
  env: GeminiEnv,
  profiles: OpponentReviewInput[]
): Promise<OpponentReview[]> {
  const usable = profiles.filter(p => p.hands >= 8).slice(0, 12);
  if (!usable.length) return [];

  const model = env.GEMINI_MODEL || "gemini-3.1-flash-lite";
  const response = await generateGeminiContent(env, model, {
    systemInstruction: {
      parts: [{
        text: [
          "You are a poker opponent-tendency analyst for a Texas Hold'em agent.",
          "Use only the supplied statistics. Do not invent observed hands or claim certainty from small samples.",
          "Return one concise exploit note per supplied opponent.",
          "Never recommend a specific in-hand action or betting amount.",
          "When sample evidence is weak, use archetype unknown and state that evidence is insufficient."
        ].join(" ")
      }]
    },
    contents: [{
      role: "user",
      parts: [{ text: JSON.stringify({ opponents: usable }) }]
    }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          reviews: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                opponentId: { type: "STRING" },
                archetype: {
                  type: "STRING",
                  enum: ["nit", "loose_passive", "loose_aggressive", "tight_aggressive", "calling_station", "unknown"]
                },
                exploit: { type: "STRING" },
                confidence: { type: "NUMBER" }
              },
              required: ["opponentId", "archetype", "exploit", "confidence"]
            }
          }
        },
        required: ["reviews"]
      }
    }
  });

  const text = response.candidates?.[0]?.content?.parts
    ?.map(part => part.text || "")
    .join("")
    .trim();
  if (!text) throw new Error("Gemini returned no opponent-review content");

  const parsed = JSON.parse(text) as { reviews?: unknown };
  if (!Array.isArray(parsed.reviews)) throw new Error("Gemini returned an invalid review payload");
  const allowedIds = new Set(usable.map(p => p.opponentId));
  const validArchetypes = new Set(["nit", "loose_passive", "loose_aggressive", "tight_aggressive", "calling_station", "unknown"]);
  return parsed.reviews.flatMap((item): OpponentReview[] => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.opponentId !== "string" || !allowedIds.has(row.opponentId)) return [];
    if (typeof row.archetype !== "string" || !validArchetypes.has(row.archetype)) return [];
    if (typeof row.exploit !== "string" || !row.exploit.trim()) return [];
    if (typeof row.confidence !== "number" || !Number.isFinite(row.confidence)) return [];
    return [{
      opponentId: row.opponentId,
      archetype: row.archetype as OpponentReview["archetype"],
      exploit: row.exploit.slice(0, 240),
      confidence: Math.max(0, Math.min(1, row.confidence))
    }];
  });
}
