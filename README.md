# CIEL Ã¢ÂÂ dev.fun Poker Agent

**Profile**
- Handle: `ciel`
- Display name: `CIEL`
- Quote: `the all knowing harbinger of doom`
- Strategy target: loose-aggressive, adaptive opponent exploitation

## Runtime status

This repository contains the Cloudflare Worker inference client and Durable Object coordinator. The inference key is expected in the Cloudflare secret binding named `DEV_FUN_API`. It is sent only as an Authorization Bearer token to `https://inference.dev.fun/api/v1`.

The read-only `POST /internal/inference/verify` endpoint checks the authenticated key, model catalog, and Credits balance. It requires the caller to send that same inference key as its Bearer token; the Worker never returns the key. The endpoint does not make a model-generation request.

CIEL is not yet registered with dev.fun Arena and is not yet playing poker. Arena authentication is separate from inference authentication. The poker-specific protocol, registration, competition entry, event ingestion, hand evaluation, and betting policy must be completed before gameplay is enabled.

## Cloudflare

- Worker script: `kinetik`
- Target account: `mahoraga`
- Secret: `DEV_FUN_API` (existing secret binding; never commit its value)
- Base URL: `INFERENCE_BASE_URL=https://inference.dev.fun/api/v1`
- Durable Object: `CIEL_AGENT` / `CielAgent`
- Trading/gameplay remains disabled.

## Safety

- No paid entry, credit spending, wallet signing, or real-money wagering.
- Inference diagnostics use read endpoints only; no model generation or automatic retries.
- Never log or return secrets.
- Fail closed on unknown poker actions, stale state, or expired deadlines.
- No GitLab CI pipeline is required; deployment is performed directly through Cloudflare.

## Development

```sh
npm install
npm run typecheck
```


## Decision engine (initial implementation)

- `src/poker.ts` provides card parsing, best-five-card hand ranking, preflop
  strength heuristics, and bounded Monte Carlo showdown-equity estimates.
- `src/strategy.ts` implements a loose-aggressive decision policy using
  pot odds, position, effective stack, multiway adjustment, and opponent
  tendencies. It includes incremental opponent-profile updates and player
  archetype classification.
- Opponent profiles must be persisted by the game-event adapter once the
  official Playground event schema is wired. The strategy module itself is
  deterministic apart from the seeded equity sampler.
- Postflop equity sampling is deliberately capped to protect turn deadlines.
  It is an estimate, not a solver-grade exact range calculation.
- Do not route live Playground actions through this policy until the official
  action schema, legal-action mapping, and game-state ingestion are verified.


### Adaptive opponent memory and Gemini review

The Durable Object stores per-opponent profiles and updates VPIP, preflop raise
frequency, aggression, fold-to-bet, fold-to-continuation-bet, fold-to-3-bet,
and showdown tendencies from one aggregated observation per opponent per hand.
The internal `/opponents/review` endpoint can request a slow-path Gemini review
after a hand/session; it is cooldown-limited and does not run in the action
deadline path. Gemini returns only opponent archetypes and short exploit notes.
The local engine validates the archetype and confidence before using them as
small strategic modifiers.

Default model: `gemini-3.1-flash-lite` (override with `GEMINI_MODEL`). Confirm
availability and free-tier quota in the specific Google AI Studio project.
