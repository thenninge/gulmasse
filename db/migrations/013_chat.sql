-- Open chat room for logged-in participants (the «💬 Chat» button in the lobby).
-- Run once in Supabase → SQL editor. Safe to re-run.

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  pin CHAR(4) NOT NULL REFERENCES participants(pin) ON DELETE CASCADE,
  name TEXT NOT NULL,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at);

-- Same access model as the other app tables: the server talks to Supabase with the anon key.
ALTER TABLE chat_messages DISABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON chat_messages TO anon;
GRANT USAGE, SELECT ON SEQUENCE chat_messages_id_seq TO anon;
