// Types, limits and route paths that the server and the browser overlay both
// use. The overlay bundles this file, so it must import nothing: no "bun", no
// server modules, no DOM types beyond what TypeScript's lib gives it.

/** Where the overlay talks to the server. The fork mounts the handlers here. */
export const PATHS = {
  session: "/feedback/api/session",
  items: "/feedback/api/items",
  /** An author changing or deleting their own open item. */
  itemEdit: "/feedback/api/items/edit",
  /** An item's thread: GET to read it, POST to reply or change its status. */
  thread: "/feedback/api/thread",
  /** POST when the panel closes: everything up to now has been seen. */
  seen: "/feedback/api/seen",
  /** POST a guest's address, to be sent the daily update. */
  updates: "/feedback/api/updates",
  /** The link in the email that checks a guest's address. */
  updatesConfirm: "/feedback/updates/confirm",
  /** The "Stop these emails" link in the daily update. */
  updatesStop: "/feedback/updates/stop",
  admin: "/admin/feedback",
  adminStatus: "/admin/feedback/status",
  /** A reply from the admin, a status change, or both. */
  adminThread: "/admin/feedback/thread",
} as const;

/** Where the Feedback button sits. The panel opens on the same side. */
export const POSITIONS = [
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left",
  "bottom-center",
] as const;
export type FeedbackPosition = (typeof POSITIONS)[number];
export const DEFAULT_POSITION: FeedbackPosition = "bottom-right";

export const isPosition = (value: unknown): value is FeedbackPosition =>
  typeof value === "string" && (POSITIONS as readonly string[]).includes(value);

/**
 * The <meta name> the fork's layout renders with the position, so the overlay
 * knows where to put the button before it draws anything.
 */
export const POSITION_META = "billet-feedback-position";

/** The header the overlay sends its CSRF token in. Billet's `checkCsrf` reads it first. */
export const CSRF_HEADER = "X-CSRF-Token";

export const STATUSES = ["open", "resolved", "wont_fix"] as const;
export type FeedbackStatus = (typeof STATUSES)[number];

export const STATUS_LABELS: Record<FeedbackStatus, string> = {
  open: "Open",
  resolved: "Resolved",
  wont_fix: "Won't fix",
};

export const isStatus = (value: unknown): value is FeedbackStatus =>
  typeof value === "string" && (STATUSES as readonly string[]).includes(value);

export const LIMITS = {
  path: 2048,
  selector: 1000,
  textSnippet: 120,
  comment: 5000,
  reply: 5000,
  guestName: 80,
  email: 254,
  shapes: 30,
  shapeText: 300,
  /** Shape coordinates are CSS pixels from the element's top-left corner. */
  coordinate: 20_000,
  viewportWidth: 20_000,
  /** The whole POST body, in bytes. */
  body: 32_768,
} as const;

/**
 * Something drawn on the page. Coordinates are CSS pixels measured from the
 * top-left corner of the pinned element, so a shape follows the element when
 * the page reflows.
 */
export type Shape =
  | { kind: "arrow"; x1: number; y1: number; x2: number; y2: number }
  | { kind: "box"; x: number; y: number; width: number; height: number }
  | { kind: "text"; x: number; y: number; text: string };

/** Where the element was when the item was written, in document coordinates. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * What an item is about. A pin points at one element on its page, and may have
 * drawings around it. A general note is a question or a point that isn't about
 * any one spot: it keeps the page it was written on, and nothing else.
 */
export const KINDS = ["pin", "general"] as const;
export type FeedbackKind = (typeof KINDS)[number];

/** Where a pin points. A general note has none of this. */
export interface PinTarget {
  selector: string;
  textSnippet: string;
  /** The click point, as a fraction (0–1) of the element's width and height. */
  anchorX: number;
  anchorY: number;
  shapes: Shape[];
  lastRect: Rect;
}

interface NewFeedbackBase {
  /** The page it was written on. */
  path: string;
  viewportWidth: number;
  comment: string;
  /** Only for someone not signed in. Shown as unverified. */
  guestName?: string;
  /** The solved proof-of-work payload, when the app has the captcha on. */
  captcha?: string;
}

/**
 * What the overlay sends to create an item. A body with no `kind` is a pin,
 * as every body was before general notes.
 */
export type NewFeedback =
  | (NewFeedbackBase & { kind?: "pin" } & PinTarget)
  | (NewFeedbackBase & { kind: "general" });

export interface FeedbackAuthor {
  /** A signed-in user's label (from the fork), or the name a guest typed. */
  name: string;
  /** False for a guest: the name was typed, not proven. */
  verified: boolean;
}

