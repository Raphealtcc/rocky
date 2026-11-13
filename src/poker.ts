export type Card = { rank: number; suit: string };

const RANKS: Record<string, number> = {
  "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8,
  "9": 9, T: 10, J: 11, Q: 12, K: 13, A: 14
};

export function parseCard(input: string): Card {
  const value = input.trim().replace(/10/i, "T");
  if (value.length !== 2) throw new Error("Invalid card notation; use ranks 2-9,T,J,Q,K,A and suits s,h,d,c");
  const rank = RANKS[value[0].toUpperCase()];
  const suit = value[1].toLowerCase();
  if (!rank || !["s", "h", "d", "c"].includes(suit)) throw new Error("Invalid card notation; use ASCII suits s,h,d,c");
  return { rank, suit };
}

function combinations<T>(items: T[], count: number): T[][] {
  const out: T[][] = [];
  const visit = (start: number, chosen: T[]) => {
    if (chosen.length === count) { out.push(chosen.slice()); return; }
    for (let i = start; i <= items.length - (count - chosen.length); i++) {
      chosen.push(items[i]); visit(i + 1, chosen); chosen.pop();
    }
  };
  visit(0, []);
  return out;
}

function scoreFive(cards: Card[]): number[] {
  const counts = new Map<number, number>();
  for (const card of cards) counts.set(card.rank, (counts.get(card.rank) || 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ranks = cards.map(c => c.rank).sort((a, b) => b - a);
  const flush = cards.every(c => c.suit === cards[0].suit);
  const unique = [...new Set(ranks)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (unique.length === 5) {
    if (unique[0] - unique[4] === 4) straightHigh = unique[0];
    else if (unique.join(",") === "14,5,4,3,2") straightHigh = 5;
  }
  if (flush && straightHigh) return [8, straightHigh];
  if (groups[0][1] === 4) return [7, groups[0][0], groups[1][0]];
  if (groups[0][1] === 3 && groups[1][1] === 2) return [6, groups[0][0], groups[1][0]];
  if (flush) return [5, ...ranks];
  if (straightHigh) return [4, straightHigh];
  if (groups[0][1] === 3) return [3, groups[0][0], ...groups.slice(1).map(g => g[0]).sort((a,b)=>b-a)];
  if (groups[0][1] === 2 && groups[1][1] === 2) return [2, Math.max(groups[0][0], groups[1][0]), Math.min(groups[0][0], groups[1][0]), groups[2][0]];
  if (groups[0][1] === 2) return [1, groups[0][0], ...groups.slice(1).map(g => g[0]).sort((a,b)=>b-a)];
  return [0, ...ranks];
}

export function compareScores(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

export function evaluateHand(input: string[]): number[] {
  if (input.length < 5 || input.length > 7) throw new Error("Hand evaluation requires 5 to 7 cards");
  const cards = input.map(parseCard);
  const ids = cards.map(c => `${c.rank}-${c.suit}`);
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate card in hand");
  return combinations(cards, 5).map(scoreFive).sort(compareScores).at(-1)!;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function cardSeed(cards: string[]): number {
  return cards.join("|").split("").reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0, 7);
}

/** Random-opponent Monte Carlo equity estimate; deliberately capped for Worker CPU limits. */
export function estimateEquity(holeCards: string[], board: string[], opponents = 1, iterations = 32): number {
  if (holeCards.length !== 2 || board.length > 5 || opponents < 1) return 0;
  const known = [...holeCards, ...board].map(parseCard);
  const ids = known.map(c => `${c.rank}-${c.suit}`);
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate known card");
  if (known.length + opponents * 2 > 52) throw new Error("Too many opponents");

  const deck: string[] = [];
  for (const rank of Object.keys(RANKS)) for (const suit of ["s", "h", "d", "c"]) deck.push(rank + suit);
  const blocked = new Set(known.map(c => `${c.rank}-${c.suit}`));
  const remaining = deck.filter(c => {
    const parsed = parseCard(c); return !blocked.has(`${parsed.rank}-${parsed.suit}`);
  });
  const random = seededRandom(cardSeed([...holeCards, ...board]));
  let share = 0;
  const rounds = Math.max(1, Math.min(iterations, 80));
  for (let round = 0; round < rounds; round++) {
    const pool = remaining.slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    let cursor = 0;
    const opponentsHands: string[][] = [];
    for (let i = 0; i < opponents; i++) opponentsHands.push([pool[cursor++], pool[cursor++]]);
    const runout = [...board, ...pool.slice(cursor, cursor + (5 - board.length))];
    const heroScore = evaluateHand([...holeCards, ...runout]);
    const opponentScores = opponentsHands.map(hand => evaluateHand([...hand, ...runout]));
    const best = opponentScores.reduce((a, b) => compareScores(a, b) >= 0 ? a : b, heroScore);
    const winners = [heroScore, ...opponentScores].filter(score => compareScores(score, best) === 0).length;
    if (compareScores(heroScore, best) === 0) share += 1 / winners;
  }
  return share / rounds;
}

/**
 * Conservative preflop hand-strength prior. This is a ranking heuristic, not
 * solver equity; unknown position must use a tight opening threshold.
 */
export function preflopStrength(holeCards: string[]): number {
  if (holeCards.length !== 2) return 0;
  const [a, b] = holeCards.map(parseCard);
  if (a.rank === b.rank && a.suit === b.suit) throw new Error("Duplicate hole card");
  const high = Math.max(a.rank, b.rank);
  const low = Math.min(a.rank, b.rank);
  const pair = a.rank === b.rank;
  const suited = a.suit === b.suit;
  const gap = high - low;

  if (pair) return Math.max(0.53, Math.min(0.96, 0.53 + (high - 2) * 0.035));

  let score = 0.16 + (high - 2) * 0.025 + (low - 2) * 0.012;
  if (suited) score += 0.045;
  if (gap === 1) score += 0.04;
  else if (gap === 2) score += 0.015;
  else if (gap >= 5) score -= 0.10;
  if (high === 14 && low >= 10) score += 0.08;
  if (high === 13 && low >= 10) score += 0.035;
  return Math.max(0.08, Math.min(0.90, score));
}
