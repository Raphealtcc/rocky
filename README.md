# CIEL — dev.fun Poker Agent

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
