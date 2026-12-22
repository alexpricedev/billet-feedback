import { randomBytes } from "node:crypto";
import { CryptoHasher, type SQL } from "bun";
import type {
  EntryAuthor,
  FeedbackItem,
  FeedbackKind,
  FeedbackStatus,
  GeneralItem,
  NewFeedback,
  PinItem,
  Rect,
  Shape,
  Thread,
  ThreadEntry,
  ThreadSummary,
} from "./shared";

// Reads and writes for feedback_item. JSON columns are bound as text and cast
// with ::text::jsonb. Billet's guarded pool refuses arrays and plain objects as
// bound values, and a string cast straight to ::jsonb is stored by Bun as a
// jsonb *string* scalar, not the array or object inside it.

export type Row = {
  id: string | number | bigint;
  kind: FeedbackKind;
  path: string;
  viewport_width: number;
  /** Null for a general note, as are the anchor and last_rect. */
  selector: string | null;
  text_snippet: string;
  anchor_x: number | null;
  anchor_y: number | null;
  shapes: Shape[] | string;
  last_rect: Rect | string | null;
  comment: string;
  user_id: string | null;
  user_label: string | null;
  guest_name: string | null;
  session_hash: string | null;
  status: FeedbackStatus;
  created_at: Date;
  updated_at: Date;
  edited_at: Date | null;
  /** From the threads migration on. */
  closed_at?: Date | null;
  last_activity_at?: Date;
  admin_seen_at?: Date | null;
};

export type EntryRow = {
  id: string | number | bigint;
  item_id: string | number | bigint;
  kind: "reply" | "status";
  body: string | null;
  status: FeedbackStatus | null;
  user_id: string | null;
  user_label: string | null;
  guest_name: string | null;
  session_hash: string | null;
  by_admin: boolean;
  created_at: Date;
  notified_at: Date | null;
};

/** Who is asking, for "is this mine?". Either part may be missing. */
export interface Owner {
  userId: string | null;
  sessionHash: string | null;
}

/** A guest's session id is stored only as this hash, never as itself. */
export const hashSession = (sessionId: string): string =>
  new CryptoHasher("sha256").update(sessionId).digest("hex");

const isMine = (row: Row, owner: Owner | null): boolean =>
  !!owner &&
  ((owner.userId !== null && row.user_id === owner.userId) ||
    (owner.sessionHash !== null && row.session_hash === owner.sessionHash));

const json = <T>(value: T | string): T =>
  typeof value === "string" ? (JSON.parse(value) as T) : value;

export const toItem = (row: Row, owner: Owner | null = null): FeedbackItem => {
  const base = {
    id: Number(row.id),
    path: row.path,
    viewportWidth: row.viewport_width,
    comment: row.comment,
    author:
      row.user_id !== null
        ? { name: row.user_label ?? "Unknown user", verified: true }
        : { name: row.guest_name ?? "Guest", verified: false },
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    editedAt: row.edited_at ? new Date(row.edited_at).toISOString() : null,
    mine: row.status === "open" && isMine(row, owner),
    closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
    lastActivityAt: new Date(
      row.last_activity_at ?? row.updated_at,
    ).toISOString(),
  };
  // A row from before the general-notes migration has no kind: it's a pin.
  if (row.kind === "general") return { ...base, kind: "general" };
  return {
    ...base,
    kind: "pin",
    selector: row.selector ?? "",
    textSnippet: row.text_snippet,
    anchorX: Number(row.anchor_x),
    anchorY: Number(row.anchor_y),
    shapes: json<Shape[]>(row.shapes),
    lastRect: json<Rect>(row.last_rect ?? "null"),
  };
};

export type Author =
  /** The session hash ties a reply to what they wrote as a guest before. */
  | { userId: string; userLabel: string; sessionHash?: string }
  | { guestName: string; sessionHash: string };

