import type { SQL } from "bun";
import type { AdminItem, AdminPageProps } from "./admin";
import { feedbackEnabled } from "./config";
import {
  pageToAgentInstructions,
  toAgentInstructions,
  toGitHubIssue,
} from "./format";
import {
  type CaptchaChallenge,
  CSRF_HEADER,
  type FeedbackItem,
  type FeedbackStatus,
  isStatus,
  LIMITS,
  PATHS,
  type PageItems,
  type SessionInfo,
  type ThreadResponse,
} from "./shared";
import {
  addToThread,
  closedItems,
  deleteOwnItem,
  type EntryWriter,
  hashSession,
  insertItem,
  isAuthor,
  listItems,
  markSeen,
  type Owner,
  openGeneralNotes,
  openItemsForPath,
  pathsWithFeedback,
  seenAt,
  setStatus,
  threadFor,
  updateOwnItem,
  viewerKey,
  withSummaries,
} from "./store";
import {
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
   * An author changing or deleting their own item, while it is still open.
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
          "That feedback can't be changed: it isn't yours, or it has been closed.",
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

  /** The panel has been looked at: what's there now is no longer new. */
  const seen = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "POST") return methodNotAllowed("POST");
    try {
      const csrf = await config.checkCsrf(req, {
        method: "POST",
        path: PATHS.seen,
      });
      if (!csrf.ok) return csrf.response;
      const viewer = viewerKey(ownerOf(await config.readSession(req)));
      if (!viewer) {
        return jsonError(401, "no_session", "Reload the page and try again.");
      }
      await markSeen(db, viewer);
      return new Response(null, {
        status: 204,
        headers: { "Cache-Control": "no-store" },
      });
    } catch (err) {
      reportError("seen request failed", err);
      return jsonError(500, "server_error", "Something went wrong.");
    }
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

  const readFilter = (url: URL) => {
    const rawStatus = url.searchParams.get("status");
    const status: FeedbackStatus | null =
      rawStatus === null || rawStatus === ""
        ? "open"
        : rawStatus === "all"
          ? null
          : isStatus(rawStatus)
            ? rawStatus
            : "open";
    const rawPath = url.searchParams.get("path");
    const path = rawPath ? readPath(rawPath) : null;
    return { status, path };
  };

  const adminList = async (req: R): Promise<Response> => {
    if (!isEnabled()) return notFound(req);
    if (req.method !== "GET" && req.method !== "HEAD") {
      return methodNotAllowed("GET, HEAD");
    }
    const url = new URL(req.url);
    const gate = await requireAdmin(req, url.pathname + url.search);
    if (!gate.ok) return gate.response;

    const filter = readFilter(url);
    const [rows, paths] = await Promise.all([
      listItems(db, filter),
      pathsWithFeedback(db),
    ]);
    const adminItems: AdminItem[] = rows.map((item) => ({
      item,
      agent: toAgentInstructions(item),
      github: toGitHubIssue(item),
    }));
    const openOnPage = filter.path
      ? rows.filter((r) => r.status === "open").reverse()
      : [];

    const props: AdminPageProps = {
      items: adminItems,
      paths,
      filter: { path: filter.path, status: filter.status ?? "all" },
      pageCopy:
        filter.path && openOnPage.length > 0
          ? {
              path: filter.path,
              count: openOnPage.length,
              agent: pageToAgentInstructions(filter.path, openOnPage),
            }
          : null,
      statusCsrfToken: await config.csrfToken(
        gate.session.sessionId,
        "POST",
        PATHS.adminStatus,
      ),
      returnTo: url.pathname + url.search,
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
    const rawId = form.get("id");
    const id =
      typeof rawId === "string" && /^[1-9]\d{0,17}$/.test(rawId)
        ? Number(rawId)
        : null;
    const status = form.get("status");
    if (id === null || !isStatus(status)) {
      config.flash?.(req, "That change wasn't understood.", "error");
      return redirect(back);
    }
    const changed = await setStatus(db, id, status, {
      userId: gate.session.user.id,
      userLabel: gate.session.user.label,
      admin: true,
    });
    config.flash?.(
      req,
      changed
        ? `Feedback #${id} updated.`
        : `Feedback #${id} no longer exists.`,
      changed ? "success" : "error",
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
    },
    /** Mount with the fork's admin routes. */
    adminRoutes: {
      [PATHS.admin]: adminList,
      [PATHS.adminStatus]: adminStatus,
    },
    handlers: {
      session,
      items,
      itemEdit,
      thread,
      seen,
      adminList,
      adminStatus,
    },
    csrfHeader: CSRF_HEADER,
  };
};

export type Feedback<R extends Request = Request> = ReturnType<
  typeof createFeedback<R>
>;
