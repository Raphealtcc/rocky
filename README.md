# Aster

Private Telegram AI assistant on Cloudflare Workers AI.

Phase 1 includes owner-only Telegram webhook, Qwen inference, D1 conversation history, explicit-only memory, and daily usage caps. It has no external-action tools yet.

## Required secrets
- TELEGRAM_BOT_TOKEN
- TELEGRAM_WEBHOOK_SECRET
- TELEGRAM_OWNER_ID

Apply migrations/0001_initial.sql, configure the AI and D1 bindings, deploy with Wrangler, then register the Telegram webhook. Never commit secrets.
