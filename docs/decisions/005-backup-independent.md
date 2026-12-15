# ADR-005: Backups are independent of sync, downloadable and previewable

- Status: accepted; partially superseded by ADR-008 (offsite backups) and updated 2026-12 (trash included in backups)
- Date: 2026-11-07

## Context

Sync propagates deletions and ransomware; backups must not. Reference projects often treat sync as backup or offer only vendor-hosted restore. Users must be able to verify and take data out.

## Decision

- `.3nb` ZIP: manifest + workspace.json + attachments, encrypted at rest with AES-256-GCM.
- Automatic daily per-workspace backups, retention 14 auto copies / 30 days (configurable); manual and pre-restore backups.
- Download, upload, list, delete; restore preview; merge (new copy folder) and replace (with automatic pre-restore backup).
- Separate full exports in open formats (Markdown + attachments/HTML/JSON).
- Backups exclude shares/API tokens/passwords/2FA secrets; comments restore as guest names. Current releases include trashed notes and folder state in workspace backups.

## Consequences

- Users can restore at a point in time and verify counts before destructive actions.
- Backups live on the same server by default; optional S3-compatible offsite copies are now implemented (ADR-008). Users are still advised to download regularly.