export const insertItem = async (
  db: SQL,
  item: NewFeedback,
  author: Author,
): Promise<FeedbackItem> => {
  const userId = "userId" in author ? author.userId : null;
  const userLabel = "userId" in author ? author.userLabel : null;
  const guestName = "guestName" in author ? author.guestName : null;
  const sessionHash = "guestName" in author ? author.sessionHash : null;
  const pin = item.kind === "general" ? null : item;
  const rows = (await db`
    INSERT INTO feedback_item (
      kind, path, viewport_width, selector, text_snippet, anchor_x, anchor_y,
      shapes, last_rect, comment, user_id, user_label, guest_name, session_hash
    ) VALUES (
      ${pin ? "pin" : "general"}, ${item.path}, ${item.viewportWidth},
      ${pin?.selector ?? null}, ${pin?.textSnippet ?? ""},
      ${pin?.anchorX ?? null}, ${pin?.anchorY ?? null},
      ${JSON.stringify(pin?.shapes ?? [])}::text::jsonb,
      ${pin ? JSON.stringify(pin.lastRect) : null}::text::jsonb,
      ${item.comment}, ${userId}, ${userLabel}, ${guestName}, ${sessionHash}
    )
    RETURNING *
  `) as Row[];
  const owner: Owner = { userId, sessionHash };
  return toItem(rows[0] as Row, owner);
};

/** The open pins on one page, oldest first, so pin numbers stay stable. */
export const openItemsForPath = async (
  db: SQL,
  path: string,
  owner: Owner | null = null,
): Promise<PinItem[]> => {
  const rows = (await db`
    SELECT * FROM feedback_item
    WHERE path = ${path} AND status = 'open' AND kind = 'pin'
    ORDER BY id
    LIMIT 200
  `) as Row[];
  return rows.map((row) => toItem(row, owner) as PinItem);
};

/**
 * The open general notes from every page, oldest first. A general note isn't
 * about one spot, so the panel shows it wherever it is opened.
 */
export const openGeneralNotes = async (
  db: SQL,
  owner: Owner | null = null,
): Promise<GeneralItem[]> => {
  const rows = (await db`
    SELECT * FROM feedback_item
    WHERE kind = 'general' AND status = 'open'
    ORDER BY id DESC
    LIMIT 200
  `) as Row[];
  // The newest 200, shown oldest first: a note just sent is always among them.
  return rows.reverse().map((row) => toItem(row, owner) as GeneralItem);
};

/**
 * Change an author's own open item. Null when there is no such item, it isn't
 * theirs, or it is no longer open: the caller answers all three the same way.
 */
export const updateOwnItem = async (
  db: SQL,
  owner: Owner,
  change: {
    id: number;
    comment: string;
    shapes: Shape[];
    lastRect: Rect | null;
  },
): Promise<FeedbackItem | null> => {
  const { userId, sessionHash } = owner;
  const lastRect = change.lastRect ? JSON.stringify(change.lastRect) : null;
  const rows = (await db`
    UPDATE feedback_item SET
      comment = ${change.comment},
      -- A general note has nothing to draw around, whatever is sent.
      shapes = CASE WHEN kind = 'general' THEN '[]'::jsonb
        ELSE ${JSON.stringify(change.shapes)}::text::jsonb END,
      last_rect = CASE WHEN kind = 'general' THEN NULL
        ELSE COALESCE(${lastRect}::text::jsonb, last_rect) END,
      edited_at = now(),
      updated_at = now()
    WHERE id = ${change.id}
      AND status = 'open'
      -- Once someone has replied, the comment is part of a conversation:
      -- changing it would leave the replies answering text that's gone, and
      -- deleting it would delete the replies with it.
      AND NOT EXISTS (
        SELECT 1 FROM feedback_entry e
        WHERE e.item_id = feedback_item.id AND e.kind = 'reply'
      )
      AND (
        (${userId}::text IS NOT NULL AND user_id = ${userId})
        OR (${sessionHash}::text IS NOT NULL AND session_hash = ${sessionHash})
      )
    RETURNING *
  `) as Row[];
  return rows[0] ? toItem(rows[0], owner) : null;
};

