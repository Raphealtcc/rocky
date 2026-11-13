export type PokerAction = "fold" | "check" | "call" | "bet" | "raise" | "all_in";

export interface OpponentStats {
  hands: number;
  vpip: number;
  pfr: number;
  aggressionFactor: number;
  foldToCbet?: number;
  foldTo3Bet?: number;
  showdownRate?: number;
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
}

export interface StrategyDecision {
  action: PokerAction;
  confidence: number;
  rationale: string;
}

/**
 * Initial policy boundary. This deliberately avoids pretending to be a
 * complete poker solver: legal actions, hand evaluation, pot odds and the
 * tournament's action schema must be wired from the official poker skill.
 */
export function decideAction(ctx: DecisionContext): StrategyDecision {
  const legal = new Set(ctx.legalActions);
  const sample = ctx.opponents.filter(o => o.hands >= 20);
  const looseCallers = sample.filter(o => o.vpip >= 0.38 && o.pfr <= 0.18).length;
  const overfolders = sample.filter(o => (o.foldToCbet ?? 0) >= 0.60).length;

  if (ctx.callAmount === 0 && legal.has("check")) {
    return { action: "check", confidence: 0.55, rationale: "No-cost option until verified hand-strength and sizing logic is integrated." };
  }
  if (legal.has("fold")) {
    return { action: "fold", confidence: 0.5, rationale: "Fail-closed placeholder: no action without verified hand evaluation and pot-odds calculation." };
  }
  if (legal.has("call")) {
    return { action: "call", confidence: 0.35, rationale: "Fallback only; production policy must replace this branch." };
  }
  return { action: ctx.legalActions[0] ?? "fold", confidence: 0.1, rationale: `No recognized action; observed ${looseCallers} loose callers and ${overfolders} overfolders.` };
}
