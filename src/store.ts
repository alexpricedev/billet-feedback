import { CryptoHasher, type SQL } from "bun";
import type {
  FeedbackItem,
  FeedbackKind,
  FeedbackStatus,
  GeneralItem,
  NewFeedback,
  PinItem,
  Rect,
  Shape,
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
  | { userId: string; userLabel: string }
  | { guestName: string; sessionHash: string };

export const insertItem = async (
  db: SQL,
  item: NewFeedback,
  author: Author,
): Promise<FeedbackItem> => {
  const userId = "userId" in author ? author.userId : null;
  const userLabel = "userId" in author ? author.userLabel : null;
  const guestName = "guestName" in author ? author.guestName : null;
  const sessionHash = "sessionHash" in author ? author.sessionHash : null;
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

/** True when a row was changed. */
export const setStatus = async (
  db: SQL,
  id: number,
  status: FeedbackStatus,
): Promise<boolean> => {
  const rows = (await db`
    UPDATE feedback_item SET status = ${status}, updated_at = now()
    WHERE id = ${id}
    RETURNING id
  `) as { id: unknown }[];
  return rows.length > 0;
};
