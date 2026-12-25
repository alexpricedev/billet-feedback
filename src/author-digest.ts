import type { SQL } from "bun";
import { feedbackEnabled } from "./config";
import {
  DEFAULT_DIGEST_TIME_ZONE,
  DIGEST_MAX_LISTED,
  type DigestEmail,
  readSetting,
} from "./digest";
import {
  button,
  detail,
  emailAuthor,
  emailPage,
  escapeHtml,
  fitEmail,
  HAPPENED,
  type Happened,
  happenedLine,
  heading,
  latestReplies,
  link,
  oneLine,
  preview,
  said,
  section,
} from "./email";
import {
  type FeedbackItem,
  type FeedbackStatus,
  itemLink,
  PATHS,
  pageName,
  type ReplyEntry,
  type ThreadEntry,
} from "./shared";
import {
  CONFIRM_DAYS,
  type EntryRow,
  forgetUnconfirmed,
  hashAddress,
  type Row,
  stopLinkFor,
  subscription,
  toEntry,
  toItem,
} from "./store";

// The daily update: one email to each person whose feedback got a reply or a
// new status since their last one. A signed-in author's address comes from the
// app. A guest's is one they gave in the panel and confirmed from that inbox.
//
// `feedback_told` (migration-updates.ts) has a row for each entry its item's
// author has been emailed about. Each person is a transaction of their own:
// their email goes out, and only then are its entries marked. A refused
// address rolls back that person alone, and is tried again the next day until
// the entries are UPDATE_MAX_AGE_DAYS old. An advisory lock per person means
// that when every instance of a multi-instance deploy fires at once, each
// person still gets one email.

export interface AuthorDigestConfig {
  db: SQL;
  /**
   * Deliver one email. Billet: `getEmailService().send(…)`. Pass `headers`
   * on: they give mail apps an unsubscribe button.
   */
  send: (email: DigestEmail) => Promise<void>;
  /**
   * The address for a user id, or null to send them nothing: a deleted
   * account, or an address nobody has proved is theirs.
   */
  emailFor: (userId: string) => Promise<string | null>;
  /** The site's own URL, e.g. APP_URL. A function is read on every run. */
  siteUrl: string | (() => string);
  /** Shown in the subject and at the top. Billet: `APP_NAME`. */
  appName: string | (() => string);
  /** Cron expression for when it goes out. Defaults to 17:30 every day. */
  schedule?: string;
  /** IANA zone the schedule is read in. Defaults to Europe/London. */
  timeZone?: string;
  /** Defaults to FEEDBACK_ENABLED === "true", read on every run. */
  enabled?: () => boolean;
  /**
   * How long to wait between two people's emails, in milliseconds. Providers
   * refuse sends that come too fast. Defaults to 600: under two a second.
   */
  pauseMs?: number;
}

/** After the team digest at 17:00. */
export const DEFAULT_AUTHOR_DIGEST_SCHEDULE = "30 17 * * *";

/** News older than this is dropped rather than sent late. */
export const UPDATE_MAX_AGE_DAYS = 7;

export interface AuthorDigestResult {
  /** People who were sent an email. */
  people: number;
  /** Items those emails covered. */
  items: number;
  /**
   * People whose email the provider refused, tried again next time. `person`
   * is "user <id>" or "guest <hash>": never an address, so it can be logged.
   */
  failed: { person: string; error: string }[];
}

/** What happened to one item, as its author is told it. */
export interface AuthorUpdate {
  item: FeedbackItem;
  what: Happened;
  replies: ReplyEntry[];
}

const ORDER: Happened[] = ["done", "reply", "reopened", "wont_fix"];

/**
 * Sum up what's new on one item. Its status as it stands now is what counts,
 * not each change on the way: an open item that was closed and reopened
 * between two emails is back where the author last knew it. `before` is its
 * status ahead of these entries, when a status change recorded it. Null when
 * there's nothing to say.
 */
