# Kinetik Ethereum Meme-Coin Trader

Ethereum-mainnet meme-coin discovery and momentum trading Worker. Starts in paper mode. Live mode is separately gated and requires an RPC endpoint, a dedicated wallet, and a 0x API key.

Data sources: GeckoTerminal V2 (new/trending pools and 5-minute/1-hour momentum), DEX Screener (pair-price confirmation), GoPlus (token risk and holder distribution), Honeypot.is (buy/sell simulation), and 0x Swap API v2 AllowanceHolder (live swaps).

Safety defaults: paper mode; live disabled; USDC quote asset; ETH held separately for gas; address-based token identity; fail-closed security checks for live trades; cached GoPlus + Honeypot.is results; holder concentration checks; exact-amount approvals to the official 0x AllowanceHolder; gas viability checks including approval transactions; position and daily-loss caps; admin routes protected by ADMIN_TOKEN.

Initial settings: $20k liquidity, $5k 1h volume, score 70/100, age 5 minutes–30 days, $10 paper entries, two concurrent positions, $5 daily loss stop, 12% stop loss, 25% take profit, 12% trailing exit after +15%, 120-minute time stop, $2 estimated paper gas per transaction. Live orders are rejected when estimated gas exceeds 5% of notional. These are initial test parameters, not proven profitability.

Optional secrets: ADMIN_TOKEN, ETH_RPC_URL, TRADING_PRIVATE_KEY, ZEROX_API_KEY, GOPLUS_API_KEY, TELEGRAM_ALERT_BOT_TOKEN, TELEGRAM_ALERT_CHAT_ID. Telegram is outbound-only and decoupled from the separate bot's webhook/commands.

Endpoints: GET /health (public); GET /api/status; GET /api/trades; POST /api/mode; POST /api/kill-switch; POST /api/pause; POST /api/resume. Admin routes require Authorization: Bearer ADMIN_TOKEN.

Apply migrations/0001_initial.sql through migrations/0004_live_quantity_raw.sql before deploying. The live adapter is present in src/live.ts but stays locked until the required secrets and environment gates are configured. Kinetik does not use a Durable Object; the unrelated legacy namespace was removed.

## Cloudflare Workers Builds (GitHub)

The Kinetik Worker is connected to the GitHub repository `Raphealtcc/rocky`, branch `main`, through Cloudflare Workers Builds. Production builds run `npm install --no-audit --no-fund && npm run typecheck` before `npx wrangler deploy`. Preview builds upload an immutable Worker version without promoting it to production. Keep secrets in Cloudflare Worker settings; never commit them to GitHub.

Before enabling live trading, verify the deployed paper workflow, apply all D1 migrations, configure the Telegram bot secrets, and complete a wallet/gas preflight. Live trading remains disabled by default.


## Paper trading and Qwen reviewer

Kinetik starts in paper mode with a **$1.00 paper USDC balance** and **$0.10 per entry**. Paper fills use the observed token price, a 0.3% simulated trading fee, and no simulated gas charge by default; paper USDC never touches a wallet. Exits close the complete paper position originally opened with the $0.10 entry, so exit proceeds vary with price.

Cloudflare Workers AI is bound as `AI` and uses `@cf/qwen/qwen3-30b-a3b-fp8` as a cautious token reviewer. The deterministic discovery, security, and momentum checks run first. Qwen only reviews candidates that pass those checks, and it can veto an entry but cannot override deterministic security failures. Reviews are cached for six hours, limited to 10 new inferences per UTC day, and spaced at least 144 minutes apart. If the daily budget is exhausted, the AI binding is unavailable, or a review fails, Kinetik skips new paper entries; monitoring and exits continue. Usage counters are stored in D1.

Workers AI currently includes 10,000 free Neurons per day; this request cap is deliberately conservative, but actual neuron consumption must still be checked in the Cloudflare AI dashboard.
