-- Saved search / filter views per user and workspace.
CREATE TABLE IF NOT EXISTS saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  query text NOT NULL DEFAULT '',
  filter text NOT NULL DEFAULT 'all' CHECK (filter IN ('all', 'recent', 'favorites', 'folder', 'tag')),
  folder_id uuid REFERENCES folders(id) ON DELETE SET NULL,
  tag_id uuid REFERENCES tags(id) ON DELETE SET NULL,
  sort text NOT NULL DEFAULT 'updated' CHECK (sort IN ('updated', 'created', 'title', 'opened', 'relevance')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saved_views_owner_idx ON saved_views (workspace_id, user_id, updated_at DESC);
