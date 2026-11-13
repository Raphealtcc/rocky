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
  const overfolders = opponents.filter(o =>
    Math.max(o.foldToBet ?? 0, o.foldToCbet ?? 0, o.foldTo3Bet ?? 0) >= 0.65 ||
    (o.geminiArchetype === "nit" && (o.geminiConfidence ?? 0) >= 0.8)
  ).length;
  const callingStations = opponents.filter(o =>
    (o.vpip >= 0.34 && (o.foldToBet ?? 0.32) <= 0.25) ||
    (o.geminiArchetype === "calling_station" && (o.geminiConfidence ?? 0) >= 0.8)
  ).length;
  const maniacs = opponents.filter(o =>
    (o.aggressionFactor >= 2.8 && o.vpip >= 0.32) ||
    (o.geminiArchetype === "loose_aggressive" && (o.geminiConfidence ?? 0) >= 0.8)
  ).length;

  const position = positionScore(ctx.position);
  const equity = ctx.street === "preflop"
    ? preflopStrength(ctx.holeCards)
    : estimateEquity(ctx.holeCards, ctx.board, opponentCount, ctx.street === "river" ? 48 : ctx.street === "turn" ? 48 : 40);
  const potOdds = ctx.callAmount > 0 ? ctx.callAmount / Math.max(1, ctx.potSize + ctx.callAmount) : 0;
  const adjustedEquity = clamp(equity - (multiway ? 0.055 : 0) + (position > 0 ? 0.01 : 0));
  const effectiveBb = ctx.effectiveStack / Math.max(1, ctx.bigBlind);

  // Unknown position is treated conservatively. The current Arena snapshot does
  // not expose a verified dealer/button marker, so CIEL must not assume late position.
  if (ctx.street === "preflop") {
    const openThreshold = position > 0 ? 0.55 : position < 0 ? 0.65 : 0.60;
    const threeBetThreshold = position > 0 ? 0.75 : 0.80;
    if (ctx.facingRaise) {
      if (adjustedEquity >= threeBetThreshold && legal(ctx, "raise") && effectiveBb >= 12) {
        return decision(ctx, "raise", 0.78, "Preflop value 3-bet: premium hand clears a deliberately tight range; no speculative re-raise.", equity, potOdds, "value", 3.0);
      }
      const callFloor = Math.max(0.48, potOdds + 0.13);
      if (legal(ctx, "call") && adjustedEquity >= callFloor && effectiveBb >= 8) {
        return decision(ctx, "call", 0.65, "Disciplined preflop call: hand strength clears both the price and a domination buffer.", equity, potOdds, "control");
      }
    } else {
      if (adjustedEquity >= openThreshold && legal(ctx, "raise") && effectiveBb >= 8) {
        return decision(ctx, "raise", 0.70, "Selective preflop open: unknown position requires a stronger starting hand.", equity, potOdds, "value", position > 0 ? 2.3 : 2.6);
      }
      const callFloor = Math.max(0.46, potOdds + 0.09);
      if (legal(ctx, "call") && adjustedEquity >= callFloor) {
        return decision(ctx, "call", 0.61, "Complete only with a hand strong enough to justify the blind price; avoid loose speculative calls.", equity, potOdds, "control");
      }
    }
  } else {
    const valueThreshold = (multiway ? 0.76 : 0.68) - (callingStations > 0 ? 0.035 : 0);
    if (ctx.callAmount <= 0 && legal(ctx, "check")) {
      if (legal(ctx, "bet") && adjustedEquity >= valueThreshold) {
        const size = Math.max(1.5, Math.min(3.0, (ctx.potSize / Math.max(1, ctx.bigBlind)) * 0.48));
        return decision(ctx, "bet", 0.78, "Value bet with a strong estimated equity advantage; avoid thin automatic betting.", equity, 0, "value", size);
      }

      // Bluff only against a sufficiently large, observed sample of over-folding.
      const provenOverfolder = opponents.some(o => o.hands >= 20 &&
        Math.max(o.foldToBet ?? 0, o.foldToCbet ?? 0, o.foldTo3Bet ?? 0) >= 0.68);
      if (legal(ctx, "bet") && !multiway && provenOverfolder && adjustedEquity >= 0.30) {
        return decision(ctx, "bet", 0.56, "Rare exploitative stab: heads-up against a proven over-folder with a meaningful sample.", equity, 0, "pressure", 0.65);
      }
      return decision(ctx, "check", 0.68, "Check and realise equity; no thin value bet or unsupported bluff.", equity, 0, "control");
    }

    if (adjustedEquity >= valueThreshold && legal(ctx, "raise") && effectiveBb > 5) {
      return decision(ctx, "raise", 0.82, "Value raise only: estimated equity is comfortably ahead; avoid marginal pot inflation.", equity, potOdds, "value", 2.4);
    }

    const streetFloor = ctx.street === "river" ? (multiway ? 0.62 : 0.56)
      : ctx.street === "turn" ? (multiway ? 0.56 : 0.49)
      : (multiway ? 0.52 : 0.45);
    const callThreshold = Math.max(streetFloor, potOdds + (multiway ? 0.09 : 0.06));
    if (legal(ctx, "call") && adjustedEquity >= callThreshold) {
      return decision(ctx, "call", 0.68, maniacs > 0
        ? "Measured bluff-catch: opponent aggression is noted, but the call still clears the street and pot-odds thresholds."
        : "Disciplined call: estimated equity clears both the price and the street-specific uncertainty threshold.", equity, potOdds, maniacs > 0 ? "bluff-catch" : "control");
    }

    // All-in is reserved for near-certain value, never as a substitute for a failed call.
    if (legal(ctx, "all_in") && adjustedEquity >= 0.93) {
      return decision(ctx, "all_in", 0.72, "Commit only with exceptionally strong estimated equity.", equity, potOdds, "value");
    }
  }

  if (legal(ctx, "check")) return decision(ctx, "check", 0.62, "Check when free rather than forcing a marginal action.", equity, potOdds, "control");
  if (legal(ctx, "fold")) return decision(ctx, "fold", 0.76, "Fold: the hand does not clear the conservative equity and price requirements.", equity, potOdds, "defensive");
  if (legal(ctx, "call")) return decision(ctx, "call", 0.25, "Last-resort legal fallback; no aggressive action is justified.", equity, potOdds, "defensive");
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
