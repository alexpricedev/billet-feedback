import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { AdminPageProps } from "../src/admin";
import {
  createFeedback,
  type FeedbackConfig,
  type FeedbackSession,
} from "../src/feedback";
import { PATHS } from "../src/shared";
import { addToThread, setStatus } from "../src/store";
import { newFeedback, newGeneral } from "./fixtures";
import { db, guarded, resetSchema, truncate } from "./helpers";

// Sessions are named by an `x-session` header in these tests. Known names:
const USERS: Record<string, FeedbackSession> = {
  alex: {
    sessionId: "alex",
    user: { id: "u-alex", label: "alex@example.test", isAdmin: true },
  },
  bea: {
    sessionId: "bea",
    user: { id: "u-bea", label: "bea@example.test", isAdmin: false },
  },
  guest: { sessionId: "guest", user: null },
  guest2: { sessionId: "guest2", user: null },
};

const token = (sessionId: string, method: string, path: string) =>
  `tok:${sessionId}:${method}:${path}`;

interface Calls {
  started: number;
  csrfSawUsedBody: boolean[];
  flashes: string[];
  rendered: AdminPageProps[];
  captchaVerified: (string | null)[];
}

const setup = (overrides: Partial<FeedbackConfig> = {}) => {
  const calls: Calls = {
    started: 0,
    csrfSawUsedBody: [],
    flashes: [],
    rendered: [],
    captchaVerified: [],
  };
  const sessionOf = (req: Request) =>
    USERS[req.headers.get("x-session") ?? ""] ?? null;
  const feedback = createFeedback({
    db: guarded,
    enabled: true,
    readSession: async (req) => sessionOf(req),
    startSession: async (req) => {
      calls.started++;
      return sessionOf(req) ?? USERS.guest ?? null;
    },
    csrfToken: async (sessionId, method, path) =>
      token(sessionId, method, path),
    checkCsrf: async (req, { method, path }) => {
      calls.csrfSawUsedBody.push(req.bodyUsed);
      const session = sessionOf(req);
      const sent =
        req.headers.get("x-csrf-token") ??
        (req.headers.get("content-type")?.includes("form")
          ? String((await req.clone().formData()).get("_csrf"))
          : null);
      if (session && sent === token(session.sessionId, method, path)) {
        return { ok: true };
      }
      return {
        ok: false,
        response: new Response("Forbidden", { status: 403 }),
      };
    },
    rateLimit: () => null,
    renderAdmin: (_req, props) => {
      calls.rendered.push(props);
      return new Response("admin page", { status: 200 });
    },
    flash: (_req, text) => calls.flashes.push(text),
    ...overrides,
  });
  return { feedback, calls };
};

const BASE = "https://staging.test";