/** Delete an author's own open item. False under the same conditions as above. */
export const deleteOwnItem = async (
  db: SQL,
  owner: Owner,
  id: number,
): Promise<boolean> => {
  const { userId, sessionHash } = owner;
  const rows = (await db`
    DELETE FROM feedback_item
    WHERE id = ${id}
      AND status = 'open'
      -- Once someone has replied, the comment is part of a conversation:
      -- changing it would leave the replies answering text that's gone, and
      -- deleting it would delete the replies with it.
      AND NOT EXISTS (
        SELECT 1 FROM feedback_entry e
        WHERE e.item_id = feedback_item.id AND e.kind = 'reply'
      )
      AND (
        (${userId}::text IS NOT NULL AND user_id = ${userId})
        OR (${sessionHash}::text IS NOT NULL AND session_hash = ${sessionHash})
      )
    RETURNING id
  `) as { id: unknown }[];
  return rows.length > 0;
};

export interface ListFilter {
  path?: string | null;
  status?: FeedbackStatus | null;
  limit?: number;
}

/** Newest first, for the admin list. */
export const listItems = async (
  db: SQL,
  filter: ListFilter = {},
): Promise<FeedbackItem[]> => {
  const path = filter.path ?? null;
  const status = filter.status ?? null;
  const limit = filter.limit ?? 200;
  const rows = (await db`
    SELECT * FROM feedback_item
    WHERE (${path}::text IS NULL OR path = ${path})
      AND (${status}::text IS NULL OR status = ${status})
    ORDER BY id DESC
    LIMIT ${limit}
  `) as Row[];
  return rows.map((row) => toItem(row));
};

/** Every page that has feedback, with its open count, for the admin filter. */
export const pathsWithFeedback = async (
  db: SQL,
): Promise<{ path: string; open: number; total: number }[]> => {
  const rows = (await db`
    SELECT path,
      count(*) FILTER (WHERE status = 'open')::int AS open,
      count(*)::int AS total
    FROM feedback_item
    GROUP BY path
    ORDER BY path
  `) as { path: string; open: number; total: number }[];
  return rows.map((r) => ({
    path: r.path,
    open: Number(r.open),
    total: Number(r.total),
  }));
};

/**
 * Set an item's status from the admin, recording it in the item's thread.
 * True when the item exists.
 */
export const setStatus = async (
  db: SQL,
  id: number,
  status: FeedbackStatus,
  by: EntryWriter = { system: true, admin: true },
): Promise<boolean> => (await addToThread(db, id, by, { status })) !== null;

// --- Threads -----------------------------------------------------------------

const entryAuthor = (row: EntryRow): EntryAuthor => {
  if (row.user_id !== null || row.by_admin) {
    return {
      name: row.user_label ?? (row.by_admin ? "Admin" : "Unknown user"),
      verified: true,
      admin: row.by_admin,
    };
  }
  return { name: row.guest_name ?? "Guest", verified: false, admin: false };
};

export const toEntry = (
  row: EntryRow,
  owner: Owner | null = null,
): ThreadEntry => {
  const base = {
    id: Number(row.id),
    itemId: Number(row.item_id),
    author: entryAuthor(row),
    createdAt: new Date(row.created_at).toISOString(),
    mine: isMine(row as unknown as Row, owner),
  };
  if (row.kind === "status") {
    return { ...base, kind: "status", status: row.status ?? "open" };
  }
  return { ...base, kind: "reply", body: row.body ?? "" };
};

/** Who is writing in a thread. A status change from the admin form may have no user. */
export type EntryWriter = (Author | { system: true }) & { admin: boolean };

/**
 * Add to an item's thread: a reply, a status change, or both (the reply
 * first, as in "Reply and resolve"). A status the item already has adds
 * nothing. Null when there's no such item. Who may do what is the caller's
 * to check.
 */
