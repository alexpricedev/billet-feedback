import type { SQL } from "bun";
import { feedbackDigestRecipients, feedbackEnabled } from "./config";
import { authorLabel, type FeedbackItem } from "./shared";
import { type Row, toItem } from "./store";

// The daily digest: one email to FEEDBACK_DIGEST_TO listing the feedback that
// arrived since the last one. Nothing new, no email.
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

/** How many items the email lists. It counts the rest and links to them. */
export const DIGEST_MAX_LISTED = 50;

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
      recipients: number;
      /** Addresses the provider refused, when at least one other got it. */
      failed: { address: string; error: string }[];
    };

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

/** Marks a general note, which is filed under the page it was written on. */
const generalTag = (item: FeedbackItem): string =>
  item.kind === "general" ? " (general note)" : "";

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
  const pageCount = new Set(items.map((item) => item.path)).size;
  const pages = pageCount === 1 ? "1 page" : `${pageCount} pages`;
  const intro = `${count} new ${noun} on ${pages} since the last digest.`;
  // A long backlog lists the oldest and counts the rest, so the email stays
  // well under any provider's size limit.
  const groups = byPath(items.slice(0, DIGEST_MAX_LISTED));
  const more = count - Math.min(count, DIGEST_MAX_LISTED);
  const moreLine = more > 0 ? `…and ${more} more in the admin list.` : "";

  const text = [
    intro,
    "",
    ...groups.flatMap(([path, group]) => [
      `${path} (${group.length})`,
      ...group.map(
        (item) =>
          `  #${item.id} ${authorLabel(item.author)}${generalTag(item)}: ${preview(item.comment)}`,
      ),
      `  ${pathUrl(options.adminUrl, path)}`,
      "",
    ]),
    ...(moreLine ? [moreLine, ""] : []),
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
      `<li style="margin-bottom:8px"><strong>#${item.id} ${escapeHtml(authorLabel(item.author))}</strong>${escapeHtml(generalTag(item))}<br>${escapeHtml(preview(item.comment))}</li>`,
  )
  .join("\n")}
</ul>`,
  )
  .join("\n")}
${moreLine ? `<p style="margin-top:24px">${escapeHtml(moreLine)}</p>\n` : ""}<p style="margin-top:24px"><a href="${escapeHtml(options.adminUrl)}">Open all feedback</a></p>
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
        return { sent: false, reason: "no_recipients" };
      }

      const rows = (await tx`
        SELECT * FROM feedback_item WHERE notified_at IS NULL ORDER BY id
      `) as Row[];
      if (rows.length === 0) return { sent: false, reason: "nothing_new" };

      // Closed items are marked too, but left out of the email: by the time
      // it goes out someone has already dealt with them. Only the rows read
      // here are marked; one that arrives during the send goes next time.
      const markSent = async () => {
        const ids = `{${rows.map((row) => String(row.id)).join(",")}}`;
        await tx`
          UPDATE feedback_item SET notified_at = now()
          WHERE id = ANY(${ids}::bigint[])
        `;
      };
      const items = rows
        .map((row) => toItem(row))
        .filter((item) => item.status === "open");
      if (items.length === 0) {
        await markSent();
        return { sent: false, reason: "nothing_new" };
      }

      const email = renderDigest(items, {
        appName: read(config.appName),
        adminUrl: read(config.adminUrl),
      });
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
