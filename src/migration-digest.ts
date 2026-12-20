import type { SQL } from "bun";

// The daily digest's bookkeeping: `notified_at` says when an item went out in
// a digest email, and is null until it has. A fork adds this as its own
// migration after the one that created `feedback_item`.
//
// Rows that exist when the column arrives are marked as already sent, so
// turning the digest on doesn't email the whole backlog the first evening.
//
// No transaction here: Billet's migration runner already wraps each migration
// in one, and a nested BEGIN would fail.

export const up = async (db: SQL): Promise<void> => {
  await db`ALTER TABLE feedback_item ADD COLUMN notified_at TIMESTAMPTZ`;
  await db`UPDATE feedback_item SET notified_at = created_at`;
  await db`
    CREATE INDEX idx_feedback_item_unnotified ON feedback_item (id)
    WHERE notified_at IS NULL
  `;
};

export const down = async (db: SQL): Promise<void> => {
  await db`DROP INDEX IF EXISTS idx_feedback_item_unnotified`;
  await db`ALTER TABLE feedback_item DROP COLUMN IF EXISTS notified_at`;
};
