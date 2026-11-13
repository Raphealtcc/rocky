# KINETK Fantasy Sentinel

A zero-budget Cloudflare + browser companion for organizing legitimate KINETK Fantasy campaign browsing.

## Important boundary

This project does **not** fabricate scans, simulate KINETK extension activity, bypass campaign controls, or claim that a page visit is a credited detection. The official KINETK extension remains the source of truth for detections and points. This companion discovers and queues public content, opens it in the user's browser on request, and records candidate/visit metadata. Confirmed detections may only be imported through a KINETK-supported integration or entered as user-confirmed records.

## Architecture

- `worker/`: Cloudflare Worker API.
- `extension/`: Chrome/Chromium Manifest V3 companion. It opens queued pages and records explicit user actions; it does not inspect or modify the KINETK extension.
- `migrations/`: D1 schema.
- `wrangler.toml`: Worker and D1 configuration.

## Local browser flow

1. Install the official KINETK extension and sign in normally.
2. Load this companion from `extension/` using the browser's extension developer mode.
3. Configure the deployed Worker URL in the companion.
4. Add candidate URLs to the queue.
5. Click **Open next** to open a real page in your normal browser. The official KINETK extension may process the page according to its own rules.
6. Mark a candidate visited only after you actually viewed it. A visit is not a credited scan.

## Cloudflare deployment

1. Create a D1 database named `kinetik-fantasy`.
2. Put its database ID into `wrangler.toml`.
3. Run `wrangler d1 migrations apply kinetik-fantasy --remote`.
4. Deploy with `wrangler deploy`.

No wallet secrets, KINETK credentials, or browser cookies belong in this project.

## Current status

Initial scaffold. KINETK's public documentation has not yet established a supported public API for remote scan submission or reading verified scan events. Do not reverse-engineer private extension internals.