-- Undo records for batch find/replace. Each row stores the previous text of
-- only the selected notes, expires after 24 hours, and can be applied once.
CREATE TABLE IF NOT EXISTS batch_replace_undos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  changes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  undone_at timestamptz
);
CREATE INDEX IF NOT EXISTS batch_replace_undos_owner_idx ON batch_replace_undos (user_id, workspace_id, created_at DESC);
