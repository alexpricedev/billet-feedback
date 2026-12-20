# Changelog

All notable changes to this project are documented here. This project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

Added

- A daily email digest of new feedback, optional (README step 8). Needs Billet 7.5.0 or later for `EmailService.send` and the `JOBS` list; everything else still runs on 7.3.0.
  - `createDigest` builds it, and its `job` is an entry for core's `JOBS`: 17:00 Europe/London by default, never at boot.
  - `FEEDBACK_DIGEST_TO` names who gets it, comma-separated. `feedbackEnvProblem` refuses anything that isn't an address. Unset means no digest.
  - A second migration, `@alexpricedev/billet-feedback/migration-digest`, adds `feedback_item.notified_at` and marks existing items as sent.
  - Items are marked only after the email has gone, so a failed send leaves them for the next digest, and one refused address never makes the others get duplicates. An advisory lock means only one instance of a multi-instance deploy sends. The email lists at most 50 items.

## [0.1.0]

Added

- First release:
  - An annotation overlay for staging pages: pin a comment to an element and draw arrows, boxes and boxed text labels around it. Before sending, drawings can be moved, resized by their grips, and selected and deleted. Only the selected item's drawings are shown.
  - Unsaved work is never lost silently: Close, Cancel and Esc ask "Discard your changes?", leaving the page brings up the browser's prompt, and the page's own links and forms are frozen while a draft is open.
  - Authors can edit or delete their own items while they are open: signed-in authors by user id, guests by a hash of their session. Edited items are marked.
  - A panel laid out as one section per step, that can be minimised without losing a draft, and that becomes a bottom sheet on phones.
  - A `feedback_item` table, with its own migration.
  - An admin list at `/admin/feedback`, with status changes and two copy formats (agent instructions and a GitHub issue body).
  - The `FEEDBACK_ENABLED` switch, off by default, and `FEEDBACK_POSITION` for where the button sits.