export const addToThread = async (
  db: SQL,
  itemId: number,
  writer: EntryWriter,
  change: { body?: string | null; status?: FeedbackStatus | null },
): Promise<ThreadEntry[] | null> => {
  const userId = "userId" in writer ? writer.userId : null;
  const userLabel = "userId" in writer ? writer.userLabel : null;
  const guestName = "guestName" in writer ? writer.guestName : null;
  const sessionHash =
    "sessionHash" in writer ? (writer.sessionHash ?? null) : null;
  const body = change.body ?? null;
  const status = change.status ?? null;
  // One statement, so the item and its entries can't disagree, with no
  // transaction for a fork's pool to get wrong.
  const rows = (await db`
    WITH cur AS (
      SELECT id, status FROM feedback_item WHERE id = ${itemId} FOR UPDATE
    ), changed AS (
      SELECT ${status}::text AS status FROM cur
      WHERE ${status}::text IS NOT NULL AND cur.status <> ${status}::text
    ), item AS (
      UPDATE feedback_item f SET
        status = COALESCE((SELECT status FROM changed), f.status),
        closed_at = CASE
          WHEN NOT EXISTS (SELECT 1 FROM changed) THEN f.closed_at
          WHEN (SELECT status FROM changed) = 'open' THEN NULL
          ELSE now() END,
        last_activity_at = now(),
        updated_at = now(),
        -- What an admin writes is already seen by the admins.
        admin_seen_at = CASE WHEN ${writer.admin} THEN now()
          ELSE f.admin_seen_at END
      FROM cur WHERE f.id = cur.id
      RETURNING f.id
    ), added AS (
      INSERT INTO feedback_entry (
        item_id, kind, body, status,
        user_id, user_label, guest_name, session_hash, by_admin
      )
      SELECT item.id, v.kind, v.body, v.status,
        ${userId}, ${userLabel}, ${guestName}, ${sessionHash}, ${writer.admin}
      FROM item, (VALUES
        (1, 'reply', ${body}::text, NULL::text),
        (2, 'status', NULL::text, (SELECT status FROM changed))
      ) AS v (ord, kind, body, status)
      WHERE (v.kind = 'reply' AND v.body IS NOT NULL)
        OR (v.kind = 'status' AND v.status IS NOT NULL)
      ORDER BY v.ord
      RETURNING *
    )
    SELECT 'item' AS what, NULL::bigint AS id FROM item
    UNION ALL
    SELECT 'entry', id FROM added
  `) as { what: string; id: unknown }[];
  if (!rows.some((r) => r.what === "item")) return null;
  const ids = rows.filter((r) => r.what === "entry").map((r) => Number(r.id));
  if (ids.length === 0) return [];
  const entries = (await db`
    SELECT * FROM feedback_entry
    WHERE item_id = ${itemId} AND id >= ${Math.min(...ids)}
      AND id <= ${Math.max(...ids)}
    ORDER BY id
  `) as EntryRow[];
  const owner: Owner = { userId, sessionHash };
  return entries.map((row) => toEntry(row, owner));
};

/** An item and its whole thread, oldest first. Null when there's no such item. */
export const threadFor = async (
  db: SQL,
  itemId: number,
  owner: Owner | null = null,
): Promise<Thread | null> => {
  const [row] = (await db`
    SELECT * FROM feedback_item WHERE id = ${itemId}
  `) as Row[];
  if (!row) return null;
  const entries = (await db`
    SELECT * FROM feedback_entry WHERE item_id = ${itemId} ORDER BY id
  `) as EntryRow[];
  return {
    item: toItem(row, owner),
    entries: entries.map((entry) => toEntry(entry, owner)),
  };
};

/**
 * Reply counts and the latest entry for several items, for lists. The ids are
 * bound as one string: Billet's guarded pool refuses arrays.
 */
export const threadSummaries = async (
  db: SQL,
  itemIds: number[],
  owner: Owner | null = null,
): Promise<Map<number, ThreadSummary>> => {
  const summaries = new Map<number, ThreadSummary>();
  for (const id of itemIds) summaries.set(id, { replies: 0, last: null });
  if (itemIds.length === 0) return summaries;
  const ids = itemIds.map((id) => String(Math.trunc(id))).join(",");
  const counts = (await db`
    SELECT item_id, count(*)::int AS replies FROM feedback_entry
    WHERE item_id = ANY(string_to_array(${ids}, ',')::bigint[])
      AND kind = 'reply'
    GROUP BY item_id
  `) as { item_id: unknown; replies: number }[];
  for (const c of counts) {
    const summary = summaries.get(Number(c.item_id));
    if (summary) summary.replies = Number(c.replies);
  }
  const latest = (await db`
    SELECT DISTINCT ON (item_id) * FROM feedback_entry
    WHERE item_id = ANY(string_to_array(${ids}, ',')::bigint[])
    ORDER BY item_id, id DESC
  `) as EntryRow[];
  for (const row of latest) {
    const summary = summaries.get(Number(row.item_id));
    if (summary) summary.last = toEntry(row, owner);
  }
  return summaries;
};

