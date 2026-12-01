import type { SQL } from "bun";

// One table, and it alters nothing else. `user_id` holds the fork's user id as
// text with no foreign key, so this migration runs on any Billet fork whatever
// its users table looks like, and dropping the table cannot touch account data.
//
// No transaction here: Billet's migration runner already wraps each migration
// in one, and a nested BEGIN would fail.

export const up = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE feedback_item (
      id BIGSERIAL PRIMARY KEY,
      path TEXT NOT NULL,
      viewport_width INTEGER NOT NULL,
      selector TEXT NOT NULL,
      text_snippet TEXT NOT NULL DEFAULT '',
      anchor_x DOUBLE PRECISION NOT NULL,
      anchor_y DOUBLE PRECISION NOT NULL,
      shapes JSONB NOT NULL DEFAULT '[]'::jsonb,
      last_rect JSONB NOT NULL,
      comment TEXT NOT NULL,
      user_id TEXT,
      user_label TEXT,
      guest_name TEXT,
      -- sha256 of a guest's session id, so they can edit their own items from
      -- the same browser. Never the raw id.
      session_hash TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      edited_at TIMESTAMPTZ,
      CONSTRAINT feedback_item_status_check
        CHECK (status IN ('open', 'resolved', 'wont_fix')),
      CONSTRAINT feedback_item_author_check
        CHECK ((user_id IS NULL) <> (guest_name IS NULL))
    )
  `;
  await db`CREATE INDEX idx_feedback_item_path_status ON feedback_item (path, status)`;
  await db`CREATE INDEX idx_feedback_item_created_at ON feedback_item (created_at DESC)`;
};

export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS feedback_item`;
};
