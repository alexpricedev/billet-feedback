// Finding an element again later. A selector is tried first; the element's
// text is the fallback for when a deploy has changed the markup around it.

import { LIMITS } from "../shared";

/** Attributes stable enough to name an element by, in order of preference. */
const STABLE_ATTRIBUTES = [
  "data-testid",
  "data-component",
  "data-page",
  "name",
  "aria-label",
  "role",
];

/** Attribute the overlay puts on its own nodes, so the picker skips them. */
export const OVERLAY_ATTR = "data-billet-feedback";

export const cssEscape = (value: string): string =>
  typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);

const isUnique = (selector: string, root: ParentNode): boolean => {
  try {
    return root.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
};

/** Ids that look generated (long digit runs, hashes) change between builds. */
const looksGenerated = (id: string): boolean =>
  /\d{4,}/.test(id) || /^[a-f0-9]{8,}$/i.test(id) || id.includes(":");

const ownName = (el: Element): string | null => {
  if (el.id && !looksGenerated(el.id)) return `#${cssEscape(el.id)}`;
  const tag = el.tagName.toLowerCase();
  for (const attr of STABLE_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value && value.length <= 80) {
      return `${tag}[${attr}="${value.replace(/["\\]/g, "\\$&")}"]`;
    }
  }
  return null;
};

const step = (el: Element): string => {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  if (!parent) return tag;
  const sameTag = Array.from(parent.children).filter(
    (child) => child.tagName === el.tagName,
  );
  if (sameTag.length === 1) return tag;
  return `${tag}:nth-of-type(${sameTag.indexOf(el) + 1})`;
};

/**
 * A selector that matches `el` and nothing else in `root`. Prefers a stable
 * id or attribute on the element itself, then the shortest path up to an
 * ancestor that has one, then a path from `body`.
 */
export const buildSelector = (
  el: Element,
  root: Document = document,
): string => {
  const own = ownName(el);
  if (own && isUnique(own, root)) return own;

  const parts: string[] = [];
  let current: Element | null = el;
  while (current && current !== root.body && current !== root.documentElement) {
    parts.unshift(step(current));
    const parent: Element | null = current.parentElement;
    const parentName = parent ? ownName(parent) : null;
    if (parentName && isUnique(parentName, root)) {
      const candidate = `${parentName} > ${parts.join(" > ")}`;
      if (isUnique(candidate, root)) return candidate.slice(0, LIMITS.selector);
    }
    const candidate = parts.join(" > ");
    if (isUnique(candidate, root)) {
      return candidate.slice(0, LIMITS.selector);
    }
    current = parent;
  }
  return `body > ${parts.join(" > ")}`.slice(0, LIMITS.selector);
};

/** The element's visible text, whitespace collapsed, cut to the stored length. */
export const textSnippet = (el: Element): string =>
  (el.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LIMITS.textSnippet);

/**
 * The deepest element whose text snippet is exactly `snippet`, or null. "Deepest"
 * because every ancestor of a match shares its text when it has no other
 * content; the innermost one is the element that was clicked.
 */
export const findByText = (
  snippet: string,
  root: Document = document,
): Element | null => {
  if (!snippet) return null;
  let found: Element | null = null;
  for (const el of Array.from(root.body.querySelectorAll("*"))) {
    if (el.closest(`[${OVERLAY_ATTR}]`)) continue;
    if (textSnippet(el) === snippet) found = el;
  }
  return found;
};

export type Resolution =
  | { found: true; element: Element; via: "selector" | "text" }
  | { found: false };

/**
 * Find a saved item's element. The selector wins when it still matches an
 * element with the same text. When the text has changed, the text search gets
 * a chance first (the selector may now point at a neighbour); failing that,
 * the selector's element is kept, since edited copy is the likeliest change.
 */
export const resolveElement = (
  selector: string,
  snippet: string,
  root: Document = document,
): Resolution => {
  let bySelector: Element | null = null;
  try {
    bySelector = root.querySelector(selector);
  } catch {
    bySelector = null;
  }
  if (bySelector && (!snippet || textSnippet(bySelector) === snippet)) {
    return { found: true, element: bySelector, via: "selector" };
  }
  const byText = findByText(snippet, root);
  if (byText) return { found: true, element: byText, via: "text" };
  if (bySelector) return { found: true, element: bySelector, via: "selector" };
  return { found: false };
};
