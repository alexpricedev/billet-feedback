// The overlay's only network code: same-origin fetches to the package's own
// routes, so Billet's `connect-src 'self'` covers it unchanged.

import {
  type CaptchaChallenge,
  CSRF_HEADER,
  type FeedbackItem,
  type NewFeedback,
  PATHS,
  type PageItems,
  type Rect,
  type SessionInfo,
  type Shape,
  type ThreadResponse,
  type UpdatesState,
} from "../shared";

export class FeedbackApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fields: Record<string, string> = {},
    readonly captcha: CaptchaChallenge | null = null,
  ) {
    super(message);
  }
}

const readError = async (res: Response): Promise<FeedbackApiError> => {
  try {
    const body = (await res.json()) as {
      error?: {
        message?: string;
        fields?: Record<string, string>;
        captcha?: CaptchaChallenge | null;
      };
    };
    return new FeedbackApiError(
      body.error?.message ?? `Request failed (${res.status}).`,
      res.status,
      body.error?.fields ?? {},
      body.error?.captcha ?? null,
    );
  } catch {
    const text =
      res.status === 403 ? "Your session expired. Reload the page." : "";
    return new FeedbackApiError(
      text || `Request failed (${res.status}).`,
      res.status,
    );
  }
};

export const fetchSession = async (path: string): Promise<SessionInfo> => {
  const res = await fetch(`${PATHS.session}?path=${encodeURIComponent(path)}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as SessionInfo;
};

/** The page's open pins, and the open general notes from every page. */
export const fetchItems = async (path: string): Promise<PageItems> => {
  const res = await fetch(`${PATHS.items}?path=${encodeURIComponent(path)}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw await readError(res);
  const body = (await res.json()) as Partial<PageItems>;
  return {
    items: body.items ?? [],
    notes: body.notes ?? [],
    done: body.done ?? [],
    seenAt: body.seenAt ?? null,
    loadedAt: body.loadedAt ?? null,
  };
};

export const postItem = async (
  csrfToken: string,
  item: NewFeedback,
): Promise<FeedbackItem> => {
  const res = await fetch(PATHS.items, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      [CSRF_HEADER]: csrfToken,
    },
    body: JSON.stringify(item),
  });
  if (!res.ok) throw await readError(res);
  return ((await res.json()) as { item: FeedbackItem }).item;
};

/** Change your own open item's comment and drawings. */
export const editItem = async (
  editToken: string,
  change: {
    id: number;
    comment: string;
    shapes: Shape[];
    lastRect: Rect | null;
  },
): Promise<FeedbackItem> => {
  const res = await fetch(PATHS.itemEdit, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      [CSRF_HEADER]: editToken,
    },
    body: JSON.stringify({ action: "update", ...change }),
  });
  if (!res.ok) throw await readError(res);
  return ((await res.json()) as { item: FeedbackItem }).item;
};

/** Delete your own open item. */
export const deleteItem = async (
  editToken: string,
  id: number,
): Promise<void> => {
  const res = await fetch(PATHS.itemEdit, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      [CSRF_HEADER]: editToken,
    },
    body: JSON.stringify({ action: "delete", id }),
  });
  if (!res.ok) throw await readError(res);
};

/** Give an address for the daily update. It has to be confirmed by email. */
export const postUpdates = async (
  updatesToken: string,
  email: string,
  path: string,
): Promise<UpdatesState | null> => {
  const res = await fetch(PATHS.updates, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      [CSRF_HEADER]: updatesToken,
    },
    body: JSON.stringify({ email, path }),
  });
  if (!res.ok) throw await readError(res);
  return ((await res.json()) as { updates: UpdatesState | null }).updates;
};

/** An item and its whole thread. */
export const fetchThread = async (id: number): Promise<ThreadResponse> => {
  const res = await fetch(`${PATHS.thread}?id=${id}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as ThreadResponse;
};

/** Reply, mark done or reopen: answers the thread as it now stands. */
export const postThread = async (
  threadToken: string,
  post: {
    itemId: number;
    body?: string;
    status?: "open" | "resolved";
    guestName?: string;
    captcha?: string;
  },
): Promise<ThreadResponse> => {
  const res = await fetch(PATHS.thread, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      [CSRF_HEADER]: threadToken,
    },
    body: JSON.stringify(post),
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as ThreadResponse;
};

/**
 * Note that everything in the panel has now been seen. `keepalive` lets it
 * finish as the page goes away; unlike sendBeacon it can carry the CSRF header.
 * Failures don't matter: things just stay marked new a little longer.
 */
export const postSeen = (seenToken: string, loadedAt: string): void => {
  void fetch(`${PATHS.seen}?at=${encodeURIComponent(loadedAt)}`, {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
    headers: { [CSRF_HEADER]: seenToken },
  }).catch(() => {});
};
