CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  elements TEXT NOT NULL DEFAULT '[]',
  app_state TEXT NOT NULL DEFAULT '{}',
  thumbnail TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS boards_owner_updated ON boards (owner, updated_at DESC);
CREATE TABLE IF NOT EXISTS board_files (
  board_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  data_url TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (board_id, file_id)
);
CREATE TABLE IF NOT EXISTS board_members (
  board_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL,
  invited_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (board_id, email)
);
CREATE INDEX IF NOT EXISTS board_members_email ON board_members (email, status);
