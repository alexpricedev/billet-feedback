import type { SQL } from "bun";
import type {
  FeedbackItem,
  FeedbackStatus,
  NewFeedback,
  Rect,
  Shape,
} from "./shared";

// Reads and writes for feedback_item. JSON columns are bound as text and cast
// with ::text::jsonb. Billet's guarded pool refuses arrays and plain objects as
// bound values, and a string cast straight to ::jsonb is stored by Bun as a
// jsonb *string* scalar, not the array or object inside it.

type Row = {
  id: string | number | bigint;
  path: string;
  viewport_width: number;
  selector: string;
  text_snippet: string;
  anchor_x: number;
  anchor_y: number;
  shapes: Shape[] | string;
  last_rect: Rect | string;
  comment: string;
  user_id: string | null;
  user_label: string | null;
  guest_name: string | null;
  status: FeedbackStatus;
  created_at: Date;
  updated_at: Date;
};

const json = <T>(value: T | string): T =>
  typeof value === "string" ? (JSON.parse(value) as T) : value;

export const toItem = (row: Row): FeedbackItem => ({
  id: Number(row.id),
  path: row.path,
  viewportWidth: row.viewport_width,
  selector: row.selector,
  textSnippet: row.text_snippet,
  anchorX: Number(row.anchor_x),
  anchorY: Number(row.anchor_y),
  shapes: json<Shape[]>(row.shapes),
  lastRect: json<Rect>(row.last_rect),
  comment: row.comment,
  author:
    row.user_id !== null
      ? { name: row.user_label ?? "Unknown user", verified: true }
      : { name: row.guest_name ?? "Guest", verified: false },
  status: row.status,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

export type Author =
  | { userId: string; userLabel: string }
  | { guestName: string };

export const insertItem = async (
  db: SQL,
  item: NewFeedback,
  author: Author,
): Promise<FeedbackItem> => {
  const userId = "userId" in author ? author.userId : null;
  const userLabel = "userId" in author ? author.userLabel : null;
  const guestName = "guestName" in author ? author.guestName : null;
  const rows = (await db`
    INSERT INTO feedback_item (
      path, viewport_width, selector, text_snippet, anchor_x, anchor_y,
      shapes, last_rect, comment, user_id, user_label, guest_name
    ) VALUES (
      ${item.path}, ${item.viewportWidth}, ${item.selector}, ${item.textSnippet},
      ${item.anchorX}, ${item.anchorY},
      ${JSON.stringify(item.shapes)}::text::jsonb,
      ${JSON.stringify(item.lastRect)}::text::jsonb,
      ${item.comment}, ${userId}, ${userLabel}, ${guestName}
    )
    RETURNING *
  `) as Row[];
  return toItem(rows[0] as Row);
};

/** The open items on one page, oldest first, so pin numbers stay stable. */
export const openItemsForPath = async (
  db: SQL,
  path: string,
): Promise<FeedbackItem[]> => {
  const rows = (await db`
    SELECT * FROM feedback_item
    WHERE path = ${path} AND status = 'open'
    ORDER BY id
    LIMIT 200
  `) as Row[];
  return rows.map(toItem);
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
  return rows.map(toItem);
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
