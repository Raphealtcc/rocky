CREATE TABLE IF NOT EXISTS qwen_daily_usage (
 day_utc TEXT PRIMARY KEY,
 calls INTEGER NOT NULL DEFAULT 0,
 last_reviewed_at INTEGER,
 input_tokens INTEGER NOT NULL DEFAULT 0,
 output_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ai_reviews (
 token_address TEXT PRIMARY KEY,
 decision_json TEXT NOT NULL,
 reviewed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_reviews_reviewed ON ai_reviews(reviewed_at);
-- Move the untouched starter paper wallet from the old default to the requested $1.
UPDATE bot_settings SET value='1',updated_at=CURRENT_TIMESTAMP
 WHERE key='paper_balance_usdc' AND value='100'
 AND NOT EXISTS (SELECT 1 FROM trades WHERE mode='paper')
 AND NOT EXISTS (SELECT 1 FROM positions WHERE mode='paper');
