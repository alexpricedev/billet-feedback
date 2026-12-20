import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import {
  createDigest,
  type DigestConfig,
  type DigestEmail,
  renderDigest,
} from "../src/digest";
import { down, up } from "../src/migration";
import { up as upDigest } from "../src/migration-digest";
import { insertItem, setStatus } from "../src/store";
import { item, newFeedback } from "./fixtures";
import { guarded, resetSchema, truncate } from "./helpers";

const ADMIN_URL = "https://staging.example.test/admin/feedback";

const add = (comment: string, path = "/pricing") =>
  insertItem(guarded, newFeedback({ comment, path }), {
    guestName: "Sam",
    sessionHash: "h",
  });

const setup = (overrides: Partial<DigestConfig> = {}) => {
  const sent: DigestEmail[] = [];
  const digest = createDigest({
    db: guarded,
    send: async (email) => {
      sent.push(email);
    },
    adminUrl: ADMIN_URL,
    appName: "Acme",
    enabled: () => true,
    recipients: () => ["alex@example.test", "bea@example.test"],
    ...overrides,
  });
  return { digest, sent };
};

describe("renderDigest", () => {
  const options = { appName: "Acme", adminUrl: ADMIN_URL };

  test("counts the items and groups them by page", () => {
    const email = renderDigest(
      [
        item({ id: 3, path: "/pricing", comment: "Too big" }),
        item({ id: 4, path: "/", comment: "Wrong logo" }),
        item({ id: 5, path: "/pricing", comment: "Typo" }),
      ],
      options,
    );
    expect(email.subject).toBe("3 new feedback items on Acme");
    expect(email.text).toStartWith(
      "3 new feedback items on 2 pages since the last digest.",
    );
    // Pages sorted by path, items within a page by the order given.
    expect(email.text.indexOf("/ (1)")).toBeLessThan(
      email.text.indexOf("/pricing (2)"),
    );
    expect(email.text).toContain("#3 Sam (not signed in): Too big");
    expect(email.text).toContain(`${ADMIN_URL}?path=%2Fpricing`);
    expect(email.html).toContain(`href="${ADMIN_URL}?path=%2Fpricing"`);
  });

  test("says item, not items, for one", () => {
    expect(renderDigest([item()], options).subject).toBe(
      "1 new feedback item on Acme",
    );
  });

  test("escapes what reviewers typed", () => {
    const email = renderDigest(
      [
        item({
          comment: '<img src=x onerror="alert(1)">',
          author: { name: "<b>Eve</b>", verified: false },
        }),
      ],
      options,
    );
    expect(email.html).not.toContain("<img");
    expect(email.html).not.toContain("<b>Eve");
    expect(email.html).toContain(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
    );
  });

  test("shortens long comments and keeps the subject on one line", () => {
    const email = renderDigest([item({ comment: "word ".repeat(200) })], {
      ...options,
      appName: "Acme\r\nBcc: someone@example.test",
    });
    expect(email.subject).not.toMatch(/[\r\n]/);
    const line = email.text.split("\n").find((l) => l.includes("#12"));
    expect(line?.length).toBeLessThan(330);
    expect(line).toEndWith("…");
  });
});

