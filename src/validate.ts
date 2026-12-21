import {
  LIMITS,
  type NewFeedback,
  type PinTarget,
  type Rect,
  type Shape,
} from "./shared";

// Everything in a POST body is untrusted: anyone who can reach staging while
// the flag is on can send one. This turns a parsed JSON value into a
// NewFeedback or a list of field errors. It never throws.

export type ValidationResult =
  | { ok: true; value: NewFeedback }
  | { ok: false; errors: Record<string, string> };

// C0 and C1 control characters, except tab, newline and carriage return.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const ANY_CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const ALL_CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;

/** Strip control characters a person can't have meant (keeps newlines and tabs). */
export const cleanText = (value: string): string =>
  value.replace(CONTROL_CHARS, "");

/** One line: control characters and line breaks become spaces, runs collapse. */
export const cleanLine = (value: string): string =>
  value.replace(ALL_CONTROL, " ").replace(/\s+/g, " ").trim();

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const coordinate = (value: unknown): number | null =>
  isFiniteNumber(value) && Math.abs(value) <= LIMITS.coordinate
    ? Math.round(value * 10) / 10
    : null;

const fraction = (value: unknown): number | null =>
  isFiniteNumber(value) && value >= 0 && value <= 1 ? value : null;

const readShape = (raw: unknown): Shape | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const s = raw as Record<string, unknown>;
  switch (s.kind) {
    case "arrow": {
      const x1 = coordinate(s.x1);
      const y1 = coordinate(s.y1);
      const x2 = coordinate(s.x2);
      const y2 = coordinate(s.y2);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
      return { kind: "arrow", x1, y1, x2, y2 };
    }
    case "box": {
      const x = coordinate(s.x);
      const y = coordinate(s.y);
      const width = coordinate(s.width);
      const height = coordinate(s.height);
      if (x === null || y === null || width === null || height === null) {
        return null;
      }
      if (width < 0 || height < 0) return null;
      return { kind: "box", x, y, width, height };
    }
    case "text": {
      const x = coordinate(s.x);
      const y = coordinate(s.y);
      if (x === null || y === null || typeof s.text !== "string") return null;
      const text = cleanLine(s.text);
      if (text === "" || text.length > LIMITS.shapeText) return null;
      return { kind: "text", x, y, text };
    }
    default:
      return null;
  }
};

const readRect = (raw: unknown): Rect | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const x = coordinate(r.x);
  const y = coordinate(r.y);
  const width = coordinate(r.width);
  const height = coordinate(r.height);
  if (x === null || y === null || width === null || height === null) {
    return null;
  }
  if (width < 0 || height < 0) return null;
  return { x, y, width, height };
};

/**
 * A page path: starts with one "/", no scheme or host, no query or fragment,
 * no whitespace or control characters. The overlay sends `location.pathname`.
 */
export const readPath = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > LIMITS.path) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (/[\s?#\\]/.test(value) || ANY_CONTROL.test(value)) return null;
  return value;
};

/** The shapes field: absent means none. Problems go into `errors`. */
const readShapes = (raw: unknown, errors: Record<string, string>): Shape[] => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > LIMITS.shapes) {
    errors.shapes = `Expected at most ${LIMITS.shapes} shapes.`;
    return [];
  }
  const read = raw.map(readShape);
  if (read.some((s) => s === null)) {
    errors.shapes = "One of the shapes is not an arrow, box or text box.";
    return [];
  }
  return read as Shape[];
};

/** The comment field, cleaned. Problems go into `errors`. */
const readComment = (raw: unknown, errors: Record<string, string>): string => {
  const comment = typeof raw === "string" ? cleanText(raw).trim() : "";
  if (comment === "") errors.comment = "Write a comment.";
  else if (comment.length > LIMITS.comment) {
    errors.comment = `Keep the comment under ${LIMITS.comment} characters.`;
  }
  return comment;
};

/** A guest's name: absent or blank is undefined. Problems go into `errors`. */
const readGuestName = (
  raw: unknown,
  errors: Record<string, string>,
): string | undefined => {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    errors.guestName = "Expected a name.";
    return undefined;
  }
  const name = cleanLine(raw);
  if (name.length > LIMITS.guestName) {
    errors.guestName = `Keep the name under ${LIMITS.guestName} characters.`;
    return undefined;
  }
  return name === "" ? undefined : name;
};

const readCaptcha = (raw: unknown): string | undefined =>
  typeof raw === "string" && raw.length <= 2048 ? raw : undefined;

/** A row id: a positive whole number Postgres' BIGSERIAL can hold. */
export const readId = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : typeof value === "string" && /^[1-9]\d{0,15}$/.test(value)
      ? Number(value)
      : null;

export type EditRequest =
  | {
      action: "update";
      id: number;
      comment: string;
      shapes: Shape[];
      lastRect: Rect | null;
    }
  | { action: "delete"; id: number };

export type EditValidation =
  | { ok: true; value: EditRequest }
  | { ok: false; errors: Record<string, string> };

