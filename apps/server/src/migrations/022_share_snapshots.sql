-- Optional immutable snapshot for share links. Existing rows have NULL
-- snapshot columns and keep showing the live note until refreshed.
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS snapshot_title text;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS snapshot_content_md text;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS snapshot_version integer;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS snapshot_updated_at timestamptz;
