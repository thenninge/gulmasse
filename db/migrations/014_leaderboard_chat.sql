-- Chat on the Live Leaderboard (/leaderboard?k=…): anyone with the link can create
-- a chat user (name + 4-digit PIN) and chat alongside Santa Claude's commentary.
-- Kept completely separate from the competition (participants / chat_messages).
-- Run once in Supabase → SQL editor. Safe to re-run.

CREATE TABLE IF NOT EXISTS lb_chat_users (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 24),
  name_key TEXT NOT NULL UNIQUE,          -- lower-cased name: one user per name
  pin_hash TEXT NOT NULL,                 -- salt:sha256, never the PIN itself
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lb_chat_messages (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES lb_chat_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lb_chat_messages_user ON lb_chat_messages(user_id, id);

-- Same access model as the other app tables: the server talks to Supabase with the anon key.
ALTER TABLE lb_chat_users DISABLE ROW LEVEL SECURITY;
ALTER TABLE lb_chat_messages DISABLE ROW LEVEL SECURITY;
-- Some Supabase projects switch RLS back on for new tables automatically. Then rows are
-- refused («new row violates row-level security policy») and reads come back empty, so
-- also allow the app's role explicitly. Access still only goes through the app's server.
DROP POLICY IF EXISTS lb_chat_users_app ON lb_chat_users;
CREATE POLICY lb_chat_users_app ON lb_chat_users FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS lb_chat_messages_app ON lb_chat_messages;
CREATE POLICY lb_chat_messages_app ON lb_chat_messages FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, DELETE ON lb_chat_users TO anon;
GRANT SELECT, INSERT, DELETE ON lb_chat_messages TO anon;
GRANT USAGE, SELECT ON SEQUENCE lb_chat_users_id_seq TO anon;
GRANT USAGE, SELECT ON SEQUENCE lb_chat_messages_id_seq TO anon;
NOTIFY pgrst, 'reload schema';