const post = (session: string | null, body: unknown, headers = {}) =>
  new Request(`${BASE}${PATHS.items}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(session ? { "x-session": session } : {}),
      ...(session
        ? { "x-csrf-token": token(session, "POST", PATHS.items) }
        : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const get = (path: string, session?: string) =>
  new Request(`${BASE}${path}`, {
    headers: session ? { "x-session": session } : {},
  });

const rows = () => db`SELECT * FROM feedback_item ORDER BY id`;

describe("handlers", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  test("every route is a 404 when the flag is off", async () => {
    const { feedback } = setup({ enabled: false });
    const { session, items, adminList, adminStatus } = feedback.handlers;
    expect((await session(get(PATHS.session))).status).toBe(404);
    expect((await items(get(`${PATHS.items}?path=/`))).status).toBe(404);
    expect((await items(post("alex", newFeedback()))).status).toBe(404);
    expect((await adminList(get(PATHS.admin, "alex"))).status).toBe(404);
    expect(
      (
        await adminStatus(
          new Request(`${BASE}${PATHS.adminStatus}`, { method: "POST" }),
        )
      ).status,
    ).toBe(404);
    expect((await rows()).length).toBe(0);
  });

  test("the flag defaults to FEEDBACK_ENABLED, read per request", async () => {
    const { feedback } = setup({ enabled: undefined });
    const before = process.env.FEEDBACK_ENABLED;
    try {
      process.env.FEEDBACK_ENABLED = "false";
      expect(feedback.isEnabled()).toBe(false);
      process.env.FEEDBACK_ENABLED = "true";
      expect(feedback.isEnabled()).toBe(true);
    } finally {
      process.env.FEEDBACK_ENABLED = before;
    }
  });

  describe("session", () => {
    test("a signed-in user gets a token for the POST and no captcha", async () => {
      const { feedback } = setup({
        captcha: {
          enabled: () => true,
          issue: () => ({
            salt: "s",
            challenge: "c",
            expires: 1,
            maxnumber: 1,
            signature: "x",
          }),
          verify: () => true,
        },
      });
      const res = await feedback.handlers.session(get(PATHS.session, "alex"));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        user: { name: "alex@example.test" },
        csrfToken: token("alex", "POST", PATHS.items),
        editToken: token("alex", "POST", PATHS.itemEdit),
        threadToken: token("alex", "POST", PATHS.thread),
        seenToken: token("alex", "POST", PATHS.seen),
        updatesToken: token("alex", "POST", PATHS.updates),
        updates: null,
        captcha: null,
      });
    });

    test("a visitor with no session gets a guest one, and a captcha when on", async () => {
      const { feedback, calls } = setup({
        captcha: {
          enabled: () => true,
          issue: () => ({
            salt: "s",
            challenge: "c",
            expires: 1,
            maxnumber: 1,
            signature: "x",
          }),
          verify: () => true,
        },
      });
      const body = await (
        await feedback.handlers.session(get(PATHS.session))
      ).json();
      expect(calls.started).toBe(1);
      expect(body.user).toBeNull();
      expect(body.csrfToken).toBe(token("guest", "POST", PATHS.items));
      expect(body.captcha.salt).toBe("s");
    });

    test("only answers GET", async () => {
      const { feedback } = setup();
      const res = await feedback.handlers.session(
        new Request(`${BASE}${PATHS.session}`, { method: "POST" }),
      );
      expect(res.status).toBe(405);
    });
  });

  describe("posting", () => {
    test("a signed-in user's item is saved under their id", async () => {
      const { feedback, calls } = setup();
      const res = await feedback.handlers.items(post("alex", newFeedback()));
      expect(res.status).toBe(201);
      const { item } = await res.json();
      expect(item.author).toEqual({
        name: "alex@example.test",
        verified: true,
      });
      expect(item.shapes).toHaveLength(3);
      const [row] = await rows();
      expect(row.user_id).toBe("u-alex");
      expect(row.guest_name).toBeNull();
      expect(calls.csrfSawUsedBody).toEqual([false]);
      // Stored as real JSON, not a JSON string holding JSON.
      const [types] = await db`
        SELECT jsonb_typeof(shapes) AS shapes, jsonb_typeof(last_rect) AS rect,
          shapes->0->>'kind' AS first_kind
        FROM feedback_item`;
      expect(types).toEqual({
        shapes: "array",
        rect: "object",
        first_kind: "arrow",
      });
    });

    test("ignores a guest name sent by a signed-in user", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(
        post("alex", newFeedback({ guestName: "Mallory" })),
      );
      const [row] = await rows();
      expect(row.guest_name).toBeNull();
    });

    test("a guest must give a name, which is stored apart and unverified", async () => {
      const { feedback } = setup();
      const missing = await feedback.handlers.items(
        post("guest", newFeedback()),
      );
      expect(missing.status).toBe(400);
      expect((await missing.json()).error.fields.guestName).toBeDefined();

      const res = await feedback.handlers.items(
        post("guest", newFeedback({ guestName: "Sam" })),
      );
      expect(res.status).toBe(201);
      expect((await res.json()).item.author).toEqual({
        name: "Sam",
        verified: false,
      });
      const [row] = await rows();
      expect(row.user_id).toBeNull();
      expect(row.guest_name).toBe("Sam");
    });

    test("a failed CSRF check stops it before the body is read", async () => {
      const { feedback, calls } = setup();
      const res = await feedback.handlers.items(
        post("alex", newFeedback(), { "x-csrf-token": "wrong" }),
      );
      expect(res.status).toBe(403);
      expect(calls.csrfSawUsedBody).toEqual([false]);
      expect((await rows()).length).toBe(0);
    });

    test("no session means no post", async () => {
      const { feedback } = setup();
      const res = await feedback.handlers.items(
        post(null, newFeedback({ guestName: "Sam" })),
      );
      expect(res.status).toBe(403);
    });

    test("the rate limit answers first", async () => {
      const { feedback, calls } = setup({
        rateLimit: () => new Response("Too Many Requests", { status: 429 }),
      });
      const res = await feedback.handlers.items(post("alex", newFeedback()));
      expect(res.status).toBe(429);
      expect(calls.csrfSawUsedBody).toEqual([]);
    });

    test("guests pass the captcha when it is on; users never see it", async () => {
      const verified: (string | null)[] = [];
      const { feedback } = setup({
        captcha: {
          enabled: () => true,
          issue: () => ({
            salt: "fresh",
            challenge: "c",
            expires: 1,
            maxnumber: 1,
            signature: "x",
          }),
          verify: (payload) => {
            verified.push(payload);
            return payload === "solved";
          },
        },
      });
      const bad = await feedback.handlers.items(
        post("guest", newFeedback({ guestName: "Sam", captcha: "nope" })),
      );
      expect(bad.status).toBe(400);
      const badBody = await bad.json();
      expect(badBody.error.code).toBe("captcha_failed");
      expect(badBody.error.captcha.salt).toBe("fresh");

      const good = await feedback.handlers.items(
        post("guest", newFeedback({ guestName: "Sam", captcha: "solved" })),
      );
      expect(good.status).toBe(201);

      const user = await feedback.handlers.items(post("alex", newFeedback()));
      expect(user.status).toBe(201);
      expect(verified).toEqual(["nope", "solved"]);
    });

    test("refuses bodies that are too big, not JSON, or invalid", async () => {
      const { feedback } = setup();
      const big = await feedback.handlers.items(
        post("alex", { ...newFeedback(), comment: "x".repeat(40_000) }),
      );
      expect(big.status).toBe(413);
      const notJson = await feedback.handlers.items(post("alex", "{nope"));
      expect(notJson.status).toBe(400);
      const form = await feedback.handlers.items(
        post("alex", "a=b", {
          "content-type": "application/x-www-form-urlencoded",
        }),
      );
      expect(form.status).toBe(415);
      const invalid = await feedback.handlers.items(
        post("alex", newFeedback({ path: "https://evil.test/" })),
      );
      expect(invalid.status).toBe(400);
      expect((await invalid.json()).error.fields.path).toBeDefined();
      expect((await rows()).length).toBe(0);
    });

    test("a database failure is a JSON 500 and is reported", async () => {
      const errors: string[] = [];
      const broken = new Proxy(guarded, {
        apply() {
          throw new Error("db down");
        },
      });
      const { feedback } = setup({
        db: broken,
        onError: (message) => errors.push(message),
      });
      const res = await feedback.handlers.items(post("alex", newFeedback()));
      expect(res.status).toBe(500);
      expect((await res.json()).error.code).toBe("server_error");
      expect(errors).toEqual(["billet-feedback: items request failed"]);
    });
  });

  describe("listing a page", () => {
    test("returns that page's open items, oldest first", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(
        post("alex", newFeedback({ comment: "first" })),
      );
      await feedback.handlers.items(
        post("alex", newFeedback({ comment: "second" })),
      );
      await feedback.handlers.items(
        post("alex", newFeedback({ path: "/other" })),
      );
      await setStatus(guarded, 2, "resolved");
      await feedback.handlers.items(
        post("alex", newFeedback({ comment: "third" })),
      );

      const res = await feedback.handlers.items(
        get(`${PATHS.items}?path=/pricing`),
      );
      const { items } = await res.json();
      expect(items.map((i: { comment: string }) => i.comment)).toEqual([
        "first",
        "third",
      ]);
    });

    test("needs a valid path", async () => {
      const { feedback } = setup();
      const res = await feedback.handlers.items(
        get(`${PATHS.items}?path=nope`),
      );
      expect(res.status).toBe(400);
    });

    test("general notes from every page come with any page's pins", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      const created = await feedback.handlers.items(
        post("alex", newGeneral({ path: "/about" })),
      );
      expect(created.status).toBe(201);
      expect((await created.json()).item).toMatchObject({
        kind: "general",
        path: "/about",
      });
      await feedback.handlers.items(
        post("guest", newGeneral({ path: "/", guestName: "Sam" })),
      );
      await setStatus(guarded, 3, "resolved");

      const res = await feedback.handlers.items(
        get(`${PATHS.items}?path=/pricing`, "alex"),
      );
      const { items, notes } = await res.json();
      expect(items.map((i: { kind: string }) => i.kind)).toEqual(["pin"]);
      expect(notes).toEqual([
        expect.objectContaining({ id: 2, path: "/about", mine: true }),
      ]);
      // The page a note was written on is kept, and nothing about an element.
      const [, row] = await rows();
      expect(row).toMatchObject({
        kind: "general",
        path: "/about",
        selector: null,
        last_rect: null,
      });
    });
  });

  describe("authors editing their own items", () => {
    const editPost = (session: string, body: unknown, csrf = true) =>
      new Request(`${BASE}${PATHS.itemEdit}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: BASE,
          "x-session": session,
          ...(csrf
            ? { "x-csrf-token": token(session, "POST", PATHS.itemEdit) }
            : {}),
        },
        body: JSON.stringify(body),
      });
    const update = (id: number, comment = "Changed my mind") => ({
      action: "update",
      id,
      comment,
      shapes: [{ kind: "box", x: 0, y: 0, width: 10, height: 10 }],
    });

    test("the page list marks which items are yours", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      await feedback.handlers.items(
        post("guest", newFeedback({ guestName: "Sam" })),
      );
      const mine = async (session?: string) =>
        (
          await (
            await feedback.handlers.items(
              get(`${PATHS.items}?path=/pricing`, session),
            )
          ).json()
        ).items.map((i: { mine: boolean }) => i.mine);
      expect(await mine("alex")).toEqual([true, false]);
      expect(await mine("guest")).toEqual([false, true]);
      expect(await mine("guest2")).toEqual([false, false]);
      expect(await mine()).toEqual([false, false]);
    });

    test("a signed-in author edits their item, and it is marked edited", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      const res = await feedback.handlers.itemEdit(editPost("alex", update(1)));
      expect(res.status).toBe(200);
      const { item } = await res.json();
      expect(item.comment).toBe("Changed my mind");
      expect(item.shapes).toEqual([
        { kind: "box", x: 0, y: 0, width: 10, height: 10 },
      ]);
      expect(item.editedAt).not.toBeNull();
      const [row] = await rows();
      expect(row.comment).toBe("Changed my mind");
      expect(row.edited_at).not.toBeNull();
    });

    test("editing a general note changes its words and never adds drawings", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newGeneral()));
      const res = await feedback.handlers.itemEdit(
        editPost("alex", {
          ...update(1),
          lastRect: { x: 0, y: 0, width: 1, height: 1 },
        }),
      );
      expect(res.status).toBe(200);
      const { item } = await res.json();
      expect(item).toMatchObject({
        kind: "general",
        comment: "Changed my mind",
      });
      expect(item.shapes).toBeUndefined();
      const [row] = await rows();
      expect(row.shapes).toEqual([]);
      expect(row.last_rect).toBeNull();
    });

    test("a guest edits from the same session, and nobody else can", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(
        post("guest", newFeedback({ guestName: "Sam" })),
      );
      const [stored] = await rows();
      // Only a hash of the session is stored.
      expect(stored.session_hash).toHaveLength(64);
      expect(stored.session_hash).not.toBe("guest");

      for (const other of ["guest2", "bea", "alex"]) {
        const res = await feedback.handlers.itemEdit(
          editPost(other, update(1, "hijack")),
        );
        expect(res.status).toBe(404);
      }
      expect((await rows())[0].comment).toBe(newFeedback().comment);

      const ok = await feedback.handlers.itemEdit(editPost("guest", update(1)));
      expect(ok.status).toBe(200);
    });

    test("delete removes only your own open item", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      await feedback.handlers.items(post("bea", newFeedback()));
      expect(
        (
          await feedback.handlers.itemEdit(
            editPost("alex", { action: "delete", id: 2 }),
          )
        ).status,
      ).toBe(404);
      const res = await feedback.handlers.itemEdit(
        editPost("alex", { action: "delete", id: 1 }),
      );
      expect(await res.json()).toEqual({ deleted: 1 });
      expect((await rows()).map((r: { id: string }) => Number(r.id))).toEqual([
        2,
      ]);
    });

    test("a closed item can't be edited or deleted, even by its author", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      await setStatus(guarded, 1, "resolved");
      expect(
        (await feedback.handlers.itemEdit(editPost("alex", update(1)))).status,
      ).toBe(404);
      expect(
        (
          await feedback.handlers.itemEdit(
            editPost("alex", { action: "delete", id: 1 }),
          )
        ).status,
      ).toBe(404);
      const list = await (
        await feedback.handlers.items(
          get(`${PATHS.items}?path=/pricing`, "alex"),
        )
      ).json();
      expect(list.items).toEqual([]);
    });

    test("needs the edit token and a valid change", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      expect(
        (await feedback.handlers.itemEdit(editPost("alex", update(1), false)))
          .status,
      ).toBe(403);
      expect(
        (await feedback.handlers.itemEdit(editPost("alex", update(1, "  "))))
          .status,
      ).toBe(400);
      expect(
        (
          await feedback.handlers.itemEdit(
            editPost("alex", { action: "rename", id: 1 }),
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await feedback.handlers.itemEdit(
            editPost("alex", { action: "delete", id: "x" }),
          )
        ).status,
      ).toBe(400);
    });
  });

  describe("admin", () => {
    test("signed-out visitors go to sign in; non-admins get a 404", async () => {
      const { feedback, calls } = setup();
      const out = await feedback.handlers.adminList(
        get(`${PATHS.admin}?status=all`),
      );
      expect(out.status).toBe(303);
      expect(out.headers.get("location")).toBe(
        `/login?next=${encodeURIComponent(`${PATHS.admin}?status=all`)}`,
      );
      expect(
        (await feedback.handlers.adminList(get(PATHS.admin, "bea"))).status,
      ).toBe(404);
      expect(
        (await feedback.handlers.adminList(get(PATHS.admin, "guest"))).status,
      ).toBe(303);
      expect(calls.rendered).toEqual([]);
    });

    test("the inbox: open items by latest activity, the top one opened and seen", async () => {
      const { feedback, calls } = setup();
      await feedback.handlers.items(
        post("alex", newFeedback({ comment: "a" })),
      );
      await feedback.handlers.items(
        post("guest", newGeneral({ comment: "b", guestName: "Sam" })),
      );
      await feedback.handlers.items(
        post("alex", newFeedback({ comment: "c" })),
      );
      await setStatus(guarded, 3, "wont_fix");

      await feedback.handlers.adminList(get(PATHS.admin, "alex"));
      const first = calls.rendered[0] as AdminPageProps;
      expect(first.view).toBe("open");
      expect(first.rows.map((r) => r.item.comment)).toEqual(["b", "a"]);
      expect(first.counts).toEqual({ open: 2, replies: 0 });
      expect(first.opened?.item.comment).toBe("b");
      // The opened one isn't shown as unread; the other still is.
      expect(first.rows.map((r) => r.unread)).toEqual([false, true]);
      expect(first.rows[1]?.agent).toContain("Feedback #1 on /pricing");
      expect(first.opened?.github).toContain("# Feedback #2");
      expect(first.tokens).toEqual({
        status: token("alex", "POST", PATHS.adminStatus),
        thread: token("alex", "POST", PATHS.adminThread),
      });
      expect(first.returnTo).toBe(`${PATHS.admin}?id=2`);

      await feedback.handlers.adminList(
        get(`${PATHS.admin}?view=done`, "alex"),
      );
      const done = calls.rendered[1] as AdminPageProps;
      expect(done.rows.map((r) => r.item.comment)).toEqual(["c"]);

      // A digest email's page link, and an old ?status= link, still work.
      await feedback.handlers.adminList(
        get(`${PATHS.admin}?path=/pricing&status=wont_fix`, "alex"),
      );
      const page = calls.rendered[2] as AdminPageProps;
      expect(page.view).toBe("done");
      expect(page.path).toBe("/pricing");
      expect(page.rows.map((r) => r.item.comment)).toEqual(["c"]);
    });

    test("search covers comments, replies, pages and people", async () => {
      const { feedback, calls } = setup();
      await feedback.handlers.items(
        post("alex", newFeedback({ comment: "Heading wraps" })),
      );
      await feedback.handlers.items(
        post("guest", newGeneral({ comment: "FAQ?", guestName: "Sam" })),
      );
      await addToThread(
        guarded,
        1,
        { system: true, admin: true },
        {
          body: "Fixed at 100% width_now",
        },
      );
      const search = async (q: string) => {
        await feedback.handlers.adminList(
          get(`${PATHS.admin}?q=${encodeURIComponent(q)}`, "alex"),
        );
        return (calls.rendered.at(-1) as AdminPageProps).rows.map(
          (r) => r.item.id,
        );
      };
      expect(await search("heading")).toEqual([1]);
      expect(await search("sam")).toEqual([2]);
      expect(await search("/about")).toEqual([2]);
      expect(await search("100% width_")).toEqual([1]);
      // % and _ are taken literally, not as wildcards.
      expect(await search("100%%")).toEqual([]);
      expect(await search("nothing like it")).toEqual([]);
    });

    test("New replies: items with something from someone else since last opened", async () => {
      const { feedback, calls } = setup();
      await feedback.handlers.items(
        post("guest", newGeneral({ guestName: "Sam" })),
      );
      await feedback.handlers.items(
        post("guest", newGeneral({ guestName: "Sam" })),
      );
      // Opening #1 marks it seen; then Sam replies on it.
      await feedback.handlers.adminList(get(`${PATHS.admin}?id=1`, "alex"));
      await Bun.sleep(5);
      await addToThread(
        guarded,
        1,
        { ...{ guestName: "Sam", sessionHash: "h" }, admin: false },
        { body: "Any news?" },
      );
      // An admin's own reply on #2 isn't news.
      await addToThread(
        guarded,
        2,
        { system: true, admin: true },
        { body: "Looking." },
      );

      await feedback.handlers.adminList(
        get(`${PATHS.admin}?view=replies`, "alex"),
      );
      const replies = calls.rendered.at(-1) as AdminPageProps;
      expect(replies.rows.map((r) => r.item.id)).toEqual([1]);
      // Listing it opened it, so it's no longer counted as unread.
      expect(replies.counts.replies).toBe(0);
      expect(replies.rows[0]?.unread).toBe(false);
    });

    const statusPost = (
      session: string,
      fields: Record<string, string>,
      csrf = true,
    ) => {
      const body = new URLSearchParams({
        ...(csrf ? { _csrf: token(session, "POST", PATHS.adminStatus) } : {}),
        ...fields,
      });
      return new Request(`${BASE}${PATHS.adminStatus}`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: BASE,
          "x-session": session,
        },
        body,
      });
    };

    test("an admin changes status and goes back to the same filter", async () => {
      const { feedback, calls } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      const res = await feedback.handlers.adminStatus(
        statusPost("alex", {
          id: "1",
          status: "resolved",
          return_to: `${PATHS.admin}?path=/pricing`,
        }),
      );
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`${PATHS.admin}?path=/pricing`);
      expect(calls.flashes).toEqual(["Feedback #1 updated."]);
      expect((await rows())[0].status).toBe("resolved");
    });

    test("never redirects off the admin list", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      for (const target of [
        "https://evil.test/",
        "//evil.test",
        "/admin/feedbackx",
        "/",
      ]) {
        const res = await feedback.handlers.adminStatus(
          statusPost("alex", { id: "1", status: "open", return_to: target }),
        );
        expect(res.headers.get("location")).toBe(PATHS.admin);
      }
    });

    test("refuses a non-admin, a bad token and a bad status", async () => {
      const { feedback } = setup();
      await feedback.handlers.items(post("alex", newFeedback()));
      expect(
        (
          await feedback.handlers.adminStatus(
            statusPost("bea", { id: "1", status: "resolved" }),
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await feedback.handlers.adminStatus(
            statusPost("alex", { id: "1", status: "resolved" }, false),
          )
        ).status,
      ).toBe(403);
      const bad = await feedback.handlers.adminStatus(
        statusPost("alex", { id: "1", status: "closed" }),
      );
      expect(bad.status).toBe(303);
      expect((await rows())[0].status).toBe("open");
    });
  });
});

