import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type AuthorDigestConfig,
  authorUpdate,
  createAuthorDigest,
  renderAuthorDigest,
} from "../src/author-digest";
import type { DigestEmail } from "../src/digest";
import { MAX_EMAIL_BYTES } from "../src/email";
import { createFeedback } from "../src/feedback";
import { down as downUpdates, up as upUpdates } from "../src/migration-updates";
import { PATHS, type ThreadEntry } from "../src/shared";
import { addToThread, databaseTime, insertItem, markSeen } from "../src/store";
import { generalItem, item, newFeedback, newGeneral } from "./fixtures";
import { db, guarded, resetSchema, truncate } from "./helpers";

const SITE = "https://staging.example.test";
const bea = { userId: "u-bea", userLabel: "Bea Lin", admin: false };
const cal = { userId: "u-cal", userLabel: "Cal Roe", admin: false };
const guest = { guestName: "Sam", sessionHash: "h", admin: false };
const team = { userId: "u-rae", userLabel: "Rae Okafor", admin: true };

const ADDRESSES: Record<string, string> = {
  "u-bea": "bea@example.test",
  "u-cal": "cal@example.test",
};

const setup = (overrides: Partial<AuthorDigestConfig> = {}) => {
  const sent: DigestEmail[] = [];
  const updates = createAuthorDigest({
    db: guarded,
    send: async (email) => {
      sent.push(email);
    },
    emailFor: async (id) => ADDRESSES[id] ?? null,
    siteUrl: `${SITE}/`,
    appName: "Acme",
    enabled: () => true,
    pauseMs: 0,
    ...overrides,
  });
  return { updates, sent };
};

const add = (by: typeof bea, comment: string, path = "/about") =>
  insertItem(guarded, newFeedback({ comment, path }), by);

const nothing = { people: 0, items: 0, failed: [] };

const entry = (
  id: number,
  what: { body: string } | { status: "open" | "resolved" | "wont_fix" },
): ThreadEntry => {
  const base = {
    id,
    itemId: 12,
    author: { name: "Rae Okafor", verified: true, admin: true },
    createdAt: "2026-12-01T10:00:00.000Z",
  };
  return "body" in what
    ? { ...base, kind: "reply", body: what.body }
    : { ...base, kind: "status", status: what.status };
};

describe("authorUpdate", () => {
  test("goes by where the item stands now", () => {
    const done = authorUpdate(item({ status: "resolved" }), [
      entry(1, { body: "Fixed" }),
      entry(2, { status: "resolved" }),
    ]);
    expect(done).toMatchObject({ what: "done", replies: [{ body: "Fixed" }] });
    expect(
      authorUpdate(item({ status: "wont_fix" }), [
        entry(1, { status: "wont_fix" }),
      ])?.what,
    ).toBe("wont_fix");
    expect(authorUpdate(item(), [entry(1, { status: "open" })])?.what).toBe(
      "reopened",
    );
    expect(authorUpdate(item(), [entry(1, { body: "Hi" })])?.what).toBe(
      "reply",
    );
  });

  test("closed and reopened between emails is no news, but a reply still is", () => {
    const there = entry(1, { status: "resolved" });
    const back = entry(2, { status: "open" });
    expect(authorUpdate(item(), [there, back])).toBeNull();
    expect(
      authorUpdate(item(), [there, entry(3, { body: "Oops" }), back])?.what,
    ).toBe("reply");
  });
});

describe("authorUpdate, when the author knew it was closed", () => {
  test("ending open is news, however often it changed", () => {
    const flips = [
      entry(4, { status: "open" }),
      entry(5, { status: "resolved" }),
      entry(6, { status: "open" }),
    ];
    expect(authorUpdate(item(), flips, "resolved")?.what).toBe("reopened");
    // Closed before threads recorded it: the first change says so.
    expect(authorUpdate(item(), flips)?.what).toBe("reopened");
    const viaWontFix = [
      entry(4, { status: "wont_fix" }),
      entry(5, { status: "open" }),
    ];
    expect(authorUpdate(item(), viaWontFix, "resolved")?.what).toBe("reopened");
  });
});

