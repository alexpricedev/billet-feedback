import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import {
  createDigest,
  type DigestConfig,
  type DigestEmail,
  renderDigest,
} from "../src/digest";
import { MAX_EMAIL_BYTES } from "../src/email";
import { down, up } from "../src/migration";
import { up as upDigest } from "../src/migration-digest";
import { up as upGeneral } from "../src/migration-general";
import { down as downThreads, up as upThreads } from "../src/migration-threads";
import { down as downUpdates } from "../src/migration-updates";
import { addToThread, insertItem, setStatus } from "../src/store";
import { generalItem, item, newFeedback } from "./fixtures";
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
    expect(email.subject).toBe("3 new comments on Acme");
    expect(email.text).toStartWith(
      "3 new comments\nNew on Acme since the last email.",
    );
    // Pages sorted by path, items within a page by the order given.
    expect(email.text.indexOf("Home page (1)")).toBeLessThan(
      email.text.indexOf("/pricing (2)"),
    );
    expect(email.text).toContain("#3 Sam (guest): Too big");
    expect(email.text).toContain(`${ADMIN_URL}?path=%2Fpricing`);
    expect(email.html).toContain(`href="${ADMIN_URL}?path=%2Fpricing"`);
  });

  test("puts general notes in a group of their own, saying where each was written", () => {
    const email = renderDigest(
      [generalItem({ id: 7, path: "/about", comment: "Add an FAQ" })],
      options,
    );
    expect(email.text).toContain("General notes (1)");
    expect(email.text).toContain(
      "#7 Sam (guest), written on /about: Add an FAQ",
    );
    expect(email.html).toContain(`href="${ADMIN_URL}?view=general"`);
    expect(email.html).toContain("written on /about");
  });

  test("lists at most 20 items and counts the rest", () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      item({ id: i + 1, comment: `Comment ${i + 1}` }),
    );
    const email = renderDigest(many, options);
    expect(email.subject).toBe("60 new comments on Acme");
    expect(email.text).toContain("#20 ");
    expect(email.text).not.toContain("#21 ");
    expect(email.text).toContain("…and 40 more in the inbox.");
    expect(email.html).toContain("…and 40 more in the inbox.");
  });

  test("stays under Gmail's limit, and says when replies are left out", () => {
    const long = `it's "<b>" `.repeat(40);
    const many = Array.from({ length: 60 }, (_, i) =>
      item({ id: i + 1, comment: long }),
    );
    const entries = Array.from({ length: 5 }, (_, i) => ({
      id: i + 1,
      itemId: 1,
      kind: "reply" as const,
      body: long,
      author: { name: "Sam", verified: false, admin: false },
      createdAt: "2026-12-01T10:00:00.000Z",
    }));
    const email = renderDigest(
      many,
      options,
      many.map((i) => ({ item: i, entries })),
    );
    expect(Buffer.byteLength(email.html)).toBeLessThan(MAX_EMAIL_BYTES);
    expect(email.html).toContain("2 earlier replies not shown");
    expect(email.html).toMatch(/…and \d+ more in the inbox/);
    expect(email.html).toMatch(/…and updates on \d+ more in the inbox/);
  });

  test("says comment, not comments, for one", () => {
    expect(renderDigest([item()], options).subject).toBe(
      "1 new comment on Acme",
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
      updates: 0,
      recipients: 2,
      failed: [],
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
    expect(sent[0]?.subject).toBe("1 new comment on Acme");
  });

  test("offers a JOBS entry: 17:00 UK time unless told otherwise, never at boot", () => {
    const { digest } = setup();
    expect(digest.job).toMatchObject({
      name: "feedback digest",
      schedule: "0 17 * * *",
      timeZone: "Europe/London",
    });
    expect("atBoot" in digest.job).toBe(false);
    const weekdays = setup({ schedule: "0 18 * * 1-5", timeZone: "UTC" });
    expect(weekdays.digest.job).toMatchObject({
      schedule: "0 18 * * 1-5",
      timeZone: "UTC",
    });
  });

  test("one refused address doesn't resend to the others every day", async () => {
    const { digest, sent } = setup({
      send: async (email) => {
        if (email.to === "bea@example.test") throw new Error("bad address");
        sent.push(email);
      },
    });
    await add("Hello");

    let jobError = "";
    try {
      await digest.job.run();
    } catch (err) {
      jobError = String(err);
    }
    // The job throws so Billet logs the refusal, but the items are sent.
    expect(jobError).toContain("bea@example.test (bad address)");
    expect(sent.map((e) => e.to)).toEqual(["alex@example.test"]);
    expect(await digest.run()).toEqual({ sent: false, reason: "nothing_new" });
  });

  test("with nobody to send to, what arrives counts as sent", async () => {
    await add("Before anyone was listed");
    const nobody = setup({ recipients: () => [] });
    expect(await nobody.digest.run()).toEqual({
      sent: false,
      reason: "no_recipients",
    });
    const { digest } = setup();
    expect(await digest.run()).toEqual({ sent: false, reason: "nothing_new" });
  });

  test("a slow provider doesn't hold up an admin changing an item", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { digest } = setup({
      recipients: () => ["alex@example.test"],
      send: async () => {
        await gate;
      },
    });
    const pending = await add("Being sent");
    const running = digest.run();
    await Bun.sleep(100);

    // Resolves while the send is still waiting, rather than blocking on it.
    const resolved = await Promise.race([
      setStatus(guarded, pending.id, "resolved"),
      Bun.sleep(1000).then(() => "blocked"),
    ]);
    expect(resolved).toBe(true);
    release();
    expect(await running).toMatchObject({ sent: true, items: 1 });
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

describe("digest: replies and reopened", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  const sam = { guestName: "Sam", sessionHash: "h", admin: false };
  const team = { userId: "u1", userLabel: "Alex", admin: true };

  test("lists what reviewers said on earlier items, once", async () => {
    const { digest, sent } = setup();
    await add("Heading wraps");
    await add("Logo is blurry");
    await digest.run();
    sent.length = 0;

    await addToThread(guarded, 1, sam, { body: "Any news?" });
    await addToThread(guarded, 2, team, { status: "resolved" });
    await addToThread(guarded, 2, sam, {
      body: "Still <b>blurry</b>",
      status: "open",
    });

    expect(await digest.run()).toMatchObject({
      sent: true,
      items: 0,
      updates: 3,
    });
    const email = sent[0];
    expect(email?.subject).toBe("3 updates on Acme");
    expect(email?.text).toContain("Updates on earlier comments");
    expect(email?.text).toContain("#1 on /pricing: Heading wraps");
    expect(email?.text).toContain("Sam (guest) replied: Any news?");
    expect(email?.text).toContain("Sam (guest) reopened it");
    expect(email?.text).toContain(`${ADMIN_URL}?id=2`);
    // The team's own change isn't news to the team.
    expect(email?.text).not.toContain("marked it done");
    expect(email?.html).toContain("Still &lt;b&gt;blurry&lt;/b&gt;");
    expect(email?.html).not.toContain("<b>blurry");

    sent.length = 0;
    expect(await digest.run()).toEqual({ sent: false, reason: "nothing_new" });
  });

  test("leaves out what the team has answered, and follow-ups on new items", async () => {
    const { digest, sent } = setup();
    await add("Old");
    await digest.run();
    sent.length = 0;

    await addToThread(guarded, 1, sam, { body: "Hello?" });
    await addToThread(guarded, 1, team, { body: "Hi Sam" });
    await add("New");
    await addToThread(guarded, 2, sam, { body: "And another thing" });

    expect(await digest.run()).toMatchObject({ items: 1, updates: 0 });
    expect(sent[0]?.subject).toBe("1 new comment on Acme");
    expect(sent[0]?.text).not.toContain("Updates on earlier comments");
  });

  test("new items and updates together", async () => {
    const { digest, sent } = setup();
    await add("Old");
    await digest.run();
    sent.length = 0;
    await addToThread(guarded, 1, sam, { status: "resolved" });
    await add("New");
    await digest.run();
    expect(sent[0]?.subject).toBe("1 new comment and 1 update on Acme");
    expect(sent[0]?.text).toContain("Sam (guest) marked it done");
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
      await downUpdates(before);
      await downThreads(before);
      await down(before);
      await up(before);
      // insertItem writes `kind`, so that column has to be there already.
      await upGeneral(before);
      await addOn(before, "Old");
      await upDigest(before);
      await upThreads(before);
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
