import type { SQL } from "bun";
import { feedbackDigestRecipients, feedbackEnabled } from "./config";
import {
  button,
  detail,
  emailAuthor,
  emailPage,
  escapeHtml,
  fitEmail,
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
  pageName,
  pageTitle,
  type ThreadEntry,
} from "./shared";
import { type EntryRow, type Row, toEntry, toItem } from "./store";

// The daily digest: one email to FEEDBACK_DIGEST_TO listing the feedback that
// arrived since the last one, then what reviewers said or did on earlier
// items (replies, reopening, marking done). Nothing new, no email.
//
// Thread entries carry their own `notified_at` (migration-threads.ts) and are
// marked in the same transaction as the items.
//
// Each item carries `notified_at` (migration-digest.ts). A run reads the
// unsent items, sends, and only then marks them, all in one transaction: if
// every send throws, nothing is marked and the items go in the next digest
// instead of being lost. The read takes no row locks, so a slow provider never
// holds up an admin resolving an item or an author editing one. An advisory
// lock means that when every instance of a multi-instance deploy fires at
// once, one of them sends and the rest skip.
//
// The package keeps no timer of its own. `job` is an entry for Billet's `JOBS`
// list (`services/jobs.ts`), which schedules it, reports a failed run and
// stops it on shutdown.

export interface DigestEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Extra headers: the daily update's, for a mail app's unsubscribe button. */
  headers?: Record<string, string>;
}

export interface DigestConfig {
  db: SQL;
  /** Deliver one email. Billet: `getEmailService().send(…)`. */
  send: (email: DigestEmail) => Promise<void>;
  /**
   * Absolute URL of the admin list, e.g. `${APP_URL}/admin/feedback`. A
   * function is read on every run, so a fork can build its digest at import
   * time, before `validateEnv()` has checked `APP_URL`.
   */
  adminUrl: string | (() => string);
  /** Shown in the subject line. Billet: `APP_NAME`. Read like `adminUrl`. */
  appName: string | (() => string);
  /** Cron expression for when it goes out. Defaults to 17:00 every day. */
  schedule?: string;
  /** IANA zone the schedule is read in. Defaults to Europe/London. */
  timeZone?: string;
  /** Defaults to FEEDBACK_DIGEST_TO, read on every run. */
  recipients?: () => string[];
  /** Defaults to FEEDBACK_ENABLED === "true", read on every run. */
  enabled?: () => boolean;
}

/** The shape of an entry in Billet's `JOBS` list. */
export interface DigestJob {
  name: string;
  schedule: string;
  timeZone: string;
  run: () => Promise<DigestResult>;
}

export const DEFAULT_DIGEST_SCHEDULE = "0 17 * * *";
export const DEFAULT_DIGEST_TIME_ZONE = "Europe/London";

/** The most items an email lists. It counts the rest and links to them. */
export const DIGEST_MAX_LISTED = 20;

// Any key works as long as nothing else in the app takes the same one.
const LOCK_KEY = "billet-feedback:digest";

export type DigestResult =
  | {
      sent: false;
      reason: "disabled" | "no_recipients" | "busy" | "nothing_new";
    }
  | {
      sent: true;
      items: number;
      /** Replies and status changes from reviewers on earlier items. */
      updates: number;
      recipients: number;
      /** Addresses the provider refused, when at least one other got it. */
      failed: { address: string; error: string }[];
    };

/** A setting given as a value or as a function read when it's needed. */
export const readSetting = (value: string | (() => string)): string =>
  typeof value === "function" ? value() : value;