/** Items with their thread summaries attached. */
export const withSummaries = async <T extends FeedbackItem>(
  db: SQL,
  items: T[],
  owner: Owner | null = null,
): Promise<T[]> => {
  const summaries = await threadSummaries(
    db,
    items.map((i) => i.id),
    owner,
  );
  return items.map((i) => ({ ...i, thread: summaries.get(i.id) }));
};

/**
 * True when the person wrote the item, whatever its status: unlike `mine`,
 * which is only for items they may still edit. Null when there's no such item.
 */
export const isAuthor = async (
  db: SQL,
  itemId: number,
  owner: Owner,
): Promise<boolean | null> => {
  const [row] = (await db`
    SELECT user_id, session_hash FROM feedback_item WHERE id = ${itemId}
  `) as Row[];
  return row ? isMine(row, owner) : null;
};

/** Resolved and won't-fix items from every page, most recently closed first. */
export const closedItems = async (
  db: SQL,
  owner: Owner | null = null,
  limit = 50,
): Promise<FeedbackItem[]> => {
  const rows = (await db`
    SELECT * FROM feedback_item
    WHERE status <> 'open'
    ORDER BY closed_at DESC NULLS LAST, id DESC
    LIMIT ${limit}
  `) as Row[];
  return rows.map((row) => toItem(row, owner));
};

/** The key a person's "last seen" time is kept under. Null for nobody. */
export const viewerKey = (owner: Owner | null): string | null => {
  if (owner?.userId) return `u:${owner.userId}`;
  if (owner?.sessionHash) return `s:${owner.sessionHash}`;
  return null;
};

/** When this person last looked at the panel, or null if never. */
export const seenAt = async (db: SQL, viewer: string): Promise<Date | null> => {
  const [row] = (await db`
    SELECT seen_at FROM feedback_seen WHERE viewer = ${viewer}
  `) as { seen_at: Date }[];
  return row ? new Date(row.seen_at) : null;
};

/** The database's clock, which entries and "last seen" times are written by. */
export const databaseTime = async (db: SQL): Promise<Date> => {
  const [row] = (await db`SELECT now() AS now`) as { now: Date }[];
  return row ? new Date(row.now) : new Date();
};

/**
 * Note that this person has seen everything up to `upTo`, or up to now. Never
 * moves the time back, nor past now.
 */
export const markSeen = async (
  db: SQL,
  viewer: string,
  upTo: Date | null = null,
): Promise<void> => {
  const at = upTo ? upTo.toISOString() : null;
  await db`
    INSERT INTO feedback_seen (viewer, seen_at)
    VALUES (${viewer}, LEAST(COALESCE(${at}::text::timestamptz, now()), now()))
    ON CONFLICT (viewer) DO UPDATE
      SET seen_at = GREATEST(feedback_seen.seen_at, EXCLUDED.seen_at)
  `;
};

/** Note that an admin has opened an item in the inbox. */
export const markAdminSeen = async (db: SQL, itemId: number): Promise<void> => {
  await db`UPDATE feedback_item SET admin_seen_at = now() WHERE id = ${itemId}`;
};

// --- The admin inbox ---------------------------------------------------------

/** The inbox's filters: open items, those with news, one kind, or closed. */
export const INBOX_VIEWS = [
  "open",
  "replies",
  "pins",
  "general",
  "done",
] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

export const isInboxView = (value: unknown): value is InboxView =>
  typeof value === "string" &&
  (INBOX_VIEWS as readonly string[]).includes(value);

export interface InboxRow {
  item: FeedbackItem;
  /** Something happened, or it arrived, since an admin last opened it. */
  unread: boolean;
}

