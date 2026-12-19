# ADR-015: Share snapshots and reversible batch replace

- Status: accepted
- Date: 2026-12-20

## Context

Live share links made every later edit public immediately, which could expose
unreviewed changes. Batch edits and multi-select operations were limited to
single-note actions, and any bulk replace risked editing notes outside the
selection or being impossible to unwind.

## Decision

- New interactive shares default to a pinned snapshot of title/body/version at
  creation time. Snapshot shares may be view/comment only; editable shares must
  be live. Users can explicitly refresh a snapshot to publish the current
  version, or convert live → snapshot. Existing rows with NULL snapshot columns
  keep the historical live behavior and are labelled "live" in management.
- Public SSR, Markdown, JSON and comment/attachment exposure all read the same
  effective snapshot content; a public edit endpoint rejects snapshot shares.
- Batch replace runs only on explicitly selected note IDs, uses optimistic
  `baseVersion` checks, never propagates wiki-link renames to unselected notes,
  requires a preview whose versions must match on apply, and stores previous
  text in `batch_replace_undos` (24h, max 50 notes / 12 MB) for a one-time undo.
- Undo refuses if any affected note changed after the batch (409 with conflict
  list) rather than overwriting newer work.
- Batch move/tag/trash/export report exact affected/failed counts; comments and
  shares have user-level management lists with status filters.

## Consequences

- A published page no longer changes silently; updating it is an explicit act.
- Bulk edits are bounded, previewable and recoverable without storing full
  history outside the database for more than 24 hours.
