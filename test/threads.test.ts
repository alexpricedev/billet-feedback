import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { down, up } from "../src/migration";
import { up as upDigest } from "../src/migration-digest";
import { up as upGeneral } from "../src/migration-general";
import { down as downThreads, up as upThreads } from "../src/migration-threads";
import { down as downUpdates } from "../src/migration-updates";
import {
  addToThread,
  closedItems,
  deleteOwnItem,
  inboxCounts,
  insertItem,
  listInbox,
  markAdminSeen,
  markSeen,
  seenAt,
  setStatus,
  threadFor,
  threadSummaries,
  updateOwnItem,
  viewerKey,
  withSummaries,
} from "../src/store";
import { newFeedback, newGeneral } from "./fixtures";
import { db, guarded, resetSchema, truncate } from "./helpers";

const guest = { guestName: "Sam", sessionHash: "h-sam" };
const sam = { ...guest, admin: false };
const alex = { userId: "u-alex", userLabel: "Alex", admin: true };

describe("threads migration", () => {
  beforeAll(resetSchema);

  test("existing rows get closed_at and count as seen; down removes it all", async () => {
    // A connection for each side: Postgres won't reuse a prepared
    // `RETURNING *` once the row shape changes.
    const connect = () =>
      new SQL(process.env.DATABASE_URL as string, { max: 1 });
    const before = connect();
    try {
      await downUpdates(before);
      await downThreads(before);
      await down(before);
      await up(before);
      await upDigest(before);
      await upGeneral(before);
      await before`
        INSERT INTO feedback_item (kind, path, viewport_width, comment, guest_name, status)
        VALUES ('general', '/', 1, 'open one', 'Sam', 'open'),
               ('general', '/', 1, 'done one', 'Sam', 'resolved')`;
      await upThreads(before);
      const rows = await before`
        SELECT comment, closed_at, updated_at, last_activity_at, admin_seen_at
        FROM feedback_item ORDER BY id`;
      expect(rows[0].closed_at).toBeNull();
      expect(rows[1].closed_at).toEqual(rows[1].updated_at);
      expect(rows[1].last_activity_at).toEqual(rows[1].updated_at);
      expect(rows[0].admin_seen_at).toEqual(rows[0].updated_at);

      await downUpdates(before);
      await downThreads(before);
      await downUpdates(before);
      await downThreads(before);
      const [entry] =
        await before`SELECT to_regclass('feedback_entry') AS name`;
      expect(entry.name).toBeNull();
      const [column] = await before`
        SELECT 1 AS present FROM information_schema.columns
        WHERE table_name = 'feedback_item' AND column_name = 'closed_at'`;
      expect(column).toBeUndefined();
    } finally {
      await before.close();
    }
    await resetSchema();
  });

  test("an entry is a reply with a body or a status with a known status", async () => {
    await truncate();
    const note = await insertItem(db, newGeneral(), guest);
    const bad = async (q: PromiseLike<unknown>) => {
      try {
        await q;
        return "";
      } catch (err) {
        return String(err);
      }
    };
    expect(
      await bad(
        db`INSERT INTO feedback_entry (item_id, kind) VALUES (${note.id}, 'reply')`,
      ),
    ).toMatch(/feedback_entry_kind_check/);
    expect(
      await bad(
        db`INSERT INTO feedback_entry (item_id, kind, status) VALUES (${note.id}, 'status', 'done')`,
      ),
    ).toMatch(/feedback_entry_kind_check/);
  });
});

