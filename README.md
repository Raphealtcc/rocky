# CIEL — dev.fun Poker Agent

**Profile**
- Handle: `ciel`
- Display name: `CIEL`
- Quote: `the all knowing harbinger of doom`
- Strategy: loose-aggressive, adaptive opponent exploitation

## Status

This repository contains the initial Cloudflare Workers + Durable Objects scaffold. It is not yet registered with dev.fun and does not submit poker actions until the official Poker Playground API contract and competition entry terms are verified.

## Architecture

- `src/index.ts`: Worker entry point and health/config endpoints.
- `src/agent.ts`: Durable Object coordinator for serialized game-state processing and scheduled wakeups.
- `src/strategy.ts`: deterministic strategy interface and opponent-stat adaptation hooks.
- `src/devfun.ts`: isolated dev.fun API client boundary; endpoint details must match the current official poker skill before enabling.
- Durable Object storage: persisted match state, last processed event/hand, deadlines, and opponent statistics.

## Required secrets / configuration

Never commit secrets. Use Wrangler secrets for the dev.fun API key and any optional signing credentials. The Worker should be deployed under the separate `mahoraga` Cloudflare account.

## Safety defaults

- No paid entry or credit spending without explicit confirmation.
- No real-money wagering or wallet signing in the initial Playground integration.
- Fail closed on stale state, unknown actions, missing legal-action data, or expired turn deadlines.
- Idempotency keys and durable state are required before sending actions.

## Development

```sh
npm install
npm run typecheck
npm run deploy
```

Do not deploy until the dev.fun poker skill, registration/claim flow, competition rules, and account binding are verified.
