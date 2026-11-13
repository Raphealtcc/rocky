import test from "node:test";
import assert from "node:assert/strict";
import {
  compareScores,
  estimateEquity,
  evaluateHand,
  preflopStrength
} from "../src/poker.ts";

test("recognizes a royal flush", () => {
  assert.deepEqual(evaluateHand(["As", "Ks", "Qs", "Js", "Ts", "2d", "3c"]), [8, 14]);
});

test("recognizes the wheel straight with five-high", () => {
  assert.deepEqual(evaluateHand(["As", "2d", "3h", "4c", "5s", "9h", "Td"]), [4, 5]);
});

test("ranks a full house above a flush", () => {
  const fullHouse = evaluateHand(["As", "Ad", "Ac", "Ks", "Kd", "2h", "3h"]);
  const flush = evaluateHand(["2s", "5s", "7s", "9s", "Js", "Qd", "Kd"]);
  assert.ok(compareScores(fullHouse, flush) > 0);
});

test("uses kickers to break equal two-pair hands", () => {
  const queenKicker = evaluateHand(["As", "Ad", "Ks", "Kd", "Qh", "2c", "3d"]);
  const jackKicker = evaluateHand(["Ah", "Ac", "Kh", "Kc", "Jd", "2s", "3h"]);
  assert.ok(compareScores(queenKicker, jackKicker) > 0);
});

test("rejects duplicate cards", () => {
  assert.throws(() => evaluateHand(["As", "As", "Qs", "Js", "Ts"]));
});

test("preflop prior ranks pocket aces above seven-deuce offsuit", () => {
  assert.ok(preflopStrength(["As", "Ah"]) > preflopStrength(["7c", "2d"]));
});

test("equity estimate is bounded and repeatable for the same known cards", () => {
  const cards = ["As", "Ah"];
  const board = ["Ad", "Ac", "2s"];
  const first = estimateEquity(cards, board, 2, 24);
  const second = estimateEquity(cards, board, 2, 24);
  assert.ok(first >= 0 && first <= 1);
  assert.equal(first, second);
});
