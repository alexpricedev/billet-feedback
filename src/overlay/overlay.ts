// The annotation overlay: a toggle, a side panel, an element picker and an SVG
// layer for pins and shapes. Plain DOM, no framework, every untrusted string
// written with textContent (through `h` and `s` in dom.ts).

import {
  authorLabel,
  type CaptchaChallenge,
  DEFAULT_POSITION,
  type FeedbackItem,
  type FeedbackPosition,
  type GeneralItem,
  initialsOf,
  isPosition,
  itemFromHash,
  itemLink,
  LIMITS,
  type NewFeedback,
  type PinItem,
  POSITION_META,
  pageName,
  pageTitle,
  type Rect,
  type SessionInfo,
  type Shape,
  type StatusEntry,
  type Thread,
  type ThreadEntry,
} from "../shared";
import {
  deleteItem,
  editItem,
  FeedbackApiError,
  fetchItems,
  fetchSession,
  fetchThread,
  postItem,
  postSeen,
  postThread,
  postUpdates,
} from "./api";
import { solveChallenge } from "./captcha";
import { clear, documentRect, h, own, s } from "./dom";
import {
  anchorFractions,
  anchorPoint,
  arrowHead,
  boxFromDrag,
  isTooSmall,
  type Point,
  type ResizeHandle,
  resizeHandles,
  resizeShape,
  toAbsolute,
  toRelative,
  translateShape,
} from "./geometry";
import {
  buildSelector,
  OVERLAY_ATTR,
  resolveElement,
  textSnippet,
} from "./selector";

type Tool = "arrow" | "box" | "text";

interface Draft {
  element: Element;
  selector: string;
  textSnippet: string;
  anchorX: number;
  anchorY: number;
  /** Relative to the element's top-left corner, as stored. */
  shapes: Shape[];
}

interface Placed {
  item: PinItem;
  number: number;
  element: Element | null;
}

// Browsing is also where a note is written: send it as it is for a general
// note, or point at the page (picking) to pin it and draw (composing).
// Composing with no draft is editing one of your own general notes. Thread
// is one item opened, with its replies and a box to answer.
type Mode = "closed" | "browsing" | "picking" | "composing" | "thread";

export interface OverlayOptions {
  /**
   * Defaults to location.pathname. Items are stored with it, and links to an
   * item go to it, so it must be a real page's path. Tests set it.
   */
  path?: string;
  /** Defaults to the layout's <meta name="billet-feedback-position">. */
  position?: FeedbackPosition;
}

/** The position the layout asked for, or the default. */
const positionFromPage = (): FeedbackPosition => {
  const value = document
    .querySelector(`meta[name="${POSITION_META}"]`)
    ?.getAttribute("content");
  return isPosition(value) ? value : DEFAULT_POSITION;
};

// "No thanks" to emails is remembered in this browser only.
const DECLINED_KEY = "billet-feedback:no-updates";

const updatesDeclined = (): boolean => {
  try {
    return window.localStorage.getItem(DECLINED_KEY) === "1";
  } catch {
    return false;
  }
};

// So is a guest's name, once something has been sent with it, to save typing
// it again on the next visit. It only fills the box in: it proves nothing.
const NAME_KEY = "billet-feedback:guest-name";

const rememberedName = (): string => {
  try {
    const name = window.localStorage.getItem(NAME_KEY) ?? "";
    return name.slice(0, LIMITS.guestName);
  } catch {
    return "";
  }
};

const rememberName = (name: string | undefined): void => {
  if (!name) return;
  try {
    window.localStorage.setItem(NAME_KEY, name);
  } catch {
    // Storage is off or full: they type it again next time, and that's all.
  }
};

