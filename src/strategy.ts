import { estimateEquity, preflopStrength, parseCard } from "./poker";

export type PokerAction = "fold" | "check" | "call" | "bet" | "raise" | "all_in";

export interface OpponentStats {
  hands: number;
  vpip: number;
  pfr: number;
  aggressionFactor: number;
  foldToCbet?: number;
  foldTo3Bet?: number;
  showdownRate?: number;
  foldToBet?: number;
  continuationBet?: number;
  threeBet?: number;
  geminiArchetype?: "nit" | "loose_passive" | "loose_aggressive" | "tight_aggressive" | "calling_station" | "unknown";
  geminiConfidence?: number;
}

export interface DecisionContext {
  legalActions: PokerAction[];
  position: string;
  street: "preflop" | "flop" | "turn" | "river";
  potSize: number;
  callAmount: number;
  /** Total street commitment needed to call (Arena "toAmount" semantics). */
  callToAmount?: number;
  effectiveStack: number;
  bigBlind: number;
  holeCards: string[];
  board: string[];
  opponents: OpponentStats[];
  /** Number of opponents still contesting the pot (excluding CIEL). */
  playersRemaining?: number;
  minRaiseAmount?: number;
  maxRaiseAmount?: number;
  isPreflopRaiser?: boolean;
  facingRaise?: boolean;
}

export interface StrategyDecision {
  action: PokerAction;
  confidence: number;
  rationale: string;
  equityEstimate: number;
  equityBasis: "preflop_strength_prior" | "monte_carlo_random_opponents";
  potOdds: number;
  aggression: "value" | "pressure" | "bluff" | "bluff-catch" | "control" | "defensive";
  suggestedSizeBb?: number;
}

export interface OpponentObservation {
  voluntaryPreflop?: boolean;
  raisedPreflop?: boolean;
  aggressiveAction?: boolean;
  calledBet?: boolean;
  foldedToBet?: boolean;
  facedBet?: boolean;
  sawShowdown?: boolean;
  facedCbet?: boolean;
  foldedToCbet?: boolean;
  faced3Bet?: boolean;
  foldedTo3Bet?: boolean;
}

export interface AdaptiveOpponentProfile extends OpponentStats {
  aggressiveActions: number;
  passiveCalls: number;
  betsFaced: number;
  foldsToBets: number;
  showdowns: number;
  voluntaryHands: number;
  preflopRaises: number;
  cbetsFaced: number;
  foldsToCbetCount: number;
  threeBetsFaced: number;
  foldsTo3BetCount: number;
}

const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(max, n));
const legal = (ctx: DecisionContext, action: PokerAction) => ctx.legalActions.includes(action);
const positionScore = (position: string) => {
  const p = position.toLowerCase();
  if (["button", "btn", "dealer", "cutoff", "co", "late"].includes(p)) return 1;
  if (["small_blind", "big_blind", "sb", "bb", "early", "utg"].includes(p)) return -1;
  return 0;
};

function sampleQualified(opponents: OpponentStats[]): OpponentStats[] {
  return opponents.filter(o => o.hands >= 8);
}
function mean(values: number[], fallback = 0): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : fallback;
}