export const authorUpdate = (
  item: FeedbackItem,
  entries: ThreadEntry[],
  before: FeedbackStatus | null = null,
): AuthorUpdate | null => {
  const replies = entries.filter((e): e is ReplyEntry => e.kind === "reply");
  const statuses = entries.filter((e) => e.kind === "status");
  if (statuses.length > 0 && item.status !== "open") {
    const what = item.status === "resolved" ? "done" : "wont_fix";
    return { item, what, replies };
  }
  // With nothing recorded, a first change to open means it was closed.
  const wasClosed = before ? before !== "open" : statuses[0]?.status === "open";
  if (statuses.length > 0 && wasClosed) {
    return { item, what: "reopened", replies };
  }
  return replies.length > 0 ? { item, what: "reply", replies } : null;
};

const where = (item: FeedbackItem): string =>
  item.kind === "general" ? "general note" : `on ${pageName(item.path)}`;

/** The first name, when the label is a name and not an email address. */
const firstName = (name: string): string | null =>
  name.includes("@") ? null : (name.trim().split(/\s+/)[0] ?? null);

const linkLabel = (update: AuthorUpdate): string => {
  if (update.what !== "reply") return "See it on the page";
  const last = update.replies.at(-1);
  const name = last ? firstName(last.author.name) : null;
  return name ? `Reply to ${name}` : "Reply";
};

const earlierLine = (update: AuthorUpdate): string[] =>
  [latestReplies(update.replies).earlier].filter(Boolean);

/** The heading, and a line under it for whatever the heading leaves out. */
const headline = (updates: AuthorUpdate[]): { title: string; sub: string } => {
  const count = (what: Happened) =>
    updates.filter((u) => u.what === what).length;
  const done = count("done");
  const replies = count("reply");
  const rest = updates.length - done - replies;
  if (done > 0) {
    const others = [
      replies === 1 ? "a new reply" : replies ? `${replies} new replies` : "",
      rest === 1 ? "one other update" : rest ? `${rest} other updates` : "",
    ].filter(Boolean);
    return {
      title:
        done === 1
          ? "One of your comments is done"
          : `${done} of your comments are done`,
      sub: others.length
        ? `And there${replies + rest === 1 ? "’s" : " are"} ${others.join(" and ")}.`
        : "Here’s what changed.",
    };
  }
  if (replies === updates.length) {
    return {
      title:
        replies === 1
          ? "You have a new reply"
          : `New replies on ${replies} of your comments`,
      sub: "Here’s what was said.",
    };
  }
  return {
    title:
      updates.length === 1
        ? "An update on your comment"
        : `Updates on ${updates.length} of your comments`,
    sub: "Here’s what changed.",
  };
};

/**
 * One person's email. Pure. Comments, replies, names and paths were typed by
 * other people, so the HTML escapes every one of them.
 */
export const renderAuthorDigest = (
  found: AuthorUpdate[],
  options: { appName: string; siteUrl: string; stopUrl: string },
): Omit<DigestEmail, "to"> =>
  fitEmail(DIGEST_MAX_LISTED, (listed) => renderListed(found, options, listed));

