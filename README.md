# Kinetik Ethereum Meme-Coin Trader

Ethereum-mainnet meme-coin discovery and momentum trading Worker. Starts in paper mode. Live mode is separately gated and requires an RPC endpoint, a dedicated wallet, and a 0x API key.

Data sources: GeckoTerminal V2 (new/trending pools and 5-minute/1-hour momentum), DEX Screener (pair-price confirmation), GoPlus (token risk and holder distribution), Honeypot.is (buy/sell simulation), and 0x Swap API v2 AllowanceHolder (live swaps).

Safety defaults: paper mode; live disabled; USDC quote asset; ETH held separately for gas; address-based token identity; fail-closed security checks for live trades; cached GoPlus + Honeypot.is results; holder concentration checks; exact-amount approvals to the official 0x AllowanceHolder; gas viability checks including approval transactions; position and daily-loss caps; admin routes protected by ADMIN_TOKEN.

Initial settings: $20k liquidity, $5k 1h volume, score 70/100, age 5 minutes–30 days, $10 paper entries, two concurrent positions, $5 daily loss stop, 12% stop loss, 25% take profit, 12% trailing exit after +15%, 120-minute time stop, $2 estimated paper gas per transaction. Live orders are rejected when estimated gas exceeds 5% of notional. These are initial test parameters, not proven profitability.

Optional secrets: ADMIN_TOKEN, ETH_RPC_URL, TRADING_PRIVATE_KEY, ZEROX_API_KEY, GOPLUS_API_KEY, TELEGRAM_ALERT_BOT_TOKEN, TELEGRAM_ALERT_CHAT_ID. Telegram is outbound-only and decoupled from the separate bot's webhook/commands.

Endpoints: GET /health (public); GET /api/status; GET /api/trades; POST /api/mode; POST /api/kill-switch; POST /api/pause; POST /api/resume. Admin routes require Authorization: Bearer ADMIN_TOKEN.

Apply migrations/0002_trading.sql and migrations/0003_security_cache.sql before deploying. The live adapter is present in src/live.ts but stays locked until the required secrets and environment gates are configured. The existing CielAgent Durable Object is retained as a compatibility shell because its namespace contains stored data; it is not used by the trading strategy.

## Cloudflare Workers Builds (GitLab)

The Kinetik Worker is intended to build from this GitLab repository. In Cloudflare, open Workers & Pages → Kinetik → Settings → Builds → Connect, then select GitLab project leno3z4rrrri/kinetik and branch main.

Recommended first build settings:
- Root directory: /
- Build command: npm install --no-audit --no-fund && npm run typecheck
- Deploy command for the first validation: npx wrangler versions upload (uploads an immutable version without promoting it to production)
- Preview command: npx wrangler preview

After the preview build passes and the Worker is tested, change the deploy command to npx wrangler deploy to promote future main-branch commits. This native Cloudflare build path avoids depending on the exhausted GitLab shared-runner quota.