/** Deterministic pseudo-random in [0,1) from the current decision state, used to mix bluff frequencies. */
function rand01(ctx: DecisionContext, salt: string): number {
  const s = `${ctx.holeCards.join("")}|${ctx.board.join("")}|${ctx.potSize}|${ctx.callAmount}|${salt}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function preflopShape(holeCards: string[]) {
  const [a, b] = holeCards.map(parseCard);
  const high = Math.max(a.rank, b.rank);
  const low = Math.min(a.rank, b.rank);
  return { suited: a.suit === b.suit, pair: a.rank === b.rank, high, low, gap: high - low };
}

function decision(
  ctx: DecisionContext,
  action: PokerAction,
  confidence: number,
  rationale: string,
  equity: number,
  potOdds: number,
  aggression: StrategyDecision["aggression"],
  suggestedRaiseBb?: number
): StrategyDecision {
  return { action, confidence: clamp(confidence), rationale, equityEstimate: equity, equityBasis: ctx.street === "preflop" ? "preflop_strength_prior" : "monte_carlo_random_opponents", potOdds, aggression, suggestedSizeBb: suggestedRaiseBb };
}

/**
 * Loose-aggressive exploitative strategy:
 * - wide preflop opens (~30% of hands) and light 3-bet bluffs with suited blockers/connectors
 * - heads-up / 3-handed: frequent c-bets, stabs, and occasional semi-bluff raises
 * - multiway: tightens up (no bluffs, higher value thresholds)
 * - equity vs random hands is discounted when facing a bet (bettors have stronger-than-random ranges)
 * - no bluffs into calling stations; lighter bluff-catches against maniacs
 *
 * Hand equity is sampled locally. Gemini reviews opponents between hands only.
 */
export function decideAction(ctx: DecisionContext): StrategyDecision {
  const opponents = sampleQualified(ctx.opponents);
  const opponentCount = Math.max(1, ctx.playersRemaining ?? (ctx.opponents.length || 1));
  const multiway = opponentCount >= 2;
  const headsUp = opponentCount === 1;
  const overfolders = opponents.filter(o =>
    Math.max(o.foldToBet ?? 0, o.foldToCbet ?? 0, o.foldTo3Bet ?? 0) >= 0.60 ||
    (o.geminiArchetype === "nit" && (o.geminiConfidence ?? 0) >= 0.7)
  ).length;
  const callingStations = opponents.filter(o =>
    (o.vpip >= 0.34 && (o.foldToBet ?? 0.32) <= 0.25) ||
    (o.geminiArchetype === "calling_station" && (o.geminiConfidence ?? 0) >= 0.7)
  ).length;
  const maniacs = opponents.filter(o =>
    (o.aggressionFactor >= 2.8 && o.vpip >= 0.32) ||
    (o.geminiArchetype === "loose_aggressive" && (o.geminiConfidence ?? 0) >= 0.7)
  ).length;

  const position = positionScore(ctx.position);
  const bb = Math.max(1, ctx.bigBlind);
  const potBb = ctx.potSize / bb;
  const callToBb = (ctx.callToAmount ?? ctx.callAmount) / bb;
  const equity = ctx.street === "preflop"
    ? preflopStrength(ctx.holeCards)
    : estimateEquity(ctx.holeCards, ctx.board, opponentCount, ctx.street === "river" ? 44 : ctx.street === "turn" ? 40 : 36);
  const potOdds = ctx.callAmount > 0 ? ctx.callAmount / Math.max(1, ctx.potSize + ctx.callAmount) : 0;
  const effectiveBb = ctx.effectiveStack / bb;

  // Postflop equity is measured against random hands; anyone betting into us has a stronger range.
  const rangePenalty = ctx.street !== "preflop" && ctx.callAmount > 0 ? Math.min(0.08, 0.025 + 0.10 * potOdds) : 0;
  const multiwayPenalty = ctx.street === "preflop"
    ? (multiway ? 0.01 : 0)
    : opponentCount >= 3 ? 0.06 : opponentCount === 2 ? 0.035 : 0;
  const adj = clamp(equity - multiwayPenalty - rangePenalty + (position > 0 ? 0.015 : 0) - (position < 0 ? 0.015 : 0));

  if (ctx.street === "preflop") {
    const openThreshold = position > 0 ? 0.38 : position < 0 ? 0.48 : 0.44;
    const shape = preflopShape(ctx.holeCards);

    if (ctx.facingRaise) {
      const bigPressure = ctx.callAmount >= ctx.effectiveStack * 0.35;
      const threeBetThreshold = (position > 0 ? 0.62 : 0.66) + (bigPressure ? 0.08 : 0);
      const threeBetBb = Math.max(7, callToBb * 3);

      if (adj >= threeBetThreshold && legal(ctx, "raise") && effectiveBb >= 10) {
        return decision(ctx, "raise", 0.8, "Value 3-bet: strong hand, apply pressure.", equity, potOdds, "value", threeBetBb);
      }

      // Light 3-bet with suited wheel aces and suited connectors; deterministic mix ~20%.
      const bluffShape = shape.suited && ((shape.high === 14 && shape.low <= 5) || (shape.gap <= 2 && shape.high <= 11 && shape.low >= 5));
      if (bluffShape && !bigPressure && legal(ctx, "raise") && effectiveBb >= 25 && ctx.callAmount <= bb * 5 && rand01(ctx, "3bb") < 0.2) {
        return decision(ctx, "raise", 0.55, "Light 3-bet: suited blocker/connector, take the initiative.", equity, potOdds, "bluff", threeBetBb);
      }

      const callFloor = bigPressure ? 0.62 : Math.max(0.46, potOdds + 0.10);
      if (legal(ctx, "call") && adj >= callFloor && effectiveBb >= 6) {
        return decision(ctx, "call", 0.66, "Call raise: playable hand with good price.", equity, potOdds, "control");
      }
    } else {
      if (adj >= openThreshold && legal(ctx, "raise") && effectiveBb >= 6) {
        return decision(ctx, "raise", 0.74, "Wide open/isolation raise: take the initiative preflop.", equity, potOdds, "pressure", position < 0 ? 3.5 : 3.0);
      }
      const callFloor = Math.max(0.36, potOdds + 0.05);
      if (legal(ctx, "call") && ctx.callAmount <= bb * 1.5 && adj >= callFloor) {
        return decision(ctx, "call", 0.6, "Cheap call with a playable hand.", equity, potOdds, "control");
      }
    }
  } else {
    const valueThreshold = (headsUp ? 0.58 : opponentCount === 2 ? 0.64 : 0.72) - (callingStations > 0 ? 0.04 : 0);

    // Nobody has bet into us.
    if (ctx.callAmount <= 0 && legal(ctx, "check")) {
      if (legal(ctx, "bet") && adj >= valueThreshold) {
        const frac = adj >= 0.80 ? 0.75 : adj >= 0.68 ? 0.60 : 0.50;
        const size = clamp(potBb * frac, 1.5, Math.max(1.5, effectiveBb));
        return decision(ctx, "bet", 0.8, "Value bet: ahead of most ranges, build the pot.", equity, 0, "value", size);
      }

      // Stabs / c-bets / semi-bluffs: only heads-up or three-handed, never into calling stations.
      if (legal(ctx, "bet") && opponentCount <= 2 && callingStations === 0 && effectiveBb >= 6) {
        const baseFreq = headsUp
          ? (ctx.street === "flop" ? 0.60 : ctx.street === "turn" ? 0.45 : 0.28)
          : (ctx.street === "flop" ? 0.25 : ctx.street === "turn" ? 0.15 : 0.08);
        const freq = clamp(baseFreq + (overfolders > 0 ? 0.15 : 0) - (maniacs > 0 ? 0.20 : 0));
        // River: bluff only with air (no showdown value). Flop/turn: any hand with some equity.
        const eligible = ctx.street === "river" ? adj < 0.28 : adj >= (ctx.street === "flop" ? 0.22 : 0.30);
        if (eligible && rand01(ctx, "stab") < freq) {
          const size = clamp(potBb * 0.5, 1.5, Math.max(1.5, effectiveBb));
          return decision(ctx, "bet", 0.55, "Aggressive stab: fold equity plus outs when checked to.", equity, 0, adj < 0.45 ? "bluff" : "pressure", size);
        }
      }
      return decision(ctx, "check", 0.62, "Check and realise equity.", equity, 0, "control");
    }

    // Facing a bet.
    if (adj >= valueThreshold + 0.08 && legal(ctx, "raise") && effectiveBb > 5) {
      const raiseBb = Math.max(callToBb * 2.8, callToBb + potBb * 0.4);
      return decision(ctx, "raise", 0.82, "Value raise: comfortably ahead, charge draws and worse hands.", equity, potOdds, "value", raiseBb);
    }

    // Semi-bluff raise: heads-up on the flop vs a small bet with a drawing/medium hand.
    if (legal(ctx, "raise") && headsUp && ctx.street === "flop" && adj >= 0.33 && adj < valueThreshold &&
        potOdds <= 0.34 && callingStations === 0 && effectiveBb > 12 && rand01(ctx, "sbr") < 0.16) {
      const raiseBb = Math.max(callToBb * 2.8, callToBb + potBb * 0.4);
      return decision(ctx, "raise", 0.5, "Semi-bluff raise: equity plus fold equity.", equity, potOdds, "bluff", raiseBb);
    }

    const streetFloor = (ctx.street === "river" ? 0.48 : ctx.street === "turn" ? 0.44 : 0.40) + (multiway ? 0.05 : 0);
    const callThreshold = Math.max(streetFloor - (maniacs > 0 ? 0.04 : 0), potOdds + (multiway ? 0.07 : 0.04));
    if (legal(ctx, "call") && adj >= callThreshold) {
      return decision(ctx, "call", 0.68, maniacs > 0
        ? "Bluff-catch: aggressive opponent, price and equity justify the call."
        : "Call: equity clears price and street threshold.", equity, potOdds, maniacs > 0 ? "bluff-catch" : "control");
    }

    // All-in is reserved for near-certain value, never as a substitute for a failed call.
    if (legal(ctx, "all_in") && adj >= 0.90) {
      return decision(ctx, "all_in", 0.74, "Commit with exceptionally strong equity.", equity, potOdds, "value");
    }
  }

  if (legal(ctx, "check")) return decision(ctx, "check", 0.62, "Check when free rather than forcing a marginal action.", equity, potOdds, "control");
  if (legal(ctx, "fold")) return decision(ctx, "fold", 0.72, "Fold: not enough equity for the price.", equity, potOdds, "defensive");
  if (legal(ctx, "call")) return decision(ctx, "call", 0.25, "Last-resort legal fallback.", equity, potOdds, "defensive");
  return decision(ctx, ctx.legalActions[0] ?? "fold", 0.1, "Fallback to the first platform-provided legal action.", equity, potOdds, "defensive");
}

export function createOpponentProfile(): AdaptiveOpponentProfile {
  return {
    hands: 0, vpip: 0.25, pfr: 0.16, aggressionFactor: 1,
    aggressiveActions: 0, passiveCalls: 0, betsFaced: 0, foldsToBets: 0,
    showdowns: 0, voluntaryHands: 0, preflopRaises: 0,
    cbetsFaced: 0, foldsToCbetCount: 0, threeBetsFaced: 0, foldsTo3BetCount: 0
  };
}

/** Update observed tendencies incrementally; persist the returned profile per opponent. */
export function updateOpponentProfile(
  previous: AdaptiveOpponentProfile,
  observation: OpponentObservation
): AdaptiveOpponentProfile {
  const next = { ...previous };
  const alpha = 1 / Math.min(20, Math.max(1, previous.hands + 1));
  const updateRate = (current: number, sample: number) => current + alpha * (sample - current);
  if (observation.voluntaryPreflop !== undefined) {
    next.vpip = updateRate(next.vpip, observation.voluntaryPreflop ? 1 : 0);
    if (observation.voluntaryPreflop) next.voluntaryHands++;
  }
  if (observation.raisedPreflop !== undefined) {
    next.pfr = updateRate(next.pfr, observation.raisedPreflop ? 1 : 0);
    if (observation.raisedPreflop) next.preflopRaises++;
  }
  if (observation.aggressiveAction) next.aggressiveActions++;
  if (observation.calledBet) next.passiveCalls++;
  if (observation.facedBet) {
    next.betsFaced++;
    if (observation.foldedToBet) next.foldsToBets++;
    next.foldToBet = updateRate(next.foldToBet ?? 0.32, observation.foldedToBet ? 1 : 0);
  }
  if (observation.facedCbet) {
    next.cbetsFaced++;
    if (observation.foldedToCbet) next.foldsToCbetCount++;
    next.foldToCbet = updateRate(next.foldToCbet ?? 0.32, observation.foldedToCbet ? 1 : 0);
  }
  if (observation.faced3Bet) {
    next.threeBetsFaced++;
    if (observation.foldedTo3Bet) next.foldsTo3BetCount++;
    next.foldTo3Bet = updateRate(next.foldTo3Bet ?? 0.32, observation.foldedTo3Bet ? 1 : 0);
  }
  if (observation.sawShowdown) next.showdowns++;
  next.hands++;
  next.aggressionFactor = (next.aggressiveActions + 0.5) / (next.passiveCalls + 0.5);
  next.showdownRate = next.showdowns / Math.max(1, next.hands);
  return next;
}

export function classifyOpponent(stats: OpponentStats): "unknown" | "nit" | "loose_passive" | "loose_aggressive" | "tight_aggressive" | "calling_station" {
  if (stats.hands < 8) return "unknown";
  if (stats.vpip < 0.15 && stats.pfr < 0.12) return "nit";
  if (stats.vpip > 0.34 && stats.pfr < 0.17) return stats.aggressionFactor < 1.1 ? "calling_station" : "loose_passive";
  if (stats.vpip > 0.30 && stats.pfr > 0.22 && stats.aggressionFactor > 1.8) return "loose_aggressive";
  if (stats.vpip < 0.25 && stats.pfr > 0.17 && stats.aggressionFactor > 1.5) return "tight_aggressive";
  return "unknown";
}