describe("threads API", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  const postTo = (path: string, session: string | null, body?: unknown) =>
    new Request(`${BASE}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: BASE,
        ...(session ? { "x-session": session } : {}),
        ...(session ? { "x-csrf-token": token(session, "POST", path) } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  /** An item left by a guest (Sam), returned as its id. */
  const samsItem = async (feedback: ReturnType<typeof setup>["feedback"]) => {
    const res = await feedback.handlers.items(
      post("guest", newGeneral({ guestName: "Sam" })),
    );
    return ((await res.json()) as { item: { id: number } }).item.id;
  };

  test("anyone with the panel can reply, and reads the thread back", async () => {
    const { feedback } = setup();
    const id = await samsItem(feedback);
    const res = await feedback.handlers.thread(
      postTo(PATHS.thread, "bea", { itemId: id, body: "  Me too.  " }),
    );
    expect(res.status).toBe(201);
    const { thread } = await res.json();
    expect(thread.item.id).toBe(id);
    expect(thread.entries).toHaveLength(1);
    expect(thread.entries[0]).toMatchObject({
      kind: "reply",
      body: "Me too.",
      mine: true,
      author: { name: "bea@example.test", verified: true, admin: false },
    });

    const read = await feedback.handlers.thread(
      get(`${PATHS.thread}?id=${id}`, "guest"),
    );
    const back = (await read.json()).thread;
    expect(back.entries[0].mine).toBe(false);
    expect(back.item.mine).toBe(true);
  });

  test("a guest reply needs a name, and the captcha when it's on", async () => {
    const verified: (string | null)[] = [];
    const { feedback } = setup({
      captcha: {
        enabled: () => true,
        issue: () => ({
          salt: "s",
          challenge: "c",
          expires: 1,
          maxnumber: 1,
          signature: "x",
        }),
        verify: (payload) => {
          verified.push(payload);
          return payload === "solved";
        },
      },
    });
    const [item] = await db`
      INSERT INTO feedback_item (kind, path, viewport_width, comment, user_id, user_label)
      VALUES ('general', '/', 1, 'Hi', 'u-bea', 'bea') RETURNING id`;
    const id = Number(item.id);
    const nameless = await feedback.handlers.thread(
      postTo(PATHS.thread, "guest2", { itemId: id, body: "Hello" }),
    );
    expect(nameless.status).toBe(400);
    const unsolved = await feedback.handlers.thread(
      postTo(PATHS.thread, "guest2", {
        itemId: id,
        body: "Hello",
        guestName: "Kim",
      }),
    );
    expect((await unsolved.json()).error.code).toBe("captcha_failed");
    const ok = await feedback.handlers.thread(
      postTo(PATHS.thread, "guest2", {
        itemId: id,
        body: "Hello",
        guestName: "Kim",
        captcha: "solved",
      }),
    );
    expect(ok.status).toBe(201);
    expect((await ok.json()).thread.entries[0].author).toEqual({
      name: "Kim",
      verified: false,
      admin: false,
    });
  });

  test("only the author or an admin may mark it done or reopen it", async () => {
    const { feedback } = setup();
    const id = await samsItem(feedback);

    const someoneElse = await feedback.handlers.thread(
      postTo(PATHS.thread, "bea", { itemId: id, status: "resolved" }),
    );
    expect(someoneElse.status).toBe(403);

    const author = await feedback.handlers.thread(
      postTo(PATHS.thread, "guest", {
        itemId: id,
        status: "resolved",
        guestName: "Sam",
      }),
    );
    expect(author.status).toBe(201);
    const done = (await author.json()).thread;
    expect(done.item.status).toBe("resolved");
    expect(done.item.closedAt).not.toBeNull();

    // The author can reopen with a reply, though it's closed and no longer
    // "mine" to edit.
    const reopened = await feedback.handlers.thread(
      postTo(PATHS.thread, "guest", {
        itemId: id,
        body: "Not quite.",
        status: "open",
        guestName: "Sam",
      }),
    );
    expect(
      (await reopened.json()).thread.entries.map(
        (e: { kind: string }) => e.kind,
      ),
    ).toEqual(["status", "reply", "status"]);

    const admin = await feedback.handlers.thread(
      postTo(PATHS.thread, "alex", { itemId: id, status: "resolved" }),
    );
    expect(admin.status).toBe(201);
    expect((await admin.json()).thread.entries.at(-1).author.admin).toBe(true);
  });

  test("won't fix, an empty post and a missing item are refused", async () => {
    const { feedback } = setup();
    const id = await samsItem(feedback);
    const wontFix = await feedback.handlers.thread(
      postTo(PATHS.thread, "alex", { itemId: id, status: "wont_fix" }),
    );
    expect(wontFix.status).toBe(400);
    const empty = await feedback.handlers.thread(
      postTo(PATHS.thread, "alex", { itemId: id, body: "   " }),
    );
    expect((await empty.json()).error.fields).toEqual({
      body: "Write a reply.",
    });
    const missing = await feedback.handlers.thread(
      postTo(PATHS.thread, "alex", { itemId: 999, body: "Hi" }),
    );
    expect(missing.status).toBe(404);
    expect(
      (await feedback.handlers.thread(get(`${PATHS.thread}?id=999`))).status,
    ).toBe(404);
    expect(
      (await feedback.handlers.thread(get(`${PATHS.thread}?id=x`))).status,
    ).toBe(400);
  });

  test("a post without its CSRF token is refused", async () => {
    const { feedback } = setup();
    const id = await samsItem(feedback);
    const res = await feedback.handlers.thread(
      new Request(`${BASE}${PATHS.thread}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-session": "bea" },
        body: JSON.stringify({ itemId: id, body: "Hi" }),
      }),
    );
    expect(res.status).toBe(403);
  });

  test("the list carries done items, thread summaries and what's new", async () => {
    const { feedback } = setup();
    const id = await samsItem(feedback);
    const list = async (session: string) =>
      (await (
        await feedback.handlers.items(get(`${PATHS.items}?path=/`, session))
      ).json()) as {
        notes: { id: number; unseen: boolean; thread: { replies: number } }[];
        done: { id: number; unseen: boolean }[];
        seenAt: string | null;
      };

    // First visit: nothing is new.
    const first = await list("guest");
    expect(first.seenAt).toBeNull();
    expect(first.notes[0]?.unseen).toBe(false);

    const seen = await feedback.handlers.seen(postTo(PATHS.seen, "guest"));
    expect(seen.status).toBe(204);
    await Bun.sleep(5);

    // Sam's own reply isn't news to Sam; Alex's reply is.
    await feedback.handlers.thread(
      postTo(PATHS.thread, "guest", {
        itemId: id,
        body: "Any news?",
        guestName: "Sam",
      }),
    );
    expect((await list("guest")).notes[0]?.unseen).toBe(false);
    await feedback.handlers.thread(
      postTo(PATHS.thread, "alex", {
        itemId: id,
        body: "Done.",
        status: "resolved",
      }),
    );
    const after = await list("guest");
    expect(after.seenAt).not.toBeNull();
    expect(after.notes).toEqual([]);
    expect(after.done.map((d) => d.id)).toEqual([id]);
    expect(after.done[0]?.unseen).toBe(true);

    // Once looked at, it's no longer new.
    await feedback.handlers.seen(postTo(PATHS.seen, "guest"));
    expect((await list("guest")).done[0]?.unseen).toBe(false);
  });

  test("closing the panel counts what it had loaded as seen, not what came after", async () => {
    const { feedback } = setup();
    const id = await samsItem(feedback);
    const list = async () =>
      (await (
        await feedback.handlers.items(get(`${PATHS.items}?path=/`, "guest"))
      ).json()) as { notes: { unseen: boolean }[]; loadedAt: string };
    const close = (at: string) =>
      feedback.handlers.seen(
        new Request(`${BASE}${PATHS.seen}?at=${encodeURIComponent(at)}`, {
          method: "POST",
          headers: {
            "x-session": "guest",
            "x-csrf-token": token("guest", "POST", PATHS.seen),
          },
        }),
      );

    const { loadedAt } = await list();
    await Bun.sleep(5);
    await feedback.handlers.thread(
      postTo(PATHS.thread, "alex", { itemId: id, body: "While it was open" }),
    );
    expect((await close(loadedAt)).status).toBe(204);
    const next = await list();
    expect(next.notes[0]?.unseen).toBe(true);

    await close(next.loadedAt);
    expect((await list()).notes[0]?.unseen).toBe(false);
    // An older tab closing later doesn't bring it back.
    await close(loadedAt);
    expect((await list()).notes[0]?.unseen).toBe(false);
  });

  test("seen needs a session and its token", async () => {
    const { feedback } = setup();
    expect(
      (await feedback.handlers.seen(postTo(PATHS.seen, null))).status,
    ).toBe(403);
    expect(
      (await feedback.handlers.seen(get(PATHS.seen, "guest"))).status,
    ).toBe(405);
  });

  test("the admin's status form records who changed it", async () => {
    const { feedback } = setup();
    const id = await samsItem(feedback);
    const form = new URLSearchParams({
      id: String(id),
      status: "resolved",
      _csrf: token("alex", "POST", PATHS.adminStatus),
      return_to: PATHS.admin,
    });
    await feedback.handlers.adminStatus(
      new Request(`${BASE}${PATHS.adminStatus}`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-session": "alex",
        },
        body: form,
      }),
    );
    const read = await feedback.handlers.thread(
      get(`${PATHS.thread}?id=${id}`, "guest"),
    );
    expect((await read.json()).thread.entries[0]).toMatchObject({
      kind: "status",
      status: "resolved",
      author: { name: "alex@example.test", admin: true },
    });
  });
});

