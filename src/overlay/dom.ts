// The only way the overlay builds DOM. Text goes in through `textContent` and
// attributes through `setAttribute`, never through an HTML string, because
// comments and guest names are untrusted. test/package.test.ts fails the build
// if innerHTML, outerHTML or insertAdjacentHTML appears anywhere in the overlay.

import { OVERLAY_ATTR } from "./selector";

const SVG_NS = "http://www.w3.org/2000/svg";

type Attrs = Record<string, string | number | boolean | undefined>;

const applyAttrs = (el: Element, attrs: Attrs): void => {
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    el.setAttribute(name, value === true ? "" : String(value));
  }
};

/** An HTML element with attributes and children (strings become text nodes). */
export const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  applyAttrs(el, attrs);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(
      typeof child === "string" ? document.createTextNode(child) : child,
    );
  }
  return el;
};

/** An SVG element. `text` is set with textContent. */
export const s = (
  tag: string,
  attrs: Attrs = {},
  text?: string,
): SVGElement => {
  const el = document.createElementNS(SVG_NS, tag) as SVGElement;
  applyAttrs(el, attrs);
  if (text !== undefined) el.textContent = text;
  return el;
};

/** Mark a node as part of the overlay, so the picker and text search skip it. */
export const own = <T extends Element>(el: T): T => {
  el.setAttribute(OVERLAY_ATTR, "");
  return el;
};

/** An element's box in document coordinates. */
export const documentRect = (el: Element) => {
  const r = el.getBoundingClientRect();
  return {
    x: r.left + window.scrollX,
    y: r.top + window.scrollY,
    width: r.width,
    height: r.height,
  };
};

export const clear = (el: Element): void => {
  el.replaceChildren();
};