const renderListed = (
  found: AuthorUpdate[],
  options: { appName: string; siteUrl: string; stopUrl: string },
  listed: number,
): Omit<DigestEmail, "to"> => {
  const { appName, stopUrl } = options;
  // Only the origin: an item's path is a whole path already.
  const origin = new URL(options.siteUrl).origin;
  const urlFor = (item: FeedbackItem) =>
    `${origin}${itemLink(item.path, item.id)}`;
  const updates = [...found].sort(
    (a, b) =>
      ORDER.indexOf(a.what) - ORDER.indexOf(b.what) || a.item.id - b.item.id,
  );
  const { title, sub } = headline(updates);
  const subject = oneLine(`${title} on ${appName}`);
  const shown = updates.slice(0, listed);
  const more = updates.length - shown.length;
  const moreLine = more > 0 ? `…and ${more} more in the feedback panel.` : "";
  const why = `You’re getting this because you left feedback on ${appName}. We send one email a day at most, and only when something changes.`;

  const text = [
    title,
    sub,
    "",
    ...shown.flatMap((u) => [
      `${HAPPENED[u.what].label}, ${where(u.item)}`,
      `“${preview(u.item.comment)}”`,
      ...earlierLine(u).map((line) => `  ${line}`),
      ...latestReplies(u.replies).shown.map(
        (r) => `  ${emailAuthor(r.author)}: ${preview(r.body)}`,
      ),
      `${linkLabel(u)}: ${urlFor(u.item)}`,
      "",
    ]),
    ...(moreLine ? [moreLine, ""] : []),
    why,
    `Stop these emails: ${stopUrl}`,
  ].join("\n");

  const [first] = shown;
  const html = emailPage({
    appName,
    subject,
    preheader: first
      ? [first.item.comment, first.replies[0]?.body].filter(Boolean).join(" · ")
      : sub,
    html: `${heading(title, sub)}
${shown
  .map((u) =>
    section(`${happenedLine(u.what, where(u.item))}
<p class="t-ink" style="margin:10px 0 0;font-size:18px;line-height:1.4;font-weight:600">“${escapeHtml(preview(u.item.comment))}”</p>
${earlierLine(u)
  .map((line) => `<p style="margin:12px 0 0">${detail(line)}</p>`)
  .join("")}
${latestReplies(u.replies)
  .shown.map((r) => said(r.author, r.body))
  .join("\n")}
<p style="margin:14px 0 0">${link(urlFor(u.item), linkLabel(u))}</p>`),
  )
  .join("\n")}
${moreLine ? `<p style="margin:20px 0 0">${detail(moreLine)}</p>` : ""}`,
    footerHtml: `${escapeHtml(why)}<br><br>${link(stopUrl, "Stop these emails", "muted", "")}`,
  });

  return {
    subject,
    html,
    text,
    // RFC 8058: the mail app's own unsubscribe button posts to this URL.
    headers: {
      "List-Unsubscribe": `<${stopUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
};

/** The email that checks a guest's address is theirs. Pure. */
export const renderConfirmation = (options: {
  address: string;
  appName: string;
  confirmUrl: string;
}): Omit<DigestEmail, "to"> => {
  const { address, appName, confirmUrl } = options;
  const subject = oneLine(`Confirm your email for updates on ${appName}`);
  const title = "Want updates on your feedback?";
  const sub = `Someone, hopefully you, asked us to email ${address} when their comments on ${appName} get a reply or are done.`;
  const promise =
    "We send one email a day at most, and only when something changes. You can stop them at any time.";
  const ignore = `Wasn’t you? Ignore this email and you won’t get any updates. The link stops working after ${CONFIRM_DAYS} days.`;
  return {
    subject,
    text: [title, sub, "", `Confirm: ${confirmUrl}`, "", promise, ignore].join(
      "\n",
    ),
    html: emailPage({
      appName,
      subject,
      preheader: "Confirm, and we’ll tell you when your comments are done.",
      html: `${heading(title, sub)}
${button(confirmUrl, "Yes, email me updates")}
<p style="margin:24px 0 0">${detail(promise)}</p>
<p style="margin:12px 0 0">${detail("Button not working? Paste this into your browser:")}<br>${link(confirmUrl, confirmUrl, "blue", "font-size:13px;word-break:break-all;")}</p>`,
      footerHtml: escapeHtml(ignore),
    }),
  };
};

/** An entry its item's author hasn't been told about. */
type PendingRow = EntryRow & {
  /** Whose item it is: "u:<user id>" or "s:<session hash>". */
  viewer: string;
  /** The item's status before this entry, if a status change recorded it. */
  status_before: FeedbackStatus | null;
};

export const createAuthorDigest = (config: AuthorDigestConfig) => {
  const { db } = config;
  const enabled = config.enabled ?? (() => feedbackEnabled());

  /**
   * The entries to tell people about: recent, not told yet, by someone else,
   * and since they last looked at the panel or wrote on that item themselves.
   * All of them, or one person's. Guests only once they've confirmed an
   * address.
   */
  const pending = async (
    sql: SQL,
    viewer: string | null = null,
  ): Promise<PendingRow[]> =>
    (await sql`
      SELECT e.*, f.viewer,
        (
          SELECT p.status FROM feedback_entry p
          WHERE p.item_id = e.item_id AND p.kind = 'status' AND p.id < e.id
          ORDER BY p.id DESC LIMIT 1
        ) AS status_before
      FROM feedback_entry e
      JOIN (
        SELECT id, user_id, session_hash,
          COALESCE('u:' || user_id, 's:' || session_hash) AS viewer
        FROM feedback_item
      ) f ON f.id = e.item_id
      LEFT JOIN feedback_seen s ON s.viewer = f.viewer
      WHERE f.viewer IS NOT NULL
        AND (${viewer}::text IS NULL OR f.viewer = ${viewer}::text)
        AND (f.user_id IS NOT NULL OR EXISTS (
          SELECT 1 FROM feedback_subscriber g
          WHERE g.viewer = f.viewer AND g.email IS NOT NULL
        ))
        AND (e.user_id = f.user_id) IS NOT TRUE
        AND (e.session_hash = f.session_hash) IS NOT TRUE
        AND e.created_at > now() - make_interval(days => ${UPDATE_MAX_AGE_DAYS}::int)
        AND (s.seen_at IS NULL OR e.created_at > s.seen_at)
        AND NOT EXISTS (
          SELECT 1 FROM feedback_told t WHERE t.entry_id = e.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM feedback_entry own
          WHERE own.item_id = e.item_id AND own.id > e.id
            AND (own.user_id = f.user_id OR own.session_hash = f.session_hash)
        )
      ORDER BY e.id
    `) as PendingRow[];

  const urlWithToken = (path: string, token: string): string =>
    `${new URL(readSetting(config.siteUrl)).origin}${path}?t=${token}`;

  const addressOf = async (viewer: string): Promise<string | null> =>
    viewer.startsWith("u:")
      ? config.emailFor(viewer.slice(2))
      : ((await subscription(db, viewer))?.email ?? null);

  /**
   * Leave out what the person at this address did themselves under an account,
   * and anything before it on the same item. `pending` can't tell for a guest
   * who has since signed in: only the address says it's them.
   */
  const withoutTheirOwn = async (
    sql: SQL,
    rows: PendingRow[],
    address: string,
  ): Promise<PendingRow[]> => {
    const itemIds = [...new Set(rows.map((r) => String(r.item_id)))].join(",");
    const byAccounts = (await sql`
      SELECT user_id, item_id, max(id) AS last FROM feedback_entry
      WHERE item_id = ANY(string_to_array(${itemIds}, ',')::bigint[])
        AND user_id IS NOT NULL
      GROUP BY user_id, item_id
    `) as { user_id: string; item_id: unknown; last: unknown }[];
    const lastOwn = new Map<number, number>();
    const theirs = new Map<string, boolean>();
    for (const { user_id, item_id, last } of byAccounts) {
      if (!theirs.has(user_id)) {
        const email = await config.emailFor(user_id);
        theirs.set(
          user_id,
          !!email && hashAddress(email) === hashAddress(address),
        );
      }
      if (!theirs.get(user_id)) continue;
      const item = Number(item_id);
      lastOwn.set(item, Math.max(lastOwn.get(item) ?? 0, Number(last)));
    }
    return rows.filter(
      (r) => Number(r.id) > (lastOwn.get(Number(r.item_id)) ?? 0),
    );
  };

  /**
   * Send one address its email, for everyone behind it: an account, and any
   * guest sessions that gave the same address. How many items it covered; 0
   * for none sent.
   */
  const sendTo = async (
    address: string,
    viewers: string[],
  ): Promise<number> => {
    // Kept even if the send fails: a provider can deliver an email and still
    // report an error, and the stop link in it has to work.
    const { token, stopped } = await stopLinkFor(db, address);
    if (stopped) return 0;
    return db.begin(async (tx): Promise<number> => {
      const [lock] = (await tx`
        SELECT pg_try_advisory_xact_lock(
          hashtext('billet-feedback:updates'), hashtext(${hashAddress(address)})
        ) AS locked
      `) as { locked: boolean }[];
      if (!lock?.locked) return 0;

      // Read again under the lock: another instance may have just sent these.
      const found: PendingRow[] = [];
      for (const viewer of viewers) found.push(...(await pending(tx, viewer)));
      if (found.length === 0) return 0;
      const rows = await withoutTheirOwn(tx, found, address);

      const byItem = new Map<number, ThreadEntry[]>();
      for (const row of rows) {
        const id = Number(row.item_id);
        byItem.set(id, [...(byItem.get(id) ?? []), toEntry(row)]);
      }
      const itemIds = [...byItem.keys()].join(",");
      const itemRows = (await tx`
        SELECT * FROM feedback_item
        WHERE id = ANY(string_to_array(${itemIds}, ',')::bigint[])
      `) as Row[];
      const updates = itemRows
        .map((row) =>
          authorUpdate(
            toItem(row),
            byItem.get(Number(row.id)) ?? [],
            rows.find((r) => Number(r.item_id) === Number(row.id))
              ?.status_before,
          ),
        )
        .filter((update) => update !== null);

      if (updates.length > 0) {
        await config.send({
          to: address,
          ...renderAuthorDigest(updates, {
            appName: readSetting(config.appName),
            siteUrl: readSetting(config.siteUrl),
            stopUrl: urlWithToken(PATHS.updatesStop, token),
          }),
        });
      }
      // Only what was read here: a reply that lands during the send goes
      // next time. An item deleted during the send took its entries with it.
      const entryIds = found.map((row) => String(row.id)).join(",");
      await tx`
        INSERT INTO feedback_told (entry_id)
        SELECT id FROM feedback_entry
        WHERE id = ANY(string_to_array(${entryIds}, ',')::bigint[])
        FOR KEY SHARE
        ON CONFLICT DO NOTHING
      `;
      return updates.length;
    });
  };

  /**
   * Send everyone's update now. The scheduled job calls this; call it
   * yourself for a run on demand. One person's failure doesn't stop the rest.
   */
  const run = async (): Promise<AuthorDigestResult> => {
    const result: AuthorDigestResult = { people: 0, items: 0, failed: [] };
    if (!enabled()) return result;
    await forgetUnconfirmed(db);
    const viewers = new Set((await pending(db)).map((row) => row.viewer));
    const failed = (viewer: string, err: unknown) =>
      result.failed.push({
        person: viewer.startsWith("u:")
          ? `user ${viewer.slice(2)}`
          : `guest ${viewer.slice(2, 10)}`,
        error: err instanceof Error ? err.message : String(err),
      });

    // One email per inbox, however many sessions it has given its address in.
    const inboxes = new Map<string, { address: string; viewers: string[] }>();
    for (const viewer of viewers) {
      try {
        const address = await addressOf(viewer);
        if (!address) continue;
        const key = hashAddress(address);
        const inbox = inboxes.get(key) ?? { address, viewers: [] };
        inbox.viewers.push(viewer);
        inboxes.set(key, inbox);
      } catch (err) {
        failed(viewer, err);
      }
    }
    let first = true;
    for (const inbox of inboxes.values()) {
      if (!first) await Bun.sleep(config.pauseMs ?? 600);
      first = false;
      try {
        const items = await sendTo(inbox.address, inbox.viewers);
        if (items > 0) {
          result.people++;
          result.items += items;
        }
      } catch (err) {
        failed(inbox.viewers[0] as string, err);
      }
    }
    return result;
  };

  /** The entry for Billet's `JOBS` list. Not `atBoot`: a deploy sends nothing. */
  const job = {
    name: "feedback author updates",
    schedule: config.schedule ?? DEFAULT_AUTHOR_DIGEST_SCHEDULE,
    timeZone: config.timeZone ?? DEFAULT_DIGEST_TIME_ZONE,
    // Throws once everyone has been tried, so Billet's job runner logs who
    // was refused.
    run: async (): Promise<AuthorDigestResult> => {
      const result = await run();
      if (result.failed.length > 0) {
        throw new Error(
          `updates sent to ${result.people}, failed for ${result.failed
            .map((f) => `${f.person} (${f.error})`)
            .join(", ")}`,
        );
      }
      return result;
    },
  };

  /** Ask a guest's address whether it wants the updates. */
  const sendConfirmation = async (
    address: string,
    token: string,
  ): Promise<void> =>
    config.send({
      to: address,
      ...renderConfirmation({
        address,
        appName: readSetting(config.appName),
        confirmUrl: urlWithToken(PATHS.updatesConfirm, token),
      }),
    });

  return { run, job, sendConfirmation, emailFor: config.emailFor };
};

export type AuthorDigest = ReturnType<typeof createAuthorDigest>;
