CREATE TABLE IF NOT EXISTS security_cache (
 token_address TEXT PRIMARY KEY,
 result_json TEXT NOT NULL,
 checked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_cache_checked ON security_cache(checked_at);
