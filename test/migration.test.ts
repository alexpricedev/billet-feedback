import { beforeAll, describe, expect, test } from "bun:test";
import { down, up } from "../src/migration";
import { db, resetSchema } from "./helpers";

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
      "idx_feedback_item_created_at",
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
    await down(db);
    await down(db);
    const [table] = await db`SELECT to_regclass('feedback_item') AS name`;
    expect(table.name).toBeNull();
    await up(db);
  });
});
