# Changelog

All notable changes to this project are documented here. This project adheres to [Semantic Versioning](https://semver.org/).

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
