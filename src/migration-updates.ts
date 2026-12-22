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

  // One row per address that has been emailed, kept as a hash. The token is
  // in the link that stops the emails: it can do that and nothing else. By
  // address and not by person, because one inbox can be behind an account and
  // several guest sessions, and stopping has to stop them all.
  await db`
    CREATE TABLE feedback_address (
      address_hash TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      stopped_at TIMESTAMPTZ
    )
  `;

  // One row per guest who has asked for the emails. `viewer` is
  // "s:<session hash>", as in feedback_seen. A signed-in person's address is
  // never stored: the app looks it up.
  await db`
    CREATE TABLE feedback_subscriber (
      viewer TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      -- A guest's address, once they've confirmed it from that inbox.
      email TEXT,
      -- One they've typed and not confirmed yet. Nothing is sent to it but
      -- the confirmation.
      pending_email TEXT,
      confirm_token TEXT UNIQUE,
      confirm_sent_at TIMESTAMPTZ
    )
  `;

  // Confirmation emails sent, to limit how many one address or one guest can
  // cause. The address is kept as a hash, and rows go after a day.
  await db`
    CREATE TABLE feedback_confirmation (
      id BIGSERIAL PRIMARY KEY,
      address_hash TEXT NOT NULL,
      viewer TEXT NOT NULL,
      sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
};

/** Forgets guests' addresses and who has stopped the emails. */
export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS feedback_told`;
  await db`DROP TABLE IF EXISTS feedback_address`;
  await db`DROP TABLE IF EXISTS feedback_subscriber`;
  await db`DROP TABLE IF EXISTS feedback_confirmation`;
};