export const mountOverlay = (options: OverlayOptions = {}) => {
  const path = (): string => options.path ?? window.location.pathname;

  // --- State ---------------------------------------------------------------
  let mode: Mode = "closed";
  let session: SessionInfo | null = null;
  let placed: Placed[] = [];
  // Open general notes from every page: they aren't about one spot.
  let notes: GeneralItem[] = [];
  // Resolved and won't-fix items from every page, for the Done tab.
  let done: FeedbackItem[] = [];
  let tab: "open" | "done" = "open";
  // Done's groups for other pages, opened or folded by hand. A group with
  // something new in it starts open; one not in here follows that.
  const groupsOpen = new Map<string, boolean>();
  // Groups showing every item rather than the first few.
  const groupsFull = new Set<string>();
  // A closed pin on this page whose thread is open: open pins are in
  // `placed`, closed ones are only found when their thread is opened.
  let closedPin: Placed | null = null;
  // Going to another page for one of its items: that isn't having looked at
  // everything, so it mustn't clear what's new.
  let leavingForItem = false;
  // When the lists on screen were read. Null until they have been.
  let loadedAt: string | null = null;
  // Each arrival from a link gets a number; an older one gives way.
  let hashRequest = 0;
  // The item whose thread is open, and the thread once it has loaded.
  let threadItem: FeedbackItem | null = null;
  let thread: Thread | null = null;
  // The person may mark the open thread's item done or reopen it.
  let canChangeStatus = false;
  let reply = "";
  let focusReply = false;
  // "Mark this done?", asked before someone closes an item themselves.
  let confirmingDone = false;
  // Where the list was scrolled when a thread was opened, to go back to.
  let listScroll = 0;
  let draft: Draft | null = null;
  let tool: Tool | null = null;
  let drag: { start: Point; current: Point } | null = null;
  // A drawing in the draft being dragged to a new place.
  let moving: { index: number; start: Point; original: Shape } | null = null;
  // One end of an arrow or one corner of a box being dragged to reshape it.
  let resizing: {
    index: number;
    handle: ResizeHandle;
    start: Point;
    original: Shape;
  } | null = null;
  // The draft drawing last clicked: it shows a × and the Delete key removes it.
  let selected: number | null = null;
  let status = "";
  let statusTone: "info" | "error" = "info";
  let busy = false;
  // The panel tucked away, with everything else (mode, draft, pins) kept.
  let minimised = false;
  // The id of your own item being edited, when the draft is an edit.
  let editingId: number | null = null;
  // Delete asks twice: the id whose "Delete" has been pressed once.
  let confirmDeleteId: number | null = null;
  // What an edit started from, to tell whether anything has changed.
  let editOriginal: { comment: string; shapes: string } | null = null;
  // Asking "Discard your changes?" before a Cancel or a Close goes through.
  let confirmingDiscard: "cancel" | "close" | null = null;
  let focusedId: number | null = null;
  // Form values survive re-renders of the panel.
  let comment = "";
  // A note being written when an edit of an older item started: put back
  // in the box when that edit ends, so starting an edit never loses it.
  let heldComment: string | null = null;
  // The line about emails, shown once something has been sent.
  let showUpdates = false;
  // The address box, opened from "Change" or "use another address".
  let changingUpdates = false;
  let updatesEmail = "";
  let updatesError = "";
  let updatesBusy = false;
  let guestName = rememberedName();
  // Focus the comment box once, when composing starts, not on every render.
  let focusComment = false;
  // Where a text label is being typed, in document coordinates.
  let pendingText: Point | null = null;

  // Every listener on document or window is tied to this, so destroy() can
  // take the overlay off the page completely.
  const lifetime = new AbortController();
  const { signal } = lifetime;

  // --- Fixed DOM -----------------------------------------------------------
  const root = own(
    h("div", {
      class: "bf-root",
      "data-position": options.position ?? positionFromPage(),
    }),
  );
  const layer = own(
    s("svg", { class: "bf-layer", "aria-hidden": "true" }),
  ) as SVGSVGElement;
  const highlight = own(h("div", { class: "bf-highlight", hidden: true }));
  // Typed into in place, where the reviewer clicked with the Text tool.
  const textEditor = own(
    h("input", {
      class: "bf-text-editor",
      type: "text",
      maxlength: LIMITS.shapeText,
      placeholder: "Type, then Enter",
      "aria-label": "Text label",
      hidden: true,
    }),
  );
  const toggle = own(
    h(
      "button",
      { type: "button", class: "bf-toggle", "aria-expanded": "false" },
      "Feedback",
    ),
  );
  const panel = own(
    h("aside", {
      class: "bf-panel",
      "aria-label": "Page feedback",
      hidden: true,
    }),
  );
  // The highlight goes in first so its outline sits under the pins, not across them.
  root.append(highlight, layer, textEditor, toggle, panel);
  document.body.append(root);

  // --- Helpers -------------------------------------------------------------

  const setStatus = (text: string, tone: "info" | "error" = "info") => {
    status = text;
    statusTone = tone;
  };

  const isOwn = (el: Element | null): boolean =>
    !!el?.closest(`[${OVERLAY_ATTR}]`);

  // The root is absolutely positioned at the document's top-left, but a
  // positioned <body> with a margin would shift it; measure and correct.
  const rootOffset = (): Point => {
    const r = root.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY };
  };

  const placeHighlight = (el: Element | null) => {
    if (!el) {
      highlight.hidden = true;
      return;
    }
    const r = documentRect(el);
    const o = rootOffset();
    highlight.hidden = false;
    highlight.style.left = `${r.x - o.x}px`;
    highlight.style.top = `${r.y - o.y}px`;
    highlight.style.width = `${r.width}px`;
    highlight.style.height = `${r.height}px`;
  };

  const sizeLayer = () => {
    layer.setAttribute("width", "0");
    layer.setAttribute("height", "0");
    const doc = document.documentElement;
    const width = Math.max(doc.scrollWidth, doc.clientWidth);
    const height = Math.max(doc.scrollHeight, doc.clientHeight);
    layer.setAttribute("width", String(width));
    layer.setAttribute("height", String(height));
    layer.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const o = rootOffset();
    layer.style.left = `${-o.x}px`;
    layer.style.top = `${-o.y}px`;
  };

  const drawShape = (shape: Shape, group: SVGElement) => {
    if (shape.kind === "arrow") {
      group.append(
        s("line", {
          class: "bf-shape",
          x1: shape.x1,
          y1: shape.y1,
          x2: shape.x2,
          y2: shape.y2,
        }),
        s("polygon", {
          class: "bf-shape-fill",
          points: arrowHead(shape.x1, shape.y1, shape.x2, shape.y2),
        }),
      );
    } else if (shape.kind === "box") {
      group.append(
        s("rect", {
          class: "bf-shape",
          x: shape.x,
          y: shape.y,
          width: shape.width,
          height: shape.height,
          rx: 4,
        }),
      );
    } else {
      // A label always sits in a small box. The box starts at an estimated
      // size and fitLabels() sizes it to the text once it is on the page.
      const label = s("g", { class: "bf-label" });
      label.append(
        s("rect", {
          class: "bf-label-box",
          x: shape.x - 6,
          y: shape.y - 16,
          width: shape.text.length * 8 + 12,
          height: 22,
          rx: 4,
        }),
        s(
          "text",
          { class: "bf-shape-text", x: shape.x, y: shape.y },
          shape.text,
        ),
      );
      group.append(label);
    }
  };

  /** Size each label's box to its text, now that the browser has laid it out. */
  const fitLabels = () => {
    for (const label of Array.from(layer.querySelectorAll("g.bf-label"))) {
      const text = label.querySelector("text") as SVGGraphicsElement | null;
      const box = label.querySelector("rect");
      try {
        const b = text?.getBBox?.();
        if (!b || !box || b.width === 0) continue;
        box.setAttribute("x", String(b.x - 6));
        box.setAttribute("y", String(b.y - 3));
        box.setAttribute("width", String(b.width + 12));
        box.setAttribute("height", String(b.height + 6));
      } catch {
        // No layout (as in tests): keep the estimate.
      }
    }
  };

  /** Lucide's "plus", centred on `at`: the draft pin's icon. */
  const plusIcon = (at: Point): SVGElement => {
    const size = 16;
    const icon = s("svg", {
      class: "bf-pin-icon",
      x: at.x - size / 2,
      y: at.y - size / 2,
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2.5,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    icon.append(s("path", { d: "M5 12h14" }), s("path", { d: "M12 5v14" }));
    return icon;
  };

  /** A numbered pin, or the draft's plus pin when `label` is null. */
  const drawPin = (
    group: SVGElement,
    at: Point,
    label: string | null,
    lost: boolean,
    id: number | null,
  ) => {
    const pin = s("g", {
      class: lost ? "bf-pin bf-pin-lost" : "bf-pin",
      "data-id": id ?? undefined,
    });
    pin.append(
      s("circle", { cx: at.x, cy: at.y, r: 11 }),
      label === null
        ? plusIcon(at)
        : s(
            "text",
            { x: at.x, y: at.y, "dominant-baseline": "central" },
            label,
          ),
    );
    if (id !== null) {
      pin.addEventListener("click", () => {
        focusedId = id;
        renderPanel();
        panel
          .querySelector(`[data-item="${id}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
    }
    group.append(pin);
  };

  /**
   * Where a drawing's delete button goes, close to the drawing itself. For an
   * arrow that's beside the middle of the line: the corner of its bounding box
   * can be a long way from a diagonal arrow.
   */
  const deleteSpot = (shape: Shape, drawn: SVGElement): Point => {
    if (shape.kind === "arrow") {
      const mid = {
        x: (shape.x1 + shape.x2) / 2,
        y: (shape.y1 + shape.y2) / 2,
      };
      const length = Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) || 1;
      // A unit step at right angles to the line, on its upper side.
      let nx = -(shape.y2 - shape.y1) / length;
      let ny = (shape.x2 - shape.x1) / length;
      if (ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      return { x: mid.x + nx * 20, y: mid.y + ny * 20 };
    }
    if (shape.kind === "box") {
      // Just outside the right edge, clear of the top-right resize grip.
      return { x: shape.x + shape.width + 24, y: shape.y + 6 };
    }
    // Text: just past the right edge of its box, measured where possible.
    let width = shape.text.length * 8;
    try {
      const label = drawn.querySelector("text") as SVGGraphicsElement | null;
      const measured = label?.getBBox?.().width;
      if (measured) width = measured;
    } catch {
      // Not laid out yet (or no layout at all, as in tests).
    }
    return { x: shape.x + width + 22, y: shape.y - 6 };
  };

  /** The selected drawing's delete button: Lucide's "trash" on a coral disc. */
  const deleteHandle = (
    shape: Shape,
    drawn: SVGElement,
    index: number,
  ): SVGElement => {
    const at = deleteSpot(shape, drawn);
    const handle = s("g", {
      class: "bf-delete-handle",
      "data-delete": index,
      role: "button",
      "aria-label": "Delete this drawing",
    });
    const size = 14;
    const icon = s("svg", {
      x: at.x - size / 2,
      y: at.y - size / 2,
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    for (const d of [
      "M10 11v6",
      "M14 11v6",
      "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6",
      "M3 6h18",
      "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
    ]) {
      icon.append(s("path", { d }));
    }
    handle.append(s("circle", { cx: at.x, cy: at.y, r: 13 }), icon);
    return handle;
  };

  // --- The SVG layer -------------------------------------------------------

  const renderLayer = () => {
    clear(layer);
    if (mode === "closed") return;
    sizeLayer();

    for (const p of placed) {
      if (p.item.id === editingId) continue;
      const g = s("g", {
        class: p.item.id === focusedId ? "bf-item bf-item-focused" : "bf-item",
      });
      if (p.element?.isConnected) {
        const box = documentRect(p.element);
        // Only the selected item's drawings: with several items on a page,
        // everyone's arrows and boxes at once are noise. Pins always show.
        if (p.item.id === focusedId) {
          for (const shape of p.item.shapes) {
            drawShape(toAbsolute(shape, box), g);
          }
        }
        drawPin(
          g,
          anchorPoint(p.item.anchorX, p.item.anchorY, box),
          String(p.number),
          false,
          p.item.id,
        );
      } else {
        const r: Rect = p.item.lastRect;
        drawPin(
          g,
          anchorPoint(p.item.anchorX, p.item.anchorY, r),
          String(p.number),
          true,
          p.item.id,
        );
      }
      layer.append(g);
    }

    // A closed pin on this page, while its thread is open: its drawings and
    // a done pin, so the conversation has its place on the page.
    if (mode === "thread" && closedPin?.element?.isConnected) {
      const box = documentRect(closedPin.element);
      const g = s("g", { class: "bf-item bf-item-focused" });
      for (const shape of closedPin.item.shapes) {
        drawShape(toAbsolute(shape, box), g);
      }
      drawPin(
        g,
        anchorPoint(closedPin.item.anchorX, closedPin.item.anchorY, box),
        "✓",
        false,
        null,
      );
      layer.append(g);
    }

    if (draft?.element.isConnected) {
      const box = documentRect(draft.element);
      const g = s("g", { class: "bf-item bf-draft" });
      // Each drawing in the draft can be dragged to move it.
      draft.shapes.forEach((shape, index) => {
        const handle = s("g", {
          class: [
            "bf-movable",
            moving?.index === index ? "bf-moving" : "",
            selected === index ? "bf-selected" : "",
          ]
            .filter(Boolean)
            .join(" "),
          "data-index": index,
        });
        const placed = toAbsolute(shape, box);
        if (placed.kind === "arrow") {
          // The arrow's line is thin; a wide invisible stroke makes it easy to grab.
          handle.append(
            s("line", {
              class: "bf-hit",
              x1: placed.x1,
              y1: placed.y1,
              x2: placed.x2,
              y2: placed.y2,
            }),
          );
        }
        if (selected === index) {
          // A white border under the selected drawing, so you can see which.
          const halo = s("g", { class: "bf-halo" });
          drawShape(placed, halo);
          handle.append(halo);
        }
        drawShape(placed, handle);
        g.append(handle);
        if (selected === index && !moving) {
          // Grab points to reshape it, and (unless mid-reshape) its bin.
          for (const { handle: name, at } of resizeHandles(placed)) {
            g.append(
              s("circle", {
                class: `bf-resize bf-resize-${name}`,
                cx: at.x,
                cy: at.y,
                r: 6,
                "data-handle": name,
                "data-index": index,
              }),
            );
          }
          if (!resizing) g.append(deleteHandle(placed, handle, index));
        }
      });
      if (drag && tool && tool !== "text") {
        const preview =
          tool === "box"
            ? boxFromDrag(drag.start, drag.current)
            : ({
                kind: "arrow",
                x1: drag.start.x,
                y1: drag.start.y,
                x2: drag.current.x,
                y2: drag.current.y,
              } as Shape);
        drawShape(preview, g);
      }
      drawPin(
        g,
        anchorPoint(draft.anchorX, draft.anchorY, box),
        null,
        false,
        null,
      );
      layer.append(g);
      placeHighlight(draft.element);
    }

    fitLabels();
    layer.classList.toggle("bf-drawing", mode === "composing" && tool !== null);
    // While picking, pins must not catch the click meant for the element under them.
    layer.classList.toggle("bf-passive", mode === "picking");
  };

  // --- The panel -----------------------------------------------------------

  const statusLine = () =>
    status
      ? h(
          "p",
          {
            class: statusTone === "error" ? "bf-status bf-error" : "bf-status",
            role: statusTone === "error" ? "alert" : "status",
          },
          status,
        )
      : null;

  const header = (title: string) =>
    h(
      "div",
      { class: "bf-panel-head" },
      h("h2", {}, title),
      h(
        "div",
        { class: "bf-panel-head-actions" },
        button("Close", requestClose, "bf-close", {
          "aria-label": "Close feedback",
        }),
        minimiseButton(),
      ),
    );

  /** Lucide's "minimize-2", as an icon-only button. */
  function minimiseButton() {
    const b = h("button", {
      type: "button",
      class: "bf-btn bf-icon-btn",
      "aria-label": "Minimise feedback panel",
      title: "Minimise",
    });
    const icon = s("svg", {
      width: 16,
      height: 16,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    });
    for (const d of ["m14 10 7-7", "M20 10h-6V4", "m3 21 7-7", "M4 14h6v6"]) {
      icon.append(s("path", { d }));
    }
    b.append(icon);
    b.addEventListener("click", minimise);
    return b;
  }

  function button(
    label: string,
    onClick: () => void,
    className = "",
    attrs: Record<string, string | boolean> = {},
  ) {
    const b = h(
      "button",
      { type: "button", class: `bf-btn ${className}`, ...attrs },
      label,
    );
    b.addEventListener("click", onClick);
    return b;
  }

  /** Edit and Delete, on items you wrote that are still open. */
  const ownActions = (id: number, onEdit: () => void, lost = false) => {
    const confirming = confirmDeleteId === id;
    const edit = button("Edit", onEdit, "bf-small", {
      disabled: lost || busy,
      title: lost ? "The element is no longer on the page" : "",
    });
    const del = button(
      confirming ? "Confirm delete" : "Delete",
      () => {
        if (confirming) void removeItem(id);
        else {
          confirmDeleteId = id;
          renderPanel();
        }
      },
      confirming ? "bf-small bf-danger" : "bf-small",
      { disabled: busy },
    );
    // These sit inside the clickable row: don't also select and scroll.
    for (const b of [edit, del]) {
      b.addEventListener("click", (event) => event.stopPropagation());
    }
    return h("div", { class: "bf-own-actions" }, edit, del);
  };

  /** The comment box, shared by the writing box and the compose form. */
  const commentInput = (placeholder: string, rows: number) => {
    const box = h("textarea", {
      id: "bf-comment",
      class: "bf-input bf-comment-input",
      rows,
      maxlength: LIMITS.comment,
      placeholder,
      "aria-label": "Comment",
    });
    box.value = comment;
    box.addEventListener("input", () => {
      comment = box.value;
    });
    if (focusComment) {
      focusComment = false;
      setTimeout(() => box.focus(), 0);
    }
    return box;
  };

  /** A guest's name, for a new item. Null for someone signed in. */
  const guestNameField = () => {
    if (session?.user || editingId !== null) return null;
    const input = h("input", {
      id: "bf-name",
      class: "bf-input bf-input-sm",
      type: "text",
      maxlength: LIMITS.guestName,
      placeholder: "Your name",
      "aria-label": "Your name",
      autocomplete: "name",
    });
    input.value = guestName;
    input.addEventListener("input", () => {
      guestName = input.value;
    });
    return section(
      h("label", { class: "bf-section-title", for: "bf-name" }, "Your name"),
      input,
      h(
        "p",
        { class: "bf-hint" },
        "Shown as “(not signed in)”. Sign in to comment as yourself.",
      ),
    );
  };

  /** "Discard your changes?", in place of a view's buttons until answered. */
  const confirmDiscardFooter = () =>
    h(
      "div",
      {
        class: "bf-footer bf-confirm",
        role: "alertdialog",
        "aria-label": "Discard your changes?",
      },
      h("p", { class: "bf-confirm-text" }, "Discard your changes?"),
      button("Keep editing", keepEditing, "bf-primary"),
      button("Discard", discardChanges, "bf-danger"),
    );

  /** Lucide's "crosshair", for the buttons that point at the page. */
  const crosshairIcon = () => {
    const icon = s("svg", {
      width: 16,
      height: 16,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    });
    icon.append(s("circle", { cx: 12, cy: 12, r: 10 }));
    for (const d of ["M22 12h-4", "M6 12H2", "M12 6V2", "M12 22v-4"]) {
      icon.append(s("path", { d }));
    }
    return icon;
  };

  const listHeading = (text: string) =>
    h("h3", { class: "bf-list-title" }, text);

  /** "today", "yesterday", a weekday this week, or a date. */
  const when = (iso: string): string => {
    const date = new Date(iso);
    const day = (d: Date) =>
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((day(new Date()) - day(date)) / 86_400_000);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 7)
      return date.toLocaleDateString(undefined, { weekday: "long" });
    return date.toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
    });
  };

  const who = (entry: ThreadEntry, start = false): string =>
    entry.mine ? (start ? "You" : "you") : entry.author.name;

  /** The latest thing that happened to an item, for its line in a list. */
  const activity = (item: FeedbackItem): string => {
    const t = item.thread;
    if (!t?.last) return "";
    const last = t.last;
    if (last.kind === "reply") {
      const replied = `${who(last, true)} replied`;
      return t.replies > 1 ? `${replied} · ${t.replies} replies` : replied;
    }
    if (last.status === "resolved") {
      return `Resolved by ${who(last)} ${when(last.createdAt)}`;
    }
    if (last.status === "wont_fix") return `Won't fix · ${who(last)}`;
    return `Reopened by ${who(last)}`;
  };

  /** A status change, as a line in the thread. */
  const statusEvent = (entry: StatusEntry): string => {
    const name = who(entry, true);
    if (entry.status === "resolved") return `${name} marked this done`;
    if (entry.status === "wont_fix") return `${name} marked this won't fix`;
    return `${name} reopened this`;
  };

  /** Lucide's "check", small, for done items. */
  const checkIcon = () => {
    const icon = s("svg", {
      width: 12,
      height: 12,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 3,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    });
    icon.append(s("path", { d: "M20 6 9 17l-5-5" }));
    return icon;
  };

  /** One item in a list. Clicking it, or Enter on it, opens its thread. */
  const entryRow = (
    item: FeedbackItem,
    marker: Node,
    where: string,
    own: Node | null,
    elsewhere: string | null = null,
  ) => {
    const act = activity(item);
    const classes = ["bf-entry"];
    if (item.id === focusedId) classes.push("bf-entry-focused");
    if (item.unseen) classes.push("bf-entry-new");
    const li = h(
      "li",
      {
        class: classes.join(" "),
        "data-item": item.id,
        tabindex: 0,
        "aria-label": elsewhere
          ? `${item.comment.slice(0, 80)}. Go to ${elsewhere} to see it.`
          : `${item.comment.slice(0, 80)}. Open the conversation.`,
      },
      marker,
      h(
        "div",
        { class: "bf-entry-body" },
        h("p", { class: "bf-entry-comment" }, item.comment),
        h(
          "p",
          { class: "bf-entry-meta" },
          authorLabel(item.author),
          where,
          item.editedAt ? " · edited" : "",
          act ? ` · ${act}` : "",
          item.unseen ? h("strong", { class: "bf-new" }, " · new") : null,
        ),
        own,
      ),
    );
    if (elsewhere) li.append(goIcon());
    // An item on another page is seen there: its pin and drawings need it.
    const openIt = elsewhere
      ? () => {
          leavingForItem = true;
          window.location.assign(itemLink(item.path, item.id));
        }
      : () => void openThread(item);
    li.addEventListener("click", openIt);
    li.addEventListener("keydown", (event) => {
      if (event.target !== li) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openIt();
      }
    });
    return li;
  };

  // An author's own item can be changed until someone replies to it; the
  // server refuses after that too.
  const canEdit = (item: FeedbackItem): boolean =>
    !!item.mine && !item.thread?.replies;

  const openPinRow = (p: Placed) => {
    const lost = !p.element?.isConnected;
    return entryRow(
      p.item,
      h(
        "span",
        { class: lost ? "bf-num bf-num-lost" : "bf-num" },
        String(p.number),
      ),
      lost ? " · Element no longer found" : "",
      canEdit(p.item) ? ownActions(p.item.id, () => startEdit(p), lost) : null,
    );
  };

  const openNoteRow = (note: GeneralItem) =>
    entryRow(
      note,
      h("span", { class: "bf-num bf-num-note", "aria-hidden": "true" }),
      ` · from ${pageName(note.path)}`,
      canEdit(note) ? ownActions(note.id, () => startEditNote(note)) : null,
    );

  /** Lucide's "arrow-up-right": this one takes you to another page. */
  const goIcon = () => {
    const icon = s("svg", {
      class: "bf-go",
      width: 14,
      height: 14,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    });
    icon.append(s("path", { d: "M7 17 17 7" }), s("path", { d: "M7 7h10v10" }));
    return icon;
  };

  const doneRow = (item: FeedbackItem, elsewhere: string | null = null) =>
    entryRow(
      item,
      item.status === "resolved"
        ? h(
            "span",
            { class: "bf-num bf-num-done", "aria-label": "Done" },
            checkIcon(),
          )
        : h(
            "span",
            { class: "bf-num bf-num-closed", "aria-label": "Won't fix" },
            "–",
          ),
      "",
      null,
      elsewhere,
    );

  /** What's changed since the last visit, counted for the banner. */
  const news = () => {
    const open: FeedbackItem[] = [...placed.map((p) => p.item), ...notes];
    const isReply = (i: FeedbackItem) => i.thread?.last?.kind === "reply";
    return {
      // Each item counts once: by what last happened to it.
      done: done.filter((i) => i.unseen && !isReply(i)).length,
      replies: [...open, ...done].filter((i) => i.unseen && isReply(i)).length,
      reopened: open.filter(
        (i) =>
          i.unseen &&
          i.thread?.last?.kind === "status" &&
          i.thread.last.status === "open",
      ).length,
    };
  };

  const banner = () => {
    const n = news();
    const parts = [
      n.done ? `${n.done} done` : "",
      n.replies
        ? `${n.replies} new ${n.replies === 1 ? "reply" : "replies"}`
        : "",
      n.reopened ? `${n.reopened} reopened` : "",
    ].filter(Boolean);
    if (!parts.length) return null;
    const show = button(
      "Show me",
      () => {
        tab = n.done >= n.replies + n.reopened ? "done" : "open";
        render();
      },
      "bf-link",
    );
    return h(
      "div",
      { class: "bf-banner", role: "status" },
      checkIcon(),
      h(
        "p",
        {},
        h("strong", {}, "Since your last visit: "),
        `${parts.join(", ")}. `,
        show,
      ),
    );
  };

  const tabButton = (value: "open" | "done", label: string) => {
    const on = tab === value;
    const b = button(
      label,
      () => {
        tab = value;
        render();
      },
      on ? "bf-tab bf-tab-on" : "bf-tab",
      {
        role: "tab",
        "aria-selected": on ? "true" : "false",
        id: `bf-tab-${value}`,
        "aria-controls": "bf-tabpanel",
      },
    );
    return b;
  };

  const tabs = () => {
    const newDone = done.filter((i) => i.unseen).length;
    return h(
      "div",
      { class: "bf-tabs", role: "tablist", "aria-label": "Feedback" },
      tabButton("open", `Open ${placed.length + notes.length}`),
      tabButton(
        "done",
        newDone
          ? `Done ${done.length} · ${newDone} new`
          : `Done ${done.length}`,
      ),
    );
  };

  const openTab = () => {
    const list = h("ol", { class: "bf-list" }, ...placed.map(openPinRow));
    const noteList = h("ol", { class: "bf-list" }, ...notes.map(openNoteRow));
    return [
      listHeading("On this page"),
      placed.length
        ? list
        : h("p", { class: "bf-empty" }, "Nothing pinned on this page yet."),
      listHeading("General"),
      notes.length
        ? noteList
        : h("p", { class: "bf-empty" }, "No general notes yet."),
    ];
  };

  // How many of a group's items show before "more".
  const GROUP_PREVIEW = 2;
  const GENERAL_GROUP = "general";

  /**
   * One folded group of closed items: a page, or the general notes. Pins
   * from another page take you there; general notes open in place.
   */
  const doneGroup = (key: string, label: string, items: FeedbackItem[]) => {
    const hasNew = items.some((i) => i.unseen);
    const isOpen = groupsOpen.get(key) ?? hasNew;
    const id = `bf-group-${key === GENERAL_GROUP ? "general" : items[0]?.id}`;
    const toggle = button(
      "",
      () => {
        groupsOpen.set(key, !isOpen);
        render();
      },
      "bf-group",
      { "aria-expanded": isOpen ? "true" : "false", "aria-controls": id },
    );
    toggle.append(
      h(
        "span",
        { class: "bf-group-name" },
        chevron(isOpen),
        label === key ? h("code", {}, label) : label,
      ),
      h(
        "span",
        { class: "bf-group-count" },
        hasNew
          ? `${items.length} · ${items.filter((i) => i.unseen).length} new`
          : String(items.length),
      ),
    );
    if (!isOpen) return [toggle];
    const full = groupsFull.has(key) || items.length <= GROUP_PREVIEW + 1;
    const shown = full ? items : items.slice(0, GROUP_PREVIEW);
    const elsewhere = key === GENERAL_GROUP ? null : pageName(key);
    return [
      toggle,
      h(
        "ol",
        { class: "bf-list", id },
        ...shown.map((item) => doneRow(item, elsewhere)),
      ),
      full
        ? null
        : button(
            `+ ${items.length - shown.length} more on ${elsewhere ?? label}`,
            () => {
              groupsFull.add(key);
              render();
            },
            "bf-more",
          ),
    ];
  };

  /** ▸ or ▾, beside a group's name. */
  const chevron = (open: boolean) => {
    const icon = s("svg", {
      width: 12,
      height: 12,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2.5,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    });
    icon.append(s("path", { d: open ? "m6 9 6 6 6-6" : "m9 6 6 6-6 6" }));
    return icon;
  };

  const doneTab = () => {
    if (!done.length) {
      return [h("p", { class: "bf-empty" }, "Nothing has been closed yet.")];
    }
    // This page's pins first, then every other page, folded, most recently
    // closed first, then the general notes.
    const here = done.filter((i) => i.kind === "pin" && i.path === path());
    const pages = new Map<string, FeedbackItem[]>();
    const general: FeedbackItem[] = [];
    for (const item of done) {
      if (item.kind === "general") general.push(item);
      else if (item.path !== path()) {
        pages.set(item.path, [...(pages.get(item.path) ?? []), item]);
      }
    }
    const others = [...pages].flatMap(([page, items]) =>
      doneGroup(page, pageTitle(page), items),
    );
    if (general.length) {
      others.push(...doneGroup(GENERAL_GROUP, "General notes", general));
    }
    return [
      listHeading("On this page"),
      here.length
        ? h("ol", { class: "bf-list" }, ...here.map((i) => doneRow(i)))
        : h("p", { class: "bf-empty" }, "Nothing closed on this page yet."),
      others.length ? listHeading("Other pages") : null,
      ...others,
    ];
  };

  /** Take the address typed, and have a confirmation sent to it. */
  async function sendUpdatesEmail(address: string) {
    if (!session || updatesBusy) return;
    updatesBusy = true;
    updatesError = "";
    render();
    try {
      session.updates = await postUpdates(
        session.updatesToken,
        address.trim(),
        path(),
      );
      changingUpdates = false;
      updatesEmail = "";
    } catch (err) {
      updatesError =
        err instanceof Error ? err.message : "Couldn't send that email.";
    } finally {
      updatesBusy = false;
      render();
    }
  }

  const declineUpdates = () => {
    showUpdates = false;
    updatesError = "";
    try {
      window.localStorage.setItem(DECLINED_KEY, "1");
    } catch {
      // Storage is off: it's asked again next time, and that's all.
    }
    render();
  };

  /** The address box, for a guest who hasn't given one or is changing it. */
  const updatesForm = (signInUrl: string | null) => {
    const input = h("input", {
      id: "bf-updates-email",
      class: "bf-input",
      type: "email",
      maxlength: LIMITS.email,
      placeholder: "you@example.com",
      autocomplete: "email",
      required: true,
      "aria-describedby": "bf-updates-hint",
    });
    input.value = updatesEmail;
    input.addEventListener("input", () => {
      updatesEmail = input.value;
    });
    const form = h(
      "form",
      { class: "bf-updates" },
      h(
        "label",
        { class: "bf-section-title", for: "bf-updates-email" },
        changingUpdates ? "Send updates to" : "Want to know when it’s done?",
      ),
      h(
        "div",
        { class: "bf-updates-row" },
        input,
        h(
          "button",
          {
            type: "submit",
            class: "bf-btn bf-primary",
            disabled: updatesBusy,
          },
          updatesBusy ? "Sending…" : "Email me",
        ),
      ),
      updatesError
        ? h("p", { class: "bf-status bf-error", role: "alert" }, updatesError)
        : null,
      h(
        "p",
        { class: "bf-hint", id: "bf-updates-hint" },
        "One email a day at most.",
        ...(signInUrl && !changingUpdates
          ? [
              " Or ",
              h("a", { href: signInUrl }, "sign in"),
              " to get them automatically from now on.",
            ]
          : []),
      ),
      button(
        changingUpdates ? "Cancel" : "No thanks",
        changingUpdates
          ? () => {
              changingUpdates = false;
              updatesError = "";
              render();
            }
          : declineUpdates,
        "bf-quiet-link",
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void sendUpdatesEmail(updatesEmail);
    });
    return form;
  };

  const changeUpdates = () => {
    changingUpdates = true;
    updatesError = "";
    render();
    const box = panel.querySelector("#bf-updates-email");
    if (box instanceof HTMLElement) box.focus();
  };

  /** Where news of what was just sent will go, or an offer to email it. */
  const updatesView = () => {
    const updates = session?.updates;
    if (!showUpdates || !updates) return null;
    if (changingUpdates) return updatesForm(null);
    const { pending } = updates;
    if (pending) {
      return h(
        "div",
        { class: "bf-updates", role: "status" },
        h("p", { class: "bf-section-title" }, "Check your email"),
        h(
          "p",
          {},
          "We’ve sent a link to ",
          h("strong", {}, pending),
          ". Updates start once you’ve confirmed.",
        ),
        updatesError
          ? h("p", { class: "bf-status bf-error", role: "alert" }, updatesError)
          : null,
        h(
          "div",
          { class: "bf-updates-links" },
          button(
            updatesBusy ? "Sending…" : "Send it again",
            () => void sendUpdatesEmail(pending),
            "bf-quiet-link",
            { disabled: updatesBusy },
          ),
          button("Use another address", changeUpdates, "bf-quiet-link"),
        ),
      );
    }
    if (updates.address) {
      return h(
        "p",
        { class: "bf-hint bf-updates-to" },
        `Updates go to ${updates.address}. `,
        updates.canChange
          ? button("Change", changeUpdates, "bf-quiet-link")
          : null,
      );
    }
    return updatesDeclined() ? null : updatesForm(updates.signInUrl);
  };

  const browsingView = () => {
    const who = session
      ? session.user
        ? `Commenting as ${session.user.name}`
        : "Not signed in: you'll be asked for your name."
      : "";
    return [
      header("Feedback"),
      who ? h("label", { class: "bf-who", for: "bf-comment" }, who) : null,
      commentInput("A question, an idea, or something to change…", 4),
      guestNameField(),
      confirmingDiscard
        ? confirmDiscardFooter()
        : h(
            "div",
            { class: "bf-send-row" },
            button(
              busy ? "Sending…" : "Send",
              () => void submit(),
              "bf-primary",
              {
                disabled: !session || busy,
              },
            ),
            pointButton(),
          ),
      h(
        "p",
        { class: "bf-hint" },
        "Send it as it is for a general note, or point at the part of the page it’s about.",
      ),
      statusLine(),
      updatesView(),
      banner(),
      tabs(),
      h(
        "div",
        {
          class: "bf-tabpanel",
          id: "bf-tabpanel",
          role: "tabpanel",
          "aria-labelledby": `bf-tab-${tab}`,
        },
        ...(tab === "done" ? doneTab() : openTab()),
      ),
    ];
  };

  // --- One item's thread ---------------------------------------------------

  const message = (
    author: { name: string; verified: boolean; admin?: boolean },
    mine: boolean | undefined,
    at: string,
    body: string,
    extra = "",
  ) =>
    h(
      "li",
      { class: "bf-msg" },
      h(
        "span",
        {
          class: author.admin ? "bf-avatar bf-avatar-team" : "bf-avatar",
          "aria-hidden": "true",
        },
        initialsOf(author.name),
      ),
      h(
        "div",
        { class: "bf-msg-body" },
        h(
          "p",
          { class: "bf-msg-meta" },
          h("strong", {}, mine ? "You" : authorLabel(author)),
          ` · ${when(at)}${extra}`,
        ),
        h("p", { class: "bf-msg-text" }, body),
      ),
    );

  const statusBadge = (item: FeedbackItem) =>
    h(
      "span",
      { class: `bf-badge bf-badge-${item.status}` },
      item.status === "open"
        ? "Open"
        : item.status === "resolved"
          ? "Done"
          : "Won't fix",
    );

  const replyInput = () => {
    const box = h("textarea", {
      id: "bf-reply",
      class: "bf-input bf-comment-input",
      rows: 3,
      maxlength: LIMITS.reply,
      placeholder: "Reply…",
      "aria-label": "Reply",
    });
    box.value = reply;
    box.addEventListener("input", () => {
      reply = box.value;
    });
    if (focusReply) {
      focusReply = false;
      setTimeout(() => box.focus(), 0);
    }
    return box;
  };

  const threadFooter = (item: FeedbackItem) => {
    if (confirmingDiscard) return confirmDiscardFooter();
    if (confirmingDone) {
      return h(
        "div",
        {
          class: "bf-footer bf-confirm",
          role: "alertdialog",
          "aria-label": "Mark this done?",
        },
        h(
          "p",
          { class: "bf-confirm-text" },
          "Mark this done? It hasn’t been resolved yet.",
        ),
        button(
          "Mark done",
          () => void sendThread({ status: "resolved" }),
          "bf-primary",
        ),
        button("Not yet", () => {
          confirmingDone = false;
          render();
        }),
      );
    }
    const open = item.status === "open";
    const buttons = open
      ? [
          button(
            busy ? "Sending…" : "Reply",
            () => void sendThread({}),
            "bf-primary",
            {
              disabled: !session || busy,
            },
          ),
          canChangeStatus
            ? button(
                "Looks good, it’s done",
                () => {
                  confirmingDone = true;
                  render();
                },
                "",
                { disabled: !session || busy },
              )
            : null,
        ]
      : canChangeStatus
        ? [
            button(
              "Reopen with this reply",
              () => void sendThread({ status: "open", needsText: true }),
              "bf-primary",
              { disabled: !session || busy },
            ),
            button("Just reply", () => void sendThread({}), "", {
              disabled: !session || busy,
            }),
          ]
        : [
            button(
              busy ? "Sending…" : "Reply",
              () => void sendThread({}),
              "bf-primary",
              {
                disabled: !session || busy,
              },
            ),
          ];
    return h(
      "div",
      { class: "bf-reply" },
      replyInput(),
      guestNameField(),
      h("div", { class: "bf-send-row" }, ...buttons),
    );
  };

  const threadView = () => {
    const item = thread?.item ?? threadItem;
    if (!item) return [];
    const pin = placed.find((p) => p.item.id === item.id);
    const title =
      item.kind === "general"
        ? "General note"
        : pin && item.status === "open"
          ? `#${pin.number} on this page`
          : `On ${pageName(item.path)}`;
    const head = header(title);
    head.prepend(button("Back", requestCancel, "bf-small"));
    head.querySelector("h2")?.after(statusBadge(item));

    const entries = thread?.entries ?? [];
    const noReplies = !entries.some((e) => e.kind === "reply");
    const note = notes.find((n) => n.id === item.id);
    const own =
      item.mine && noReplies
        ? pin
          ? ownActions(item.id, () => startEdit(pin), !pin.element?.isConnected)
          : note
            ? ownActions(item.id, () => startEditNote(note))
            : null
        : null;

    const list = h(
      "ol",
      { class: "bf-thread", "aria-label": "Conversation" },
      message(
        item.author,
        item.mine,
        item.createdAt,
        item.comment,
        item.kind === "general" ? ` · from ${pageName(item.path)}` : "",
      ),
      ...entries.map((entry) =>
        entry.kind === "reply"
          ? message(entry.author, entry.mine, entry.createdAt, entry.body)
          : h(
              "li",
              {
                class:
                  entry.status === "resolved"
                    ? "bf-event bf-event-done"
                    : "bf-event",
              },
              entry.status === "resolved" ? checkIcon() : null,
              `${statusEvent(entry)} · ${when(entry.createdAt)}`,
            ),
      ),
    );
    return [
      head,
      list,
      own,
      thread ? null : h("p", { class: "bf-hint" }, "Loading the conversation…"),
      statusLine(),
      threadFooter(item),
    ];
  };

  function pointButton() {
    const b = button("Point at the page", startPicking, "bf-point", {
      disabled: !session || busy,
    });
    b.prepend(crosshairIcon());
    return b;
  }

  const pickingView = () => [
    header("Add feedback"),
    h(
      "p",
      { class: "bf-hint" },
      "Click the part of the page your feedback is about. Press Esc to go back.",
    ),
    confirmingDiscard ? confirmDiscardFooter() : button("Back", stopPointing),
  ];

  const toolButton = (t: Tool, label: string) =>
    button(
      label,
      () => {
        commitText();
        selected = null;
        tool = tool === t ? null : t;
        render();
      },
      tool === t ? "bf-tool bf-tool-on" : "bf-tool",
      {
        "aria-pressed": tool === t ? "true" : "false",
      },
    );

  /** A short, human name for what a draft points at. */
  const describeTarget = (d: Draft): string => {
    const text = d.textSnippet.trim();
    if (text) {
      return `“${text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text}”`;
    }
    return `a ${d.element.tagName.toLowerCase()} element`;
  };

  /** What the draft is pinned to, and a way to unpin it. */
  const pinnedChip = (d: Draft) => {
    const remove = button("Remove", unpin, "bf-small", {
      "aria-label": "Remove the pin and keep writing",
    });
    return h(
      "div",
      { class: "bf-pinned" },
      crosshairIcon(),
      h("span", { class: "bf-pinned-text" }, `Pinned to ${describeTarget(d)}`),
      editingId === null ? remove : null,
    );
  };

  const composingView = () => {
    const commentBox = commentInput("What should change here?", 5);
    const nameInput = guestNameField();

    const toolHint =
      tool === "text"
        ? "Click the page where the label should go, then type."
        : tool
          ? "Drag on the page to draw."
          : "Pick a tool, then draw on the page.";

    const title =
      editingId === null
        ? "Add feedback"
        : draft
          ? "Edit feedback"
          : "Edit note";

    return [
      header(title),
      draft ? pinnedChip(draft) : null,
      draft
        ? section(
            h(
              "h3",
              { class: "bf-section-title" },
              "Draw on the page ",
              h("span", { class: "bf-optional" }, "optional"),
            ),
            h(
              "div",
              {
                class: "bf-tools",
                role: "group",
                "aria-label": "Drawing tools",
              },
              toolButton("arrow", "Arrow"),
              toolButton("box", "Box"),
              toolButton("text", "Text"),
            ),
            h("p", { class: "bf-hint" }, toolHint),
            draft?.shapes.length
              ? h(
                  "p",
                  { class: "bf-hint" },
                  "Drag a drawing to move it. Click one, then Backspace or its bin, to remove it.",
                )
              : null,
          )
        : null,
      section(
        h("label", { class: "bf-section-title", for: "bf-comment" }, "Comment"),
        commentBox,
      ),
      nameInput,
      statusLine(),
      confirmingDiscard
        ? confirmDiscardFooter()
        : h(
            "div",
            { class: "bf-footer" },
            button(
              busy
                ? "Saving…"
                : editingId !== null
                  ? "Save changes"
                  : "Send feedback",
              () => void submit(),
              "bf-primary",
              {
                disabled: busy,
              },
            ),
            button("Cancel", requestCancel, "", { disabled: busy }),
          ),
    ];
  };

  /**
   * True when leaving now would lose something: a note half written, a new
   * draft with a comment or drawings, or an edit that differs from what was
   * saved. A guest's name doesn't count, since it is kept for the next item.
   */
  function isDirty(): boolean {
    if (mode === "browsing" || mode === "picking") return comment.trim() !== "";
    if (mode === "thread") return reply.trim() !== "";
    if (mode !== "composing") return false;
    const shapes = JSON.stringify(draft?.shapes ?? []);
    if (editOriginal) {
      return (
        comment.trim() !== editOriginal.comment.trim() ||
        shapes !== editOriginal.shapes
      );
    }
    return (
      comment.trim() !== "" ||
      (draft?.shapes.length ?? 0) > 0 ||
      pendingText !== null
    );
  }

  /** Cancel, unless that would lose work: then ask first. */
  function requestCancel() {
    if (isDirty()) {
      confirmingDiscard = "cancel";
      minimised = false;
      render();
      return;
    }
    if (mode === "thread") backToList();
    else cancelDraft();
  }

  /** A note set aside for an edit. Cancelling the edit keeps it; closing doesn't. */
  const hasHeldNote = () => (heldComment ?? "").trim() !== "";

  /** Close, unless that would lose work: then ask first. */
  function requestClose() {
    if (isDirty() || hasHeldNote()) {
      confirmingDiscard = "close";
      minimised = false;
      render();
      return;
    }
    close();
  }

  function keepEditing() {
    confirmingDiscard = null;
    render();
  }

  function discardChanges() {
    const then = confirmingDiscard;
    confirmingDiscard = null;
    if (then === "close") close();
    else if (mode === "thread") backToList();
    else cancelDraft();
  }

  /** One labelled block of the compose form. */
  function section(...children: (Node | null)[]) {
    return h("section", { class: "bf-section" }, ...children);
  }

  const renderPanel = () => {
    const shown = mode !== "closed" && !minimised;
    panel.hidden = !shown;
    root.dataset.state =
      mode === "closed" ? "closed" : minimised ? "minimised" : "open";
    toggle.setAttribute("aria-expanded", shown ? "true" : "false");
    toggle.textContent = minimised
      ? mode === "composing"
        ? "Show feedback (draft)"
        : "Show feedback"
      : placed.length + notes.length
        ? `Feedback (${placed.length + notes.length})`
        : "Feedback";
    if (mode === "closed") {
      clear(panel);
      return;
    }
    const view =
      mode === "picking"
        ? pickingView()
        : mode === "composing"
          ? composingView()
          : mode === "thread"
            ? threadView()
            : browsingView();
    // Redrawing the panel replaces its fields. Someone typing when that
    // happens (the list arriving, say) keeps their place in the comment box.
    const active = document.activeElement;
    const typing =
      active instanceof HTMLTextAreaElement && panel.contains(active)
        ? {
            id: active.id,
            start: active.selectionStart,
            end: active.selectionEnd,
          }
        : null;
    panel.replaceChildren(
      ...view.filter((n): n is NonNullable<typeof n> => !!n),
    );
    if (typing?.id) {
      const box = panel.querySelector(`#${typing.id}`);
      if (box instanceof HTMLTextAreaElement) {
        box.focus();
        box.setSelectionRange(typing.start, typing.end);
      }
    }
  };

  function render() {
    renderPanel();
    renderLayer();
    // An open thread outlines the element its pin is on.
    if (mode === "thread") placeHighlight(threadElement());
    else if (mode !== "picking" && mode !== "composing") placeHighlight(null);
  }

  /** The element the open thread's pin points at, if it's on this page. */
  function threadElement(): Element | null {
    if (!threadItem || threadItem.kind !== "pin") return null;
    const el =
      placed.find((p) => p.item.id === threadItem?.id)?.element ??
      (closedPin?.item.id === threadItem.id ? closedPin.element : null);
    return el?.isConnected ? el : null;
  }

  // --- Loading -------------------------------------------------------------

  const resolveAll = (items: PinItem[]): Placed[] =>
    items.map((item, i) => {
      const r = resolveElement(item.selector, item.textSnippet);
      return { item, number: i + 1, element: r.found ? r.element : null };
    });

  const load = async () => {
    try {
      const [info, page] = await Promise.all([
        session ? Promise.resolve(session) : fetchSession(path()),
        fetchItems(path()),
      ]);
      session = info;
      placed = resolveAll(page.items);
      notes = page.notes;
      done = page.done;
      loadedAt = page.loadedAt;
      if (status === "Loading…") setStatus("");
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Couldn't load feedback.",
        "error",
      );
    }
    render();
  };

  // --- Picking -------------------------------------------------------------

  const onPickMove = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    placeHighlight(target && !isOwn(target) ? target : null);
  };

  const onPickClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || isOwn(target)) return;
    event.preventDefault();
    event.stopPropagation();
    const box = documentRect(target);
    const { anchorX, anchorY } = anchorFractions(
      { x: event.pageX, y: event.pageY },
      box,
    );
    draft = {
      element: target,
      selector: buildSelector(target),
      textSnippet: textSnippet(target),
      anchorX,
      anchorY,
      shapes: [],
    };
    stopPicking();
    mode = "composing";
    tool = null;
    focusComment = true;
    setStatus("");
    render();
  };

  // Swallow the press too, so links and buttons under the picker don't react.
  const swallow = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target && !isOwn(target)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const stopPicking = () => {
    document.removeEventListener("mousemove", onPickMove, true);
    document.removeEventListener("click", onPickClick, true);
    document.removeEventListener("mousedown", swallow, true);
    document.removeEventListener("pointerdown", swallow, true);
    document.documentElement.classList.remove("bf-picking");
  };

  function startPicking() {
    mode = "picking";
    draft = null;
    setStatus("");
    document.addEventListener("mousemove", onPickMove, true);
    document.addEventListener("click", onPickClick, true);
    document.addEventListener("mousedown", swallow, true);
    document.addEventListener("pointerdown", swallow, true);
    document.documentElement.classList.add("bf-picking");
    render();
  }

  // --- Drawing -------------------------------------------------------------

  const origin = (): Point | null =>
    draft?.element.isConnected ? documentRect(draft.element) : null;

  // Document coordinates. Same as pageX/pageY in a browser, and also right in
  // a test DOM that doesn't fill those in.
  const pagePoint = (event: PointerEvent): Point => ({
    x: event.clientX + window.scrollX,
    y: event.clientY + window.scrollY,
  });

  // --- Text labels: click first, then type in place ------------------------

  const hideTextEditor = () => {
    pendingText = null;
    textEditor.value = "";
    textEditor.hidden = true;
  };

  /** Keep what was typed as a text shape; an empty box just goes away. */
  function commitText() {
    if (!pendingText) return;
    const text = textEditor.value.replace(/\s+/g, " ").trim();
    const o = origin();
    if (text && o && draft && draft.shapes.length < LIMITS.shapes) {
      draft.shapes.push(
        toRelative(
          { kind: "text", x: pendingText.x, y: pendingText.y, text },
          o,
        ),
      );
    }
    hideTextEditor();
    renderLayer();
    renderPanel();
  }

  const openTextEditor = (at: Point) => {
    pendingText = at;
    const r = root.getBoundingClientRect();
    const offset = { x: r.left + window.scrollX, y: r.top + window.scrollY };
    textEditor.value = "";
    textEditor.hidden = false;
    // The label's baseline sits at the click, so the box opens just above it.
    textEditor.style.left = `${at.x - offset.x - 6}px`;
    textEditor.style.top = `${at.y - offset.y - 24}px`;
    // Straight away, not on a timer: a fast typist's first keys would miss it.
    textEditor.focus();
  };

  // A press on the layer would otherwise move focus to the page, taking it
  // straight back off a text label that has just opened.
  layer.addEventListener("mousedown", (event) => {
    const onHandle =
      event.target instanceof Element &&
      event.target.closest("[data-handle], [data-delete]");
    if (
      mode === "composing" &&
      (tool || onHandle || movableIndex(event) !== null)
    ) {
      event.preventDefault();
    }
  });

  textEditor.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitText();
    } else if (event.key === "Escape") {
      // Only this label is dropped, not the whole draft.
      event.preventDefault();
      event.stopPropagation();
      hideTextEditor();
    }
  });
  textEditor.addEventListener("blur", () => commitText());

  /** The index of the draft drawing under an event, if any. */
  const movableIndex = (event: Event): number | null => {
    const target = event.target instanceof Element ? event.target : null;
    const handle = target?.closest(".bf-movable");
    const index = Number(handle?.getAttribute("data-index"));
    return handle && Number.isInteger(index) ? index : null;
  };

  layer.addEventListener("pointerdown", (event) => {
    if (mode !== "composing" || !draft) return;
    const at = pagePoint(event);
    // The × on a selected drawing.
    const target = event.target instanceof Element ? event.target : null;
    const del = target?.closest("[data-delete]");
    if (del) {
      event.preventDefault();
      deleteShape(Number(del.getAttribute("data-delete")));
      return;
    }
    // A grab point on the selected drawing reshapes it.
    const grip = target?.closest("[data-handle]");
    if (grip) {
      const gripIndex = Number(grip.getAttribute("data-index"));
      const original = draft.shapes[gripIndex];
      if (original) {
        event.preventDefault();
        resizing = {
          index: gripIndex,
          handle: grip.getAttribute("data-handle") as ResizeHandle,
          start: at,
          original,
        };
        layer.setPointerCapture?.(event.pointerId);
        renderLayer();
        return;
      }
    }
    // Pressing on an existing drawing moves it, whichever tool is on.
    const index = movableIndex(event);
    const shape = index === null ? undefined : draft.shapes[index];
    if (index !== null && shape) {
      event.preventDefault();
      commitText();
      selected = index;
      // Let go of the comment box (or any field), so Backspace and Delete
      // reach the drawing rather than editing text.
      const active = document.activeElement;
      if (active instanceof HTMLElement && root.contains(active)) active.blur();
      moving = { index, start: at, original: shape };
      layer.setPointerCapture?.(event.pointerId);
      renderLayer();
      return;
    }
    if (!tool) return;
    event.preventDefault();
    selected = null;
    if (tool === "text") {
      // A click somewhere else while a label is open keeps that one first.
      commitText();
      openTextEditor(at);
      return;
    }
    drag = { start: at, current: at };
    layer.setPointerCapture?.(event.pointerId);
  });

  layer.addEventListener("pointermove", (event) => {
    if (resizing && draft) {
      const at = pagePoint(event);
      draft.shapes[resizing.index] = resizeShape(
        resizing.original,
        resizing.handle,
        at.x - resizing.start.x,
        at.y - resizing.start.y,
      );
      renderLayer();
      return;
    }
    if (moving && draft) {
      const at = pagePoint(event);
      draft.shapes[moving.index] = translateShape(
        moving.original,
        at.x - moving.start.x,
        at.y - moving.start.y,
      );
      renderLayer();
      return;
    }
    if (!drag) return;
    drag.current = pagePoint(event);
    renderLayer();
  });

  const endDrag = () => {
    if (resizing) {
      resizing = null;
      renderLayer();
      return;
    }
    if (moving) {
      moving = null;
      renderLayer();
      return;
    }
    if (!drag || !draft || !tool) {
      drag = null;
      return;
    }
    const shape: Shape =
      tool === "box"
        ? boxFromDrag(drag.start, drag.current)
        : {
            kind: "arrow",
            x1: drag.start.x,
            y1: drag.start.y,
            x2: drag.current.x,
            y2: drag.current.y,
          };
    drag = null;
    const o = origin();
    if (o && !isTooSmall(shape) && draft.shapes.length < LIMITS.shapes) {
      draft.shapes.push(toRelative(shape, o));
    }
    render();
  };
  layer.addEventListener("pointerup", endDrag);
  layer.addEventListener("pointercancel", () => {
    if (moving && draft) draft.shapes[moving.index] = moving.original;
    if (resizing && draft) draft.shapes[resizing.index] = resizing.original;
    resizing = null;
    moving = null;
    drag = null;
    renderLayer();
  });

  /** Remove one drawing from the draft. */
  function deleteShape(index: number) {
    if (!draft || index < 0 || index >= draft.shapes.length) return;
    draft.shapes.splice(index, 1);
    selected = null;
    render();
  }

  // --- Sending -------------------------------------------------------------

  const solveIfNeeded = async (
    challenge: CaptchaChallenge | null,
  ): Promise<string | undefined> => {
    if (!challenge) return undefined;
    setStatus("Checking you're not a bot…");
    renderPanel();
    const payload = await solveChallenge(challenge);
    if (!payload)
      throw new Error(
        "The spam check couldn't be solved. Reload and try again.",
      );
    return payload;
  };

  /**
   * Send what's written: a pin when the draft points at something, otherwise
   * a general note. Both remember the page they were written on.
   */
  async function submit() {
    commitText();
    if (!session || busy) return;
    const text = comment.trim();
    if (!text) {
      setStatus("Write a comment first.", "error");
      render();
      return;
    }
    if (editingId !== null) {
      await saveEdit(editingId, text);
      return;
    }
    if (!session.user && !guestName.trim()) {
      setStatus("Give your name, or sign in.", "error");
      render();
      return;
    }
    const pinned = draft;
    if (pinned && !pinned.element.isConnected) {
      setStatus(
        "That element has gone from the page. Remove the pin and point again.",
        "error",
      );
      render();
      return;
    }
    busy = true;
    render();

    const base = {
      path: path(),
      viewportWidth: window.innerWidth,
      comment: text,
      guestName: session.user ? undefined : guestName.trim(),
    };
    const body: NewFeedback = pinned
      ? {
          ...base,
          kind: "pin",
          selector: pinned.selector,
          textSnippet: pinned.textSnippet,
          anchorX: pinned.anchorX,
          anchorY: pinned.anchorY,
          shapes: pinned.shapes,
          lastRect: documentRect(pinned.element),
        }
      : { ...base, kind: "general" };

    const send = async (challenge: CaptchaChallenge | null) =>
      postItem(session?.csrfToken ?? "", {
        ...body,
        captcha: await solveIfNeeded(challenge),
      });

    try {
      let saved: FeedbackItem;
      try {
        saved = await send(session.user ? null : session.captcha);
      } catch (err) {
        // A spent or expired challenge comes back with a fresh one: try once more.
        if (err instanceof FeedbackApiError && err.captcha) {
          session.captcha = err.captcha;
          saved = await send(err.captcha);
        } else {
          throw err;
        }
      }
      rememberName(base.guestName);
      if (!session.user && (session.captcha || session.updates?.pending)) {
        // Each challenge is single-use; fetch a fresh one for the next post.
        // And they may have confirmed their address since.
        session = await fetchSession(path()).catch(() => session);
      }
      if (saved.kind === "pin" && pinned) {
        placed = [
          ...placed,
          { item: saved, number: placed.length + 1, element: pinned.element },
        ];
      } else if (saved.kind === "general") {
        notes = [...notes, saved];
      }
      draft = null;
      tool = null;
      comment = "";
      focusedId = saved.id;
      mode = "browsing";
      showUpdates = true;
      changingUpdates = false;
      updatesError = "";
      setStatus(
        saved.kind === "general"
          ? "Thanks, your note was saved."
          : "Thanks, your feedback was saved.",
      );
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Couldn't send that feedback.",
        "error",
      );
    } finally {
      busy = false;
      render();
      // On a short screen the offer of emails is below the fold.
      panel
        .querySelector(".bf-updates")
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }

  // --- Threads -------------------------------------------------------------

  async function openThread(item: FeedbackItem) {
    listScroll = panel.scrollTop;
    threadItem = item;
    thread = null;
    canChangeStatus = false;
    reply = "";
    confirmingDone = false;
    confirmDeleteId = null;
    focusedId = item.id;
    closedPin = closedPinFor(item);
    mode = "thread";
    focusReply = true;
    setStatus("");
    threadElement()?.scrollIntoView({ block: "center", behavior: "smooth" });
    render();
    panel.scrollTop = 0;
    try {
      const res = await fetchThread(item.id);
      if (mode !== "thread" || threadItem?.id !== item.id) return;
      thread = res.thread;
      threadItem = res.thread.item;
      canChangeStatus = res.canChangeStatus;
      closedPin = closedPinFor(res.thread.item);
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Couldn't load the conversation.",
        "error",
      );
    }
    render();
  }

  /** A pin on this page that isn't in `placed`, found on the page. */
  function closedPinFor(item: FeedbackItem): Placed | null {
    if (item.kind !== "pin" || item.path !== path()) return null;
    if (placed.some((p) => p.item.id === item.id)) return null;
    const r = resolveElement(item.selector, item.textSnippet);
    return { item, number: 0, element: r.found ? r.element : null };
  }

  /** Take `#feedback-42` off the address once its thread is left. */
  function clearItemHash() {
    if (itemFromHash(window.location.hash) === null) return;
    history.replaceState(
      history.state,
      "",
      window.location.pathname + window.location.search,
    );
  }

  /**
   * Arriving with `#feedback-42` (from the Done tab, the admin inbox, or a
   * link someone sent): open the panel on that item's conversation.
   */
  async function openFromHash() {
    const id = itemFromHash(window.location.hash);
    if (id === null) return;
    const request = ++hashRequest;
    // Never over a half-written comment or drawing, then or while loading.
    const blocked = () =>
      request !== hashRequest ||
      mode === "composing" ||
      mode === "picking" ||
      isDirty();
    if (blocked()) return;
    minimised = false;
    if (mode === "closed") {
      mode = "browsing";
      setStatus("Loading…");
      render();
      await load();
      if (blocked()) return;
    }
    const listed = [...placed.map((p) => p.item), ...notes, ...done].find(
      (i) => i.id === id,
    );
    let item: FeedbackItem | null = listed ?? null;
    if (!item) {
      try {
        item = (await fetchThread(id)).thread.item;
      } catch (err) {
        if (request !== hashRequest) return;
        setStatus(
          err instanceof Error ? err.message : "Couldn't load that feedback.",
          "error",
        );
        render();
        return;
      }
    }
    if (blocked()) return;
    tab = item.status === "open" ? "open" : "done";
    await openThread(item);
  }

  function backToList() {
    clearItemHash();
    closedPin = null;
    confirmingDiscard = null;
    confirmingDone = false;
    threadItem = null;
    thread = null;
    reply = "";
    mode = "browsing";
    setStatus("");
    render();
    panel.scrollTop = listScroll;
    const row = panel.querySelector(`[data-item="${focusedId}"]`);
    if (row instanceof HTMLElement) row.focus({ preventScroll: true });
  }

  /** Send a reply, a status change, or both, from the open thread. */
  async function sendThread(change: {
    status?: "open" | "resolved";
    needsText?: boolean;
  }) {
    const item = threadItem;
    if (!session || busy || !item) return;
    const text = reply.trim();
    if (!text && (!change.status || change.needsText)) {
      setStatus(
        change.needsText
          ? "Say what still needs changing, then reopen it."
          : "Write a reply first.",
        "error",
      );
      confirmingDone = false;
      render();
      return;
    }
    if (!session.user && !guestName.trim()) {
      setStatus("Give your name, or sign in.", "error");
      confirmingDone = false;
      render();
      return;
    }
    busy = true;
    confirmingDone = false;
    render();
    const name = session.user ? undefined : guestName.trim();
    const send = async (challenge: CaptchaChallenge | null) =>
      postThread(session?.threadToken ?? "", {
        itemId: item.id,
        body: text || undefined,
        status: change.status,
        guestName: name,
        captcha: await solveIfNeeded(challenge),
      });
    try {
      let res: Awaited<ReturnType<typeof postThread>>;
      try {
        res = await send(session.user ? null : session.captcha);
      } catch (err) {
        // A spent or expired challenge comes back with a fresh one: try once more.
        if (err instanceof FeedbackApiError && err.captcha) {
          session.captcha = err.captcha;
          res = await send(err.captcha);
        } else {
          throw err;
        }
      }
      rememberName(name);
      if (!session.user && session.captcha) {
        session = await fetchSession(path()).catch(() => session);
      }
      thread = res.thread;
      threadItem = res.thread.item;
      canChangeStatus = res.canChangeStatus;
      reply = "";
      setStatus(
        change.status === "resolved"
          ? "Marked done. Thank you!"
          : change.status === "open"
            ? "Reopened, with your reply."
            : "Reply sent.",
      );
      // The lists behind the thread move on too: counts, tabs and pins.
      void refreshLists();
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Couldn't send that.",
        "error",
      );
    } finally {
      busy = false;
      render();
    }
  }

  async function refreshLists() {
    try {
      const page = await fetchItems(path());
      placed = resolveAll(page.items);
      notes = page.notes;
      done = page.done;
      loadedAt = page.loadedAt;
      // A status change moves the thread's pin in or out of `placed`.
      closedPin =
        mode === "thread" && threadItem ? closedPinFor(threadItem) : null;
      render();
    } catch {
      // The thread itself is up to date; the lists catch up on the next open.
    }
  }

  // --- Open, close, cancel -------------------------------------------------

  /** Keep a half-written note aside while an older item is edited. */
  function holdUnsentNote() {
    if (mode === "browsing" && heldComment === null && comment.trim() !== "") {
      heldComment = comment;
    }
  }

  /** The text box's contents once an edit ends: the held note, if any. */
  function takeHeldNote(): string {
    const text = heldComment ?? "";
    heldComment = null;
    return text;
  }

  /** Open one of your own items in the composer, drawings and all. */
  function startEdit(p: Placed) {
    if (!p.element?.isConnected) return;
    holdUnsentNote();
    selected = null;
    hideTextEditor();
    stopPicking();
    editingId = p.item.id;
    confirmDeleteId = null;
    focusedId = p.item.id;
    draft = {
      element: p.element,
      selector: p.item.selector,
      textSnippet: p.item.textSnippet,
      anchorX: p.item.anchorX,
      anchorY: p.item.anchorY,
      shapes: p.item.shapes.map((shape) => ({ ...shape })),
    };
    comment = p.item.comment;
    editOriginal = {
      comment: p.item.comment,
      shapes: JSON.stringify(p.item.shapes),
    };
    tool = null;
    mode = "composing";
    minimised = false;
    focusComment = true;
    setStatus("");
    render();
  }

  /** Open one of your own general notes to change its words. */
  function startEditNote(note: GeneralItem) {
    holdUnsentNote();
    selected = null;
    hideTextEditor();
    stopPicking();
    editingId = note.id;
    confirmDeleteId = null;
    focusedId = note.id;
    draft = null;
    comment = note.comment;
    editOriginal = { comment: note.comment, shapes: "[]" };
    tool = null;
    mode = "composing";
    minimised = false;
    focusComment = true;
    setStatus("");
    render();
  }

  async function saveEdit(id: number, text: string) {
    if (!session) return;
    busy = true;
    render();
    try {
      const saved = await editItem(session.editToken, {
        id,
        comment: text,
        shapes: draft?.shapes ?? [],
        lastRect: draft?.element.isConnected
          ? documentRect(draft.element)
          : null,
      });
      if (saved.kind === "pin") {
        placed = placed.map((p) =>
          p.item.id === id ? { ...p, item: saved } : p,
        );
      } else {
        notes = notes.map((n) => (n.id === id ? saved : n));
      }
      editingId = null;
      editOriginal = null;
      draft = null;
      tool = null;
      comment = takeHeldNote();
      focusedId = id;
      mode = "browsing";
      setStatus("Your changes were saved.");
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Couldn't save those changes.",
        "error",
      );
    } finally {
      busy = false;
      render();
    }
  }

  async function removeItem(id: number) {
    if (!session || busy) return;
    busy = true;
    render();
    try {
      await deleteItem(session.editToken, id);
      // Renumber what's left, so the pins stay 1, 2, 3…
      placed = placed
        .filter((p) => p.item.id !== id)
        .map((p, i) => ({ ...p, number: i + 1 }));
      notes = notes.filter((n) => n.id !== id);
      if (focusedId === id) focusedId = null;
      setStatus("Deleted.");
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Couldn't delete that.",
        "error",
      );
    } finally {
      confirmDeleteId = null;
      busy = false;
      render();
    }
  }

  function cancelDraft() {
    confirmingDiscard = null;
    // Cancelling an edit puts back the note that was being written before it.
    comment = editOriginal ? takeHeldNote() : "";
    heldComment = null;
    editOriginal = null;
    selected = null;
    editingId = null;
    confirmDeleteId = null;
    hideTextEditor();
    stopPicking();
    draft = null;
    tool = null;
    drag = null;
    mode = "browsing";
    setStatus("");
    render();
  }

  /** Back from pointing to writing, keeping what was written. */
  function stopPointing() {
    stopPicking();
    draft = null;
    mode = "browsing";
    focusComment = true;
    setStatus("");
    render();
  }

  /** Drop the pin and its drawings, and go back to writing a general note. */
  function unpin() {
    selected = null;
    hideTextEditor();
    draft = null;
    tool = null;
    drag = null;
    mode = "browsing";
    focusComment = true;
    setStatus("");
    render();
  }

  /** Tuck the panel away. The draft, the tool and the pins all stay. */
  function minimise() {
    minimised = true;
    render();
    toggle.focus();
  }

  function close() {
    clearItemHash();
    closedPin = null;
    // Whatever was there to see has now been seen.
    if (session && loadedAt && mode !== "closed") {
      postSeen(session.seenToken, loadedAt);
    }
    threadItem = null;
    thread = null;
    reply = "";
    confirmingDone = false;
    tab = "open";
    confirmingDiscard = null;
    editOriginal = null;
    comment = "";
    heldComment = null;
    minimised = false;
    showUpdates = false;
    changingUpdates = false;
    updatesError = "";
    editingId = null;
    confirmDeleteId = null;
    hideTextEditor();
    stopPicking();
    draft = null;
    tool = null;
    mode = "closed";
    render();
    toggle.focus();
  }

  const open = () => {
    minimised = false;
    mode = "browsing";
    focusComment = true;
    setStatus("Loading…");
    render();
    void load();
  };

  toggle.addEventListener("click", () => {
    if (minimised) {
      minimised = false;
      render();
    } else if (mode === "closed") open();
    else requestClose();
  });

  // A link to one item, followed on this page or arriving from another.
  window.addEventListener("hashchange", () => void openFromHash(), {
    signal,
  });

  // Back to this page from the back-forward cache: it's a fresh visit.
  window.addEventListener(
    "pageshow",
    () => {
      leavingForItem = false;
    },
    { signal },
  );

  // Leaving the page with the panel open counts as having looked at it.
  window.addEventListener(
    "pagehide",
    () => {
      if (session && loadedAt && mode !== "closed" && !leavingForItem) {
        postSeen(session.seenToken, loadedAt);
      }
    },
    { signal },
  );

  // Leaving or reloading the page with unsaved work: the browser asks first.
  window.addEventListener(
    "beforeunload",
    (event) => {
      if (!isDirty() && !hasHeldNote()) return;
      event.preventDefault();
      // Older browsers need this set to show their prompt.
      event.returnValue = "";
    },
    { signal },
  );

  // While a draft is open the page is frozen: a stray click on a link or a
  // button would navigate away or submit a form and lose the draft. Scrolling
  // still works, and the overlay's own controls are untouched.
  for (const type of ["click", "submit", "auxclick"] as const) {
    document.addEventListener(
      type,
      (event) => {
        if (mode !== "composing") return;
        const target = event.target instanceof Element ? event.target : null;
        if (target && isOwn(target)) return;
        event.preventDefault();
        event.stopPropagation();
      },
      { capture: true, signal },
    );
  }

  // A click anywhere but the selected drawing (or its delete button) lets go
  // of it: on the page, the panel or the comment box.
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (selected === null) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".bf-movable, [data-delete], [data-handle]")) return;
      selected = null;
      renderLayer();
    },
    { capture: true, signal },
  );

  document.addEventListener(
    "keydown",
    (event) => {
      // Delete or Backspace removes the selected drawing, unless you're typing.
      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        mode === "composing" &&
        selected !== null
      ) {
        const typing =
          event.target instanceof Element &&
          event.target.closest("input, textarea, [contenteditable]");
        if (!typing) {
          event.preventDefault();
          deleteShape(selected);
          return;
        }
      }
      if (event.key !== "Escape" || mode === "closed") return;
      // Escape first lets go of a selected drawing, then cancels.
      if (mode === "composing" && selected !== null) {
        selected = null;
        renderLayer();
        return;
      }
      if (confirmingDone) {
        confirmingDone = false;
        render();
      } else if (confirmingDiscard) keepEditing();
      else if (mode === "composing" || mode === "thread") requestCancel();
      else if (mode === "picking") stopPointing();
      else requestClose();
    },
    { signal },
  );

  // Pins follow their elements when the page reflows.
  let frame = 0;
  const schedule = () => {
    if (mode === "closed" || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderLayer();
    });
  };
  window.addEventListener("resize", schedule, { signal });
  const resizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
  resizeObserver?.observe(document.body);

  render();
  void openFromHash();

  return {
    open,
    close,
    /** Take the overlay off the page: its elements and every listener. */
    destroy() {
      stopPicking();
      lifetime.abort();
      resizeObserver?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      root.remove();
    },
    /** For tests: the current state. */
    get state() {
      return { mode, placed, draft, tool, status, session };
    },
    root,
  };
};

export type Overlay = ReturnType<typeof mountOverlay>;