const byPath = (items: FeedbackItem[]): [string, FeedbackItem[]][] => {
  const groups = new Map<string, FeedbackItem[]>();
  for (const item of items) {
    const group = groups.get(item.path) ?? [];
    group.push(item);
    groups.set(item.path, group);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
};

/** What reviewers said or did on one earlier item since the last digest. */
export interface DigestActivity {
  item: FeedbackItem;
  entries: ThreadEntry[];
}

const itemUrl = (adminUrl: string, id: number): string => {
  const url = new URL(adminUrl);
  url.searchParams.set("id", String(id));
  return url.href;
};

/** One line for a reply or a status change, without the item. */
const entryLine = (entry: ThreadEntry): string => {
  const who = emailAuthor(entry.author);
  if (entry.kind === "reply") return `${who} replied: ${preview(entry.body)}`;
  if (entry.status === "open") return `${who} reopened it`;
  if (entry.status === "resolved") return `${who} marked it done`;
  return `${who} marked it won't fix`;
};

const pathUrl = (adminUrl: string, path: string): string => {
  const url = new URL(adminUrl);
  url.searchParams.set("path", path);
  return url.href;
};

const generalUrl = (adminUrl: string): string => {
  const url = new URL(adminUrl);
  url.searchParams.set("view", "general");
  return url.href;
};

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** One heading per page with new pins, then one for the general notes. */
interface DigestGroup {
  title: string;
  url: string;
  items: FeedbackItem[];
}

const digestGroups = (
  items: FeedbackItem[],
  adminUrl: string,
): DigestGroup[] => {
  const groups = byPath(items.filter((item) => item.kind === "pin")).map(
    ([path, group]) => ({
      title: pageTitle(path),
      url: pathUrl(adminUrl, path),
      items: group,
    }),
  );
  const notes = items.filter((item) => item.kind === "general");
  return notes.length
    ? [
        ...groups,
        { title: "General notes", url: generalUrl(adminUrl), items: notes },
      ]
    : groups;
};

/** A general note isn't filed under its page, so its line says which it was. */
const writtenOn = (item: FeedbackItem): string =>
  item.kind === "general" ? `written on ${pageName(item.path)}` : "";

/** The label over an update: its last status change, or else a reply. */
const activityHappened = (
  entries: ThreadEntry[],
): { what: Happened; by: string } => {
  const status = entries.filter((e) => e.kind === "status").at(-1);
  if (status?.kind !== "status") return { what: "reply", by: "" };
  return {
    what:
      status.status === "open"
        ? "reopened"
        : status.status === "resolved"
          ? "done"
          : "wont_fix",
    by: ` by ${emailAuthor(status.author)}`,
  };
};

/**
 * The email for a set of new items. Pure. Comments, names and paths came from
 * reviewers, guests included, so the HTML escapes every one of them.
 */
export const renderDigest = (
  items: FeedbackItem[],
  options: { appName: string; adminUrl: string },
  activity: DigestActivity[] = [],
): Omit<DigestEmail, "to"> =>
  fitEmail(DIGEST_MAX_LISTED, (listed) =>
    renderListed(items, options, activity, listed),
  );

const renderListed = (
  items: FeedbackItem[],
  options: { appName: string; adminUrl: string },
  activity: DigestActivity[],
  listed: number,
): Omit<DigestEmail, "to"> => {
  const { appName, adminUrl } = options;
  const count = items.length;
  const updates = activity.reduce((n, a) => n + a.entries.length, 0);
  const newText = count ? plural(count, "new comment") : "";
  const updatesText = updates ? plural(updates, "update") : "";
  const subject = oneLine(
    `${[newText, updatesText].filter(Boolean).join(" and ")} on ${appName}`,
  );
  const title = [newText, updatesText].filter(Boolean).join(", ");
  const sub = `New on ${appName} since the last email.`;
  // A long backlog lists the oldest and counts the rest, so the email stays
  // well under any provider's size limit.
  const groups = digestGroups(items.slice(0, listed), adminUrl);
  const more = count - Math.min(count, listed);
  const moreLine = more > 0 ? `…and ${more} more in the inbox.` : "";
  const shownActivity = activity.slice(0, listed);
  const moreActivity = activity.length - shownActivity.length;
  const moreActivityLine =
    moreActivity > 0
      ? `…and updates on ${moreActivity} more in the inbox.`
      : "";
  const why = `You’re getting this because you’re on the team for ${appName}. We send one email a day at most, and only when there’s something new.`;

  const text = [
    title,
    sub,
    "",
    ...groups.flatMap((group) => [
      `${group.title} (${group.items.length})`,
      ...group.items.map(
        (item) =>
          `  #${item.id} ${emailAuthor(item.author)}${writtenOn(item) ? `, ${writtenOn(item)}` : ""}: ${preview(item.comment)}`,
      ),
      `  ${group.url}`,
      "",
    ]),
    ...(moreLine ? [moreLine, ""] : []),
    ...(shownActivity.length
      ? [
          "Updates on earlier comments",
          "",
          ...shownActivity.flatMap((a) => [
            `#${a.item.id} on ${pageName(a.item.path)}: ${preview(a.item.comment)}`,
            ...a.entries.map((entry) => `  ${entryLine(entry)}`),
            `  ${itemUrl(adminUrl, a.item.id)}`,
            "",
          ]),
          ...(moreActivityLine ? [moreActivityLine, ""] : []),
        ]
      : []),
    `Open the inbox: ${adminUrl}`,
    "",
    why,
  ].join("\n");

  const groupHtml = (group: DigestGroup) =>
    section(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="font-size:16px">${link(group.url, group.title, "ink", "font-weight:700;")}</td><td align="right">${detail(`${group.items.length} new`)}</td></tr></table>
${group.items
  .map((item) =>
    said(item.author, item.comment, {
      boxed: false,
      metaHtml: `${link(itemUrl(adminUrl, item.id), `#${item.id}`, "muted", "")}${writtenOn(item) ? ` ${detail(writtenOn(item))}` : ""}`,
    }),
  )
  .join("\n")}`,
    );
  const activityHtml = (a: DigestActivity) => {
    const { what, by } = activityHappened(a.entries);
    const { shown, earlier } = latestReplies(
      a.entries.filter((e) => e.kind === "reply"),
    );
    return `<div style="margin-top:20px">${happenedLine(what, `#${a.item.id} on ${pageName(a.item.path)}${by}`)}
<p style="margin:6px 0 0">${link(itemUrl(adminUrl, a.item.id), preview(a.item.comment), "ink")}</p>
${earlier ? `<p style="margin:12px 0 0">${detail(earlier)}</p>` : ""}
${shown.map((e) => said(e.author, e.body)).join("")}</div>`;
  };
  const line = (value: string) =>
    value ? `<p style="margin:20px 0 0">${detail(value)}</p>` : "";

  const [first] = items;
  const html = emailPage({
    appName,
    subject,
    preheader: first
      ? `${emailAuthor(first.author)}: ${first.comment}`
      : activity[0]?.entries[0]
        ? entryLine(activity[0].entries[0])
        : sub,
    html: `${heading(title, sub)}
${button(adminUrl, "Open the inbox")}
${groups.map(groupHtml).join("\n")}
${line(moreLine)}
${
  shownActivity.length
    ? section(
        `<strong style="font-size:16px">Updates on earlier comments</strong>
${shownActivity.map(activityHtml).join("\n")}
${line(moreActivityLine)}`,
      )
    : ""
}`,
    footerHtml: escapeHtml(why),
  });

  return { subject, html, text };
};

/**
 * Reviewers' entries worth telling the team about, by item. The team's own
 * entries are left out, and so is anything the team has answered since.
 */
export const digestActivity = (
  entries: ThreadEntry[],
  items: Map<number, FeedbackItem>,
  skip: Set<number>,
): DigestActivity[] => {
  const byItem = new Map<number, ThreadEntry[]>();
  for (const entry of entries) {
    const list = byItem.get(entry.itemId) ?? [];
    list.push(entry);
    byItem.set(entry.itemId, list);
  }
  const activity: DigestActivity[] = [];
  for (const [id, list] of byItem) {
    const item = items.get(id);
    if (!item || skip.has(id)) continue;
    const lastTeam = Math.max(
      0,
      ...list.filter((e) => e.author.admin).map((e) => e.id),
    );
    const fresh = list.filter((e) => !e.author.admin && e.id > lastTeam);
    if (fresh.length) activity.push({ item, entries: fresh });
  }
  return activity.sort((a, b) => a.item.id - b.item.id);
};

export const createDigest = (config: DigestConfig) => {
  const { db } = config;
  const recipients = config.recipients ?? (() => feedbackDigestRecipients());
  const enabled = config.enabled ?? (() => feedbackEnabled());

  /**
   * Send one digest now, if there is anything new. The scheduled job calls
   * this; call it yourself for a run on demand. A failed send throws, after
   * rolling back, and Billet's job runner logs it.
   */
  const run = async (): Promise<DigestResult> => {
    if (!enabled()) return { sent: false, reason: "disabled" };
    const to = recipients();

    return db.begin(async (tx): Promise<DigestResult> => {
      const [lock] = (await tx`
        SELECT pg_try_advisory_xact_lock(hashtext(${LOCK_KEY})) AS locked
      `) as { locked: boolean }[];
      if (!lock?.locked) return { sent: false, reason: "busy" };

      if (to.length === 0) {
        // Nobody to tell. Count what arrived as sent anyway, so setting
        // FEEDBACK_DIGEST_TO later starts from that day rather than mailing
        // everything since the migration.
        await tx`UPDATE feedback_item SET notified_at = now() WHERE notified_at IS NULL`;
        await tx`UPDATE feedback_entry SET notified_at = now() WHERE notified_at IS NULL`;
        return { sent: false, reason: "no_recipients" };
      }

      const rows = (await tx`
        SELECT * FROM feedback_item WHERE notified_at IS NULL ORDER BY id
      `) as Row[];
      const entryRows = (await tx`
        SELECT * FROM feedback_entry WHERE notified_at IS NULL ORDER BY id
      `) as EntryRow[];
      if (rows.length === 0 && entryRows.length === 0) {
        return { sent: false, reason: "nothing_new" };
      }

      // Closed items are marked too, but left out of the email: by the time
      // it goes out someone has already dealt with them. Only the rows read
      // here are marked; one that arrives during the send goes next time.
      const markSent = async () => {
        const ids = `{${rows.map((row) => String(row.id)).join(",")}}`;
        await tx`
          UPDATE feedback_item SET notified_at = now()
          WHERE id = ANY(${ids}::bigint[])
        `;
        const entryIds = `{${entryRows.map((row) => String(row.id)).join(",")}}`;
        await tx`
          UPDATE feedback_entry SET notified_at = now()
          WHERE id = ANY(${entryIds}::bigint[])
        `;
      };
      const items = rows
        .map((row) => toItem(row))
        .filter((item) => item.status === "open");

      // The items those entries are on, as they stand now.
      const entries = entryRows.map((row) => toEntry(row));
      const onIds = `{${[...new Set(entries.map((e) => String(e.itemId)))].join(",")}}`;
      const onRows = entries.length
        ? ((await tx`
            SELECT * FROM feedback_item WHERE id = ANY(${onIds}::bigint[])
          `) as Row[])
        : [];
      const activity = digestActivity(
        entries,
        new Map(onRows.map((row) => [Number(row.id), toItem(row)])),
        // A new item's follow-ups go with it: the item is listed already.
        new Set(rows.map((row) => Number(row.id))),
      );

      if (items.length === 0 && activity.length === 0) {
        await markSent();
        return { sent: false, reason: "nothing_new" };
      }

      const email = renderDigest(
        items,
        {
          appName: readSetting(config.appName),
          adminUrl: readSetting(config.adminUrl),
        },
        activity,
      );
      const failed: { address: string; error: string }[] = [];
      let lastError: unknown;
      for (const address of to) {
        try {
          await config.send({ to: address, ...email });
        } catch (err) {
          lastError = err;
          failed.push({
            address,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      // Every send failed: throw, roll back, and try again next time. If
      // anyone got it, the items are sent; resending would only duplicate
      // them for those who did, every day an address stays broken.
      if (failed.length === to.length) throw lastError;
      await markSent();
      return {
        sent: true,
        items: items.length,
        updates: activity.reduce((n, a) => n + a.entries.length, 0),
        recipients: to.length - failed.length,
        failed,
      };
    });
  };

  /**
   * The entry for Billet's `JOBS` list. Not `atBoot`: unlike the cleanup
   * sweep, a run at start would send a digest on every deploy.
   */
  const job: DigestJob = {
    name: "feedback digest",
    schedule: config.schedule ?? DEFAULT_DIGEST_SCHEDULE,
    timeZone: config.timeZone ?? DEFAULT_DIGEST_TIME_ZONE,
    // A partial failure still throws here, after the marks are committed, so
    // Billet's job runner logs which addresses the provider refused.
    run: async () => {
      const result = await run();
      if (result.sent && result.failed.length > 0) {
        throw new Error(
          `digest sent to ${result.recipients}, refused for ${result.failed
            .map((f) => `${f.address} (${f.error})`)
            .join(", ")}`,
        );
      }
      return result;
    },
  };

  return { run, job };
};

export type FeedbackDigest = ReturnType<typeof createDigest>;
