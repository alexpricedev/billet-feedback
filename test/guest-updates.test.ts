import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createAuthorDigest } from "../src/author-digest";
import type { DigestEmail } from "../src/digest";
import {
  createFeedback,
  type FeedbackConfig,
  type FeedbackSession,
} from "../src/feedback";
import { PATHS, type UpdatesState } from "../src/shared";
import {
  addToThread,
  hashSession,
  insertItem,
  setUpdatesStopped,
} from "../src/store";
import { newGeneral } from "./fixtures";
import { db, guarded, resetSchema, truncate } from "./helpers";

const SITE = "https://staging.example.test";
const team = { userId: "u-rae", userLabel: "Rae Okafor", admin: true };

const setup = (overrides: Partial<FeedbackConfig> = {}) => {
  const sent: DigestEmail[] = [];
  let fail = false;
  const updates = createAuthorDigest({
    db: guarded,
    send: async (email) => {
      if (fail) throw new Error("provider down");
      sent.push(email);
    },
    emailFor: async (id) => (id === "bea" ? "bea@example.test" : null),
    siteUrl: SITE,
    appName: "Acme",
    enabled: () => true,
    pauseMs: 0,
  });
  const errors: string[] = [];
  // The x-session header is the session id; "bea" is signed in.
  const session = (req: Request): FeedbackSession | null => {
    const id = req.headers.get("x-session");
    if (!id) return null;
    return {
      sessionId: id,
      user: id === "bea" ? { id, label: "Bea", isAdmin: false } : null,
    };
  };
  const feedback = createFeedback({
    db: guarded,
    enabled: true,
    updates,
    readSession: async (req) => session(req),
    startSession: async (req) => session(req),
    csrfToken: async (_id, _method, path) => `tok:${path}`,
    checkCsrf: async (req, { path }) =>
      req.headers.get("x-csrf-token") === `tok:${path}`
        ? { ok: true }
        : { ok: false, response: new Response("Forbidden", { status: 403 }) },
    renderAdmin: () => new Response(""),
    onError: (message) => errors.push(message),
    ...overrides,
  });
  const ask = (who: string, email: unknown, headers = {}) =>
    feedback.handlers.updates(
      new Request(`${SITE}${PATHS.updates}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-session": who,
          "x-csrf-token": `tok:${PATHS.updates}`,
          ...headers,
        },
        body: JSON.stringify({ email, path: "/about" }),
      }),
    );
  const state = async (who: string): Promise<UpdatesState | null> =>
    (
      (await (
        await feedback.handlers.session(
          new Request(`${SITE}${PATHS.session}?path=/about`, {
            headers: { "x-session": who },
          }),
        )
      ).json()) as { updates: UpdatesState | null }
    ).updates;
  const visit = (url: string, method = "GET") =>
    feedback.handlers.updatesConfirm(new Request(url, { method }));
  const linkIn = (email: DigestEmail | undefined) =>
    /Confirm: (\S+)/.exec(email?.text ?? "")?.[1] as string;
  return {
    updates,
    sent,
    errors,
    feedback,
    ask,
    state,
    visit,
    linkIn,
    failSends: (on: boolean) => {
      fail = on;
    },
  };
};

const guestItem = (session: string) =>
  insertItem(guarded, newGeneral({ comment: `From ${session}` }), {
    guestName: "Sam",
    sessionHash: hashSession(session),
  });

describe("guest updates", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  test("give an address, confirm it, get the daily update, stop", async () => {
    const t = setup();
    const item = await guestItem("sam");
    expect(await t.state("sam")).toEqual({
      address: null,
      pending: null,
      canChange: true,
      signInUrl: "/login?next=%2Fabout",
    });

    const res = await t.ask("sam", " sam@example.test ");
    expect(res.status).toBe(201);
    expect(t.sent[0]?.to).toBe("sam@example.test");
    expect(t.sent[0]?.subject).toBe("Confirm your email for updates on Acme");
    expect((await t.state("sam"))?.pending).toBe("sam@example.test");

    // Nothing goes to an address nobody has confirmed.
    await addToThread(guarded, item.id, team, { body: "On it" });
    expect((await t.updates.run()).people).toBe(0);

    const link = t.linkIn(t.sent[0]);
    // A mail scanner opening the link has confirmed nothing.
    expect(await (await t.visit(link)).text()).toContain("sam@example.test");
    expect((await t.state("sam"))?.address).toBeNull();
    expect(await (await t.visit(link, "POST")).text()).toContain(
      "You’re all set",
    );
    expect(await t.state("sam")).toMatchObject({
      address: "sam@example.test",
      pending: null,
    });

    expect(await t.updates.run()).toEqual({ people: 1, items: 1, failed: [] });
    expect(t.sent[1]?.to).toBe("sam@example.test");
    expect(t.sent[1]?.text).toContain("Rae Okafor: On it");

    const stop = /\?t=(\w+)/.exec(
      t.sent[1]?.headers?.["List-Unsubscribe"] ?? "",
    )?.[1] as string;
    // The stop link isn't the confirm link.
    expect(link).not.toContain(stop);
    await setUpdatesStopped(guarded, stop, true);
    await addToThread(guarded, item.id, team, { body: "Again" });
    expect((await t.updates.run()).people).toBe(0);
    // The panel doesn't ask someone who has said stop.
    expect(await t.state("sam")).toBeNull();
    // The old confirm link asks again rather than claiming it's on.
    expect(await (await t.visit(link)).text()).toContain("Confirm</button>");
  });

  test("a guest's own replies aren't news to them", async () => {
    const t = setup();
    const item = await guestItem("sam");
    await t.ask("sam", "sam@example.test");
    await t.visit(t.linkIn(t.sent[0]), "POST");
    await addToThread(
      guarded,
      item.id,
      { guestName: "Sam", sessionHash: hashSession("sam"), admin: false },
      { body: "Me again" },
    );
    expect((await t.updates.run()).people).toBe(0);
  });

  test("changing address keeps the old one until the new one is confirmed", async () => {
    const t = setup();
    const item = await guestItem("sam");
    await t.ask("sam", "old@example.test");
    const oldLink = t.linkIn(t.sent[0]);
    await t.visit(oldLink, "POST");
    await t.ask("sam", "new@example.test");
    const newLink = t.linkIn(t.sent[1]);
    expect(await t.state("sam")).toMatchObject({
      address: "old@example.test",
      pending: "new@example.test",
    });
    await addToThread(guarded, item.id, team, { body: "One" });
    await t.updates.run();
    expect(t.sent.at(-1)?.to).toBe("old@example.test");

    // The first address's link can't confirm the second.
    expect((await t.visit(oldLink, "POST")).status).toBe(404);
    await t.visit(newLink, "POST");
    await addToThread(guarded, item.id, team, { body: "Two" });
    await t.updates.run();
    expect(t.sent.at(-1)?.to).toBe("new@example.test");
  });

  test("asking again for the same address keeps the first link working", async () => {
    const t = setup();
    await guestItem("sam");
    await t.ask("sam", "sam@example.test");
    await t.ask("sam", "sam@example.test");
    expect(t.linkIn(t.sent[1])).toBe(t.linkIn(t.sent[0]));
  });

  test("one address gets three confirmations a day at most, whoever asks", async () => {
    const t = setup();
    for (const who of ["a", "b", "c", "d"]) await guestItem(who);
    for (const who of ["a", "b", "c"]) {
      expect((await t.ask(who, "victim@example.test")).status).toBe(201);
    }
    expect((await t.ask("d", "Victim@example.test")).status).toBe(429);
    expect(t.sent).toHaveLength(3);
    await db`UPDATE feedback_confirmation SET sent_at = now() - interval '25 hours'`;
    expect((await t.ask("d", "victim@example.test")).status).toBe(201);
  });

  test("one guest can ask for five a day, together or in turn", async () => {
    const t = setup();
    await guestItem("sam");
    const all = await Promise.all(
      Array.from({ length: 8 }, (_, i) => t.ask("sam", `p${i}@example.test`)),
    );
    expect(all.filter((r) => r.status === 201)).toHaveLength(5);
    expect(t.sent).toHaveLength(5);
  });

  test("refuses bad addresses, strangers and signed-in people", async () => {
    const t = setup();
    expect((await t.ask("nobody", "x@example.test")).status).toBe(400);
    await guestItem("sam");
    for (const bad of [
      "",
      "sam",
      "a@b.test, c@d.test",
      "a@b.test\r\nBcc: c@d.test",
      `${"x".repeat(250)}@example.test`,
      42,
      null,
    ]) {
      expect((await t.ask("sam", bad)).status).toBe(400);
    }
    expect((await t.ask("bea", "x@example.test")).status).toBe(400);
    expect(
      (await t.ask("sam", "x@example.test", { "x-csrf-token": "no" })).status,
    ).toBe(403);
    expect(t.sent).toEqual([]);
  });

  test("a failed send says so and can be tried again", async () => {
    const t = setup();
    await guestItem("sam");
    t.failSends(true);
    expect((await t.ask("sam", "sam@example.test")).status).toBe(502);
    t.failSends(false);
    expect((await t.ask("sam", "sam@example.test")).status).toBe(201);
  });

  test("an address nobody confirms in a week is forgotten", async () => {
    const t = setup();
    await guestItem("sam");
    await t.ask("sam", "sam@example.test");
    const link = t.linkIn(t.sent[0]);
    await db`UPDATE feedback_subscriber SET confirm_sent_at = now() - interval '8 days'`;
    expect((await t.visit(link, "POST")).status).toBe(404);
    expect((await t.state("sam"))?.pending).toBeNull();
    await t.updates.run();
    expect(await db`SELECT 1 FROM feedback_subscriber`).toHaveLength(0);
  });

  test("a signed-in person sees their account's address, and can't change it here", async () => {
    const t = setup();
    expect(await t.state("bea")).toEqual({
      address: "bea@example.test",
      pending: null,
      canChange: false,
      signInUrl: null,
    });
  });

  test("a site that doesn't send updates never mentions them", async () => {
    const t = setup({ updates: undefined });
    await guestItem("sam");
    expect(await t.state("sam")).toBeNull();
    expect((await t.ask("sam", "sam@example.test")).status).toBe(404);
  });

  test("trouble with the emails never stops the panel opening", async () => {
    const t = setup({
      updates: {
        sendConfirmation: async () => {},
        emailFor: async () => {
          throw new Error("users table is on fire");
        },
      },
    });
    expect(await t.state("bea")).toBeNull();
    expect(t.errors).toHaveLength(1);
  });
});