describe("digest runs", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  test("sends the new items to every recipient, then nothing until more arrive", async () => {
    const { digest, sent } = setup();
    await add("First");
    await add("Second", "/");

    expect(await digest.run()).toEqual({
      sent: true,
      items: 2,
      recipients: 2,
    });
    expect(sent.map((e) => e.to)).toEqual([
      "alex@example.test",
      "bea@example.test",
    ]);
    expect(sent[0]?.text).toContain("First");
    expect(sent[0]?.text).toContain("Second");

    expect(await digest.run()).toEqual({ sent: false, reason: "nothing_new" });

    await add("Third");
    sent.length = 0;
    expect(await digest.run()).toMatchObject({ sent: true, items: 1 });
    expect(sent[0]?.text).toContain("Third");
    expect(sent[0]?.text).not.toContain("First");
  });

  test("a failed send loses nothing: the items go in the next digest", async () => {
    let fail = true;
    const sent: DigestEmail[] = [];
    const { digest } = setup({
      send: async (email) => {
        if (fail) throw new Error("provider down");
        sent.push(email);
      },
    });
    await add("Keep me");

    let error = "";
    try {
      await digest.run();
    } catch (err) {
      error = String(err);
    }
    expect(error).toContain("provider down");

    fail = false;
    expect(await digest.run()).toMatchObject({ sent: true, items: 1 });
    expect(sent[0]?.text).toContain("Keep me");
  });

  test("leaves out items closed before it went out, without sending them later", async () => {
    const { digest, sent } = setup();
    const done = await add("Already fixed");
    await setStatus(guarded, done.id, "resolved");
    expect(await digest.run()).toEqual({ sent: false, reason: "nothing_new" });

    await add("Still open");
    expect(await digest.run()).toMatchObject({ sent: true, items: 1 });
    expect(sent[0]?.text).not.toContain("Already fixed");
  });

  test("sends nothing when off or with nobody to send to", async () => {
    await add("Hello");
    const off = setup({ enabled: () => false });
    expect(await off.digest.run()).toEqual({ sent: false, reason: "disabled" });
    const nobody = setup({ recipients: () => [] });
    expect(await nobody.digest.run()).toEqual({
      sent: false,
      reason: "no_recipients",
    });
    expect(off.sent.length + nobody.sent.length).toBe(0);
  });

  test("reads a lazy app name and admin URL when it runs, not when it's made", async () => {
    let appName = "Not yet";
    const { digest, sent } = setup({
      recipients: () => ["alex@example.test"],
      appName: () => appName,
      adminUrl: () => ADMIN_URL,
    });
    appName = "Acme";
    await add("Hello");
    await digest.run();
    expect(sent[0]?.subject).toBe("1 new feedback item on Acme");
  });

  test("offers a JOBS entry: 17:00 UK time unless told otherwise, never at boot", () => {
    const { digest } = setup();
    expect(digest.job).toMatchObject({
      name: "feedback digest",
      schedule: "0 17 * * *",
      timeZone: "Europe/London",
    });
    expect("atBoot" in digest.job).toBe(false);
    expect(digest.job.run).toBe(digest.run);
    const weekdays = setup({ schedule: "0 18 * * 1-5", timeZone: "UTC" });
    expect(weekdays.digest.job).toMatchObject({
      schedule: "0 18 * * 1-5",
      timeZone: "UTC",
    });
  });

  test("two instances firing together send one email between them", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = setup({
      recipients: () => ["alex@example.test"],
      send: async () => {
        await gate;
      },
    });
    const second = setup({ recipients: () => ["alex@example.test"] });
    await add("Once only");

    const firstRun = first.digest.run();
    // Give the first run time to take the lock and reach send.
    await Bun.sleep(100);
    expect(await second.digest.run()).toEqual({ sent: false, reason: "busy" });
    release();
    expect(await firstRun).toMatchObject({ sent: true, items: 1 });
    expect(second.sent).toEqual([]);
  });
});

describe("digest migration", () => {
  test("marks the existing backlog as sent, so the first digest isn't all of it", async () => {
    // A connection for each side of the migration. A connection keeps its
    // `RETURNING *` statements prepared, and Postgres refuses to reuse one once
    // the row shape changes. An app migrates at boot, before any is prepared.
    const connect = () =>
      new SQL(process.env.DATABASE_URL as string, { max: 1 });
    const addOn = (sql: SQL, comment: string) =>
      insertItem(sql, newFeedback({ comment }), {
        guestName: "Sam",
        sessionHash: "h",
      });

    const before = connect();
    try {
      await down(before);
      await up(before);
      await addOn(before, "Old");
      await upDigest(before);
    } finally {
      await before.close();
    }

    const after = connect();
    try {
      await addOn(after, "New");
      const { digest, sent } = setup({
        db: after,
        recipients: () => ["alex@example.test"],
      });
      expect(await digest.run()).toMatchObject({ sent: true, items: 1 });
      expect(sent[0]?.text).toContain("New");
      expect(sent[0]?.text).not.toContain("Old");
    } finally {
      await after.close();
    }
  });
});
