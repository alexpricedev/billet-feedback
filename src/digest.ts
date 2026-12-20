import type { SQL } from "bun";
import { feedbackDigestRecipients, feedbackEnabled } from "./config";
import { authorLabel, type FeedbackItem } from "./shared";
import { type Row, toItem } from "./store";

// The daily digest: one email to FEEDBACK_DIGEST_TO listing the feedback that
// arrived since the last one. Nothing new, no email.
//
// Each item carries `notified_at` (migration-digest.ts). A run marks every
// unsent item as sent and sends the email inside one transaction, so a send
// that throws rolls the marks back and those items go in the next digest
// instead of being lost. An advisory lock means that when every instance of a
// multi-instance deploy fires at once, one of them sends and the rest skip.
//
// The package keeps no timer of its own. `job` is an entry for Billet's `JOBS`
// list (`services/jobs.ts`), which schedules it, reports a failed run and
// stops it on shutdown.

export interface DigestEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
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

/** How much of each comment the email shows. The admin list has the rest. */
const COMMENT_PREVIEW = 280;

// Any key works as long as nothing else in the app takes the same one.
const LOCK_KEY = "billet-feedback:digest";

export type DigestResult =
  | {
      sent: false;
      reason: "disabled" | "no_recipients" | "busy" | "nothing_new";
    }
  | { sent: true; items: number; recipients: number };

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const read = (value: string | (() => string)): string =>
  typeof value === "function" ? value() : value;

const preview = (comment: string): string => {
  const flat = comment.replace(/\s+/g, " ").trim();
  return flat.length > COMMENT_PREVIEW
    ? `${flat.slice(0, COMMENT_PREVIEW - 1).trimEnd()}…`
    : flat;
};

// Subjects are one line: a newline in one could inject a header.
const oneLine = (value: string): string => value.replace(/[\r\n]+/g, " ");

const byPath = (items: FeedbackItem[]): [string, FeedbackItem[]][] => {
  const groups = new Map<string, FeedbackItem[]>();
  for (const item of items) {
    const group = groups.get(item.path) ?? [];
    group.push(item);
    groups.set(item.path, group);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
};

const pathUrl = (adminUrl: string, path: string): string => {
  const url = new URL(adminUrl);
  url.searchParams.set("path", path);
  return url.href;
};

/**
 * The email for a set of new items. Pure. Comments, names and paths came from
 * reviewers, guests included, so the HTML escapes every one of them.
 */
export const renderDigest = (
  items: FeedbackItem[],
  options: { appName: string; adminUrl: string },
): Omit<DigestEmail, "to"> => {
  const count = items.length;
  const noun = count === 1 ? "feedback item" : "feedback items";
  const subject = oneLine(`${count} new ${noun} on ${options.appName}`);
  const groups = byPath(items);
  const pages = groups.length === 1 ? "1 page" : `${groups.length} pages`;
  const intro = `${count} new ${noun} on ${pages} since the last digest.`;

  const text = [
    intro,
    "",
    ...groups.flatMap(([path, group]) => [
      `${path} (${group.length})`,
      ...group.map(
        (item) =>
          `  #${item.id} ${authorLabel(item.author)}: ${preview(item.comment)}`,
      ),
      `  ${pathUrl(options.adminUrl, path)}`,
      "",
    ]),
    `All feedback: ${options.adminUrl}`,
  ].join("\n");

  const html = `<!doctype html>
<html><body style="font-family:system-ui,-apple-system,sans-serif;color:#1a1a1a;line-height:1.5;max-width:640px">
<p>${escapeHtml(intro)}</p>
${groups
  .map(
    ([
      path,
      group,
    ]) => `<h3 style="margin:24px 0 8px;font-size:15px"><a href="${escapeHtml(pathUrl(options.adminUrl, path))}">${escapeHtml(path)}</a> <span style="color:#666;font-weight:normal">(${group.length})</span></h3>
<ul style="margin:0;padding-left:20px">
${group
  .map(
    (item) =>
      `<li style="margin-bottom:8px"><strong>#${item.id} ${escapeHtml(authorLabel(item.author))}</strong><br>${escapeHtml(preview(item.comment))}</li>`,
  )
  .join("\n")}
</ul>`,
  )
  .join("\n")}
<p style="margin-top:24px"><a href="${escapeHtml(options.adminUrl)}">Open all feedback</a></p>
</body></html>`;

  return { subject, html, text };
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
    if (to.length === 0) return { sent: false, reason: "no_recipients" };

    return db.begin(async (tx): Promise<DigestResult> => {
      const [lock] = (await tx`
        SELECT pg_try_advisory_xact_lock(hashtext(${LOCK_KEY})) AS locked
      `) as { locked: boolean }[];
      if (!lock?.locked) return { sent: false, reason: "busy" };

      // Closed items are marked too, but left out of the email: by the time
      // it goes out someone has already dealt with them.
      const rows = (await tx`
        UPDATE feedback_item SET notified_at = now()
        WHERE notified_at IS NULL
        RETURNING *
      `) as Row[];
      const items = rows
        .map((row) => toItem(row))
        .filter((item) => item.status === "open")
        .sort((a, b) => a.id - b.id);
      if (items.length === 0) return { sent: false, reason: "nothing_new" };

      const email = renderDigest(items, {
        appName: read(config.appName),
        adminUrl: read(config.adminUrl),
      });
      for (const address of to) {
        await config.send({ to: address, ...email });
      }
      return { sent: true, items: items.length, recipients: to.length };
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
    run,
  };

  return { run, job };
};

export type FeedbackDigest = ReturnType<typeof createDigest>;