/** Search text as a LIKE pattern, with its own % and _ taken literally. */
const likePattern = (text: string): string =>
  `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Items for the inbox, latest activity first. */
export const listInbox = async (
  db: SQL,
  filter: {
    view: InboxView;
    q?: string | null;
    path?: string | null;
    limit?: number;
  },
): Promise<InboxRow[]> => {
  const query = filter.q ? likePattern(filter.q) : null;
  const path = filter.path ?? null;
  const limit = filter.limit ?? 200;
  const rows = (await db`
    SELECT f.*,
      (f.admin_seen_at IS NULL OR f.last_activity_at > f.admin_seen_at)
        AS unread
    FROM feedback_item f
    WHERE CASE ${filter.view}::text
        WHEN 'open' THEN f.status = 'open'
        WHEN 'pins' THEN f.status = 'open' AND f.kind = 'pin'
        WHEN 'general' THEN f.status = 'open' AND f.kind = 'general'
        WHEN 'done' THEN f.status <> 'open'
        WHEN 'replies' THEN f.status = 'open' AND EXISTS (
          SELECT 1 FROM feedback_entry e
          WHERE e.item_id = f.id AND NOT e.by_admin
            AND (f.admin_seen_at IS NULL OR e.created_at > f.admin_seen_at)
        )
        ELSE false END
      AND (${path}::text IS NULL OR f.path = ${path}::text)
      AND (${query}::text IS NULL
        OR f.comment ILIKE ${query}::text
        OR f.path ILIKE ${query}::text
        OR f.user_label ILIKE ${query}::text
        OR f.guest_name ILIKE ${query}::text
        OR EXISTS (
          SELECT 1 FROM feedback_entry e
          WHERE e.item_id = f.id AND e.body ILIKE ${query}::text
        ))
    ORDER BY f.last_activity_at DESC, f.id DESC
    LIMIT ${limit}
  `) as (Row & { unread: boolean })[];
  return rows.map((row) => ({ item: toItem(row), unread: !!row.unread }));
};

/** The counts on the inbox's Open and New replies chips. */
export const inboxCounts = async (
  db: SQL,
): Promise<{ open: number; replies: number }> => {
  const [row] = (await db`
    SELECT
      count(*) FILTER (WHERE f.status = 'open')::int AS open,
      count(*) FILTER (WHERE f.status = 'open' AND EXISTS (
        SELECT 1 FROM feedback_entry e
        WHERE e.item_id = f.id AND NOT e.by_admin
          AND (f.admin_seen_at IS NULL OR e.created_at > f.admin_seen_at)
      ))::int AS replies
    FROM feedback_item f
  `) as { open: number; replies: number }[];
  return { open: Number(row?.open ?? 0), replies: Number(row?.replies ?? 0) };
};

/** Every item's thread entries, oldest first, for several items at once. */
export const entriesFor = async (
  db: SQL,
  itemIds: number[],
): Promise<Map<number, ThreadEntry[]>> => {
  const found = new Map<number, ThreadEntry[]>();
  if (itemIds.length === 0) return found;
  const ids = itemIds.map((id) => String(Math.trunc(id))).join(",");
  const rows = (await db`
    SELECT * FROM feedback_entry
    WHERE item_id = ANY(string_to_array(${ids}, ',')::bigint[])
    ORDER BY item_id, id
  `) as EntryRow[];
  for (const row of rows) {
    const id = Number(row.item_id);
    const list = found.get(id) ?? [];
    list.push(toEntry(row));
    found.set(id, list);
  }
  return found;
};

// --- The daily update's emails -----------------------------------------------

/** How an address is kept where only recognising it matters. */
export const hashAddress = (address: string): string =>
  new CryptoHasher("sha256").update(address.trim().toLowerCase()).digest("hex");

/**
 * The token for an address's stop link, made on first use, and whether it has
 * been stopped.
 */
export const stopLinkFor = async (
  db: SQL,
  address: string,
): Promise<{ token: string; stopped: boolean }> => {
  const token = randomBytes(32).toString("hex");
  const [row] = (await db`
    INSERT INTO feedback_address (address_hash, token)
    VALUES (${hashAddress(address)}, ${token})
    ON CONFLICT (address_hash) DO UPDATE SET address_hash = EXCLUDED.address_hash
    RETURNING token, stopped_at
  `) as { token: string; stopped_at: Date | null }[];
  return { token: row?.token ?? token, stopped: !!row?.stopped_at };
};

/** Whether the emails to an address have been stopped. */
export const addressStopped = async (
  db: SQL,
  address: string,
): Promise<boolean> => {
  const [row] = (await db`
    SELECT stopped_at FROM feedback_address
    WHERE address_hash = ${hashAddress(address)}
  `) as { stopped_at: Date | null }[];
  return !!row?.stopped_at;
};

/** The address a guest has confirmed, and one still to be. */
export const subscription = async (
  db: SQL,
  viewer: string,
): Promise<{ email: string | null; pending: string | null } | null> => {
  const [row] = (await db`
    SELECT email,
      CASE WHEN confirm_sent_at > now() - make_interval(days => ${CONFIRM_DAYS}::int)
        THEN pending_email END AS pending
    FROM feedback_subscriber WHERE viewer = ${viewer}
  `) as { email: string | null; pending: string | null }[];
  return row ?? null;
};

/** How long a confirmation link works, and an unconfirmed address is kept. */
export const CONFIRM_DAYS = 7;
/** Confirmation emails one address can be sent in a day, whoever asks. */
export const CONFIRMS_PER_ADDRESS = 3;
/** Confirmation emails one guest can ask for in a day. */
export const CONFIRMS_PER_GUEST = 5;

/**
 * Take down a guest's address, to be confirmed. Answers the token for the
 * confirmation link, or why there isn't one: they've left no feedback, or too
 * many confirmations have gone out today. An address already confirmed stays
 * in use until the new one is. `undo` puts everything back when the email
 * couldn't be sent: it counts towards no limit, and the panel doesn't claim
 * a link is on its way.
 */
export const requestUpdates = async (
  db: SQL,
  sessionHash: string,
  email: string,
): Promise<
  | { token: string; undo: () => Promise<void> }
  | { refused: "no_feedback" | "too_many" }
> => {
  const viewer = `s:${sessionHash}`;
  const addressHash = hashAddress(email);
  return db.begin(async (tx) => {
    // One at a time, so requests sent together can't pass the limits.
    await tx`SELECT pg_advisory_xact_lock(hashtext('billet-feedback:confirm'))`;
    const [item] = (await tx`
      SELECT 1 AS found FROM feedback_item
      WHERE session_hash = ${sessionHash} LIMIT 1
    `) as { found: number }[];
    if (!item) return { refused: "no_feedback" as const };

    await tx`
      DELETE FROM feedback_confirmation WHERE sent_at < now() - interval '1 day'
    `;
    const [sent] = (await tx`
      SELECT
        count(*) FILTER (WHERE address_hash = ${addressHash})::int AS address,
        count(*) FILTER (WHERE viewer = ${viewer})::int AS guest
      FROM feedback_confirmation
    `) as { address: number; guest: number }[];
    if (
      Number(sent?.address ?? 0) >= CONFIRMS_PER_ADDRESS ||
      Number(sent?.guest ?? 0) >= CONFIRMS_PER_GUEST
    ) {
      return { refused: "too_many" as const };
    }
    const [counted] = (await tx`
      INSERT INTO feedback_confirmation (address_hash, viewer)
      VALUES (${addressHash}, ${viewer})
      RETURNING id
    `) as { id: unknown }[];
    const [before] = (await tx`
      SELECT pending_email, confirm_token, confirm_sent_at
      FROM feedback_subscriber WHERE viewer = ${viewer}
    `) as {
      pending_email: string | null;
      confirm_token: string | null;
      confirm_sent_at: Date | null;
    }[];

    const confirm = randomBytes(32).toString("hex");
    // Asking again for the same address keeps its link, so whichever of the
    // two emails they open works.
    const [row] = (await tx`
      INSERT INTO feedback_subscriber AS s
        (viewer, pending_email, confirm_token, confirm_sent_at)
      VALUES (${viewer}, ${email}, ${confirm}, now())
      ON CONFLICT (viewer) DO UPDATE SET
        confirm_token = CASE WHEN s.pending_email = EXCLUDED.pending_email
          THEN s.confirm_token ELSE EXCLUDED.confirm_token END,
        pending_email = EXCLUDED.pending_email,
        confirm_sent_at = now()
      RETURNING confirm_token
    `) as { confirm_token: string }[];
    const token = row?.confirm_token ?? confirm;
    const sentBefore = before?.confirm_sent_at
      ? new Date(before.confirm_sent_at).toISOString()
      : null;
    const undo = async (): Promise<void> => {
      await db`
        DELETE FROM feedback_confirmation WHERE id = ${String(counted?.id)}::bigint
      `;
      // Matching on the token leaves a later request alone.
      if (before) {
        await db`
          UPDATE feedback_subscriber SET
            pending_email = ${before.pending_email},
            confirm_token = ${before.confirm_token},
            confirm_sent_at = ${sentBefore}::text::timestamptz
          WHERE viewer = ${viewer} AND confirm_token = ${token}
        `;
      } else {
        await db`
          DELETE FROM feedback_subscriber
          WHERE viewer = ${viewer} AND confirm_token = ${token}
            AND email IS NULL
        `;
      }
    };
    return { token, undo };
  });
};

/** What a confirmation link is for. Null for a bad or expired one. */
export const confirmation = async (
  db: SQL,
  token: string,
): Promise<{ address: string; confirmed: boolean } | null> => {
  const [row] = (await db`
    SELECT email, pending_email FROM feedback_subscriber
    WHERE confirm_token = ${token}
      AND confirm_sent_at > now() - make_interval(days => ${CONFIRM_DAYS}::int)
  `) as { email: string | null; pending_email: string | null }[];
  const address = row?.pending_email ?? row?.email;
  if (!row || !address) return null;
  return {
    address,
    confirmed: !row.pending_email && !(await addressStopped(db, address)),
  };
};

/**
 * Start sending to the address a confirmation link was sent to, including
 * when its emails had been stopped.
 */
export const confirmUpdates = async (db: SQL, token: string): Promise<void> => {
  const [row] = (await db`
    UPDATE feedback_subscriber
    SET email = COALESCE(pending_email, email), pending_email = NULL
    WHERE confirm_token = ${token}
      AND confirm_sent_at > now() - make_interval(days => ${CONFIRM_DAYS}::int)
    RETURNING email
  `) as { email: string | null }[];
  if (!row?.email) return;
  await db`
    UPDATE feedback_address SET stopped_at = NULL
    WHERE address_hash = ${hashAddress(row.email)}
  `;
};

/** Forget addresses nobody confirmed in time. */
export const forgetUnconfirmed = async (db: SQL): Promise<void> => {
  await db`
    DELETE FROM feedback_subscriber
    WHERE email IS NULL
      AND confirm_sent_at < now() - make_interval(days => ${CONFIRM_DAYS}::int)
  `;
  await db`
    UPDATE feedback_subscriber SET pending_email = NULL
    WHERE pending_email IS NOT NULL
      AND confirm_sent_at < now() - make_interval(days => ${CONFIRM_DAYS}::int)
  `;
  await db`
    DELETE FROM feedback_confirmation WHERE sent_at < now() - interval '1 day'
  `;
};

/** Whether this stop link has been used. Null for a bad token. */
export const updatesStopped = async (
  db: SQL,
  token: string,
): Promise<boolean | null> => {
  const [row] = (await db`
    SELECT stopped_at FROM feedback_address WHERE token = ${token}
  `) as { stopped_at: Date | null }[];
  return row ? row.stopped_at !== null : null;
};

/** Stop or restart the emails to one address. False for a bad token. */
export const setUpdatesStopped = async (
  db: SQL,
  token: string,
  stopped: boolean,
): Promise<boolean> => {
  const rows = (await db`
    UPDATE feedback_address
    SET stopped_at = CASE WHEN ${stopped}::boolean
      THEN COALESCE(stopped_at, now()) END
    WHERE token = ${token}
    RETURNING token
  `) as { token: string }[];
  return rows.length > 0;
};
