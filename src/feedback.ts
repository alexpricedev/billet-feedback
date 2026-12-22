import type { SQL } from "bun";
import {
  type AdminPageProps,
  type AdminRow,
  inboxUrl,
  waitingLine,
} from "./admin";
import type { AuthorDigest } from "./author-digest";
import { feedbackEnabled, looksLikeEmail } from "./config";
import { noticePage } from "./email";
import { toAgentInstructions, toGitHubIssue } from "./format";
import {
  type CaptchaChallenge,
  CSRF_HEADER,
  type FeedbackItem,
  isStatus,
  LIMITS,
  PATHS,
  type PageItems,
  type SessionInfo,
  STATUS_LABELS,
  type ThreadResponse,
  type UpdatesState,
} from "./shared";
import {
  addressStopped,
  addToThread,
  closedItems,
  confirmation,
  confirmUpdates,
  databaseTime,
  deleteOwnItem,
  type EntryWriter,
  entriesFor,
  hashSession,
  type InboxView,
  inboxCounts,
  insertItem,
  isAuthor,
  isInboxView,
  listInbox,
  markAdminSeen,
  markSeen,
  type Owner,
  openGeneralNotes,
  openItemsForPath,
  requestUpdates,
  seenAt,
  setStatus,
  setUpdatesStopped,
  subscription,
  threadFor,
  updateOwnItem,
  updatesStopped,
  viewerKey,
  withSummaries,
} from "./store";
import {
  cleanLine,
  cleanText,
  readId,
  readPath,
  validateEdit,
  validateNewFeedback,
  validateThreadPost,
} from "./validate";

/** Who is making a request, as the fork reports it. */
export interface FeedbackUser {
  /** The fork's user id, stored as text. */
  id: string;
  /** How the user is shown on items, e.g. their email. */
  label: string;
  /** A platform admin (Billet: `users.role === "admin"`). Not an org role. */
  isAdmin: boolean;
}

export interface FeedbackSession {
  sessionId: string;
  /** Null for a guest session. */
  user: FeedbackUser | null;
}

export type CsrfResult = { ok: true } | { ok: false; response: Response };

export interface FeedbackConfig<R extends Request = Request> {
  db: SQL;
  /** Defaults to FEEDBACK_ENABLED === "true", read on every request. */
  enabled?: boolean | (() => boolean);
  /**
   * The current session, read without changing anything: never mint a guest
   * session or renew one here. Null when there is no valid session.
   */
  readSession: (req: R) => Promise<FeedbackSession | null>;
  /**
   * The session for someone who has just opened the feedback panel, creating a
   * guest session (and setting its cookie) when there is none. Called only by
   * the session endpoint, so ordinary page loads never create sessions.
   */
  startSession: (req: R) => Promise<FeedbackSession | null>;
  /** Billet: `createCsrfToken`. */
  csrfToken: (
    sessionId: string,
    method: string,
    path: string,
  ) => Promise<string>;
  /** Billet: `checkCsrf`. Must not read the body. */
  checkCsrf: (
    req: R,
    options: { method: string; path: string },
  ) => Promise<CsrfResult>;
  /** Billet: `req => rateLimit(req, "api-write", 20, 60_000)`. Null means allowed. */
  rateLimit?: (req: R) => Response | null;
  /** Billet's captcha. Applied to guests only. Omit to never ask. */
  captcha?: {
    enabled: () => boolean;
    issue: () => CaptchaChallenge;
    verify: (payload: string | null) => boolean;
  };
  /** Draw the admin list inside the fork's own layout. */
  renderAdmin: (req: R, props: AdminPageProps) => Response | Promise<Response>;
  /** The fork's 404 page. Defaults to a plain-text 404. */
  notFound?: (req: R) => Response | Promise<Response>;
  /** Show a one-off message on the next page (Billet: `setFlashCookie`). */
  flash?: (req: R, text: string, type: "success" | "error") => void;
  /**
   * The daily update from `createAuthorDigest`, when the app sends it. The
   * panel then offers guests a way to get it too. Leave it out and the panel
   * never mentions emails.
   */
  updates?: Pick<AuthorDigest, "sendConfirmation" | "emailFor">;
  /** Where to send someone who must sign in. Defaults to /login?next=… */
  loginUrl?: (next: string) => string;
  onError?: (message: string, err: unknown) => void;
}

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });

const jsonError = (status: number, code: string, message: string, extra = {}) =>
  json({ error: { code, message, ...extra } }, status);

