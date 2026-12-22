import type { SQL } from "bun";

// The daily update for the people who left feedback: which replies and status
// changes each author has been told about, and who has stopped the emails. A
// fork adds this as its own migration, after the threads one.
//
// It only adds tables, so code from before it keeps working while a deploy
// rolls out.
//
// No transaction here: Billet's migration runner already wraps each migration
// in one, and a nested BEGIN would fail.

export const up = async (db: SQL): Promise<void> => {
  // One row per entry its item's author has been emailed about.
  await db`
    CREATE TABLE feedback_told (
      entry_id BIGINT PRIMARY KEY
        REFERENCES feedback_entry (id) ON DELETE CASCADE,
      told_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  // What exists already counts as told, so turning the emails on doesn't send
  // everyone last week's news.
  await db`INSERT INTO feedback_told (entry_id) SELECT id FROM feedback_entry`;

  // One row per person who has been emailed. `viewer` is "u:<user id>", as in
  // feedback_seen. The token is in the link that stops the emails: it can do
  // that and nothing else.
  await db`
    CREATE TABLE feedback_subscriber (
      viewer TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      stopped_at TIMESTAMPTZ
    )
  `;
};

/** Forgets who has stopped the emails, as well as what has been sent. */
export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS feedback_told`;
  await db`DROP TABLE IF EXISTS feedback_subscriber`;
};
