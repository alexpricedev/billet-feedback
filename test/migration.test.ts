import { beforeAll, describe, expect, test } from "bun:test";
import { down } from "../src/migration";
import { down as downGeneral, up as upGeneral } from "../src/migration-general";
import { down as downThreads } from "../src/migration-threads";
import { down as downUpdates } from "../src/migration-updates";
import { insertItem, openGeneralNotes, openItemsForPath } from "../src/store";
import { newFeedback, newGeneral } from "./fixtures";
import { db, resetSchema, truncate } from "./helpers";

// Bun's SQL query is a thenable, not a Promise, and `expect().rejects` waits
// on it forever; read the error out directly instead.
const failure = async (query: PromiseLike<unknown>): Promise<string> => {
  try {
    await query;
    return "";
  } catch (err) {
    return String(err);
  }
};

describe("migration", () => {
  beforeAll(resetSchema);

  test("creates feedback_item with its indexes", async () => {
    const [table] = await db`SELECT to_regclass('feedback_item') AS name`;
    expect(table.name).toBe("feedback_item");
    const indexes = await db`
      SELECT indexname FROM pg_indexes WHERE tablename = 'feedback_item'
      ORDER BY indexname`;
    expect(indexes.map((r: { indexname: string }) => r.indexname)).toEqual([
      "feedback_item_pkey",
      "idx_feedback_item_activity",
      "idx_feedback_item_closed",
      "idx_feedback_item_created_at",
      "idx_feedback_item_general_open",
      "idx_feedback_item_path_status",
      "idx_feedback_item_unnotified",
    ]);
  });

  test("refuses an unknown status", async () => {
    expect(
      await failure(
        db`INSERT INTO feedback_item (path, viewport_width, selector, anchor_x, anchor_y, last_rect, comment, guest_name, status)
         VALUES ('/', 1, 'body', 0, 0, '{}'::jsonb, 'x', 'Sam', 'closed')`,
      ),
    ).toMatch(/feedback_item_status_check/);
  });

  test("needs exactly one of a user or a guest name", async () => {
    expect(
      await failure(
        db`INSERT INTO feedback_item (path, viewport_width, selector, anchor_x, anchor_y, last_rect, comment)
         VALUES ('/', 1, 'body', 0, 0, '{}'::jsonb, 'x')`,
      ),
    ).toMatch(/feedback_item_author_check/);
    expect(
      await failure(
        db`INSERT INTO feedback_item (path, viewport_width, selector, anchor_x, anchor_y, last_rect, comment, user_id, guest_name)
         VALUES ('/', 1, 'body', 0, 0, '{}'::jsonb, 'x', 'u1', 'Sam')`,
      ),
    ).toMatch(/feedback_item_author_check/);
  });

  test("down drops the table and is safe to run twice", async () => {
    await downUpdates(db);
    await downThreads(db);
    await down(db);
    await down(db);
    const [table] = await db`SELECT to_regclass('feedback_item') AS name`;
    expect(table.name).toBeNull();
    await resetSchema();
  });
});

describe("general notes migration", () => {
  beforeAll(resetSchema);

  const guest = { guestName: "Sam", sessionHash: "h" };

  test("a general note needs no element, and a pin still does", async () => {
    await truncate();
    const note = await insertItem(db, newGeneral(), guest);
    expect(note).toMatchObject({ kind: "general", path: "/about" });
    expect("selector" in note).toBe(false);
    expect(
      await failure(
        db`INSERT INTO feedback_item (kind, path, viewport_width, comment, guest_name)
         VALUES ('pin', '/', 1, 'x', 'Sam')`,
      ),
    ).toMatch(/feedback_item_pin_check/);
    expect(
      await failure(
        db`INSERT INTO feedback_item (kind, path, viewport_width, comment, guest_name)
         VALUES ('sticky', '/', 1, 'x', 'Sam')`,
      ),
    ).toMatch(/feedback_item_kind_check/);
  });

  test("notes show on every page; pins only on their own", async () => {
    await truncate();
    await insertItem(db, newFeedback({ path: "/pricing" }), guest);
    await insertItem(db, newGeneral({ path: "/pricing" }), guest);
    await insertItem(db, newGeneral({ path: "/about" }), guest);
    const pins = await openItemsForPath(db, "/pricing");
    expect(pins.map((p) => p.kind)).toEqual(["pin"]);
    const notes = await openGeneralNotes(db);
    expect(notes.map((n) => n.path)).toEqual(["/pricing", "/about"]);
    expect(await openItemsForPath(db, "/about")).toEqual([]);
  });

  test("past 200 open notes, the newest 200 show, oldest first", async () => {
    await truncate();
    await db`
      INSERT INTO feedback_item (kind, path, viewport_width, comment, guest_name)
      SELECT 'general', '/', 1, 'note ' || n, 'Sam' FROM generate_series(1, 205) AS n`;
    const notes = await openGeneralNotes(db);
    expect(notes).toHaveLength(200);
    expect(notes[0]?.comment).toBe("note 6");
    expect(notes.at(-1)?.comment).toBe("note 205");
  });

  test("rows from before it are pins; down drops general notes and runs twice", async () => {
    await truncate();
    await downGeneral(db);
    await db`
      INSERT INTO feedback_item (path, viewport_width, selector, anchor_x, anchor_y, last_rect, comment, guest_name)
      VALUES ('/', 1, 'body', 0, 0, '{}'::jsonb, 'old', 'Sam')`;
    await upGeneral(db);
    const [old] = await db`SELECT kind FROM feedback_item`;
    expect(old.kind).toBe("pin");

    await db`
      INSERT INTO feedback_item (kind, path, viewport_width, comment, guest_name)
      VALUES ('general', '/', 1, 'note', 'Sam')`;
    await downGeneral(db);
    await downGeneral(db);
    const left = await db`SELECT comment FROM feedback_item`;
    expect(left.map((r: { comment: string }) => r.comment)).toEqual(["old"]);
    await resetSchema();
  });
});