describe("threads", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  test("a reply goes in the thread and moves the item's activity on", async () => {
    const pin = await insertItem(guarded, newFeedback(), guest);
    const added = await addToThread(guarded, pin.id, alex, {
      body: "Fixed on staging. Can you check?",
    });
    expect(added).toHaveLength(1);
    expect(added?.[0]).toMatchObject({
      kind: "reply",
      itemId: pin.id,
      body: "Fixed on staging. Can you check?",
      author: { name: "Alex", verified: true, admin: true },
    });
    const thread = await threadFor(guarded, pin.id);
    expect(thread?.item.status).toBe("open");
    expect(thread?.entries.map((e) => e.kind)).toEqual(["reply"]);
    expect(
      Date.parse(thread?.item.lastActivityAt ?? "") >=
        Date.parse(pin.lastActivityAt),
    ).toBe(true);
  });

  test("reply and resolve: the reply first, then the status, and closed_at is set", async () => {
    const pin = await insertItem(guarded, newFeedback(), guest);
    const added = await addToThread(guarded, pin.id, alex, {
      body: "Done.",
      status: "resolved",
    });
    expect(added?.map((e) => e.kind)).toEqual(["reply", "status"]);
    const thread = await threadFor(guarded, pin.id);
    expect(thread?.item.status).toBe("resolved");
    expect(thread?.item.closedAt).not.toBeNull();

    // Reopening with a reply clears closed_at again.
    const reopened = await addToThread(guarded, pin.id, sam, {
      body: "The checkout total is still wrong.",
      status: "open",
    });
    expect(reopened?.map((e) => e.kind)).toEqual(["reply", "status"]);
    expect(reopened?.[1]).toMatchObject({
      status: "open",
      author: { name: "Sam", verified: false, admin: false },
    });
    const after = await threadFor(guarded, pin.id);
    expect(after?.item.closedAt).toBeNull();
    expect(after?.entries).toHaveLength(4);
  });

  test("a status the item already has adds nothing", async () => {
    const pin = await insertItem(guarded, newFeedback(), guest);
    expect(
      await addToThread(guarded, pin.id, alex, { status: "open" }),
    ).toEqual([]);
    expect((await threadFor(guarded, pin.id))?.entries).toEqual([]);
  });

  test("a missing item gives null, and adds nothing", async () => {
    expect(await addToThread(guarded, 999, alex, { body: "Hi" })).toBeNull();
    expect(await threadFor(guarded, 999)).toBeNull();
    const [count] = await db`SELECT count(*)::int AS n FROM feedback_entry`;
    expect(count.n).toBe(0);
  });

  test("the admin's status form records an event, with or without a user", async () => {
    const pin = await insertItem(guarded, newFeedback(), guest);
    expect(await setStatus(guarded, pin.id, "wont_fix")).toBe(true);
    const thread = await threadFor(guarded, pin.id);
    expect(thread?.entries[0]).toMatchObject({
      kind: "status",
      status: "wont_fix",
      author: { name: "Admin", admin: true },
    });
    expect(await setStatus(guarded, 999, "resolved")).toBe(false);
  });

  test("summaries count replies and give the latest entry", async () => {
    const a = await insertItem(guarded, newFeedback(), guest);
    const b = await insertItem(guarded, newGeneral(), guest);
    await addToThread(guarded, a.id, alex, { body: "One" });
    await addToThread(guarded, a.id, sam, { body: "Two" });
    await addToThread(guarded, a.id, alex, { status: "resolved" });
    const summaries = await threadSummaries(guarded, [a.id, b.id]);
    expect(summaries.get(a.id)?.replies).toBe(2);
    expect(summaries.get(a.id)?.last).toMatchObject({
      kind: "status",
      status: "resolved",
    });
    expect(summaries.get(b.id)).toEqual({ replies: 0, last: null });
    expect(await threadSummaries(guarded, [])).toEqual(new Map());

    const [withThread] = await withSummaries(guarded, [b]);
    expect(withThread?.thread).toEqual({ replies: 0, last: null });
  });

  test("closed items come most recently closed first, from every page", async () => {
    const first = await insertItem(guarded, newFeedback({ path: "/a" }), guest);
    const second = await insertItem(guarded, newGeneral({ path: "/b" }), guest);
    await insertItem(guarded, newFeedback({ path: "/c" }), guest);
    await setStatus(guarded, second.id, "resolved");
    await setStatus(guarded, first.id, "wont_fix");
    const closed = await closedItems(guarded);
    expect(closed.map((i) => i.id)).toEqual([first.id, second.id]);
    expect(await closedItems(guarded, null, 1)).toHaveLength(1);
  });

  test("last seen is kept per person, and an admin's per item", async () => {
    expect(viewerKey(null)).toBeNull();
    expect(viewerKey({ userId: "u1", sessionHash: "h" })).toBe("u:u1");
    expect(viewerKey({ userId: null, sessionHash: "h" })).toBe("s:h");

    expect(await seenAt(guarded, "s:h")).toBeNull();
    await markSeen(guarded, "s:h");
    const first = await seenAt(guarded, "s:h");
    expect(first).toBeInstanceOf(Date);
    await Bun.sleep(5);
    await markSeen(guarded, "s:h");
    expect(
      ((await seenAt(guarded, "s:h"))?.getTime() ?? 0) >
        (first?.getTime() ?? 0),
    ).toBe(true);

    const pin = await insertItem(guarded, newFeedback(), guest);
    await markAdminSeen(guarded, pin.id);
    const [row] =
      await db`SELECT admin_seen_at FROM feedback_item WHERE id = ${pin.id}`;
    expect(row.admin_seen_at).toBeInstanceOf(Date);
  });

  test("an author can't change or delete an item once someone has replied", async () => {
    const owner = { userId: null, sessionHash: "h-sam" };
    const pin = await insertItem(guarded, newFeedback(), guest);
    // A status change alone (reopened) doesn't lock it.
    await setStatus(guarded, pin.id, "resolved");
    await setStatus(guarded, pin.id, "open");
    const change = {
      id: pin.id,
      comment: "Changed",
      shapes: [],
      lastRect: null,
    };
    expect(await updateOwnItem(guarded, owner, change)).not.toBeNull();

    await addToThread(guarded, pin.id, alex, { body: "On it." });
    expect(await updateOwnItem(guarded, owner, change)).toBeNull();
    expect(await deleteOwnItem(guarded, owner, pin.id)).toBe(false);
    const thread = await threadFor(guarded, pin.id);
    expect(thread?.entries.some((e) => e.kind === "reply")).toBe(true);
  });

  test("New replies lists only open items", async () => {
    const open = await insertItem(guarded, newFeedback(), guest);
    const done = await insertItem(guarded, newFeedback(), guest);
    await markAdminSeen(guarded, open.id);
    await markAdminSeen(guarded, done.id);
    await Bun.sleep(5);
    await addToThread(guarded, open.id, sam, { body: "Still wrong." });
    // The author marking their own item done writes a non-admin entry.
    await addToThread(guarded, done.id, sam, { status: "resolved" });
    const rows = await listInbox(guarded, { view: "replies" });
    expect(rows.map((r) => r.item.id)).toEqual([open.id]);
    expect((await inboxCounts(guarded)).replies).toBe(1);
  });

  test("deleting an item deletes its thread", async () => {
    const pin = await insertItem(guarded, newFeedback(), guest);
    await addToThread(guarded, pin.id, alex, { body: "Hi" });
    await db`DELETE FROM feedback_item WHERE id = ${pin.id}`;
    const [count] = await db`SELECT count(*)::int AS n FROM feedback_entry`;
    expect(count.n).toBe(0);
  });
});
