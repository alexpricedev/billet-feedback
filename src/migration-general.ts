import type { SQL } from "bun";

// General notes: feedback that isn't about one spot on the page. `kind` says
// which an item is, and the columns that say where a pin points become
// optional, for general notes only. A fork adds this as its own migration,
// after the one that created `feedback_item`.
//
// Every row that exists when this runs is a pin, which the default gives it.
//
// No transaction here: Billet's migration runner already wraps each migration
// in one, and a nested BEGIN would fail.

export const up = async (db: SQL): Promise<void> => {
  await db`
    ALTER TABLE feedback_item
      ADD COLUMN kind TEXT NOT NULL DEFAULT 'pin',
      ALTER COLUMN selector DROP NOT NULL,
      ALTER COLUMN anchor_x DROP NOT NULL,
      ALTER COLUMN anchor_y DROP NOT NULL,
      ALTER COLUMN last_rect DROP NOT NULL,
      ADD CONSTRAINT feedback_item_kind_check
        CHECK (kind IN ('pin', 'general')),
      ADD CONSTRAINT feedback_item_pin_check
        CHECK (
          kind = 'general' OR (
            selector IS NOT NULL AND anchor_x IS NOT NULL
            AND anchor_y IS NOT NULL AND last_rect IS NOT NULL
          )
        )
  `;
  // The panel lists every open general note, on whichever page it is opened.
  await db`
    CREATE INDEX idx_feedback_item_general_open ON feedback_item (id)
    WHERE kind = 'general' AND status = 'open'
  `;
};

/** Deletes every general note: a pin's columns can't be empty again until they're gone. */
export const down = async (db: SQL): Promise<void> => {
  await db`DROP INDEX IF EXISTS idx_feedback_item_general_open`;
  const [column] = (await db`
    SELECT 1 AS present FROM information_schema.columns
    WHERE table_name = 'feedback_item' AND column_name = 'kind'
  `) as { present: number }[];
  if (!column) return;
  await db`DELETE FROM feedback_item WHERE kind = 'general'`;
  await db`
    ALTER TABLE feedback_item
      DROP CONSTRAINT IF EXISTS feedback_item_pin_check,
      DROP CONSTRAINT IF EXISTS feedback_item_kind_check,
      DROP COLUMN kind,
      ALTER COLUMN selector SET NOT NULL,
      ALTER COLUMN anchor_x SET NOT NULL,
      ALTER COLUMN anchor_y SET NOT NULL,
      ALTER COLUMN last_rect SET NOT NULL
  `;
};
