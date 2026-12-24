-- Thinker V1 Schema (Cloudflare D1 / SQLite)
-- Every table is strictly scoped by workspace_hash (SHA-256 of client workspace bearer token).
-- User Norm API keys (sk-norm-...) are NEVER persisted in D1.

CREATE TABLE IF NOT EXISTS documents (
  id TEXT NOT NULL,
  workspace_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  markup_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (id),
  CHECK (revision >= 1)
);

CREATE INDEX IF NOT EXISTS idx_documents_workspace_updated
  ON documents (workspace_hash, updated_at DESC);

CREATE TABLE IF NOT EXISTS workbench_entries (
  id TEXT NOT NULL,
  workspace_hash TEXT NOT NULL,
  document_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  kind TEXT NOT NULL, -- 'research' | 'deduction' | 'dialogue' | 'audit'
  prompt TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  cost_nanos INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (id),
  CHECK (kind IN ('research', 'deduction', 'dialogue', 'audit'))
);

CREATE INDEX IF NOT EXISTS idx_workbench_doc_block
  ON workbench_entries (workspace_hash, document_id, block_id, created_at DESC);

CREATE TABLE IF NOT EXISTS style_samples (
  id TEXT NOT NULL,
  workspace_hash TEXT NOT NULL,
  document_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  ai_text TEXT NOT NULL,
  human_text TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (workspace_hash, document_id, block_id)
);

CREATE INDEX IF NOT EXISTS idx_style_workspace_updated
  ON style_samples (workspace_hash, pinned DESC, updated_at DESC);