/** An author's change to their own item: new comment and drawings, or delete. */
export const validateEdit = (raw: unknown): EditValidation => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: { body: "Expected a JSON object." } };
  }
  const b = raw as Record<string, unknown>;
  const id = readId(b.id);
  if (id === null) return { ok: false, errors: { id: "Expected an item id." } };
  if (b.action === "delete")
    return { ok: true, value: { action: "delete", id } };
  if (b.action !== "update") {
    return { ok: false, errors: { action: 'Expected "update" or "delete".' } };
  }
  const errors: Record<string, string> = {};
  const comment = readComment(b.comment, errors);
  const shapes = readShapes(b.shapes, errors);
  const lastRect = b.lastRect === undefined ? null : readRect(b.lastRect);
  if (b.lastRect !== undefined && lastRect === null) {
    errors.lastRect = "Expected the element's position.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { action: "update", id, comment, shapes, lastRect },
  };
};

export const validateNewFeedback = (raw: unknown): ValidationResult => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: { body: "Expected a JSON object." } };
  }
  const b = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};

  const path = readPath(b.path);
  if (path === null) errors.path = "Expected the page path, starting with /.";

  const viewportWidth =
    isFiniteNumber(b.viewportWidth) &&
    Number.isInteger(b.viewportWidth) &&
    b.viewportWidth > 0 &&
    b.viewportWidth <= LIMITS.viewportWidth
      ? b.viewportWidth
      : null;
  if (viewportWidth === null) {
    errors.viewportWidth = "Expected a whole number of pixels.";
  }

  // No kind is a pin, as every body was before general notes.
  const kind =
    b.kind === undefined || b.kind === "pin"
      ? "pin"
      : b.kind === "general"
        ? "general"
        : null;
  if (kind === null) errors.kind = 'Expected "pin" or "general".';

  // A general note points at nothing, so anything about an element is ignored.
  let pin: PinTarget | null = null;
  if (kind === "pin") {
    const selector =
      typeof b.selector === "string" ? cleanLine(b.selector) : null;
    if (!selector || selector.length > LIMITS.selector) {
      errors.selector = `Expected a CSS selector of at most ${LIMITS.selector} characters.`;
    }

    const textSnippet =
      typeof b.textSnippet === "string"
        ? cleanLine(b.textSnippet).slice(0, LIMITS.textSnippet)
        : b.textSnippet === undefined
          ? ""
          : null;
    if (textSnippet === null) errors.textSnippet = "Expected text.";

    const anchorX = fraction(b.anchorX);
    const anchorY = fraction(b.anchorY);
    if (anchorX === null || anchorY === null) {
      errors.anchor = "Expected anchorX and anchorY between 0 and 1.";
    }

    const shapes = readShapes(b.shapes, errors);

    const lastRect = readRect(b.lastRect);
    if (lastRect === null) errors.lastRect = "Expected the element's position.";
    pin = {
      selector: selector as string,
      textSnippet: textSnippet as string,
      anchorX: anchorX as number,
      anchorY: anchorY as number,
      shapes,
      lastRect: lastRect as Rect,
    };
  }

  const comment = readComment(b.comment, errors);

  const guestName = readGuestName(b.guestName, errors);
  const captcha = readCaptcha(b.captcha);

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const base = {
    path: path as string,
    viewportWidth: viewportWidth as number,
    comment,
    guestName,
    captcha,
  };
  return {
    ok: true,
    value: pin
      ? { ...base, kind: "pin", ...pin }
      : { ...base, kind: "general" },
  };
};

/** Statuses someone may set from the panel. Won't fix is the admin's call. */
export const PANEL_STATUSES = ["open", "resolved"] as const;
export type PanelStatus = (typeof PANEL_STATUSES)[number];

export interface ThreadPost {
  itemId: number;
  /** A reply, cleaned; null for a status change on its own. */
  body: string | null;
  status: PanelStatus | null;
  guestName?: string;
  captcha?: string;
}

export type ThreadPostValidation =
  | { ok: true; value: ThreadPost }
  | { ok: false; errors: Record<string, string> };

/** A reply, a status change, or both, sent from the panel. */
export const validateThreadPost = (raw: unknown): ThreadPostValidation => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: { body: "Expected a JSON object." } };
  }
  const b = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const itemId = readId(b.itemId);
  if (itemId === null) errors.itemId = "Expected an item id.";

  let body: string | null = null;
  if (b.body !== undefined && b.body !== null) {
    const text = typeof b.body === "string" ? cleanText(b.body).trim() : "";
    if (text.length > LIMITS.reply) {
      errors.body = `Keep the reply under ${LIMITS.reply} characters.`;
    } else if (text !== "") {
      body = text;
    }
  }

  let status: PanelStatus | null = null;
  if (b.status !== undefined && b.status !== null) {
    if ((PANEL_STATUSES as readonly unknown[]).includes(b.status)) {
      status = b.status as PanelStatus;
    } else {
      errors.status = 'Expected "open" or "resolved".';
    }
  }
  if (body === null && status === null && !errors.body && !errors.status) {
    errors.body = "Write a reply.";
  }

  const guestName = readGuestName(b.guestName, errors);
  const captcha = readCaptcha(b.captcha);
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { itemId: itemId as number, body, status, guestName, captcha },
  };
};
