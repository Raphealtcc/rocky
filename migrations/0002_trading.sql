-- Existing Aster tables were inspected and all contained zero rows.
DROP TABLE IF EXISTS conversations;
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS explicit_memories;
DROP TABLE IF EXISTS daily_usage;
CREATE TABLE IF NOT EXISTS bot_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tokens(address TEXT PRIMARY KEY,symbol TEXT,name TEXT,pool_address TEXT,dex_id TEXT,first_seen_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,last_price_usd REAL,momentum_score REAL,security_status TEXT NOT NULL DEFAULT 'unknown',security_json TEXT);
CREATE TABLE IF NOT EXISTS price_snapshots(id INTEGER PRIMARY KEY AUTOINCREMENT,token_address TEXT NOT NULL,price_usd REAL NOT NULL,liquidity_usd REAL,volume_1h_usd REAL,price_change_1h REAL,buys_1h INTEGER,sells_1h INTEGER,captured_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_snapshots_token_time ON price_snapshots(token_address,captured_at DESC);
CREATE TABLE IF NOT EXISTS positions(id INTEGER PRIMARY KEY AUTOINCREMENT,mode TEXT NOT NULL CHECK(mode IN ('paper','live')),token_address TEXT NOT NULL,symbol TEXT,pool_address TEXT,entry_price_usd REAL NOT NULL,token_quantity REAL NOT NULL,cost_usdc REAL NOT NULL,highest_price_usd REAL NOT NULL,opened_at INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed','failed')),entry_tx_hash TEXT,exit_tx_hash TEXT,closed_at INTEGER,exit_price_usd REAL,realized_pnl_usdc REAL,exit_reason TEXT);
CREATE INDEX IF NOT EXISTS idx_positions_status_mode ON positions(status,mode);
CREATE TABLE IF NOT EXISTS trades(id INTEGER PRIMARY KEY AUTOINCREMENT,mode TEXT NOT NULL,token_address TEXT NOT NULL,symbol TEXT,side TEXT NOT NULL CHECK(side IN ('buy','sell')),amount_usdc REAL NOT NULL,price_usd REAL NOT NULL,token_quantity REAL,gas_usd REAL NOT NULL DEFAULT 0,fee_usdc REAL NOT NULL DEFAULT 0,pnl_usdc REAL,tx_hash TEXT,reason TEXT,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_trades_created ON trades(created_at DESC);
CREATE TABLE IF NOT EXISTS daily_stats(day_utc TEXT PRIMARY KEY,realized_pnl_usdc REAL NOT NULL DEFAULT 0,trades_count INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS scan_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,started_at INTEGER NOT NULL,completed_at INTEGER,discovered INTEGER NOT NULL DEFAULT 0,evaluated INTEGER NOT NULL DEFAULT 0,entries INTEGER NOT NULL DEFAULT 0,exits INTEGER NOT NULL DEFAULT 0,errors INTEGER NOT NULL DEFAULT 0,notes TEXT);
INSERT OR IGNORE INTO bot_settings(key,value) VALUES('mode','paper'),('enabled','true'),('kill_switch','true'),('paper_balance_usdc','100');