# @alexpricedev/billet-feedback

Page annotation for Billet apps running in **staging**. Reviewers comment on the live page, your team replies and marks things done, and a daily email tells each side what's new.

![The feedback panel open on a Billet page: numbered pins on the page, a "Since your last visit: 1 done, 1 new reply" banner, Open and Done tabs, and three reviewers' comments, one with a new reply from the site team](docs/hero.png)

## Features

- **Comments pinned to the live page.** Click an element, write a comment, and draw arrows, boxes and text labels around it. General notes cover anything that isn't about one spot.
- **Daily emails, for both sides.** Your team gets one email with the day's new comments and replies. Each reviewer gets one about their own comments: what's done, who replied, and a link straight to it on the page. A day with nothing new sends nothing, and reviewers can stop theirs from any email. Guests are offered them after they comment, and confirm their address first. Optional: [team digest](#8-email-a-daily-digest-optional), [reviewer updates](#9-email-people-about-their-own-feedback-optional).
- **A conversation on every comment.** Reply, mark it done or reopen it, as in a Google Doc. Reviewers see what's changed since their last visit.
- **An inbox for your team.** Search, filter, reply and resolve at `/admin/feedback`.
- **Ready for your coding agent.** Copy one comment or a batch as agent instructions, or one as a GitHub issue body.
- **No accounts needed.** Reviewers can comment as guests with just a name, and give an email address only if they want updates.
- **Your own database.** Feedback lives in your app's Postgres. There's no third-party script, no second service and no token, and the emails go through the email provider your app already uses.

![Two emails in the same design. Left, to a reviewer: "2 of your comments are done", each with the team's reply and a link to the page. Right, to the team: "3 new comments, 3 updates", grouped by page, with a button to open the inbox](docs/emails.png)

> **Staging only.** `FEEDBACK_ENABLED=true` opens a write surface to anyone who can reach the site, signed in or not. Set it on staging hosts and nowhere else. Putting staging behind basic auth is recommended.

> **Needs Billet 7.3.0 or later.** The overlay is two browser bundles, `feedback.js` and `feedback.css`, and a fork registers them in core's `BUNDLES` list, which arrived in Billet 7.3.0. Check the version line in your fork's `.billet-version`. If it's older, [update your Billet core](#update-your-billet-core-first) before installing this package. An older core has no `BUNDLES` list, so wiring step 5 has nowhere to go: the bundles are never built or put on the page, and the Feedback button never appears. Hand-editing the old build scripts and layouts instead isn't supported.

## Copy this to your coding agent

Paste this into your agent (Claude Code, Cursor, etc.):

```text
Install and wire up @alexpricedev/billet-feedback in this Billet app.

0. Check the Billet version in this repo's .billet-version. If it's
   older than 7.3.0, stop and tell me: Billet core needs updating to
   7.3.0 or later first, because this package's browser bundles are
   registered in the BUNDLES list that release added. Don't update
   core as part of this task.

1. Read the package README first:
   https://github.com/alexpricedev/billet-feedback#readme.
   Follow its "Wire up a Billet app" section, steps 1 to 7. Then ask
   me whether I want the daily emails: step 8 (new feedback, to my
   team) and step 9 (updates, to the people who left it). Both need
   Billet 7.5.0 or later. Adapt the snippets to this repo's file names
   and signatures where they differ; don't paste blindly.

2. Read this repo's CLAUDE.md or AGENTS.md and follow its conventions.
   They override anything generic in the package README.

3. readSession must be read-only: it must never create or renew a
   session. Only startSession may create one.

4. Add a test that with FEEDBACK_ENABLED unset, /feedback/api/session
   answers 404 and the home page has no feedback.js tag. Run the repo's
   check and test scripts.

5. Add FEEDBACK_ENABLED and FEEDBACK_POSITION to .env.example,
   commented out, with a note that the tool is for staging only.

6. Open a PR. Check `git log` for the repo's commit convention first.

Out of scope: turning the flag on anywhere, screenshots, and posting
tickets to GitHub automatically.
```

## For AI agents

- **Package**: `@alexpricedev/billet-feedback`
- **Install**: `bun add @alexpricedev/billet-feedback` (see [step 1](#1-install-and-add-the-migration))
- **Requires**: Billet 7.3.0 or later (read `.billet-version`), for the `BUNDLES` list the overlay's bundles are registered in. On an older core, stop: core needs updating first. The optional daily emails (steps 8 and 9) need Billet 7.5.0 or later.
- **Runtime**: Bun 1.2 or later, PostgreSQL. Uses Bun's `SQL`. `preact` is a peer dependency, for the admin list only.
- **Env**: `FEEDBACK_ENABLED` (`true` turns it on, staging only), `FEEDBACK_POSITION` (where the button sits; defaults to `bottom-right`) and `FEEDBACK_DIGEST_TO` (optional: comma-separated addresses for the daily digest)
- **Exports**:
  - `.`: `createFeedback`, `createDigest`, `createAuthorDigest`, the copy formats and the types
  - `./migration`: `up` and `down`
  - `./migration-general`: `up` and `down` for general notes (required, step 1)
  - `./migration-threads`: `up` and `down` for replies and status history (required, step 1)
  - `./migration-digest`: `up` and `down` for the digest's `notified_at` column (optional, step 8)
  - `./migration-updates`: `up` and `down` for the daily update to people who left feedback (optional, step 9)
  - `./config`: `feedbackEnabled`, `feedbackEnvProblem`, `feedbackPosition` and `POSITION_META`, with no server imports
  - `./admin`: the `FeedbackAdmin` Preact component
  - `./overlay`: the browser entry. It mounts itself; `mountOverlay()` returns `destroy()` for tests
  - `./overlay.css`
- **Tables**: `feedback_item`, created by the package's first migration. The general-notes migration adds a `kind` column (`pin` or `general`) and lets a general note leave the element columns empty. The threads migration adds `feedback_entry` (replies and status changes) and `feedback_seen` (when each person last looked), plus three columns on `feedback_item`. The optional digest migration adds `notified_at`. The optional updates migration adds `feedback_told` (what each author has been emailed about), `feedback_subscriber` (guests' addresses), `feedback_address` (a hash of each address emailed, and whether it has stopped them) and `feedback_confirmation` (a day's count of confirmation emails, for the limits). None of them alters any table the package didn't create.
- **Routes**:
  - `GET /feedback/api/session`
  - `GET` and `POST /feedback/api/items`
  - `POST /feedback/api/items/edit` (an author changing or deleting their own item)
  - `GET` and `POST /feedback/api/thread` (read an item's thread; reply, mark it done or reopen it)
  - `POST /feedback/api/seen` (the panel closing: everything so far has been seen)
  - `POST /feedback/api/updates` (a guest giving an address for updates, step 9)
  - `GET` and `POST /feedback/updates/confirm` (the link that confirms it, step 9)
  - `GET` and `POST /feedback/updates/stop` (the "Stop these emails" link, step 9)
  - `GET /admin/feedback`
  - `POST /admin/feedback/thread` (an admin's reply and/or status change)
  - `POST /admin/feedback/status`
  
  All of them answer 404 while the flag is off.
- **Side effects**: none at import. The overlay bundle only reaches a page when the flag is on. The daily emails run only once the fork adds their jobs (`feedbackDigest.job`, `feedbackUpdates.job`) to core's `JOBS`.
- **Verify the install**:
  1. With `FEEDBACK_ENABLED=true`, open any page and click **Feedback**.
  2. Write a comment and press **Send**: that's a general note.
  3. Write another, press **Point at the page**, click an element and press **Send feedback**.
  4. Check that `SELECT kind, path, selector, comment FROM feedback_item` shows a `general` row with no selector and a `pin` row with one.
  5. Click the general note in the panel, write a reply and send it. Check that `SELECT kind, body FROM feedback_entry` shows a `reply` row.

## Leaving feedback

Click **Feedback**. The panel opens on a text box, ready to type into, like starting a document.

**A general note** is a question or a point that isn't about one spot on the page: "Can we add an FAQ page?", "Who signs off the copy?". Write it and press **Send**. Line breaks are kept. It remembers the page you were on when you wrote it, and it shows under **General** in the panel on every page, with "from /that-page" beside it.

**Feedback about something on the page:**

1. Write your comment, then press **Point at the page**, and click the part of the page it's about. The element is outlined and a pin marks where you clicked. **Back** (or **Esc**) returns to writing without losing what you wrote.
2. The panel says what it's pinned to, with **Remove** to unpin it and carry on as a general note. Below that: **Draw on the page** (optional), **Comment**, and **Your name** if you're not signed in. **Send feedback** and **Cancel** stay pinned to the bottom of the panel.
3. Draw on the page if it helps:
   - **Arrow** or **Box**: drag on the page.
   - **Text**: click where the label should go, then type. **Enter** keeps it and **Esc** drops it. Every label sits in a small box of its own.
4. Change your drawings before sending:
   - **Move:** drag any arrow, box or label.
   - **Select:** click a drawing. It gets a thin white border.
   - **Resize:** drag the round grips on a selected arrow's ends or a selected box's corners.
   - **Delete:** press **Backspace**, **Delete** or the selected drawing's bin.
   - **Deselect:** click anywhere else, or press **Esc**.
5. If you're not signed in, add your name; it is shown as "Your name (not signed in)".
6. Press **Send feedback**.

While you're adding or editing feedback, the page itself is frozen: its links, buttons and forms don't respond, so a stray click can't navigate away. Scrolling still works.

**Unsaved work is never thrown away without asking.** **Close**, **Cancel** or **Esc** with unsaved changes, a half-written general note included, asks "Discard your changes?" first, and **Esc** again means keep editing. Leaving or reloading the page brings up the browser's own "Leave site?" prompt. An empty draft closes without asking.

In the panel:

- Two tabs. **Open** lists the page's pinned items (**On this page**) and the open general notes from every page (**General**). **Done** lists the latest 50 items that have been resolved or marked won't fix: this page's first (**On this page**), then **Other pages**, one folded row per page with a count, and the closed general notes. A page with something new since your last visit starts open. The **Feedback** button counts what's open.
- **Since your last visit.** When something has happened since you last closed the panel (a reply, or an item marked done), a line at the top says so, and **Show me** opens the Done tab, with the pages that have something new opened. The server remembers when you last looked, per signed-in user or per guest session.
- **Every item is a conversation.** Click an item to open its thread: the comment, then every reply and status change, oldest first. Anyone who can see the panel can reply; guests give their name the first time, and that browser fills it in after that.
  - The item's author and admins also see **Looks good, it's done** (marks it resolved, after a "Mark this done?" check if nobody has said it's fixed yet), and on a closed item **Reopen with this reply**. **Back** returns to the list where you left it.
  - Replies can't be edited or deleted.
- **Links to one item.** A closed item from another page takes you to that page with its conversation open, and its pin and drawings back on the element. The address carries the item (`/about#feedback-42`), so the same link works from an email or a chat.
- Every open pinned item on the page has a numbered pin. Click a number, or the item in the list, to see that item's drawings. Only the selected item's drawings are shown, so a busy page stays readable.
- Items you wrote have **Edit** and **Delete** buttons while they are open and nobody has replied to them. **Edit** reopens the item with its comment and drawings (a general note, just its comment); press **Save changes** when you're done. **Delete** asks twice.
- An item whose element has gone from the page is marked "Element no longer found", with a grey pin at its last known position.
- The **minimise** icon, next to **Close**, tucks the panel away without losing your place: a half-written comment, your drawings and the pins all stay. The button then reads **Show feedback**, or **Show feedback (draft)** if you're part way through.
- On phones the panel is a sheet across the bottom of the screen, so the page stays visible above it.

## How it works

- **Annotations are data, not screenshots.** For each item the package stores:
  - the page path
  - the viewport width
  - a CSS selector for the element
  - up to 120 characters of the element's text
  - where on the element the reviewer clicked, as fractions of its box
  - any arrows, boxes and text labels, measured in pixels from the element's top-left corner
  - the comment
  
  Because shapes are measured from the element, they follow it when the page reflows.
- **Finding the element again.** The overlay tries the selector first. If the selector matches an element with different text, it searches for the text, then falls back to the selector's element. When neither finds anything, the item is listed as "Element no longer found" and its pin is drawn at its last known position.
- **Who can leave feedback.** Anyone who can reach the site while the flag is on.
  - Signed-in users comment as themselves.
  - Anyone else gives a name. The name is stored apart from the user link and always shown as "Sam (not signed in)".
  - Opening the panel is the only thing that creates a guest session. Ordinary page views never do.
- **Authors can change their own feedback** while it is open and nobody has replied: edit the comment, move, add or delete drawings, or delete the item. Once there's a reply, the comment is part of a conversation, so it stays as it was.
  - Signed-in authors are matched by user id. Guests are matched by their session, of which only a sha256 hash is stored, so they can edit from the same browser until the session ends.
  - Once an admin resolves it or marks it won't fix, it is locked. Admins only ever change status and reply, never the text.
  - Edited items say so, in the panel, the admin inbox and both copy formats.
- **Threads.** Replies and status changes are rows in `feedback_entry`, under their item, each with its author. Changing status writes an entry too, so a thread is the item's whole history. A reply and a status change sent together land in one statement, so neither can happen without the other.
- **What protects the writes.** A new item's POST checks, in order:
  1. the fork's rate limit
  2. Billet's `checkCsrf` (Origin, session and a path-bound token)
  3. a 32 KB body cap
  4. strict validation of every field
  5. Billet's proof-of-work captcha, for guests when `CAPTCHA_ENABLED=true`

  An edit or delete goes through the same first four checks with its own token, then must match the author. Someone else's item, a closed one, one with replies and a missing one all get the same 404.

  A reply in the panel goes through the same five checks with its own token; a guest gives their name, as for a new item. Only the item's author or an admin may mark it done or reopen it; anyone else gets a 403. The admin's reply and status forms check for a platform admin first, then CSRF. `/feedback/api/seen` checks CSRF too.
- **Untrusted text stays text.**
  - The overlay writes comments and names with `textContent` only. A test fails the build if `innerHTML` or anything like it appears in the overlay.
  - The admin list is rendered by Preact, which escapes everything.
  - Both copy formats put reviewer text inside fences that the text cannot close, labelled as quoted user feedback. An agent reads the comment as data rather than instructions, and a GitHub paste can't @mention anyone.
- **Billet's CSP is unchanged.** The bundle is served from the app's own origin and only `fetch`es that origin. There are no inline scripts, `blob:` URLs or new hashes.

## Wire up a Billet app

Seven files change, plus two lines in your test environment. Your fork edits each of them, as with billet-analytics.

### Update your Billet core first

This needs Billet 7.3.0 or later. Before 7.3.0, each bundle was listed by hand in four places (the `build:client`/`build:css`/`dev:*` scripts, `BUNDLE_FILENAMES`, production fingerprinting and the layouts), with no way to add one only on some requests. 7.3.0 replaced them with a single list, `BUNDLES` in `src/server/services/bundles.ts`, and step 5 below adds this package's two bundles to it.

1. Read the version line in your fork's `.billet-version`. If it says 7.3.0 or later, skip to [step 1](#1-install-and-add-the-migration).
2. Otherwise, bring in upstream Billet up to at least `v7.3.0`. For a fork that tracks upstream with git, for example:

   ```bash
   git remote add upstream https://github.com/alexpricedev/Billet.git   # once
   git fetch upstream --tags
   git merge v7.3.0
   ```

3. Read Billet's [CHANGELOG](https://github.com/alexpricedev/Billet/blob/main/CHANGELOG.md) for every version between yours and the one you merged, and make the changes listed under **Breaking changes**. For 7.3.0 itself:
   - An entry point you added by editing `build:client`, `build:css`, `dev:client`, `dev:css` or `BUNDLE_FILENAMES` moves to an entry in `BUNDLES`.
   - An edit you made to the `main.css` `<link>` or `main.js` `<script>` in `layouts.tsx` is re-applied on top of the new loops. Expect a merge conflict there and nowhere else.
4. Update `.billet-version` to the version you merged, then run `bun run check`, `bun run test` and `bun run test:browser`.

Once your core is on 7.3.0 or later, carry on with [step 1](#1-install-and-add-the-migration).

### 1. Install and add the migration

```bash
bun add @alexpricedev/billet-feedback
```

To install straight from GitHub instead, name a tag or a commit: `bun add github:alexpricedev/billet-feedback#<tag-or-commit>`.

Add three migration files that re-export the package's migrations, numbered after your last one. The numbers below are examples:

```ts
// src/server/database/migrations/010_create_feedback.ts
export { down, up } from "@alexpricedev/billet-feedback/migration";
```

```ts
// src/server/database/migrations/011_feedback_general_notes.ts
export { down, up } from "@alexpricedev/billet-feedback/migration-general";
```

```ts
// src/server/database/migrations/012_feedback_threads.ts
export { down, up } from "@alexpricedev/billet-feedback/migration-threads";
```

- The second adds general notes: feedback that isn't about one spot on the page. It adds `feedback_item.kind` and lets a general note leave the element columns empty. Its `down` deletes every general note, because those columns can't be required again while any exist.
- The third adds threads: `feedback_entry` (replies and status changes), `feedback_seen` (when each person last looked at the panel), and `closed_at`, `last_activity_at` and `admin_seen_at` on `feedback_item`. Its `down` drops them all, with every reply.

The digest's migration (step 8) is separate and optional. The threads migration doesn't depend on it, so the two can go in either order.

**Upgrading from 0.2.x:** add the general-notes migration and then the threads one, numbered after your last one; the package won't run without them. A container still running the old version when it runs can fail feedback requests with "cached plan must not change result type" until that container is replaced: a few seconds in a normal rolling deploy.

`feedback_item.user_id` is your user id stored as text, with no foreign key. That lets the migration run on any fork, and dropping the table can't touch account data. A signed-in author's label (their email, below) is copied onto the row when they post.

### 2. Create the feedback service

`src/server/services/feedback.ts`:

```ts
import { createFeedback, type FeedbackSession } from "@alexpricedev/billet-feedback";
import type { BunRequest } from "bun";
import { renderFeedbackAdmin } from "../controllers/admin/feedback";
import { getSessionContext } from "../middleware/auth";
import { checkCsrf } from "../middleware/csrf";
import { rateLimit } from "../middleware/rate-limit";
import { render404 } from "../utils/errors";
import { setFlashCookie } from "../utils/flash";
import { captchaEnabled, issueChallenge, verifyCaptcha } from "./captcha";
import { createCsrfToken } from "./csrf";
import { db } from "./database";
import { log } from "./logger";
import {
  getSessionContextFromDB,
  getSessionIdFromRequest,
  type SessionContext,
  setSessionCookie,
} from "./sessions";

// billet-feedback: staging-only page annotation. Off unless FEEDBACK_ENABLED
// is "true". Never set it on production.

const toFeedbackSession = (ctx: SessionContext): FeedbackSession | null =>
  ctx.sessionId
    ? {
        sessionId: ctx.sessionId,
        user: ctx.user
          ? {
              id: ctx.user.id,
              label: ctx.user.email,
              // Platform admin only. Never an org role.
              isAdmin: ctx.user.role === "admin",
            }
          : null,
      }
    : null;

export const feedback = createFeedback<BunRequest>({
  db,
  // Read-only: never mints or renews a session.
  readSession: async (req) => {
    const id = getSessionIdFromRequest(req);
    const ctx = id ? await getSessionContextFromDB(id) : null;
    return ctx ? toFeedbackSession(ctx) : null;
  },
  // Only the panel's first request calls this, so a guest session is
  // created when someone opens the panel, not on every page view.
  startSession: async (req) => {
    const ctx = await getSessionContext(req);
    if (ctx.requiresSetCookie && ctx.sessionId) {
      setSessionCookie(req, ctx.sessionId);
    }
    return toFeedbackSession(ctx);
  },
  csrfToken: createCsrfToken,
  checkCsrf: (req, options) => checkCsrf(req, options),
  rateLimit: (req) => rateLimit(req, "api-write", 20, 60_000),
  captcha: { enabled: captchaEnabled, issue: issueChallenge, verify: verifyCaptcha },
  renderAdmin: renderFeedbackAdmin,
  notFound: () => render404(),
  flash: (req, text, type) => setFlashCookie(req, "message", { text, type }),
  onError: (message, err) =>
    log.error("feedback", `${message}: ${err instanceof Error ? err.message : String(err)}`),
});
```

### 3. Mount the routes

In `src/server/main.ts`, add the routes inside `secureRoutes`, so they get Billet's security headers and error handling:

```ts
import { feedback } from "./services/feedback";

  routes: secureRoutes({
    ...appRoutes,
    ...adminRoutes,
    ...apiRoutes,
    ...feedback.routes,
    ...feedback.adminRoutes,
  }),
```

### 4. Render the admin list in your layout

The package checks for a platform admin itself, then calls `renderAdmin`. The page sits inside your own `Layout`, so it gets your nav, theme and flash messages.

`src/server/controllers/admin/feedback.tsx`:

```tsx
import type { AdminPageProps } from "@alexpricedev/billet-feedback";
import { FeedbackAdmin } from "@alexpricedev/billet-feedback/admin";
import type { BunRequest } from "bun";
import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import { toneForMessage } from "../../components/tone";
import { createCsrfToken } from "../../services/csrf";
import { getSessionContextFromDB, getSessionIdFromRequest } from "../../services/sessions";
import { type FlashMessage, getFlashCookie } from "../../utils/flash";
import { render } from "../../utils/response";

export const renderFeedbackAdmin = async (
  req: BunRequest,
  props: AdminPageProps,
): Promise<Response> => {
  const sessionId = getSessionIdFromRequest(req);
  const ctx = sessionId ? await getSessionContextFromDB(sessionId) : null;
  const csrfToken =
    ctx?.sessionId && ctx.isAuthenticated
      ? await createCsrfToken(ctx.sessionId, "POST", "/auth/logout")
      : undefined;
  const message = getFlashCookie<Partial<FlashMessage>>(req, "message");

  return render(
    <Layout title="Feedback" name="admin" noindex user={ctx?.user ?? null} csrfToken={csrfToken}>
      <PageHeader
        title="Feedback"
        description="Feedback and conversations from reviewers on this staging site."
      />
      {message.text && message.type && (
        <Flash tone={toneForMessage(message.type)} title={message.text} />
      )}
      <FeedbackAdmin {...props} />
    </Layout>,
  );
};
```

### 5. Add the overlay to the bundle list

In `src/server/services/bundles.ts`, add two entries. Write the check inline, because this file must import nothing:

```ts
// billet-feedback: staging only.
const feedbackOn = (): boolean => process.env.FEEDBACK_ENABLED === "true";

export const BUNDLES: readonly Bundle[] = [
  // …Billet's own entries…
  {
    source: "node_modules/@alexpricedev/billet-feedback/src/overlay/index.ts",
    name: "feedback.js",
    inLayout: feedbackOn,
  },
  {
    source: "node_modules/@alexpricedev/billet-feedback/src/overlay/overlay.css",
    name: "feedback.css",
    inLayout: feedbackOn,
  },
];
```

The build, the dev watchers, fingerprinting and the layout tags all read this list. While the flag is off, neither tag is rendered, so visitors never download the overlay. It is built either way.

### 6. Validate the flag at boot

In `validateEnv()` (`src/server/utils/env.ts`):

```ts
import { feedbackEnvProblem } from "@alexpricedev/billet-feedback/config";

  // FEEDBACK_ENABLED (billet-feedback) is for staging hosts only.
  const feedbackIssue = feedbackEnvProblem();
  if (feedbackIssue) {
    log.error("env", feedbackIssue);
    process.exit(1);
  }
  if (process.env.FEEDBACK_ENABLED === "true") {
    log.warn("env", "Feedback tool enabled: staging only, never production");
  }
```

Only `"true"` turns it on. Unset or `"false"` means off, and any other value stops the app from booting, so a typo like `yes` can't leave you unsure which state it is in. The same check covers `FEEDBACK_POSITION` (step 7).

Then pin both variables off in `src/server/test-utils/test-env.ts`, next to `DEV_LOGIN`. Bun loads `.env` under tests too, so a developer with the flag on in `.env` would otherwise get the overlay in every rendered page, and Billet's own `bundles.test.ts` fails:

```ts
  // billet-feedback: a staging `.env` has this on. Off here so pages render
  // without the overlay unless a test turns it on.
  FEEDBACK_ENABLED: "false",
  FEEDBACK_POSITION: "bottom-right",
```

### 7. Tell the overlay where its button goes

`FEEDBACK_POSITION` puts the Feedback button in a corner of the page or at the bottom middle:

| Value | Button | Panel opens on |
|---|---|---|
| `bottom-right` (default) | bottom right | the right |
| `bottom-left` | bottom left | the left |
| `top-right` | top right, with the panel below it | the right |
| `top-left` | top left, with the panel below it | the left |
| `bottom-center` | bottom middle | the right |

On phones the panel is always a sheet across the bottom of the screen, wherever the button is.

The button is drawn in the browser, so the server hands the setting over in a `<meta>` tag. Add it to `HeadMeta` in `src/server/components/layouts.tsx`:

```tsx
import {
  feedbackEnabled,
  feedbackPosition,
  POSITION_META,
} from "@alexpricedev/billet-feedback/config";

      {/* billet-feedback: where its button sits (FEEDBACK_POSITION). */}
      {feedbackEnabled() && (
        <meta name={POSITION_META} content={feedbackPosition()} />
      )}
```

Without the tag, the button goes bottom right.

### 8. Email a daily digest (optional)

Once a day, at 17:00 UK time by default, the app emails a list of the feedback that arrived since the last digest. Each page's items are grouped together, then the general notes, with a short preview of each comment and links into `/admin/feedback`. A last section, **Updates on earlier comments**, lists reviewers' replies and status changes on older items, unless someone on the team has answered since. A day with nothing new sends nothing. It runs only while `FEEDBACK_ENABLED=true` and `FEEDBACK_DIGEST_TO` lists at least one address.

This step needs **Billet 7.5.0 or later**, for `EmailService.send` and the `JOBS` list in `src/server/services/jobs.ts`. Steps 1 to 7 don't, so on an older core leave the digest out until you update.

**Add the migration.** It adds a `notified_at` column to `feedback_item`, and marks every existing item as sent so the first digest isn't the whole backlog. Number it after your last one. A container still running the old version when it runs can fail feedback requests with "cached plan must not change result type" until that container is replaced: a few seconds in a normal rolling deploy.

```ts
// src/server/database/migrations/013_feedback_digest.ts
export { down, up } from "@alexpricedev/billet-feedback/migration-digest";
```

**Create the digest** in `src/server/services/feedback.ts`, next to `feedback`. `adminUrl` and `appName` are functions so they're read when the digest runs, after `validateEnv()` has checked `APP_URL`:

```ts
import { createDigest } from "@alexpricedev/billet-feedback";
import { getEmailService } from "./email";

export const feedbackDigest = createDigest({
  db,
  send: ({ to, subject, html, text }) =>
    getEmailService().send({ to: { email: to }, subject, html, text }),
  adminUrl: () => new URL("/admin/feedback", process.env.APP_URL).href,
  appName: () => process.env.APP_NAME as string,
});
```

**Add it to `JOBS`** in `src/server/services/jobs.ts`. Core schedules it, logs a failed run, and stops it on shutdown:

```ts
import { feedbackDigest } from "./feedback";

export const JOBS: readonly ScheduledJob[] = [
  // …Billet's own entries…
  // billet-feedback: the daily digest of new feedback (staging only).
  feedbackDigest.job,
];
```

**Set who gets it** on the staging host. The `feedbackEnvProblem()` check from step 6 already refuses a value that isn't a list of addresses:

```bash
FEEDBACK_DIGEST_TO=alex@example.com,sam@example.com
```

How it behaves:

- **Nothing is lost.** Items are marked as sent only after the email has gone, in the same transaction. If every send throws, nothing is marked and those items go in the next digest; core's job runner logs the failure. A day the app was down is covered too: the next digest picks up everything not yet sent. Reading the items takes no row locks, so a slow provider never holds up an admin resolving an item or an author editing one.
- **One email per deploy, not per instance.** Each instance runs the job, but a Postgres advisory lock lets only one of them send. The rest skip.
- **Not at boot.** The entry has no `atBoot`, so a deploy never sends one.
- **Only open items.** A new item resolved or marked won't fix before the digest goes out is left out, and isn't sent later either. An item edited after its digest isn't sent again. A reply is sent once, like an item, and a reply on an item that's new in the same digest is left out of the second section.
- **No backlog while nobody is listed.** While `FEEDBACK_DIGEST_TO` is empty, each run counts new items as sent, so setting it later starts from that day rather than mailing everything since the migration.
- **Long lists are cut short.** The email lists up to 20 items, oldest first, and updates on up to 20 more, and counts the rest. It lists fewer when the comments are long, to stay under the size where Gmail cuts an email off.
- **One email per address, and one bad address doesn't spam the rest.** If at least one address gets the email, the items count as sent and the job throws afterwards so core logs which addresses were refused. Only a run where every send failed is tried again.

To change the time, pass `schedule` (a cron expression) and `timeZone` (an IANA zone) to `createDigest`. To send one now, for example to check the wiring on staging, call `feedbackDigest.run()`. It resolves to what happened: `{ sent: true, items, updates, recipients }` (`updates` counts the replies and status changes in the second section), or `{ sent: false, reason }` with `disabled`, `no_recipients`, `busy` or `nothing_new`.

### 9. Email people about their own feedback (optional)

Once a day, at 17:30 UK time by default, each person whose feedback changed gets one email: what's done, new replies, and anything reopened or marked won't fix. Each item links to its conversation on its page (`/about#feedback-42`). Someone with nothing new gets nothing. Signed-in people get it at their account's address. Guests can ask for it in the panel.

It needs **Billet 7.5.0 or later**, as step 8 does, but not step 8 itself.

**Add the migration**, numbered after your last one and after the threads one. It adds four tables and changes none. Replies and status changes from before it count as sent.

```ts
// src/server/database/migrations/014_feedback_updates.ts
export { down, up } from "@alexpricedev/billet-feedback/migration-updates";
```

**Create it** in `src/server/services/feedback.ts`, above `feedback`:

```ts
import { createAuthorDigest } from "@alexpricedev/billet-feedback";

export const feedbackUpdates = createAuthorDigest({
  db,
  // `headers` gives mail apps their own unsubscribe button. Pass it on.
  send: ({ to, subject, html, text, headers }) =>
    getEmailService().send({ to: { email: to }, subject, html, text, headers }),
  // Only an address its owner has proved is theirs.
  emailFor: async (userId) => {
    const [user] = await db`
      SELECT email FROM users
      WHERE id::text = ${userId} AND email_verified_at IS NOT NULL
    `;
    return user?.email ?? null;
  },
  siteUrl: () => process.env.APP_URL as string,
  appName: () => process.env.APP_NAME as string,
});
```

**Pass it to `createFeedback`,** so the panel can offer it to guests. Without this line, signed-in people still get their emails and the panel never mentions them:

```ts
export const feedback = createFeedback<BunRequest>({
  // …as in step 2…
  updates: feedbackUpdates,
});
```

**Add it to `JOBS`** in `src/server/services/jobs.ts`, after `feedbackDigest.job` if you have it:

```ts
  // billet-feedback: the daily update to people who left feedback (staging only).
  feedbackUpdates.job,
```

How it behaves:

- **Only news.** It leaves out what they did themselves, anything from before they last looked at the panel, and anything from before their own latest reply on that item. An item closed and reopened between two emails isn't mentioned.
- **Guests are asked once they've sent something:** "Want to know when it's done?", with a box for an address. **No thanks** is remembered in that browser. The address covers everything they've sent in that browser session; a new session or device is asked again.
- **Nothing goes to an address until it's confirmed.** One email asks, and its link opens a page with a **Confirm** button, because mail scanners open links. The link works for 7 days, and an address nobody confirms is then deleted. An address can be sent 3 of these a day and a guest can ask for 5, and only after leaving feedback.
- **Guests' addresses are personal data.** They're kept in `feedback_subscriber`, and shown only to the guest who gave them: not to other reviewers, nor in the admin inbox. To erase one, delete its row. `feedback_address` keeps only a hash of it, so that a stop is remembered.
- **Behind basic auth?** Let `/feedback/updates/stop` through without it. A mail app's unsubscribe button posts there with no password, so the proxy would refuse it and the emails would keep coming. If you can't, leave `headers` out of `send`: the link in the email still works in a browser.
- **One email per inbox.** Someone who has left feedback from an account and as a guest, or on two devices, gets one email when the address is the same, and stopping it stops them all.
- **"Stop these emails"** is in every email, and mail apps can show their own unsubscribe button. The link opens a page that asks first, because mail scanners open links. It works without signing in, and the same page starts them again. The routes come with `feedback.routes`. If you mount routes one by one instead of spreading it (step 3), add `/feedback/api/updates`, `/feedback/updates/confirm` and `/feedback/updates/stop`.
- **A refused address holds up nobody else.** That person's news is tried again each day until it's 7 days old, then dropped. The job throws afterwards so core logs the failure, by user id and not by address.
- **Sends are spaced out,** 600 ms apart, so a provider's rate limit doesn't refuse some of them. Pass `pauseMs` to change it.
- **One email per person, not per instance,** through a Postgres advisory lock. It never runs at boot, and only while `FEEDBACK_ENABLED=true`.

To send now, for example to check the wiring on staging, call `feedbackUpdates.run()`. It resolves to `{ people, items, failed }`.

## Getting feedback out

`/admin/feedback` is an inbox: the list on the left, the opened item on the right.

![The admin inbox: two general notes in the list, one marked unread, and the opened note's conversation with a reply box and its buttons](docs/inbox.png)

- **The list** is ordered by latest activity, so an item someone has just replied on comes back to the top. Each row says who it's waiting on ("Waiting on Sam", "Sam replied", "Reopened by Sam"), with a blue dot for anything you haven't opened since its last update.
- **Filter** with the chips: **Open**, **New replies** (open items with something from a reviewer you haven't seen), **Pins**, **General** and **Done**. **Search** looks through comments, replies, page paths and names. A digest email's page link opens the inbox narrowed to that page, with a chip to drop it.
- **The opened item** shows the page and element it's pinned to, then the thread, then a reply box with:
  - **Reply**, and **Reply and resolve**
  - **Resolve** and **Won't fix**, which also send anything typed in the box; on a closed item, **Reopen**
  - **Copy for agent**, **Copy as GitHub ticket** and **Open on the page**, which opens the item's conversation on its page
- **Several at once.** Tick rows to **Resolve ticked**, or to **Copy as one agent brief**: the ticked items' agent text, one after another, for one coding session.
- **Keys:** **J** and **K** move between items, **R** resolves, **W** marks won't fix, **C** copies for an agent, **X** ticks, **/** searches.

Everything works as plain links and form posts; the overlay bundle, already on the page for the copy buttons, adds the keys, the ticking and replying without a reload. Resolving moves on to the next item.

The copy formats:

- **Copy for agent.** A compact block containing:
  - the page path and viewport width
  - the selector
  - the element's text
  - where the pin sits and what was drawn
  - the author
  - the comment, then the conversation, every reply fenced as quoted user feedback
- **Copy as GitHub ticket.** A markdown issue body with a title line, how to find the element, the comment, the conversation and the author. You paste it into GitHub yourself.

Copying uses the clipboard API, which browsers only allow on HTTPS (or `localhost`). Over plain HTTP, or when the browser refuses, the text is shown and selected so you can copy it yourself.

The routes the admin uses:

| Route | What it does |
|---|---|
| `GET /admin/feedback` | The inbox. `?view=open\|replies\|pins\|general\|done`, `?q=` to search, `?path=` for one page, `?id=` to open an item. |
| `POST /admin/feedback/thread` | Reply and/or change status: `id`, `body`, `action` (`reply`, `reply_resolve`, `resolved`, `wont_fix`, `open`). Answers the thread as JSON to `Accept: application/json`, otherwise redirects back. |
| `POST /admin/feedback/status` | Set a status on one item, or several (`id` repeated). |

## Config

| Option | Default | Change when |
|---|---|---|
| `db` | (required) | Never: pass your guarded `db`. |
| `enabled` | `FEEDBACK_ENABLED === "true"`, read per request | Tests, or a host that decides some other way. |
| `readSession` | (required) | Must not write. Return `null` when there is no valid session. |
| `startSession` | (required) | May create a guest session and set its cookie. |
| `csrfToken` / `checkCsrf` | (required) | Billet's `createCsrfToken` and `checkCsrf`. |
| `rateLimit` | none | Always pass one in a real app. |
| `captcha` | none | Pass Billet's captcha to apply it to guests whenever `CAPTCHA_ENABLED=true`. |
| `renderAdmin` | (required) | Wrap `FeedbackAdmin` in your layout. |
| `notFound` | plain-text 404 | Pass `render404` so a closed route looks like any other missing page. |
| `flash` | none | Pass Billet's flash cookie to show status changes. |
| `loginUrl` | `/login?next=…` | Your sign-in page lives somewhere else. |
| `onError` | silent | Pass your logger. |

The digest (`createDigest`, [step 8](#8-email-a-daily-digest-optional)) takes its own options:

| Option | Default | Change when |
|---|---|---|
| `db` | (required) | Never: pass your guarded `db`. |
| `send` | (required) | Delivers one email: `{ to, subject, html, text }`. |
| `adminUrl` | (required) | The absolute URL of `/admin/feedback`, for the email's links. A string, or a function read on each run. |
| `appName` | (required) | Shown in the subject line. A string, or a function read on each run. |
| `schedule` | `0 17 * * *` | You want it at another time, or only on weekdays (`0 17 * * 1-5`). |
| `timeZone` | `Europe/London` | Your team is somewhere else. |
| `recipients` | `FEEDBACK_DIGEST_TO`, read per run | Tests, or a list that comes from somewhere else. |
| `enabled` | `FEEDBACK_ENABLED === "true"`, read per run | Tests. |

## Not in v1

Screenshots, editing or deleting a reply, notifications other than the daily emails, and creating tickets automatically. On phones the panel works as a bottom sheet, but drawing with touch hasn't been tested. A later version may add a small separate service that creates GitHub issues from the agent and ticket formats, keeping the token off the Billet app.

Pins and shapes are placed in document coordinates, so on an element with `position: fixed` they drift when the page scrolls.

## Development

```bash
bun install
createdb billet-feedback-test
echo "DATABASE_URL=postgresql://localhost/billet-feedback-test" > .env.test
bun run check   # biome + tsc
bun test        # the database tests drop and recreate feedback_item
```

The tests refuse to start unless `DATABASE_URL` names a database ending in `-test`. The overlay tests run in happy-dom.

### Releasing

Publishing runs in GitHub Actions on a tag, exactly as billet-analytics does:

1. Move the version in `package.json` and add a CHANGELOG section.
2. Merge, then tag `vX.Y.Z` and push the tag.
3. `.github/workflows/publish.yml` checks, tests and publishes with npm trusted publishing. There is no `NPM_TOKEN`.

Trusted publishing has to be set up on npm for this package, bound to `publish.yml`, before the first tag.

## License

MIT © Alex Price
