-- Thinker V1.1 Integrity, Style Exclusions, Content Fingerprints & Keyset Pagination

ALTER TABLE style_samples ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_style_workspace_active
  ON style_samples (workspace_hash, dismissed, pinned DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_documents_workspace_keyset
  ON documents (workspace_hash, updated_at DESC, id DESC);

ALTER TABLE workbench_entries ADD COLUMN block_text_hash TEXT NOT NULL DEFAULT '';
