ALTER TABLE tokens ADD COLUMN market_cap_usd REAL NOT NULL DEFAULT 0;
ALTER TABLE tokens ADD COLUMN market_cap_band TEXT NOT NULL DEFAULT 'unknown';
CREATE INDEX IF NOT EXISTS idx_tokens_market_cap_band ON tokens(market_cap_band);