describe("admin replies and batches", () => {
  beforeAll(resetSchema);
  beforeEach(truncate);

  const formPost = (
    path: string,
    session: string,
    fields: [string, string][],
    headers: Record<string, string> = {},
  ) =>
    new Request(`${BASE}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: BASE,
        "x-session": session,
        ...headers,
      },
      body: new URLSearchParams([
        ["_csrf", token(session, "POST", path)],
        ...fields,
      ]),
    });

  const thread = async (
    feedback: ReturnType<typeof setup>["feedback"],
    id: number,
  ) =>
    (
      await (
        await feedback.handlers.thread(get(`${PATHS.thread}?id=${id}`, "guest"))
      ).json()
    ).thread;

  test("reply, reply and resolve, and a status on its own", async () => {
    const { feedback, calls } = setup();
    await feedback.handlers.items(
      post("guest", newGeneral({ guestName: "Sam" })),
    );
    const back = `${PATHS.admin}?id=1`;

    const replied = await feedback.handlers.adminThread(
      formPost(PATHS.adminThread, "alex", [
        ["id", "1"],
        ["action", "reply"],
        ["body", " Which page? "],
        ["return_to", back],
      ]),
    );
    expect(replied.status).toBe(303);
    expect(replied.headers.get("location")).toBe(back);
    expect(calls.flashes.at(-1)).toBe("Reply sent.");

    await feedback.handlers.adminThread(
      formPost(PATHS.adminThread, "alex", [
        ["id", "1"],
        ["action", "reply_resolve"],
        ["body", "Added."],
        ["return_to", back],
      ]),
    );
    expect(calls.flashes.at(-1)).toBe("Replied, and marked #1 resolved.");

    await feedback.handlers.adminThread(
      formPost(PATHS.adminThread, "alex", [
        ["id", "1"],
        ["action", "open"],
      ]),
    );
    expect(calls.flashes.at(-1)).toBe("Feedback #1 marked open.");

    const t = await thread(feedback, 1);
    expect(
      t.entries.map((e: { kind: string; body?: string; status?: string }) =>
        e.kind === "reply" ? e.body : e.status,
      ),
    ).toEqual(["Which page?", "Added.", "resolved", "open"]);
    expect(t.entries[0].author).toEqual({
      name: "alex@example.test",
      verified: true,
      admin: true,
    });
  });

  test("a reply needs text; bad actions, other people and bad tokens are refused", async () => {
    const { feedback, calls } = setup();
    await feedback.handlers.items(
      post("guest", newGeneral({ guestName: "Sam" })),
    );
    await feedback.handlers.adminThread(
      formPost(PATHS.adminThread, "alex", [
        ["id", "1"],
        ["action", "reply"],
        ["body", "  "],
      ]),
    );
    expect(calls.flashes.at(-1)).toBe("Write a reply first.");
    await feedback.handlers.adminThread(
      formPost(PATHS.adminThread, "alex", [
        ["id", "1"],
        ["action", "toString"],
      ]),
    );
    expect(calls.flashes.at(-1)).toBe("That change wasn't understood.");
    await feedback.handlers.adminThread(
      formPost(PATHS.adminThread, "alex", [
        ["id", "99"],
        ["action", "resolved"],
      ]),
    );
    expect(calls.flashes.at(-1)).toBe("Feedback #99 no longer exists.");
    expect(
      (
        await feedback.handlers.adminThread(
          formPost(PATHS.adminThread, "bea", [
            ["id", "1"],
            ["action", "resolved"],
          ]),
        )
      ).status,
    ).toBe(404);
    const forged = formPost(PATHS.adminThread, "alex", [
      ["id", "1"],
      ["action", "resolved"],
    ]);
    const noToken = new Request(forged.url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-session": "alex",
      },
      body: "id=1&action=resolved",
    });
    expect((await feedback.handlers.adminThread(noToken)).status).toBe(403);
    expect((await thread(feedback, 1)).entries).toEqual([]);
  });

  test("with Accept: application/json, it answers the thread", async () => {
    const { feedback } = setup();
    await feedback.handlers.items(
      post("guest", newGeneral({ guestName: "Sam" })),
    );
    const res = await feedback.handlers.adminThread(
      formPost(
        PATHS.adminThread,
        "alex",
        [
          ["id", "1"],
          ["action", "reply"],
          ["body", "Hi"],
        ],
        { accept: "application/json" },
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.thread.entries[0].body).toBe("Hi");
    // What the inbox page needs to catch up without reloading.
    expect(body.waiting).toBe("Waiting on Sam");
    expect(body.agent).toContain("Conversation since");
    expect(body.github).toContain("## Conversation");
    const bad = await feedback.handlers.adminThread(
      formPost(
        PATHS.adminThread,
        "alex",
        [
          ["id", "1"],
          ["action", "reply"],
        ],
        {
          accept: "application/json",
        },
      ),
    );
    expect(bad.status).toBe(400);
  });

  test("resolve ticked: several at once, or a nudge when none are ticked", async () => {
    const { feedback, calls } = setup();
    for (const comment of ["a", "b", "c"]) {
      await feedback.handlers.items(post("alex", newFeedback({ comment })));
    }
    await feedback.handlers.adminStatus(
      formPost(PATHS.adminStatus, "alex", [
        ["id", "1"],
        ["id", "3"],
        ["id", "3"],
        ["status", "resolved"],
      ]),
    );
    expect(calls.flashes.at(-1)).toBe("2 items updated.");
    const statuses = await db`SELECT status FROM feedback_item ORDER BY id`;
    expect(statuses.map((r: { status: string }) => r.status)).toEqual([
      "resolved",
      "open",
      "resolved",
    ]);
    await feedback.handlers.adminStatus(
      formPost(PATHS.adminStatus, "alex", [["status", "resolved"]]),
    );
    expect(calls.flashes.at(-1)).toBe("Tick at least one item first.");
  });
});