const methodNotAllowed = (allow: string) =>
  new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: allow },
  });

const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { Location: location } });

/** A JSON request body, or the error response to send instead. */
const readJsonBody = async (
  req: Request,
): Promise<
  { ok: true; value: unknown } | { ok: false; response: Response }
> => {
  const mediaType = (req.headers.get("content-type") ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== "application/json") {
    return {
      ok: false,
      response: jsonError(
        415,
        "unsupported_media_type",
        "Send application/json.",
      ),
    };
  }
  const text = await readCappedText(req, LIMITS.body);
  if (text === null) {
    return {
      ok: false,
      response: jsonError(413, "too_large", "That is too large to save."),
    };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      response: jsonError(400, "invalid_json", "The body isn't valid JSON."),
    };
  }
};

/** Read a body as text, refusing anything over `limit` bytes. Null when too big. */
const readCappedText = async (
  req: Request,
  limit: number,
): Promise<string | null> => {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) return null;
  const text = await req.text();
  return new TextEncoder().encode(text).length > limit ? null : text;
};

export const createFeedback = <R extends Request = Request>(
  config: FeedbackConfig<R>,
) => {
  const { db } = config;

  const isEnabled = (): boolean => {
    if (typeof config.enabled === "function") return config.enabled();
    if (typeof config.enabled === "boolean") return config.enabled;
    return feedbackEnabled();
  };

  const notFound = async (req: R): Promise<Response> =>
    config.notFound
      ? config.notFound(req)
      : new Response("Not Found", {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });

  const reportError = (message: string, err: unknown): void => {
    config.onError?.(`billet-feedback: ${message}`, err);
  };

  const loginUrl =
    config.loginUrl ??
    ((next: string) => `/login?next=${encodeURIComponent(next)}`);

  const captchaOn = (): boolean => config.captcha?.enabled() ?? false;

  /** Where this person's updates go, for the panel. */
  const updatesState = async (
    current: FeedbackSession,
    /** The page to come back to after signing in. */
    page: string,
  ): Promise<UpdatesState | null> => {
    if (!config.updates) return null;
    try {
      const owner: Owner = {
        userId: current.user?.id ?? null,
        sessionHash: hashSession(current.sessionId),
      };
      if (current.user) {
        const address = await config.updates.emailFor(current.user.id);
        if (address && (await addressStopped(db, address))) return null;
        return address
          ? { address, pending: null, canChange: false, signInUrl: null }
          : null;
      }
      const stored = await subscription(db, viewerKey(owner) as string);
      const stopped =
        !!stored?.email && (await addressStopped(db, stored.email));
      if (stopped && !stored?.pending) return null;
      return {
        address: stopped ? null : (stored?.email ?? null),
        pending: stored?.pending ?? null,
        canChange: true,
        signInUrl: loginUrl(page),
      };
    } catch (err) {
      // Leaving feedback has to work whatever is wrong with the emails.
      reportError("reading the updates address failed", err);
      return null;
    }
  };

  // --- GET /feedback/api/session ------------------------------------------

  const session = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "GET") return methodNotAllowed("GET");

    const current = await config.startSession(req);
    if (!current) {
      return jsonError(
        503,
        "no_session",
        "Couldn't start a session. Reload the page and try again.",
      );
    }
    const body: SessionInfo = {
      user: current.user ? { name: current.user.label } : null,
      csrfToken: await config.csrfToken(current.sessionId, "POST", PATHS.items),
      editToken: await config.csrfToken(
        current.sessionId,
        "POST",
        PATHS.itemEdit,
      ),
      threadToken: await config.csrfToken(
        current.sessionId,
        "POST",
        PATHS.thread,
      ),
      seenToken: await config.csrfToken(current.sessionId, "POST", PATHS.seen),
      updatesToken: await config.csrfToken(
        current.sessionId,
        "POST",
        PATHS.updates,
      ),
      updates: await updatesState(
        current,
        readPath(new URL(req.url).searchParams.get("path")) ?? "/",
      ),
      captcha:
        !current.user && captchaOn() && config.captcha
          ? config.captcha.issue()
          : null,
    };
    return json(body);
  };

  // --- GET and POST /feedback/api/items -------------------------------------

  /** Who is asking, for marking and changing their own items. */
  const ownerOf = (current: FeedbackSession | null): Owner | null =>
    current
      ? {
          userId: current.user?.id ?? null,
          // Kept for signed-in users too: a guest who later signs in can
          // still edit what they wrote before.
          sessionHash: hashSession(current.sessionId),
        }
      : null;

  const listForPage = async (req: R): Promise<Response> => {
    const path = readPath(new URL(req.url).searchParams.get("path"));
    if (path === null) {
      return jsonError(400, "invalid_path", "Pass ?path= with the page path.");
    }
    const owner = ownerOf(await config.readSession(req));
    const viewer = viewerKey(owner);
    // Before the lists are read, so nothing can fall between the two.
    const loadedAt = await databaseTime(db);
    const [pins, openNotes, closed, seen] = await Promise.all([
      openItemsForPath(db, path, owner),
      openGeneralNotes(db, owner),
      closedItems(db, owner),
      viewer ? seenAt(db, viewer) : Promise.resolve(null),
    ]);
    const [items, notes, done] = await Promise.all([
      withSummaries(db, pins, owner),
      withSummaries(db, openNotes, owner),
      withSummaries(db, closed, owner),
    ]);
    // New to this person: something happened since they last looked, and
    // they weren't the one who did it. Nothing is new on a first visit.
    const markUnseen = <T extends FeedbackItem>(item: T): T => ({
      ...item,
      unseen:
        seen !== null &&
        Date.parse(item.lastActivityAt) > seen.getTime() &&
        item.thread?.last !== null &&
        item.thread?.last !== undefined &&
        !item.thread.last.mine,
    });
    const body: PageItems = {
      items: items.map(markUnseen),
      notes: notes.map(markUnseen),
      done: done.map(markUnseen),
      seenAt: seen ? seen.toISOString() : null,
      loadedAt: loadedAt.toISOString(),
    };
    return json(body);
  };

  const create = async (req: R): Promise<Response> => {
    const limited = config.rateLimit?.(req);
    if (limited) return limited;

    // Before the body is read: checkCsrf may clone the request to look for a
    // form field, and the header is where the overlay puts the token.
    const csrf = await config.checkCsrf(req, {
      method: "POST",
      path: PATHS.items,
    });
    if (!csrf.ok) return csrf.response;

    const mediaType = (req.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (mediaType !== "application/json") {
      return jsonError(415, "unsupported_media_type", "Send application/json.");
    }

    const text = await readCappedText(req, LIMITS.body);
    if (text === null) {
      return jsonError(413, "too_large", "That feedback is too large to save.");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return jsonError(400, "invalid_json", "The body isn't valid JSON.");
    }

    const result = validateNewFeedback(parsed);
    if (!result.ok) {
      return jsonError(
        400,
        "invalid_feedback",
        "Check the highlighted fields.",
        {
          fields: result.errors,
        },
      );
    }
    const item = result.value;

    // CSRF passed, so there is a session; read who it belongs to.
    const current = await config.readSession(req);
    if (!current) {
      return jsonError(401, "no_session", "Reload the page and try again.");
    }

    if (current.user) {
      const saved = await insertItem(db, item, {
        userId: current.user.id,
        userLabel: current.user.label,
      });
      return json({ item: saved }, 201);
    }

    if (!item.guestName) {
      return jsonError(400, "invalid_feedback", "Sign in or give your name.", {
        fields: { guestName: "Give your name, or sign in." },
      });
    }
    if (captchaOn() && !config.captcha?.verify(item.captcha ?? null)) {
      return jsonError(
        400,
        "captcha_failed",
        "The spam check didn't pass. Try sending again.",
        { captcha: config.captcha?.issue() ?? null },
      );
    }
    const saved = await insertItem(db, item, {
      guestName: item.guestName,
      sessionHash: hashSession(current.sessionId),
    });
    return json({ item: saved }, 201);
  };

  const items = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    try {
      if (req.method === "GET" || req.method === "HEAD")
        return listForPage(req);
      if (req.method === "POST") return await create(req);
      return methodNotAllowed("GET, HEAD, POST");
    } catch (err) {
      reportError("items request failed", err);
      return jsonError(
        500,
        "server_error",
        "Something went wrong saving that.",
      );
    }
  };

  // --- POST /feedback/api/items/edit ---------------------------------------

  /**
   * An author changing or deleting their own item, while it is open and nobody has replied.
   * Signed-in authors are matched by user id; guests by their session.
   * Someone else's item, a closed one and a missing one all get the same 404.
   */
  const itemEdit = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "POST") return methodNotAllowed("POST");
    try {
      const limited = config.rateLimit?.(req);
      if (limited) return limited;
      const csrf = await config.checkCsrf(req, {
        method: "POST",
        path: PATHS.itemEdit,
      });
      if (!csrf.ok) return csrf.response;

      const mediaType = (req.headers.get("content-type") ?? "")
        .split(";")[0]
        ?.trim()
        .toLowerCase();
      if (mediaType !== "application/json") {
        return jsonError(
          415,
          "unsupported_media_type",
          "Send application/json.",
        );
      }
      const text = await readCappedText(req, LIMITS.body);
      if (text === null) {
        return jsonError(
          413,
          "too_large",
          "That feedback is too large to save.",
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return jsonError(400, "invalid_json", "The body isn't valid JSON.");
      }
      const result = validateEdit(parsed);
      if (!result.ok) {
        return jsonError(
          400,
          "invalid_feedback",
          "Check the highlighted fields.",
          {
            fields: result.errors,
          },
        );
      }

      const owner = ownerOf(await config.readSession(req));
      if (!owner) {
        return jsonError(401, "no_session", "Reload the page and try again.");
      }
      const notYours = () =>
        jsonError(
          404,
          "not_found",
          "That feedback can't be changed: it isn't yours, it has been closed, or someone has replied to it.",
        );

      if (result.value.action === "delete") {
        return (await deleteOwnItem(db, owner, result.value.id))
          ? json({ deleted: result.value.id })
          : notYours();
      }
      const saved = await updateOwnItem(db, owner, result.value);
      return saved ? json({ item: saved }) : notYours();
    } catch (err) {
      reportError("edit request failed", err);
      return jsonError(
        500,
        "server_error",
        "Something went wrong saving that.",
      );
    }
  };

  // --- GET and POST /feedback/api/thread ------------------------------------

  const readThread = async (req: R): Promise<Response> => {
    const id = readId(new URL(req.url).searchParams.get("id"));
    if (id === null) {
      return jsonError(400, "invalid_id", "Pass ?id= with the item id.");
    }
    const current = await config.readSession(req);
    const owner = ownerOf(current);
    const thread = await threadFor(db, id, owner);
    if (!thread) {
      return jsonError(404, "not_found", "That feedback no longer exists.");
    }
    const body: ThreadResponse = {
      thread,
      canChangeStatus:
        !!current?.user?.isAdmin ||
        (!!owner && (await isAuthor(db, id, owner)) === true),
    };
    return json(body);
  };

  /**
   * A reply, a status change, or both. Anyone with the panel may reply; only
   * the item's author or a platform admin may mark it done or reopen it.
   */
  const postThread = async (req: R): Promise<Response> => {
    const limited = config.rateLimit?.(req);
    if (limited) return limited;
    const csrf = await config.checkCsrf(req, {
      method: "POST",
      path: PATHS.thread,
    });
    if (!csrf.ok) return csrf.response;

    const body = await readJsonBody(req);
    if (!body.ok) return body.response;
    const result = validateThreadPost(body.value);
    if (!result.ok) {
      return jsonError(400, "invalid_reply", "Check the highlighted fields.", {
        fields: result.errors,
      });
    }
    const post = result.value;

    const current = await config.readSession(req);
    const owner = ownerOf(current);
    if (!current || !owner) {
      return jsonError(401, "no_session", "Reload the page and try again.");
    }

    let writer: EntryWriter;
    if (current.user) {
      writer = {
        userId: current.user.id,
        userLabel: current.user.label,
        sessionHash: owner.sessionHash as string,
        admin: current.user.isAdmin,
      };
    } else {
      if (!post.guestName) {
        return jsonError(400, "invalid_reply", "Sign in or give your name.", {
          fields: { guestName: "Give your name, or sign in." },
        });
      }
      if (captchaOn() && !config.captcha?.verify(post.captcha ?? null)) {
        return jsonError(
          400,
          "captcha_failed",
          "The spam check didn't pass. Try sending again.",
          { captcha: config.captcha?.issue() ?? null },
        );
      }
      writer = {
        guestName: post.guestName,
        sessionHash: owner.sessionHash as string,
        admin: false,
      };
    }

    const authored = await isAuthor(db, post.itemId, owner);
    if (authored === null) {
      return jsonError(404, "not_found", "That feedback no longer exists.");
    }
    if (post.status !== null && !authored && !writer.admin) {
      return jsonError(
        403,
        "not_allowed",
        "Only the person who left this can mark it done or reopen it. You can still reply.",
      );
    }

    const added = await addToThread(db, post.itemId, writer, {
      body: post.body,
      status: post.status,
    });
    const thread = added ? await threadFor(db, post.itemId, owner) : null;
    if (!thread) {
      return jsonError(404, "not_found", "That feedback no longer exists.");
    }
    const response: ThreadResponse = {
      thread,
      canChangeStatus: authored || writer.admin,
    };
    return json(response, 201);
  };

  const thread = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    try {
      if (req.method === "GET" || req.method === "HEAD") {
        return await readThread(req);
      }
      if (req.method === "POST") return await postThread(req);
      return methodNotAllowed("GET, HEAD, POST");
    } catch (err) {
      reportError("thread request failed", err);
      return jsonError(
        500,
        "server_error",
        "Something went wrong saving that.",
      );
    }
  };

  // --- POST /feedback/api/seen ---------------------------------------------

  /**
   * The panel has been looked at: what it showed is no longer new. `?at=` is
   * when its lists were loaded, because a panel left open doesn't show what
   * arrives later.
   */
  const seen = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "POST") return methodNotAllowed("POST");
    try {
      const csrf = await config.checkCsrf(req, {
        method: "POST",
        path: PATHS.seen,
      });
      if (!csrf.ok) return csrf.response;
      const owner = ownerOf(await config.readSession(req));
      const viewer = viewerKey(owner);
      if (!viewer) {
        return jsonError(401, "no_session", "Reload the page and try again.");
      }
      const at = new Date(new URL(req.url).searchParams.get("at") ?? "");
      const upTo = Number.isNaN(at.getTime()) ? null : at;
      await markSeen(db, viewer, upTo);
      // Someone who left feedback as a guest and then signed in has seen that
      // too.
      const asGuest = viewerKey({
        userId: null,
        sessionHash: owner?.sessionHash ?? null,
      });
      if (config.updates && asGuest && asGuest !== viewer) {
        if (await subscription(db, asGuest)) await markSeen(db, asGuest, upTo);
      }
      return new Response(null, {
        status: 204,
        headers: { "Cache-Control": "no-store" },
      });
    } catch (err) {
      reportError("seen request failed", err);
      return jsonError(500, "server_error", "Something went wrong.");
    }
  };

  // --- POST /feedback/api/updates -------------------------------------------

  /** A guest giving the address their updates should go to. */
  const updates = async (req: R): Promise<Response> => {
    if (!isEnabled() || !config.updates) return notFound(req);
    if (req.method !== "POST") return methodNotAllowed("POST");
    try {
      const limited = config.rateLimit?.(req);
      if (limited) return limited;
      const csrf = await config.checkCsrf(req, {
        method: "POST",
        path: PATHS.updates,
      });
      if (!csrf.ok) return csrf.response;
      const body = await readJsonBody(req);
      if (!body.ok) return body.response;
      const raw = (body.value as { email?: unknown } | null)?.email;
      const email = typeof raw === "string" ? raw.trim() : "";
      if (email.length > LIMITS.email || !looksLikeEmail(email)) {
        return jsonError(400, "invalid_email", "Check the email address.");
      }
      const current = await config.readSession(req);
      if (!current) {
        return jsonError(401, "no_session", "Reload the page and try again.");
      }
      if (current.user) {
        return jsonError(
          400,
          "signed_in",
          "Updates go to the address on your account.",
        );
      }
      const asked = await requestUpdates(
        db,
        hashSession(current.sessionId),
        email,
      );
      if ("refused" in asked) {
        return asked.refused === "no_feedback"
          ? jsonError(400, "no_feedback", "Leave a comment first.")
          : jsonError(
              429,
              "too_many",
              "We’ve sent a few of these today. Check that inbox, or try again tomorrow.",
            );
      }
      try {
        await config.updates.sendConfirmation(email, asked.token);
      } catch (err) {
        await asked.undo();
        reportError("sending a confirmation failed", err);
        return jsonError(
          502,
          "not_sent",
          "Couldn’t send to that address. Check it, or try again later.",
        );
      }
      const page = readPath((body.value as { path?: unknown }).path) ?? "/";
      return json({ updates: await updatesState(current, page) }, 201);
    } catch (err) {
      reportError("updates request failed", err);
      return jsonError(500, "server_error", "Something went wrong.");
    }
  };

  // --- GET and POST /feedback/updates/confirm -------------------------------

  const notice = (
    status: number,
    page: Parameters<typeof noticePage>[0],
  ): Response =>
    new Response(noticePage(page), {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        // The token is in the URL.
        "Referrer-Policy": "no-referrer",
      },
    });

  /** A link token, or null when it isn't one. */
  const linkToken = (req: R): string | null => {
    const token = new URL(req.url).searchParams.get("t") ?? "";
    return /^[0-9a-f]{64}$/.test(token) ? token : null;
  };

  /**
   * The link in the confirmation email. As with the stop link, GET only asks
   * (a mail scanner opening it mustn't sign someone up) and the token is the
   * proof, so it works on any device.
   */
  const updatesConfirm = async (req: R): Promise<Response> => {
    if (!isEnabled() || !config.updates) return notFound(req);
    if (req.method !== "GET" && req.method !== "POST") {
      return methodNotAllowed("GET, POST");
    }
    try {
      const token = linkToken(req);
      const found = token ? await confirmation(db, token) : null;
      if (token && found) {
        if (req.method === "POST" && !found.confirmed) {
          const limited = config.rateLimit?.(req);
          if (limited) return limited;
          await confirmUpdates(db, token);
        }
        return notice(
          200,
          req.method === "POST" || found.confirmed
            ? {
                title: "You’re all set",
                body: `We’ll email ${found.address} when your comments get a reply or are done. One email a day at most.`,
              }
            : {
                title: "Get updates on your feedback?",
                body: `We’ll email ${found.address} when your comments get a reply or are done. One email a day at most.`,
                action: { label: "Confirm", value: "confirm" },
              },
        );
      }
    } catch (err) {
      reportError("confirming updates failed", err);
      return notice(500, {
        title: "Something went wrong",
        body: "Nothing was changed. Try the link again in a minute.",
      });
    }
    return notice(404, {
      title: "That link doesn’t work any more",
      body: "Open the feedback panel where you left your comment and ask for a new one.",
    });
  };

  // --- GET and POST /feedback/updates/stop ----------------------------------

  /**
   * The link in each daily update. GET only asks, because mail scanners open
   * every link; POST does it. There's no CSRF check: the token in the URL is
   * the proof, and a mail app's own unsubscribe button posts here with no
   * session at all (RFC 8058).
   */
  const updatesStop = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "GET" && req.method !== "POST") {
      return methodNotAllowed("GET, POST");
    }
    const token = linkToken(req);
    const stoppedPage = {
      title: "You won’t get any more of these",
      body: "Your feedback is still there, and replies still show in the feedback panel.",
      action: { label: "Start them again", value: "start" },
    };
    const askPage = {
      title: "Stop emails about your feedback?",
      body: "We send one a day at most, when a comment of yours gets a reply or is done.",
      action: { label: "Stop these emails", value: "stop" },
    };
    try {
      if (req.method === "POST") {
        const limited = config.rateLimit?.(req);
        if (limited) return limited;
        const sent = new URLSearchParams(
          (await readCappedText(req, LIMITS.body)) ?? "",
        );
        const stop = sent.get("action") !== "start";
        if (token) {
          if (await setUpdatesStopped(db, token, stop)) {
            return notice(
              200,
              stop
                ? stoppedPage
                : {
                    title: "You’ll get updates again",
                    body: "One email a day at most, when a comment of yours gets a reply or is done.",
                  },
            );
          }
        }
      } else if (token) {
        const stopped = await updatesStopped(db, token);
        if (stopped !== null)
          return notice(200, stopped ? stoppedPage : askPage);
      }
    } catch (err) {
      reportError("stopping updates failed", err);
      return notice(500, {
        title: "Something went wrong",
        body: "Nothing was changed. Try the link again in a minute.",
      });
    }
    return notice(404, {
      title: "That link doesn’t work",
      body: "Use the “Stop these emails” link in the latest email you were sent.",
    });
  };

  // --- Admin --------------------------------------------------------------

  type AdminGate =
    | { ok: true; session: FeedbackSession & { user: FeedbackUser } }
    | { ok: false; response: Response };

  const requireAdmin = async (req: R, next: string): Promise<AdminGate> => {
    const current = await config.readSession(req);
    if (!current?.user)
      return { ok: false, response: redirect(loginUrl(next)) };
    // A non-admin gets the same answer as a missing page: nothing here to find.
    if (!current.user.isAdmin)
      return { ok: false, response: await notFound(req) };
    return {
      ok: true,
      session: current as FeedbackSession & { user: FeedbackUser },
    };
  };

  /** The inbox's view, search, page and opened item, from its URL. */
  const readInbox = (url: URL) => {
    const rawView = url.searchParams.get("view");
    const rawStatus = url.searchParams.get("status");
    // Links from before the inbox said ?status=; closed statuses are Done now.
    const view: InboxView = isInboxView(rawView)
      ? rawView
      : rawStatus === "resolved" || rawStatus === "wont_fix"
        ? "done"
        : "open";
    const q = cleanLine(url.searchParams.get("q") ?? "").slice(0, 200);
    const rawPath = url.searchParams.get("path");
    const path = rawPath ? readPath(rawPath) : null;
    const id = readId(url.searchParams.get("id"));
    return { view, q, path, id };
  };

  const adminList = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "GET" && req.method !== "HEAD") {
      return methodNotAllowed("GET, HEAD");
    }
    const url = new URL(req.url);
    const gate = await requireAdmin(req, url.pathname + url.search);
    if (!gate.ok) return gate.response;

    const inbox = readInbox(url);
    const found = await listInbox(db, inbox);
    const items = await withSummaries(
      db,
      found.map((row) => row.item),
    );
    // Open what was asked for, or else the top of the list.
    const openedId = inbox.id ?? items[0]?.id ?? null;
    const thread = openedId ? await threadFor(db, openedId) : null;
    if (thread) await markAdminSeen(db, thread.item.id);
    // Counted after opening, so the item on screen isn't counted as unread.
    const counts = await inboxCounts(db);

    // Each row's agent text carries its thread, for copying several at once.
    const threads = await entriesFor(
      db,
      items.map((item) => item.id),
    );
    const rows: AdminRow[] = items.map((item, i) => ({
      item,
      unread: !!found[i]?.unread && item.id !== thread?.item.id,
      agent: toAgentInstructions(item, threads.get(item.id) ?? []),
    }));
    const props: AdminPageProps = {
      rows,
      view: inbox.view,
      q: inbox.q,
      path: inbox.path,
      counts,
      opened: thread
        ? {
            item: thread.item,
            entries: thread.entries,
            agent: toAgentInstructions(thread.item, thread.entries),
            github: toGitHubIssue(thread.item, thread.entries),
          }
        : null,
      tokens: {
        status: await config.csrfToken(
          gate.session.sessionId,
          "POST",
          PATHS.adminStatus,
        ),
        thread: await config.csrfToken(
          gate.session.sessionId,
          "POST",
          PATHS.adminThread,
        ),
      },
      returnTo: inboxUrl(inbox, thread?.item.id ?? null),
    };
    return config.renderAdmin(req, props);
  };

  /** Only send people back to the admin list, never anywhere else. */
  const safeReturn = (value: FormDataEntryValue | null): string => {
    if (typeof value !== "string") return PATHS.admin;
    return value === PATHS.admin || value.startsWith(`${PATHS.admin}?`)
      ? value
      : PATHS.admin;
  };

  const adminStatus = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "POST") return methodNotAllowed("POST");
    const gate = await requireAdmin(req, PATHS.admin);
    if (!gate.ok) return gate.response;

    const csrf = await config.checkCsrf(req, {
      method: "POST",
      path: PATHS.adminStatus,
    });
    if (!csrf.ok) return csrf.response;

    const form = await req.formData();
    const back = safeReturn(form.get("return_to"));
    // One id from an item's own buttons; several from the ticked rows.
    const raw = form.getAll("id");
    const ids = [...new Set(raw.map(readId))];
    const status = form.get("status");
    if (raw.length === 0) {
      config.flash?.(req, "Tick at least one item first.", "error");
      return redirect(back);
    }
    if (ids.includes(null) || ids.length > 200 || !isStatus(status)) {
      config.flash?.(req, "That change wasn't understood.", "error");
      return redirect(back);
    }
    const by = {
      userId: gate.session.user.id,
      userLabel: gate.session.user.label,
      admin: true,
    };
    let changed = 0;
    for (const id of ids as number[]) {
      if (await setStatus(db, id, status, by)) changed++;
    }
    const [only] = ids as number[];
    config.flash?.(
      req,
      ids.length === 1
        ? changed
          ? `Feedback #${only} updated.`
          : `Feedback #${only} no longer exists.`
        : `${changed} items updated.`,
      changed ? "success" : "error",
    );
    return redirect(back);
  };

  /** What the admin's reply form can do. */
  const ADMIN_ACTIONS = {
    reply: { needsText: true, status: null },
    reply_resolve: { needsText: true, status: "resolved" },
    resolved: { needsText: false, status: "resolved" },
    wont_fix: { needsText: false, status: "wont_fix" },
    open: { needsText: false, status: "open" },
  } as const;

  /**
   * A reply from the admin, a status change, or both. A form post that comes
   * back to the inbox; with Accept: application/json, answers the thread.
   */
  const adminThread = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "POST") return methodNotAllowed("POST");
    const gate = await requireAdmin(req, PATHS.admin);
    if (!gate.ok) return gate.response;
    const csrf = await config.checkCsrf(req, {
      method: "POST",
      path: PATHS.adminThread,
    });
    if (!csrf.ok) return csrf.response;

    const wantsJson = (req.headers.get("accept") ?? "").includes(
      "application/json",
    );
    const form = await req.formData();
    const back = safeReturn(form.get("return_to"));
    const fail = (status: number, code: string, message: string) => {
      if (wantsJson) return jsonError(status, code, message);
      config.flash?.(req, message, "error");
      return redirect(back);
    };

    const id = readId(form.get("id"));
    const rawAction = form.get("action");
    const action =
      typeof rawAction === "string" && Object.hasOwn(ADMIN_ACTIONS, rawAction)
        ? ADMIN_ACTIONS[rawAction as keyof typeof ADMIN_ACTIONS]
        : null;
    if (id === null || action === null) {
      return fail(400, "invalid_reply", "That change wasn't understood.");
    }
    const rawBody = form.get("body");
    const body = typeof rawBody === "string" ? cleanText(rawBody).trim() : "";
    if (body.length > LIMITS.reply) {
      return fail(
        400,
        "invalid_reply",
        `Keep the reply under ${LIMITS.reply} characters.`,
      );
    }
    if (action.needsText && !body) {
      return fail(400, "invalid_reply", "Write a reply first.");
    }

    const added = await addToThread(
      db,
      id,
      {
        userId: gate.session.user.id,
        userLabel: gate.session.user.label,
        admin: true,
      },
      // A status button sends whatever is in the box along with it.
      { body: body || null, status: action.status },
    );
    if (added === null) {
      return fail(404, "not_found", `Feedback #${id} no longer exists.`);
    }
    if (wantsJson) {
      // The thread, and everything on the inbox page that it changes: the
      // copy texts and the row's line, so the page needn't reload.
      const thread = await threadFor(db, id);
      if (!thread)
        return jsonError(404, "not_found", `Feedback #${id} no longer exists.`);
      const [item] = await withSummaries(db, [thread.item]);
      return json({
        thread,
        canChangeStatus: true,
        agent: toAgentInstructions(thread.item, thread.entries),
        github: toGitHubIssue(thread.item, thread.entries),
        waiting: item ? waitingLine(item) : "",
      });
    }
    const label = action.status
      ? STATUS_LABELS[action.status].toLowerCase()
      : "";
    config.flash?.(
      req,
      action.status === null
        ? "Reply sent."
        : body
          ? `Replied, and marked #${id} ${label}.`
          : `Feedback #${id} marked ${label}.`,
      "success",
    );
    return redirect(back);
  };

  return {
    isEnabled,
    /** Mount with the fork's other routes, inside `secureRoutes`. */
    routes: {
      [PATHS.session]: session,
      [PATHS.items]: items,
      [PATHS.itemEdit]: itemEdit,
      [PATHS.thread]: thread,
      [PATHS.seen]: seen,
      [PATHS.updates]: updates,
      [PATHS.updatesConfirm]: updatesConfirm,
      [PATHS.updatesStop]: updatesStop,
    },
    /** Mount with the fork's admin routes. */
    adminRoutes: {
      [PATHS.admin]: adminList,
      [PATHS.adminStatus]: adminStatus,
      [PATHS.adminThread]: adminThread,
    },
    handlers: {
      session,
      items,
      itemEdit,
      thread,
      seen,
      updates,
      updatesConfirm,
      updatesStop,
      adminList,
      adminStatus,
      adminThread,
    },
    csrfHeader: CSRF_HEADER,
  };
};

export type Feedback<R extends Request = Request> = ReturnType<
  typeof createFeedback<R>
>;
