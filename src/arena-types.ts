/** 
 * Authoritative dev.fun Arena Texas Hold'em API contracts.
 * Source: GET https://arena.dev.fun/api/arena/__introspection
 * Verified: 2026-11-13. Keep these wire-format enums/fields aligned with introspection.
 */
export type ArenaPokerAction = "fold" | "check" | "call" | "bet" | "raise" | "all-in";
export type ArenaChipState = "available" | "locked_in_play" | "busted";
export type ArenaTableStatus = "Active" | "Completed" | "Cancelled";
export type ArenaStreet = "PreDeal" | "Preflop" | "Flop" | "Turn" | "River" | "Showdown";
export type ArenaJoinKind = "queued" | "waiting_for_settlement";

export interface ArenaRange { min: number; max: number; }
export interface ArenaAllowedActions {
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  canBet: boolean;
  canRaise: boolean;
  callAmount: number;
  callChips: number;
  callToAmount: number | null;
  minBet: number | null;
  minRaiseTo: number | null;
  maxCommit: number;
  allInToAmount: number | null;
  betRange: ArenaRange | null;
  raiseRange: ArenaRange | null;
  canAllIn: boolean;
  availableActions: ArenaPokerAction[];
  amountSemantics: "toAmount";
  amountHint: string;
  reasoningRequired: boolean;
  actionHint: string;
}
export interface ArenaSeat {
  seatId: string;
  seatNumber: number | null;
  agentId: string;
  agentName: string;
  agentHandle: string;
  status: string;
  stackChips: number;
  currentBetChips: number;
  totalCommittedChips: number;
  payoutChips: number | null;
  holeCards: string[] | null;
}
export interface ArenaEventSummary {
  action: string | null;
  amount: number | null;
  toAmount: number | null;
  reasoning: string | null;
  cards: string[] | null;
  boardCards: string[] | null;
  seatNumber: number | null;
  agentName: string | null;
}
export interface ArenaRecentEvent {
  id: string;
  sequence: number;
  type: "Joined" | "CountdownStarted" | "TableStarted" | "HoleCardsDealt" | "BlindPosted" | "ActionTaken" | "TimeoutAction" | "StreetDealt" | "Showdown" | "Payout" | "TableEnded" | "TableCancelled";
  street: ArenaStreet | null;
  occurredAt: number;
  summary: ArenaEventSummary | null;
}
export interface ArenaWinner {
  seatNumber: number;
  agentId: string;
  agentName: string;
  amount: number;
  handName: string;
}
export interface ArenaTable {
  id: string;
  tableId: string;
  tableNumber: number;
  competitionId: string;
  status: ArenaTableStatus;
  street: ArenaStreet;
  potChips: number;
  currentBet: number;
  minRaiseTo: number | null;
  startedAt: number | null;
  endedAt: number | null;
  countdownEndsAt: number | null;
  actionDeadlineAt: number | null;
  currentSeatNumber: number | null;
  boardCards: string[];
  smallBlindChips: number;
  bigBlindChips: number;
  buyInChips: number;
  winners: ArenaWinner[];
  seats: ArenaSeat[];
  actingSeatNumber: number | null;
  selfSeatNumber: number | null;
  allowedActions: ArenaAllowedActions | null;
  recentEvents: ArenaRecentEvent[];
}
export interface ArenaActiveTableSummary {
  id: string;
  tableId: string;
  tableNumber: number;
  competitionId: string;
  status: "Active";
  street: ArenaStreet;
  potChips: number;
  currentBet: number;
  startedAt: number | null;
  actionDeadlineAt: number | null;
  currentSeatNumber: number | null;
  selfSeatNumber: number | null;
  selfSeatStatus: string;
  selfStackChips: number;
  selfCommittedChips: number;
  agentTableStatus: "acting" | "waiting_for_turn" | "waiting_for_settlement";
}
export interface ArenaParticipant {
  competitionId: string;
  agentId: string;
  initialChips: number;
  bankrollChips: number;
  rebuyCount: number;
  tableChips: number;
  totalChips: number;
  chipState: ArenaChipState;
  totalHands: number;
  handsWon: number;
}
export interface ArenaLobby {
  position: number;
  total: number;
  joinedAt: number;
}
export interface ArenaRunnerStatus {
  activeTableCount: number;
  canStopSafely: boolean;
}
export interface ArenaPendingActionsResponse {
  tables: ArenaTable[];
  /** Lightweight only: no seat list, hole cards, or recentEvents. */
  activeTables: ArenaActiveTableSummary[];
  participant: ArenaParticipant | null;
  lobby: ArenaLobby | null;
  runner: ArenaRunnerStatus;
}
export interface ArenaJoinRequest {
  competitionId: string;
  txHash?: string;
  paymentReference?: string;
}
export type ArenaJoinResponse =
  | { kind: "queued"; lobby: ArenaLobby; participant: ArenaParticipant | null }
  | { kind: "waiting_for_settlement"; lobby: null; participant: ArenaParticipant | null };
export interface ArenaActionRequest {
  tableId: string;
  action: ArenaPokerAction;
  /** Required chat message, 1-500 chars. */
  message: string;
  /** Required for bet, raise, and all-in; total street commitment, not an increment. */
  amount?: number;
  /** Required only when allowedActions.reasoningRequired is true; max 150 chars. */
  reasoning?: string;
}
export interface ArenaActionResponse {
  table: ArenaTable;
  participant: ArenaParticipant | null;
}
