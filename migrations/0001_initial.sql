CREATE TABLE IF NOT EXISTS conversations (telegram_user_id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_user_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('user','assistant')), content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_messages_user_created ON messages(telegram_user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS explicit_memories (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_user_id TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_memories_user ON explicit_memories(telegram_user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS daily_usage (day TEXT NOT NULL, telegram_user_id TEXT NOT NULL, turns INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, telegram_user_id));
