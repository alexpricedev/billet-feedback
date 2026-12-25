# Changelog

All notable changes to this project are documented here. This project adheres to [Semantic Versioning](https://semver.org/).

## [0.4.1]

Fixed

- A guest coming back, for example from the link in an email, no longer has to type their name again. The panel fills it in from the last time they sent something in that browser, and they can change it.

## [0.4.0]

Added

- A daily update for people who left feedback, optional (README step 9): one email to each author whose items were replied to, done, reopened or marked won't fix, with a link to each conversation. `createAuthorDigest` builds it and its `job` goes in core's `JOBS`, at 17:30 Europe/London by default. Needs Billet 7.5.0 or later.
- Guests can have the daily update too. After they send something, the panel offers a box for an address, which has to be confirmed from that inbox. Turn it on by passing `updates: feedbackUpdates` to `createFeedback`.
- A "Stop these emails" link in each update, at `/feedback/updates/stop`, and the headers for a mail app's own unsubscribe button. It and the other two new routes come with `feedback.routes`; an app that mounts routes one by one adds all three (README step 9).
- An optional migration, `@alexpricedev/billet-feedback/migration-updates`, adds `feedback_told`, `feedback_address`, `feedback_subscriber` and `feedback_confirmation`. It changes no existing table.

Changed

- The team digest has a new design, shared with the daily update, with dark mode. General notes are in a group of their own, and the subject says "3 new comments and 2 updates".
- The home page is called "Home page" in the emails, the panel and the inbox, not "/". Text copied for an agent or a GitHub ticket keeps the path.
- The team digest lists up to 20 items and 20 updates, down from 50 (`DIGEST_MAX_LISTED`), and the last 3 replies on each. It lists fewer when they're long: Gmail cuts off a longer email.

Fixed

- A reply that arrived while the panel was open, but wasn't on screen, no longer counts as seen when the panel closes.

## [0.3.1]

Changed

- The panel's Done tab is split by page: this page's closed items first, then one folded row per other page with a count, then the closed general notes. A page with something new since your last visit starts open, and a long group shows two items and a "more" button.
- A closed item from another page takes you to that page, with its conversation open and its pin and drawings on the element. A closed pin on this page shows its drawings while its conversation is open, as open ones do.

Added

- Item links: `/about#feedback-42` opens the panel on that item's conversation. The admin inbox's **Open on the page** uses them. `itemLink` and `itemFromHash` are exported from the package.

## [0.3.0]

Added

- General notes: feedback that isn't about one spot on the page, to replace a shared doc of questions and points.
  - The panel now opens on a text box. **Send** saves a general note; **Point at the page** pins it to an element and opens the drawing tools, as before. Pointing keeps what was written, and **Remove** unpins it again.
  - A general note keeps the page it was written on, and shows under **General** in the panel on every page, with that page beside it. Authors can edit and delete their own, as with pins.
  - The admin list, the copy formats and the daily digest all mark general notes as such.
  - A new migration, `@alexpricedev/billet-feedback/migration-general`, adds `feedback_item.kind` and lets a general note leave the element columns empty. Required: existing installs add it as their next migration.

- Threads: every item is a conversation, like comments in a shared doc.
  - In the panel, click an item to open its thread and reply. The author and admins can mark it done (**Looks good, it's done**, with a check first if nobody has said it's fixed) or reopen it with a reply.
  - The panel has **Open** and **Done** tabs. **Done** shows the latest 50 closed items, and a "Since your last visit" line points at what's been done or answered since you last closed the panel. The server keeps when each person last looked.
  - `GET` and `POST /feedback/api/thread`, and `POST /feedback/api/seen`.
- The admin list becomes an inbox: the list ordered by latest activity on the left, the opened item with its thread and a reply box on the right.
  - Chips for Open, New replies, Pins, General and Done; a search over comments, replies, pages and names; an unread dot per item.
  - Reply, reply and resolve, resolve, won't fix and reopen from one form, at `POST /admin/feedback/thread`. Resolving moves on to the next item.
  - Tick several to resolve them together or to copy them as one agent brief. Keys: J and K to move, R, W, C, X and /.
- The daily digest lists replies, reopened items and items reviewers marked done, under "Replies and reopened", linking to each item. A day with only those still sends.
- The agent and GitHub copy formats include the conversation, every reply fenced as quoted feedback.
- A new migration, `@alexpricedev/billet-feedback/migration-threads`, adds `feedback_entry`, `feedback_seen`, and `closed_at`, `last_activity_at` and `admin_seen_at` on `feedback_item`. Required: existing installs add it as their next migration.

Changed

- `AdminPageProps` is reshaped for the inbox: `rows`, `view`, `q`, `path`, `counts`, `opened` and `tokens`, in place of `items`, `paths`, `filter`, `pageCopy` and `statusCsrfToken`. A fork that only spreads the props into `FeedbackAdmin` needs no change. `AdminItem` gives way to `AdminRow` and `AdminOpened`.
- The admin list's page and status filters, and "Copy all open as agent instructions", give way to the chips, search and ticking. Old `?status=` and `?path=` links still work.
- `POST /admin/feedback/status` takes several `id`s.
- `GET /feedback/api/items` also answers `done` and `seenAt`; items carry `closedAt`, `lastActivityAt` and a `thread` summary.
- A status change by an admin is recorded in the item's thread.
- An author can edit or delete their item only until someone replies to it.
- `DigestResult` gains `updates`.
- `FeedbackItem` is now `PinItem | GeneralItem`, told apart by `kind`; only a pin has `selector`, `anchorX`, `shapes` and the rest. `NewFeedback` is split the same way, and a body with no `kind` is still a pin.
- `GET /feedback/api/items` answers `{ items, notes }`: the page's open pins, and the open general notes from every page.

## [0.2.0]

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