describe("renderAuthorDigest", () => {
  const options = {
    appName: "Acme",
    siteUrl: SITE,
    stopUrl: `${SITE}${PATHS.updatesStop}?t=abc`,
  };
  const reply = entry(1, { body: "Which one?" });

  test("done first, each linked to its conversation, with a way to stop", () => {
    const email = renderAuthorDigest(
      [
        {
          item: item({
            id: 5,
            path: "/",
            comment: "Add a phone number",
          }),
          what: "reply",
          replies: [reply as never],
        },
        {
          item: item({ id: 9, path: "/about", comment: "Photo is cropped" }),
          what: "done",
          replies: [],
        },
        {
          item: generalItem({ id: 11, path: "/", comment: "Too formal" }),
          what: "done",
          replies: [],
        },
      ],
      options,
    );
    expect(email.subject).toBe("2 of your comments are done on Acme");
    expect(email.text).toContain("And there’s a new reply.");
    expect(email.text.indexOf("Photo is cropped")).toBeLessThan(
      email.text.indexOf("Add a phone number"),
    );
    expect(email.text).toContain("Done, general note");
    expect(email.text).toContain("New reply, on the home page");
    expect(email.html).toContain(`href="${SITE}/about#feedback-9"`);
    expect(email.html).toContain(">Reply to Rae<");
    expect(email.html).toContain("Stop these emails");
    expect(email.text).toContain(`Stop these emails: ${options.stopUrl}`);
    expect(email.headers).toEqual({
      "List-Unsubscribe": `<${options.stopUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  test("stays under the size where Gmail cuts emails off, whatever was typed", () => {
    for (const word of ["word ", 'it\'s "<b>" ', "слово ", "長い "]) {
      const long = word.repeat(80);
      const replies = Array.from({ length: 9 }, () => ({
        ...reply,
        body: long,
      })) as never[];
      const email = renderAuthorDigest(
        Array.from({ length: 60 }, (_, i) => ({
          item: item({ id: i + 1, comment: long }),
          what: "done" as const,
          replies,
        })),
        options,
      );
      expect(Buffer.byteLength(email.html)).toBeLessThan(MAX_EMAIL_BYTES);
      expect(email.html).toContain("Stop these emails");
      // Every item is listed or counted.
      const listed = email.text.split("See it on the page").length - 1;
      expect(listed).toBeGreaterThan(5);
      expect(email.text).toContain(`…and ${60 - listed} more`);
    }
  });

  test("says when earlier replies are left out", () => {
    const replies = Array.from({ length: 5 }, (_, i) => ({
      ...reply,
      body: `Reply ${i + 1}`,
    })) as never[];
    const email = renderAuthorDigest(
      [{ item: item(), what: "reply", replies }],
      options,
    );
    expect(email.text).toContain("2 earlier replies not shown");
    expect(email.html).toContain("2 earlier replies not shown");
    expect(email.html).not.toContain("Reply 2<");
    expect(email.html).toContain("Reply 3<");
  });

  test("escapes what people typed, and keeps the subject on one line", () => {
    const email = renderAuthorDigest(
      [
        {
          item: item({ comment: "<img src=x>", path: '/a"><b>' }),
          what: "reply",
          replies: [
            {
              ...entry(1, { body: "<script>alert(1)</script>" }),
              author: { name: "<i>Eve</i>", verified: false, admin: false },
            } as never,
          ],
        },
      ],
      { ...options, appName: "Acme\r\nBcc: someone@example.test" },
    );
    expect(email.html).not.toMatch(/<img|<script|<i>Eve|"><b>/);
    expect(email.subject).not.toMatch(/[\r\n]/);
  });

  test("an email address as a name isn't used as a first name", () => {
    const email = renderAuthorDigest(
      [
        {
          item: item(),
          what: "reply",
          replies: [
            {
              ...reply,
              author: { name: "rae@acme.test", verified: true, admin: true },
            } as never,
          ],
        },
      ],
      options,
    );
    expect(email.subject).toBe("You have a new reply on Acme");
    expect(email.html).toContain(">Reply<");
  });
});

describe("author update runs", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  test("each person gets one email about their own items, once", async () => {
    const { updates, sent } = setup();
    await add(bea, "Photo is cropped");
    await add(cal, "Typo in the footer");
    await insertItem(guarded, newGeneral({ comment: "FAQ page?" }), bea);
    await addToThread(guarded, 1, team, {
      body: "Recropped it",
      status: "resolved",
    });
    await addToThread(guarded, 2, team, { status: "resolved" });
    await addToThread(guarded, 3, guest, { body: "I'd like that too" });

    expect(await updates.run()).toEqual({ people: 2, items: 3, failed: [] });
    expect(sent.map((e) => e.to).sort()).toEqual([
      "bea@example.test",
      "cal@example.test",
    ]);
    const hers = sent.find((e) => e.to === "bea@example.test");
    expect(hers?.text).toContain("Rae Okafor: Recropped it");
    expect(hers?.text).toContain("Sam (guest): I'd like that too");
    expect(hers?.text).not.toContain("Typo in the footer");

    sent.length = 0;
    expect(await updates.run()).toEqual(nothing);
    expect(sent).toEqual([]);
  });

  test("leaves out their own changes, and what they've already seen or answered", async () => {
    const { updates } = setup();
    await add(bea, "Mine");
    await addToThread(guarded, 1, bea, {
      body: "Me again",
      status: "resolved",
    });
    expect(await updates.run()).toEqual(nothing);

    await addToThread(guarded, 1, team, { body: "Thanks" });
    await addToThread(guarded, 1, bea, { body: "No problem" });
    expect(await updates.run()).toEqual(nothing);

    await addToThread(guarded, 1, team, { body: "Seen in the panel" });
    await markSeen(guarded, "u:u-bea");
    expect(await updates.run()).toEqual(nothing);

    await addToThread(guarded, 1, team, { body: "News" });
    expect(await updates.run()).toMatchObject({ people: 1, items: 1 });
  });

  test("a guest's items, and people with no address, send nothing", async () => {
    const { updates, sent } = setup({ emailFor: async () => null });
    await insertItem(guarded, newFeedback(), guest);
    await add(bea, "Hello");
    await addToThread(guarded, 1, team, { status: "resolved" });
    await addToThread(guarded, 2, team, { status: "resolved" });
    expect(await updates.run()).toEqual(nothing);
    expect(sent).toEqual([]);
  });

  test("off means off", async () => {
    const { updates } = setup({ enabled: () => false });
    await add(bea, "Hello");
    await addToThread(guarded, 1, team, { status: "resolved" });
    expect(await updates.run()).toEqual(nothing);
  });

  test("one refused address loses nothing and holds up nobody", async () => {
    let refuse = true;
    const sent: string[] = [];
    const { updates } = setup({
      send: async (email) => {
        if (refuse && email.to === "bea@example.test")
          throw new Error("mailbox full");
        sent.push(email.to);
      },
    });
    await add(bea, "One");
    await add(cal, "Two");
    await addToThread(guarded, 1, team, { status: "resolved" });
    await addToThread(guarded, 2, team, { status: "resolved" });

    let error = "";
    try {
      await updates.job.run();
    } catch (err) {
      error = String(err);
    }
    // Logged by user id: a client's address stays out of the logs.
    expect(error).toContain("user u-bea (mailbox full)");
    expect(error).not.toContain("bea@example.test");
    expect(sent).toEqual(["cal@example.test"]);

    refuse = false;
    expect(await updates.run()).toEqual({ people: 1, items: 1, failed: [] });
    expect(sent).toEqual(["cal@example.test", "bea@example.test"]);
  });

  test("told it's done, then told it's open again, through any number of changes", async () => {
    const { updates, sent } = setup();
    await add(bea, "Hello");
    await addToThread(guarded, 1, team, { status: "resolved" });
    await updates.run();
    for (const status of ["open", "wont_fix", "open"] as const) {
      await addToThread(guarded, 1, team, { status });
    }
    expect(await updates.run()).toMatchObject({ people: 1 });
    expect(sent[1]?.text).toContain("Reopened, on /about");
  });

  test("a stop link works even when the send reported an error", async () => {
    const links: string[] = [];
    let fail = true;
    const { updates } = setup({
      send: async (email) => {
        links.push(email.headers?.["List-Unsubscribe"] ?? "");
        if (fail) throw new Error("timed out after delivery");
      },
    });
    await add(bea, "Hello");
    await addToThread(guarded, 1, team, { body: "Hi" });
    expect((await updates.run()).failed).toHaveLength(1);
    fail = false;
    await updates.run();
    expect(links).toHaveLength(2);
    expect(links[1]).toBe(links[0] as string);
  });

  test("an item deleted during the send doesn't resend the rest", async () => {
    const { updates } = setup({
      send: async () => {
        await db`DELETE FROM feedback_item WHERE id = 1`;
      },
    });
    await add(bea, "Deleted mid-send");
    await add(bea, "Kept");
    await addToThread(guarded, 1, team, { status: "resolved" });
    await addToThread(guarded, 2, team, { status: "resolved" });
    expect(await updates.run()).toEqual({ people: 1, items: 2, failed: [] });
    expect(await updates.run()).toEqual(nothing);
  });

  test("a reply the open panel never showed is still news", async () => {
    const { updates } = setup();
    await add(bea, "Hello");
    const loadedAt = await databaseTime(guarded);
    await Bun.sleep(5);
    await addToThread(guarded, 1, team, { body: "While it was open" });
    await markSeen(guarded, "u:u-bea", loadedAt);
    expect(await updates.run()).toMatchObject({ people: 1 });
  });

  test("news over a week old is dropped", async () => {
    const { updates } = setup();
    await add(bea, "Old");
    await addToThread(guarded, 1, team, { status: "resolved" });
    await db`UPDATE feedback_entry SET created_at = now() - interval '8 days'`;
    expect(await updates.run()).toEqual(nothing);
  });

  test("two instances firing together send one email between them", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sends = 0;
    const slow = setup({
      send: async () => {
        sends++;
        await gate;
      },
    });
    const other = setup();
    await add(bea, "Once");
    await addToThread(guarded, 1, team, { status: "resolved" });
    const first = slow.updates.run();
    await Bun.sleep(100);
    expect(await other.updates.run()).toEqual(nothing);
    release();
    expect(await first).toMatchObject({ people: 1 });
    expect(sends).toBe(1);
    expect(other.sent).toEqual([]);
  });

  test("offers a JOBS entry for 17:30 UK time, never at boot", () => {
    const { updates } = setup();
    expect(updates.job).toMatchObject({
      name: "feedback author updates",
      schedule: "30 17 * * *",
      timeZone: "Europe/London",
    });
    expect("atBoot" in updates.job).toBe(false);
  });
});

describe("the stop link", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  const feedback = createFeedback({
    db: guarded,
    enabled: true,
    // Someone opening the link has no session at all.
    readSession: async () => null,
    startSession: async () => null,
    csrfToken: async () => "",
    checkCsrf: async () => ({
      ok: false,
      response: new Response("Forbidden", { status: 403 }),
    }),
    renderAdmin: () => new Response(""),
  });
  const open = (url: string, body?: string) =>
    feedback.handlers.updatesStop(
      new Request(url, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        ...(body === undefined ? {} : { body }),
      }),
    );

  const firstEmail = async () => {
    const { updates, sent } = setup();
    await add(bea, "Hello");
    await addToThread(guarded, 1, team, { body: "Hi" });
    await updates.run();
    const url = /<(.+)>/.exec(
      sent[0]?.headers?.["List-Unsubscribe"] ?? "",
    )?.[1];
    return { updates, sent, url: url as string };
  };

  test("opening it only asks; the button stops them, and can start them again", async () => {
    const { updates, url } = await firstEmail();
    const asked = await open(url);
    expect(asked.status).toBe(200);
    expect(asked.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await asked.text()).toContain("Stop emails about your feedback?");

    // A mail scanner opening the link has stopped nothing.
    await addToThread(guarded, 1, team, { body: "Second" });
    expect(await updates.run()).toMatchObject({ people: 1 });

    expect(await (await open(url, "action=stop")).text()).toContain(
      "You won’t get any more of these",
    );
    await addToThread(guarded, 1, team, { body: "Third" });
    expect(await updates.run()).toEqual(nothing);

    expect(await (await open(url, "action=start")).text()).toContain(
      "You’ll get updates again",
    );
    expect(await updates.run()).toMatchObject({ people: 1 });
  });

  test("a mail app's own unsubscribe button stops them", async () => {
    const { updates, url } = await firstEmail();
    expect((await open(url, "List-Unsubscribe=One-Click")).status).toBe(200);
    await addToThread(guarded, 1, team, { body: "More" });
    expect(await updates.run()).toEqual(nothing);
  });

  test("a made-up token does nothing", async () => {
    await firstEmail();
    const url = `${SITE}${PATHS.updatesStop}?t=${"0".repeat(64)}`;
    expect((await open(url)).status).toBe(404);
    expect((await open(url, "action=stop")).status).toBe(404);
    expect((await open(`${SITE}${PATHS.updatesStop}`)).status).toBe(404);
    const [row] = await db`SELECT stopped_at FROM feedback_address`;
    expect(row.stopped_at).toBeNull();
  });
});

describe("updates migration", () => {
  beforeAll(resetSchema);

  test("counts what's already there as told; down runs twice", async () => {
    await truncate();
    await add(bea, "Hello");
    await addToThread(guarded, 1, team, { body: "Before" });
    await downUpdates(db);
    await downUpdates(db);
    await upUpdates(db);
    const { updates, sent } = setup();
    expect(await updates.run()).toEqual(nothing);
    await addToThread(guarded, 1, team, { body: "After" });
    expect(await updates.run()).toMatchObject({ people: 1 });
    expect(sent[0]?.text).not.toContain("Before");
  });
});
