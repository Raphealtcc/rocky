import { estimateEquity, preflopStrength } from "./poker";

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
 * Loose-aggressive exploitative baseline:
 * - opens wider in position and applies pressure to capped/passive ranges
 * - value-bets wider against calling stations
 * - attacks opponents with a demonstrated over-fold tendency
 * - calls more selectively against aggression, using equity and price
 *
 * Hand equity is sampled locally. Gemini is not in the critical decision path.
 */
export function decideAction(ctx: DecisionContext): StrategyDecision {
  const opponents = sampleQualified(ctx.opponents);
  const opponentCount = Math.max(1, ctx.playersRemaining ?? (ctx.opponents.length || 1));
  const multiway = opponentCount >= 2;
  const overfolders = opponents.filter(o => Math.max(o.foldToBet ?? 0, o.foldToCbet ?? 0, o.foldTo3Bet ?? 0) >= 0.58 || (o.geminiArchetype === "nit" && (o.geminiConfidence ?? 0) >= 0.7)).length;
  const callingStations = opponents.filter(o => (o.vpip >= 0.34 && (o.foldToBet ?? 0.32) <= 0.25) || (o.geminiArchetype === "calling_station" && (o.geminiConfidence ?? 0) >= 0.7)).length;
  const maniacs = opponents.filter(o => (o.aggressionFactor >= 2.4 && o.vpip >= 0.28) || (o.geminiArchetype === "loose_aggressive" && (o.geminiConfidence ?? 0) >= 0.7)).length;
  const foldRate = mean(opponents.map(o => Math.max(o.foldToBet ?? 0, o.foldToCbet ?? 0, o.foldTo3Bet ?? 0)), 0.32);
  const position = positionScore(ctx.position);
  const equity = ctx.street === "preflop"
    ? preflopStrength(ctx.holeCards)
    : estimateEquity(ctx.holeCards, ctx.board, opponentCount, ctx.street === "river" ? 36 : ctx.street === "turn" ? 30 : 24);
  const potOdds = ctx.callAmount > 0 ? ctx.callAmount / Math.max(1, ctx.potSize + ctx.callAmount) : 0;
  const priceBuffer = multiway ? 0.045 : 0.015;
  const adjustedEquity = clamp(equity + (position > 0 ? 0.025 : 0) - (multiway ? 0.045 : 0));
  const effectiveBb = ctx.effectiveStack / Math.max(1, ctx.bigBlind);

  if (ctx.callAmount <= 0 && legal(ctx, "check") && !legal(ctx, "raise")) {
    const valueThreshold = (multiway ? 0.70 : 0.60) - (callingStations > 0 ? 0.05 : 0);
    const pressureThreshold = ctx.street === "preflop" ? 0.40 : 0.57;
    if (legal(ctx, "bet") && adjustedEquity >= valueThreshold) {
      return decision(ctx, "bet", 0.78, "Value bet: strong estimated equity; charge draws and weaker made hands.", equity, 0, "value", Math.min(3.2, Math.max(1.8, ctx.potSize / Math.max(1, ctx.bigBlind) * 0.55)));
    }
    if (legal(ctx, "bet") && adjustedEquity >= pressureThreshold && (position > 0 || overfolders > 0)) {
      const size = overfolders > 0 ? 0.55 : 0.68;
      return decision(ctx, "bet", 0.64, `Pressure bet: ${overfolders} opponent(s) show elevated fold-to-bet tendencies; position/initiative supports aggression.`, equity, 0, "pressure", Math.max(0.6, Math.min(2.4, ctx.potSize / Math.max(1, ctx.bigBlind) * size)));
    }
    return decision(ctx, "check", 0.62, "Take the free card or realise equity; preserve the option to continue on later streets.", equity, 0, "control");
  }

  if (ctx.street === "preflop") {
    const openThreshold = position > 0 ? 0.31 : position < 0 ? 0.43 : 0.37;
    const threeBetThreshold = ctx.facingRaise ? (position > 0 ? 0.68 : 0.76) : openThreshold;
    if (ctx.facingRaise && adjustedEquity >= threeBetThreshold && legal(ctx, "raise") && effectiveBb > 8) {
      return decision(ctx, "raise", 0.72, "Aggressive preflop value: hand strength clears the position-adjusted raise threshold.", equity, potOdds, "value", ctx.facingRaise ? 3.0 : 2.4);
    }
    if (!ctx.facingRaise && adjustedEquity >= openThreshold && legal(ctx, "raise")) {
      return decision(ctx, "raise", 0.66, "Loose-aggressive open: widen the opening range in position and seize initiative.", equity, potOdds, "pressure", position > 0 ? 2.3 : 2.7);
    }
    if (legal(ctx, "call") && adjustedEquity >= potOdds + priceBuffer + (ctx.facingRaise ? 0.07 : 0)) {
      return decision(ctx, "call", 0.59, "Continue when hand equity justifies the price; avoid paying off oversized raises with dominated holdings.", equity, potOdds, "control");
    }
  }

  const valueThreshold = (multiway ? 0.70 : 0.60) - (callingStations > 0 ? 0.05 : 0) + (ctx.street === "river" ? 0.015 : 0);
  if (adjustedEquity >= valueThreshold && legal(ctx, "raise") && effectiveBb > 4) {
    return decision(ctx, "raise", 0.80, `Value raise: estimated equity is strong; ${callingStations} loose-passive opponent(s) increase the value of charging weaker calls.`, equity, potOdds, "value", 2.7);
  }
  if (adjustedEquity >= valueThreshold - 0.08 && legal(ctx, "call")) {
    return decision(ctx, "call", 0.69, "Continue with a strong enough range; avoid inflating the pot unnecessarily.", equity, potOdds, "control");
  }

  const bluffEquityFloor = ctx.street === "river" ? 0.12 : 0.20;
  const profitablePressure = foldRate >= 0.58 && overfolders > 0 && !multiway &&
    adjustedEquity >= bluffEquityFloor && position >= 0 && ctx.callAmount <= ctx.potSize * 0.45;
  if (profitablePressure && legal(ctx, "raise") && effectiveBb > 5) {
    return decision(ctx, "raise", 0.57, "Exploitative bluff: opponent sample indicates over-folding; use controlled pressure rather than a large speculative shove.", equity, potOdds, "pressure", 2.2);
  }
  if (profitablePressure && legal(ctx, "bet")) {
    return decision(ctx, "bet", 0.55, "Exploitative stab against a demonstrated over-folder; reduce frequency multiway.", equity, potOdds, "bluff", 0.65);
  }

  const maniacAdjustment = maniacs > 0 ? 0.045 : 0;
  const callThreshold = potOdds + priceBuffer - maniacAdjustment;
  if (legal(ctx, "call") && adjustedEquity >= callThreshold) {
    return decision(ctx, "call", 0.60, maniacs > 0
      ? "Bluff-catch adjustment: aggressive opponents widen their bluff range; call when the price and equity support it."
      : "Pot-odds call: continue only when estimated equity covers the price plus a multiway/uncertainty buffer.", equity, potOdds, maniacs > 0 ? "bluff-catch" : "control");
  }
  if (legal(ctx, "all_in") && adjustedEquity >= 0.88) return decision(ctx, "all_in", 0.66, "Commit only with exceptionally strong estimated equity.", equity, potOdds, "value");
  if (legal(ctx, "check")) return decision(ctx, "check", 0.55, "Check when available rather than forcing a marginal bet.", equity, potOdds, "control");
  if (legal(ctx, "fold")) {
    return decision(ctx, "fold", 0.68, "Fold: estimated equity does not justify the call price and no supported pressure line is available.", equity, potOdds, "defensive");
  }
  if (legal(ctx, "call")) return decision(ctx, "call", 0.30, "Fallback call because no safer legal action is available.", equity, potOdds, "defensive");
  return decision(ctx, ctx.legalActions[0] ?? "fold", 0.1, "Fallback to first platform-provided legal action.", equity, potOdds, "defensive");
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