interface FeedbackItemBase {
  id: number;
  /** The page it was written on: for a general note, context only. */
  path: string;
  viewportWidth: number;
  comment: string;
  author: FeedbackAuthor;
  status: FeedbackStatus;
  createdAt: string;
  updatedAt: string;
  /** When the author last changed it, or null if never. */
  editedAt: string | null;
  /** True when the person asking wrote it and may still edit it. */
  mine?: boolean;
  /** When it was resolved or marked won't fix; null while open. */
  closedAt: string | null;
  /** Its latest reply or status change, or when it was written. */
  lastActivityAt: string;
  /** Its replies and status changes, summed up, where a list needs them. */
  thread?: ThreadSummary;
  /** Changed by someone else since the person asking last looked. */
  unseen?: boolean;
}

export type PinItem = FeedbackItemBase & { kind: "pin" } & PinTarget;
export type GeneralItem = FeedbackItemBase & { kind: "general" };

/** An item as the API and the admin list see it. */
export type FeedbackItem = PinItem | GeneralItem;

/** What `GET /feedback/api/items` answers. */
export interface PageItems {
  /** Open pins on the page asked about, oldest first. */
  items: PinItem[];
  /** Open general notes from every page, oldest first. */
  notes: GeneralItem[];
  /** Resolved and won't-fix items from every page, most recently closed first. */
  done: FeedbackItem[];
  /** When the person asking last looked at the panel, or null if never. */
  seenAt: string | null;
  /**
   * The server's time just before it read these lists. The panel sends it back
   * on closing: anything later wasn't on screen, so it hasn't been seen.
   */
  loadedAt: string | null;
}

/** Who wrote a reply or changed a status. */
export interface EntryAuthor extends FeedbackAuthor {
  /** Written from the admin, or by a platform admin: shown as the site's team. */
  admin: boolean;
}

interface ThreadEntryBase {
  id: number;
  itemId: number;
  author: EntryAuthor;
  createdAt: string;
  /** True when the person asking wrote it. */
  mine?: boolean;
}

/** A reply in an item's thread. */
export type ReplyEntry = ThreadEntryBase & { kind: "reply"; body: string };
/** A status change, shown in the thread as a one-line event. */
export type StatusEntry = ThreadEntryBase & {
  kind: "status";
  status: FeedbackStatus;
};
export type ThreadEntry = ReplyEntry | StatusEntry;

/** An item and everything said or done about it since, oldest first. */
export interface Thread {
  item: FeedbackItem;
  entries: ThreadEntry[];
}

/** What GET and POST /feedback/api/thread answer. */
export interface ThreadResponse {
  thread: Thread;
  /** The person asking may mark it done or reopen it: its author, or an admin. */
  canChangeStatus: boolean;
}

/** What a list shows about a thread without loading it. */
export interface ThreadSummary {
  replies: number;
  /** The latest reply or status change, or null when there's none. */
  last: ThreadEntry | null;
}

/**
 * The link to one item: its page, with the conversation opened on arrival
 * (`/about#feedback-42`). The overlay reads the hash; it works from an email
 * or a chat as well as from the panel.
 */
export const itemLink = (path: string, id: number): string =>
  `${path}#feedback-${id}`;

/** A page as people read it in a sentence. A bare "/" says little. */
export const pageName = (path: string): string =>
  path === "/" ? "the home page" : path;

/** The same as a heading, or a label on its own. */
export const pageTitle = (path: string): string =>
  path === "/" ? "Home page" : path;

/** The item id in a `#feedback-42` hash, or null. */
export const itemFromHash = (hash: string): number | null => {
  const match = /^#feedback-(\d{1,15})$/.exec(hash);
  return match ? Number(match[1]) : null;
};

/** Up to two initials for an avatar, from a name or an email address. */
export const initialsOf = (name: string): string =>
  name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "?";

/** How an author is shown everywhere: guests always carry "(not signed in)". */
export const authorLabel = (author: FeedbackAuthor): string =>
  author.verified ? author.name : `${author.name} (not signed in)`;

/** Where the daily update about someone's own feedback goes. */
export interface UpdatesState {
  /** Their address, or null when they haven't confirmed one. */
  address: string | null;
  /** An address a guest has given and not confirmed yet. */
  pending: string | null;
  /** A guest can give or change an address; an account's is the app's. */
  canChange: boolean;
  /** For a guest: signing in gets the updates without giving an address. */
  signInUrl: string | null;
}

/** What `GET /feedback/api/session` answers. */
export interface SessionInfo {
  /** Null for someone not signed in, who must give a name. */
  user: { name: string } | null;
  csrfToken: string;
  /** For editing or deleting your own items. */
  editToken: string;
  /** For replying, or marking an item done or reopening it. */
  threadToken: string;
  /** For noting that the panel has been looked at. */
  seenToken: string;
  /** For giving an address for updates. */
  updatesToken: string;
  /**
   * Null when there's nothing to say about emails: the app doesn't send
   * them, or this person has stopped theirs.
   */
  updates: UpdatesState | null;
  /** A proof-of-work challenge to solve before posting, or null. */
  captcha: CaptchaChallenge | null;
}

/** Billet's captcha challenge, as `issueChallenge()` returns it. */
export interface CaptchaChallenge {
  salt: string;
  challenge: string;
  expires: number;
  maxnumber: number;
  signature: string;
}
