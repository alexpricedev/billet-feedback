// The annotation overlay: a toggle, a side panel, an element picker and an SVG
// layer for pins and shapes. Plain DOM, no framework, every untrusted string
// written with textContent (through `h` and `s` in dom.ts).

import {
  authorLabel,
  type CaptchaChallenge,
  type FeedbackItem,
  LIMITS,
  type NewFeedback,
  type Rect,
  type SessionInfo,
  type Shape,
} from "../shared";
import { FeedbackApiError, fetchItems, fetchSession, postItem } from "./api";
import { solveChallenge } from "./captcha";
import { clear, documentRect, h, own, s } from "./dom";
import {
  anchorFractions,
  anchorPoint,
  arrowHead,
  boxFromDrag,
  isTooSmall,
  type Point,
  toAbsolute,
  toRelative,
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
  item: FeedbackItem;
  number: number;
  element: Element | null;
}

type Mode = "closed" | "browsing" | "picking" | "composing";

export interface OverlayOptions {
  /** Defaults to location.pathname. */
  path?: string;
}

export const mountOverlay = (options: OverlayOptions = {}) => {
  const path = (): string => options.path ?? window.location.pathname;

  // --- State ---------------------------------------------------------------
  let mode: Mode = "closed";
  let session: SessionInfo | null = null;
  let placed: Placed[] = [];
  let draft: Draft | null = null;
  let tool: Tool | null = null;
  let drag: { start: Point; current: Point } | null = null;
  let status = "";
  let statusTone: "info" | "error" = "info";
  let busy = false;
  let focusedId: number | null = null;
  // Form values survive re-renders of the panel.
  let comment = "";
  let guestName = "";
  let labelText = "";

  // --- Fixed DOM -----------------------------------------------------------
  const root = own(h("div", { class: "bf-root" }));
  const layer = own(
    s("svg", { class: "bf-layer", "aria-hidden": "true" }),
  ) as SVGSVGElement;
  const highlight = own(h("div", { class: "bf-highlight", hidden: true }));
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
  root.append(layer, highlight, toggle, panel);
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
      group.append(
        s(
          "text",
          { class: "bf-shape-text", x: shape.x, y: shape.y },
          shape.text,
        ),
      );
    }
  };

  const drawPin = (
    group: SVGElement,
    at: Point,
    label: string,
    lost: boolean,
    id: number | null,
  ) => {
    const pin = s("g", {
      class: lost ? "bf-pin bf-pin-lost" : "bf-pin",
      "data-id": id ?? undefined,
    });
    pin.append(
      s("circle", { cx: at.x, cy: at.y, r: 11 }),
      s("text", { x: at.x, y: at.y, "dominant-baseline": "central" }, label),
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

  // --- The SVG layer -------------------------------------------------------

  const renderLayer = () => {
    clear(layer);
    if (mode === "closed") return;
    sizeLayer();

    for (const p of placed) {
      const g = s("g", {
        class: p.item.id === focusedId ? "bf-item bf-item-focused" : "bf-item",
      });
      if (p.element?.isConnected) {
        const box = documentRect(p.element);
        for (const shape of p.item.shapes) {
          drawShape(toAbsolute(shape, box), g);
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

    if (draft?.element.isConnected) {
      const box = documentRect(draft.element);
      const g = s("g", { class: "bf-item bf-draft" });
      for (const shape of draft.shapes) drawShape(toAbsolute(shape, box), g);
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
        "+",
        false,
        null,
      );
      layer.append(g);
      placeHighlight(draft.element);
    }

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
      button("Close", close, "bf-close", { "aria-label": "Close feedback" }),
    );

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

  const browsingView = () => {
    const who = session
      ? session.user
        ? `Commenting as ${session.user.name}`
        : "Not signed in: you'll be asked for your name."
      : "";
    const list = h("ol", { class: "bf-list" });
    for (const p of placed) {
      const lost = !p.element?.isConnected;
      const li = h(
        "li",
        {
          class:
            p.item.id === focusedId ? "bf-entry bf-entry-focused" : "bf-entry",
          "data-item": p.item.id,
        },
        h(
          "span",
          { class: lost ? "bf-num bf-num-lost" : "bf-num" },
          String(p.number),
        ),
        h(
          "div",
          { class: "bf-entry-body" },
          h("p", { class: "bf-entry-comment" }, p.item.comment),
          h(
            "p",
            { class: "bf-entry-meta" },
            authorLabel(p.item.author),
            lost ? " · Element no longer found" : "",
          ),
        ),
      );
      li.addEventListener("click", () => {
        focusedId = p.item.id;
        if (p.element?.isConnected) {
          p.element.scrollIntoView({ block: "center", behavior: "smooth" });
        } else {
          window.scrollTo({
            top: Math.max(0, p.item.lastRect.y - 100),
            behavior: "smooth",
          });
        }
        render();
      });
      list.append(li);
    }
    return [
      header("Feedback on this page"),
      who ? h("p", { class: "bf-who" }, who) : null,
      button("Add feedback", startPicking, "bf-primary", {
        disabled: !session,
      }),
      statusLine(),
      placed.length
        ? list
        : h("p", { class: "bf-empty" }, "No open feedback on this page yet."),
    ];
  };

  const pickingView = () => [
    header("Add feedback"),
    h(
      "p",
      { class: "bf-hint" },
      "Click the part of the page your feedback is about. Press Esc to cancel.",
    ),
    button("Cancel", cancelDraft),
  ];

  const toolButton = (t: Tool, label: string) =>
    button(
      label,
      () => {
        tool = tool === t ? null : t;
        render();
      },
      tool === t ? "bf-tool bf-tool-on" : "bf-tool",
      {
        "aria-pressed": tool === t ? "true" : "false",
      },
    );

  const composingView = () => {
    const commentBox = h("textarea", {
      class: "bf-input",
      rows: 5,
      maxlength: LIMITS.comment,
      placeholder: "What should change here?",
      "aria-label": "Comment",
    });
    commentBox.value = comment;
    commentBox.addEventListener("input", () => {
      comment = commentBox.value;
    });

    const labelInput = h("input", {
      class: "bf-input",
      type: "text",
      maxlength: LIMITS.shapeText,
      placeholder: "Text for the text box",
      "aria-label": "Text box text",
    });
    labelInput.value = labelText;
    labelInput.addEventListener("input", () => {
      labelText = labelInput.value;
    });

    const nameInput = session?.user
      ? null
      : h("input", {
          class: "bf-input",
          type: "text",
          maxlength: LIMITS.guestName,
          placeholder: "Your name",
          "aria-label": "Your name",
          autocomplete: "name",
        });
    if (nameInput) {
      nameInput.value = guestName;
      nameInput.addEventListener("input", () => {
        guestName = nameInput.value;
      });
    }

    const toolHint =
      tool === "text"
        ? "Type the text, then click the page to place it."
        : tool
          ? "Drag on the page to draw."
          : "Pick a tool to draw on the page (optional).";

    setTimeout(() => commentBox.focus(), 0);

    return [
      header("Add feedback"),
      h("p", { class: "bf-hint" }, `On: ${draft?.selector ?? ""}`),
      h(
        "div",
        { class: "bf-tools", role: "group", "aria-label": "Drawing tools" },
        toolButton("arrow", "Arrow"),
        toolButton("box", "Box"),
        toolButton("text", "Text"),
        button("Undo", undoShape, "bf-tool", {
          disabled: !draft?.shapes.length,
        }),
      ),
      tool === "text" ? labelInput : null,
      h("p", { class: "bf-hint" }, toolHint),
      commentBox,
      nameInput
        ? h(
            "div",
            {},
            nameInput,
            h(
              "p",
              { class: "bf-hint" },
              "Shown as “(not signed in)”. Sign in to comment as yourself.",
            ),
          )
        : null,
      statusLine(),
      h(
        "div",
        { class: "bf-actions" },
        button(
          busy ? "Sending…" : "Send feedback",
          () => void submit(),
          "bf-primary",
          {
            disabled: busy,
          },
        ),
        button("Cancel", cancelDraft, "", { disabled: busy }),
      ),
    ];
  };

  const renderPanel = () => {
    panel.hidden = mode === "closed";
    toggle.setAttribute("aria-expanded", mode === "closed" ? "false" : "true");
    toggle.textContent = placed.length
      ? `Feedback (${placed.length})`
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
          : browsingView();
    panel.replaceChildren(
      ...view.filter((n): n is NonNullable<typeof n> => !!n),
    );
  };

  function render() {
    renderPanel();
    renderLayer();
    if (mode !== "picking" && mode !== "composing") placeHighlight(null);
  }

  // --- Loading -------------------------------------------------------------

  const resolveAll = (items: FeedbackItem[]): Placed[] =>
    items.map((item, i) => {
      const r = resolveElement(item.selector, item.textSnippet);
      return { item, number: i + 1, element: r.found ? r.element : null };
    });

  const load = async () => {
    try {
      const [info, items] = await Promise.all([
        session ? Promise.resolve(session) : fetchSession(),
        fetchItems(path()),
      ]);
      session = info;
      placed = resolveAll(items);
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

  const pagePoint = (event: PointerEvent): Point => ({
    x: event.pageX,
    y: event.pageY,
  });

  layer.addEventListener("pointerdown", (event) => {
    if (mode !== "composing" || !tool || !draft) return;
    event.preventDefault();
    const at = pagePoint(event);
    if (tool === "text") {
      const text = labelText.replace(/\s+/g, " ").trim();
      const o = origin();
      if (!text) {
        setStatus("Type the text first, then click the page.", "error");
        render();
        return;
      }
      if (o) {
        draft.shapes.push(
          toRelative({ kind: "text", x: at.x, y: at.y, text }, o),
        );
        labelText = "";
        setStatus("");
      }
      render();
      return;
    }
    drag = { start: at, current: at };
    layer.setPointerCapture?.(event.pointerId);
  });

  layer.addEventListener("pointermove", (event) => {
    if (!drag) return;
    drag.current = pagePoint(event);
    renderLayer();
  });

  const endDrag = () => {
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
    drag = null;
    renderLayer();
  });

  function undoShape() {
    draft?.shapes.pop();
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

  async function submit() {
    if (!draft || !session || busy) return;
    const text = comment.trim();
    if (!text) {
      setStatus("Write a comment first.", "error");
      render();
      return;
    }
    if (!session.user && !guestName.trim()) {
      setStatus("Give your name, or sign in.", "error");
      render();
      return;
    }
    if (!draft.element.isConnected) {
      setStatus(
        "That element has gone from the page. Cancel and pick again.",
        "error",
      );
      render();
      return;
    }
    busy = true;
    render();

    const box = documentRect(draft.element);
    const body: NewFeedback = {
      path: path(),
      viewportWidth: window.innerWidth,
      selector: draft.selector,
      textSnippet: draft.textSnippet,
      anchorX: draft.anchorX,
      anchorY: draft.anchorY,
      shapes: draft.shapes,
      lastRect: box,
      comment: text,
      guestName: session.user ? undefined : guestName.trim(),
    };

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
      if (!session.user && session.captcha) {
        // Each challenge is single-use; fetch a fresh one for the next post.
        session = await fetchSession().catch(() => session);
      }
      placed = [
        ...placed,
        { item: saved, number: placed.length + 1, element: draft.element },
      ];
      draft = null;
      tool = null;
      comment = "";
      focusedId = saved.id;
      mode = "browsing";
      setStatus("Thanks, your feedback was saved.");
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Couldn't send that feedback.",
        "error",
      );
    } finally {
      busy = false;
      render();
    }
  }

  // --- Open, close, cancel -------------------------------------------------

  function cancelDraft() {
    stopPicking();
    draft = null;
    tool = null;
    drag = null;
    mode = "browsing";
    setStatus("");
    render();
  }

  function close() {
    stopPicking();
    draft = null;
    tool = null;
    mode = "closed";
    render();
    toggle.focus();
  }

  const open = () => {
    mode = "browsing";
    setStatus("Loading…");
    render();
    void load();
  };

  toggle.addEventListener("click", () => {
    if (mode === "closed") open();
    else close();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || mode === "closed") return;
    if (mode === "picking" || mode === "composing") cancelDraft();
    else close();
  });

  // Pins follow their elements when the page reflows.
  let frame = 0;
  const schedule = () => {
    if (mode === "closed" || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderLayer();
    });
  };
  window.addEventListener("resize", schedule);
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(schedule).observe(document.body);
  }

  render();

  return {
    open,
    close,
    /** For tests: the current state. */
    get state() {
      return { mode, placed, draft, tool, status, session };
    },
    root,
  };
};

export type Overlay = ReturnType<typeof mountOverlay>;
