import type { SQL } from "bun";

// Threads: replies and status changes on each item, and what each person has
// seen. A fork adds this as its own migration, after the general-notes one.
//
// It only adds tables and columns, so code from before it keeps working while
// a deploy rolls out.
//
// No transaction here: Billet's migration runner already wraps each migration
// in one, and a nested BEGIN would fail.

export const up = async (db: SQL): Promise<void> => {
  // One row per reply or status change, in thread order (by id). The item's
  // own comment stays on feedback_item and is the thread's first message.
  await db`
    CREATE TABLE feedback_entry (
      id BIGSERIAL PRIMARY KEY,
      item_id BIGINT NOT NULL REFERENCES feedback_item (id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      body TEXT,
      status TEXT,
      user_id TEXT,
      user_label TEXT,
      guest_name TEXT,
      -- sha256 of a guest's session id, as on feedback_item.
      session_hash TEXT,
      -- Written from the admin, or by a platform admin in the panel.
      by_admin BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      -- When it went out in a digest email; null until it has.
      notified_at TIMESTAMPTZ,
      CONSTRAINT feedback_entry_kind_check CHECK (
        (kind = 'reply' AND body IS NOT NULL AND status IS NULL)
        OR (kind = 'status' AND body IS NULL
          AND status IN ('open', 'resolved', 'wont_fix'))
      )
    )
  `;
  await db`CREATE INDEX idx_feedback_entry_item ON feedback_entry (item_id, id)`;
  await db`
    CREATE INDEX idx_feedback_entry_unnotified ON feedback_entry (id)
    WHERE notified_at IS NULL
  `;

  // When each person last looked at the panel: "u:<user id>" or
  // "s:<session hash>". Drives "since your last visit".
  await db`
    CREATE TABLE feedback_seen (
      viewer TEXT PRIMARY KEY,
      seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    ALTER TABLE feedback_item
      -- When it left 'open'; null while open. Orders the Done tab.
      ADD COLUMN closed_at TIMESTAMPTZ,
      -- The latest reply or status change. Orders the admin inbox.
      ADD COLUMN last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      -- When an admin last opened it in the inbox: activity after this is new.
      ADD COLUMN admin_seen_at TIMESTAMPTZ
  `;
  // Existing rows: closed when they were last changed, and already seen, so
  // the inbox doesn't light up with the whole backlog.
  await db`
    UPDATE feedback_item SET
      closed_at = CASE WHEN status = 'open' THEN NULL ELSE updated_at END,
      last_activity_at = updated_at,
      admin_seen_at = updated_at
  `;
  await db`
    CREATE INDEX idx_feedback_item_closed ON feedback_item (closed_at DESC)
    WHERE status <> 'open'
  `;
  await db`
    CREATE INDEX idx_feedback_item_activity
    ON feedback_item (last_activity_at DESC)
  `;
};

/** Deletes every reply, status change and "last seen" time. */
export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS feedback_entry`;
  await db`DROP TABLE IF EXISTS feedback_seen`;
  await db`DROP INDEX IF EXISTS idx_feedback_item_closed`;
  await db`DROP INDEX IF EXISTS idx_feedback_item_activity`;
  await db`
    ALTER TABLE IF EXISTS feedback_item
      DROP COLUMN IF EXISTS closed_at,
      DROP COLUMN IF EXISTS last_activity_at,
      DROP COLUMN IF EXISTS admin_seen_at
  `;
};
