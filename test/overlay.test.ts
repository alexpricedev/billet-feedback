import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { initCopyButtons } from "../src/overlay/copy";
import {
  anchorFractions,
  anchorPoint,
  arrowHead,
  boxFromDrag,
  isTooSmall,
  resizeHandles,
  resizeShape,
  toAbsolute,
  toRelative,
  translateShape,
} from "../src/overlay/geometry";
import { mountOverlay } from "../src/overlay/overlay";
import {
  buildSelector,
  findByText,
  resolveElement,
  textSnippet,
} from "../src/overlay/selector";
import { PATHS } from "../src/shared";
import { generalItem, item } from "./fixtures";

const page = (html: string) => {
  // Test fixture markup only: the overlay itself never parses HTML.
  document.body.innerHTML = html;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("buildSelector", () => {
  test("prefers a stable id, then a stable attribute", () => {
    page(`<main><h1 id="title">Hi</h1><p data-testid="intro">Intro</p></main>`);
    expect(buildSelector(document.querySelector("h1") as Element)).toBe(
      "#title",
    );
    expect(buildSelector(document.querySelector("p") as Element)).toBe(
      'p[data-testid="intro"]',
    );
  });

  test("skips generated-looking ids", () => {
    page(`<div><span id="r12345">a</span><span>b</span></div>`);
    const sel = buildSelector(document.querySelector("span") as Element);
    expect(sel).not.toContain("r12345");
    expect(document.querySelectorAll(sel)).toHaveLength(1);
  });

  test("always matches exactly the element", () => {
    page(`
      <section data-page="pricing">
        <ul><li>One</li><li>Two</li><li>Three</li></ul>
        <ul><li>Four</li><li>Five</li></ul>
      </section>`);
    for (const li of Array.from(document.querySelectorAll("li"))) {
      const sel = buildSelector(li);
      const matches = document.querySelectorAll(sel);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toBe(li);
    }
  });
});

describe("finding an element again", () => {
  test("text snippets collapse whitespace and stop at 120 characters", () => {
    page(`<p>  Hello\n   world  </p><p>${"x".repeat(200)}</p>`);
    const [a, b] = Array.from(document.querySelectorAll("p"));
    expect(textSnippet(a as Element)).toBe("Hello world");
    expect(textSnippet(b as Element)).toHaveLength(120);
  });

  test("findByText picks the innermost match and skips the overlay", () => {
    page(
      "<div><section><h2>Plans</h2></section></div><div data-billet-feedback><h2>Plans</h2></div>",
    );
    expect(findByText("Plans")?.tagName).toBe("H2");
    expect(findByText("Plans")?.closest("[data-billet-feedback]")).toBeNull();
  });

  test("selector first, then text, else not found", () => {
    page(`<main><h2 class="a">Plans</h2><h2 class="b">Other</h2></main>`);
    expect(resolveElement("h2.a", "Plans")).toMatchObject({
      found: true,
      via: "selector",
    });
    // The selector now points at a neighbour: the text wins.
    expect(resolveElement("h2.b", "Plans")).toMatchObject({
      found: true,
      via: "text",
    });
    // Copy was edited: keep the selector's element.
    const edited = resolveElement("h2.a", "Pricing plans");
    expect(edited).toMatchObject({ found: true, via: "selector" });
    expect(resolveElement("h3.gone", "Nowhere")).toEqual({ found: false });
    expect(resolveElement("[[[", "Nowhere")).toEqual({ found: false });
  });
});

describe("geometry", () => {
  const box = { x: 100, y: 200, width: 200, height: 50 };

  test("anchors round-trip through fractions and clamp to the box", () => {
    const f = anchorFractions({ x: 150, y: 225 }, box);
    expect(f).toEqual({ anchorX: 0.25, anchorY: 0.5 });
    expect(anchorPoint(f.anchorX, f.anchorY, box)).toEqual({ x: 150, y: 225 });
    expect(anchorFractions({ x: 0, y: 9999 }, box)).toEqual({
      anchorX: 0,
      anchorY: 1,
    });
    expect(
      anchorFractions({ x: 5, y: 5 }, { x: 0, y: 0, width: 0, height: 0 }),
    ).toEqual({
      anchorX: 0.5,
      anchorY: 0.5,
    });
  });

  test("shapes follow the element when it moves", () => {
    const arrow = { kind: "arrow" as const, x1: 50, y1: 150, x2: 120, y2: 210 };
    const rel = toRelative(arrow, box);
    expect(rel).toEqual({ kind: "arrow", x1: -50, y1: -50, x2: 20, y2: 10 });
    expect(toAbsolute(rel, { x: 0, y: 0 })).toEqual({
      kind: "arrow",
      x1: -50,
      y1: -50,
      x2: 20,
      y2: 10,
    });
    const text = toRelative({ kind: "text", x: 110, y: 190, text: "hi" }, box);
    expect(toAbsolute(text, { x: 10, y: 10 })).toEqual({
      kind: "text",
      x: 20,
      y: 0,
      text: "hi",
    });
  });

  test("boxes come out the same whichever way you drag", () => {
    expect(boxFromDrag({ x: 50, y: 60 }, { x: 10, y: 20 })).toEqual({
      kind: "box",
      x: 10,
      y: 20,
      width: 40,
      height: 40,
    });
  });

  test("tiny drags are ignored", () => {
    expect(isTooSmall({ kind: "arrow", x1: 0, y1: 0, x2: 3, y2: 3 })).toBe(
      true,
    );
    expect(isTooSmall({ kind: "box", x: 0, y: 0, width: 40, height: 2 })).toBe(
      true,
    );
    expect(isTooSmall({ kind: "box", x: 0, y: 0, width: 40, height: 40 })).toBe(
      false,
    );
  });

  test("moving a drawing shifts every point by the same amount", () => {
    expect(
      translateShape({ kind: "arrow", x1: 0, y1: 0, x2: 10, y2: 5 }, 3, -2),
    ).toEqual({
      kind: "arrow",
      x1: 3,
      y1: -2,
      x2: 13,
      y2: 3,
    });
    expect(
      translateShape({ kind: "box", x: 1, y: 1, width: 20, height: 9 }, 5, 5),
    ).toEqual({
      kind: "box",
      x: 6,
      y: 6,
      width: 20,
      height: 9,
    });
    expect(
      translateShape({ kind: "text", x: 0, y: 0, text: "hi" }, -4, 8),
    ).toEqual({
      kind: "text",
      x: -4,
      y: 8,
      text: "hi",
    });
  });

  test("resizing moves one arrow end, or one box corner against its opposite", () => {
    const arrow = { kind: "arrow" as const, x1: 0, y1: 0, x2: 100, y2: 50 };
    expect(resizeShape(arrow, "end", 10, -5)).toEqual({
      ...arrow,
      x2: 110,
      y2: 45,
    });
    expect(resizeShape(arrow, "start", -4, 4)).toEqual({
      ...arrow,
      x1: -4,
      y1: 4,
    });
    const box = { kind: "box" as const, x: 10, y: 10, width: 100, height: 40 };
    expect(resizeShape(box, "se", 20, 10)).toEqual({
      ...box,
      width: 120,
      height: 50,
    });
    expect(resizeShape(box, "nw", 5, 5)).toEqual({
      kind: "box",
      x: 15,
      y: 15,
      width: 95,
      height: 35,
    });
    // Dragging a corner past the opposite one flips the box, never negative.
    expect(resizeShape(box, "se", -150, 0)).toEqual({
      kind: "box",
      x: -40,
      y: 10,
      width: 50,
      height: 40,
    });
    expect(resizeHandles(box).map((h) => h.handle)).toEqual([
      "nw",
      "ne",
      "sw",
      "se",
    ]);
    expect(resizeHandles({ kind: "text", x: 0, y: 0, text: "hi" })).toEqual([]);
  });

  test("an arrowhead's tip is the arrow's end", () => {
    expect(arrowHead(0, 0, 100, 0).startsWith("100,0 ")).toBe(true);
  });
});

describe("copy buttons", () => {
  test("fall back to selecting the text outside a secure context", async () => {
    page(
      `<button data-feedback-copy="c1">Copy</button><textarea id="c1" hidden readonly>the text</textarea>`,
    );
    initCopyButtons(document.body.firstElementChild as Element);
    (document.querySelector("button") as HTMLButtonElement).click();
    await Bun.sleep(0);
    const area = document.getElementById("c1") as HTMLTextAreaElement;
    expect(area.hidden).toBe(false);
    expect(document.querySelector("button")?.textContent).toContain("Selected");
  });

  test("use the clipboard when it is there", async () => {
    const written: string[] = [];
    const original = Object.getOwnPropertyDescriptor(window, "isSecureContext");
    Object.defineProperty(window, "isSecureContext", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (t: string) => void written.push(t) },
      configurable: true,
    });
    try {
      page(
        `<button data-feedback-copy="c2">Copy</button><textarea id="c2" hidden readonly>agent text</textarea>`,
      );
      initCopyButtons(document.body.firstElementChild as Element);
      (document.querySelector("button") as HTMLButtonElement).click();
      await Bun.sleep(0);
      expect(written).toEqual(["agent text"]);
      expect(document.querySelector("button")?.textContent).toBe("Copied");
    } finally {
      if (original) Object.defineProperty(window, "isSecureContext", original);
    }
  });
});

describe("the overlay", () => {
  const realFetch = globalThis.fetch;
  let posted: { url: string; headers: Record<string, string>; body: unknown }[];

  beforeEach(() => {
    posted = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith(PATHS.session)) {
          return Response.json({
            user: null,
            csrfToken: "tok",
            editToken: "edit-tok",
            captcha: null,
          });
        }
        if (url.startsWith(PATHS.items) && (init?.method ?? "GET") === "GET") {
          return Response.json({
            items: [
              item({
                id: 1,
                selector: "#hero",
                textSnippet: "Welcome",
                comment: '<img src=x onerror="alert(1)">',
                mine: true,
              }),
              item({
                id: 2,
                selector: "#gone",
                textSnippet: "Removed",
                comment: "Old",
              }),
            ],
          });
        }
        const body = JSON.parse(String(init?.body));
        posted.push({
          url,
          headers: init?.headers as Record<string, string>,
          body,
        });
        if (url === PATHS.itemEdit) {
          return body.action === "delete"
            ? Response.json({ deleted: body.id })
            : Response.json({
                item: item({
                  id: body.id,
                  selector: "#hero",
                  textSnippet: "Welcome",
                  comment: body.comment,
                  shapes: body.shapes,
                  editedAt: "2026-12-01T10:00:00.000Z",
                  mine: true,
                }),
              });
        }
        return Response.json(
          {
            item: item({
              id: 3,
              comment: body.comment,
              selector: body.selector,
            }),
          },
          { status: 201 },
        );
      },
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const settle = () => Bun.sleep(5);

  test("lists the page's items as text, and marks the ones it can't find", async () => {
    page(`<main><h1 id="hero">Welcome</h1></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const panel = overlay.root.querySelector(".bf-panel") as HTMLElement;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector("img")).toBeNull();
    expect(panel.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(panel.textContent).toContain("Element no longer found");
    expect(overlay.state.placed.map((p) => p.element !== null)).toEqual([
      true,
      false,
    ]);
    expect(overlay.root.querySelector(".bf-toggle")?.textContent).toBe(
      "Feedback (2)",
    );
    // Drawings show only for the selected item; pins always do.
    expect(overlay.root.querySelectorAll(".bf-layer .bf-shape")).toHaveLength(
      0,
    );
    expect(overlay.root.querySelectorAll(".bf-layer .bf-pin")).toHaveLength(2);
    (overlay.root.querySelector('[data-item="1"]') as HTMLElement).click();
    expect(
      overlay.root.querySelectorAll(".bf-layer .bf-shape").length,
    ).toBeGreaterThan(0);
    overlay.destroy();
  });

  test("pick an element, write a comment, send it with the CSRF header", async () => {
    page(
      `<main><p class="lede">Pick me</p><a href="/elsewhere">link</a></main>`,
    );
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();

    const add = Array.from(overlay.root.querySelectorAll("button")).find(
      (b) => b.textContent === "Point at the page",
    ) as HTMLButtonElement;
    add.click();
    expect(overlay.state.mode).toBe("picking");

    const target = document.querySelector("p.lede") as HTMLElement;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    target.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(overlay.state.mode).toBe("composing");
    expect(overlay.state.draft?.textSnippet).toBe("Pick me");

    const send = () =>
      (
        Array.from(overlay.root.querySelectorAll("button")).find(
          (b) => b.textContent === "Send feedback",
        ) as HTMLButtonElement
      ).click();

    // A guest must give a name first.
    const textarea = overlay.root.querySelector(
      "textarea",
    ) as HTMLTextAreaElement;
    textarea.value = "Make this bigger";
    textarea.dispatchEvent(new Event("input"));
    send();
    await settle();
    expect(posted).toHaveLength(0);
    expect(overlay.state.status).toContain("name");

    const name = overlay.root.querySelector(
      'input[aria-label="Your name"]',
    ) as HTMLInputElement;
    name.value = "Sam";
    name.dispatchEvent(new Event("input"));
    send();
    await settle();

    expect(posted).toHaveLength(1);
    expect(posted[0]?.headers["X-CSRF-Token"]).toBe("tok");
    expect(posted[0]?.body).toMatchObject({
      path: "/pricing",
      comment: "Make this bigger",
      guestName: "Sam",
      textSnippet: "Pick me",
      selector: buildSelector(target),
    });
    expect(overlay.state.mode).toBe("browsing");
    expect(overlay.state.placed.map((p) => p.item.id)).toEqual([1, 2, 3]);
    overlay.destroy();
  });

  test("text labels: click the page first, then type in place", async () => {
    page(`<main><p class="lede">Pick me</p></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement;
    buttonNamed("Point at the page").click();
    (document.querySelector("p.lede") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    buttonNamed("Text").click();
    // No text field in the panel: the label is typed where you click.
    expect(
      overlay.root.querySelector('.bf-panel input[aria-label="Text label"]'),
    ).toBeNull();

    const layer = overlay.root.querySelector(".bf-layer") as Element;
    const editor = overlay.root.querySelector(
      ".bf-text-editor",
    ) as HTMLInputElement;
    expect(editor.hidden).toBe(true);
    layer.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    expect(editor.hidden).toBe(false);
    editor.value = "too big";
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(editor.hidden).toBe(true);
    expect(overlay.state.draft?.shapes).toEqual([
      expect.objectContaining({ kind: "text", text: "too big" }),
    ]);

    // Escape drops only the label being typed, not the whole draft.
    layer.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    editor.value = "never mind";
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(overlay.state.mode).toBe("composing");
    expect(overlay.state.draft?.shapes).toHaveLength(1);
    overlay.destroy();
  });

  test("drag a drawing in the draft to move it", async () => {
    page(`<main><p class="lede">Pick me</p></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement;
    buttonNamed("Point at the page").click();
    (document.querySelector("p.lede") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    // Add a label, then put the tool down: moving works with no tool on.
    buttonNamed("Text").click();
    const layer = overlay.root.querySelector(".bf-layer") as Element;
    const editor = overlay.root.querySelector(
      ".bf-text-editor",
    ) as HTMLInputElement;
    layer.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    );
    editor.value = "move me";
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    buttonNamed("Text").click();
    const before = overlay.state.draft?.shapes[0];
    expect(before?.kind).toBe("text");

    const handle = overlay.root.querySelector(".bf-movable") as Element;
    const at = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
      });
    handle.dispatchEvent(at("pointerdown", 10, 10));
    layer.dispatchEvent(at("pointermove", 60, 40));
    layer.dispatchEvent(at("pointerup", 60, 40));

    const after = overlay.state.draft?.shapes[0];
    expect(overlay.state.draft?.shapes).toHaveLength(1);
    if (before?.kind === "text" && after?.kind === "text") {
      expect(after.x - before.x).toBe(50);
      expect(after.y - before.y).toBe(30);
      expect(after.text).toBe("move me");
    }
    overlay.destroy();
  });

  test("select a drawing, then delete it with × or the Delete key", async () => {
    page(`<main><p class="lede">Pick me</p></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement | undefined;
    buttonNamed("Point at the page")?.click();
    (document.querySelector("p.lede") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(buttonNamed("Undo")).toBeUndefined();

    // Two labels.
    buttonNamed("Text")?.click();
    const layer = overlay.root.querySelector(".bf-layer") as Element;
    const editor = overlay.root.querySelector(
      ".bf-text-editor",
    ) as HTMLInputElement;
    const press = (el: Element, x: number, y: number) =>
      el.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
        }),
      );
    for (const [text, y] of [
      ["one", 10],
      ["two", 60],
    ] as const) {
      press(layer, 10, y);
      editor.value = text;
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    }
    buttonNamed("Text")?.click();
    expect(overlay.state.draft?.shapes).toHaveLength(2);
    expect(overlay.root.querySelector(".bf-delete-handle")).toBeNull();

    // Select the first: its × appears; pressing it removes just that one.
    press(
      overlay.root.querySelector('.bf-movable[data-index="0"]') as Element,
      10,
      10,
    );
    layer.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    const handle = overlay.root.querySelector(".bf-delete-handle") as Element;
    expect(handle).not.toBeNull();
    press(handle.querySelector("circle") as Element, 0, 0);
    expect(
      overlay.state.draft?.shapes.map((s) => s.kind === "text" && s.text),
    ).toEqual(["two"]);

    // The page is frozen while composing: its links and buttons don't fire.
    let pageClicks = 0;
    const lede = document.querySelector("p.lede") as HTMLElement;
    lede.addEventListener("click", () => pageClicks++);
    const stray = new MouseEvent("click", { bubbles: true, cancelable: true });
    lede.dispatchEvent(stray);
    expect(stray.defaultPrevented).toBe(true);
    expect(pageClicks).toBe(0);

    // Clicking anywhere else lets go of a selection.
    press(
      overlay.root.querySelector('.bf-movable[data-index="0"]') as Element,
      10,
      60,
    );
    layer.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    expect(overlay.root.querySelector(".bf-halo")).not.toBeNull();
    press(document.querySelector("p.lede") as Element, 300, 300);
    expect(overlay.root.querySelector(".bf-halo")).toBeNull();
    expect(overlay.root.querySelector(".bf-delete-handle")).toBeNull();
    expect(overlay.state.draft?.shapes).toHaveLength(1);

    // The comment box has focus, as it does while composing. Selecting a
    // drawing lets go of it, so Backspace deletes the drawing, not text.
    const commentBox = overlay.root.querySelector(
      "#bf-comment",
    ) as HTMLTextAreaElement;
    commentBox.focus();
    expect(document.activeElement).toBe(commentBox);
    press(
      overlay.root.querySelector('.bf-movable[data-index="0"]') as Element,
      10,
      60,
    );
    layer.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    expect(document.activeElement).not.toBe(commentBox);
    expect(overlay.root.querySelector(".bf-halo")).not.toBeNull();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
    );
    expect(overlay.state.draft?.shapes).toEqual([]);
    expect(overlay.state.mode).toBe("composing");
    overlay.destroy();
  });

  test("the button goes where the layout's meta tag says", () => {
    const meta = document.createElement("meta");
    meta.name = "billet-feedback-position";
    meta.content = "top-left";
    document.head.append(meta);
    try {
      const overlay = mountOverlay({ path: "/" });
      expect(overlay.root.dataset.position).toBe("top-left");
      overlay.destroy();
      meta.content = "nowhere";
      const fallback = mountOverlay({ path: "/" });
      expect(fallback.root.dataset.position).toBe("bottom-right");
      fallback.destroy();
    } finally {
      meta.remove();
    }
  });

  test("a selected box gets corner grips that resize it; labels sit in a box", async () => {
    page(`<main><p class="lede">Pick me</p></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement;
    buttonNamed("Point at the page").click();
    (document.querySelector("p.lede") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    const layer = overlay.root.querySelector(".bf-layer") as Element;
    const at = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
      });

    buttonNamed("Box").click();
    layer.dispatchEvent(at("pointerdown", 10, 10));
    layer.dispatchEvent(at("pointermove", 110, 60));
    layer.dispatchEvent(at("pointerup", 110, 60));
    buttonNamed("Box").click();
    const before = overlay.state.draft?.shapes[0];
    expect(before?.kind).toBe("box");

    // Select it: four grips appear.
    (overlay.root.querySelector(".bf-movable") as Element).dispatchEvent(
      at("pointerdown", 10, 30),
    );
    layer.dispatchEvent(at("pointerup", 10, 30));
    expect(overlay.root.querySelectorAll("[data-handle]")).toHaveLength(4);

    // Drag the bottom-right grip 40 right and 20 down.
    const se = overlay.root.querySelector('[data-handle="se"]') as Element;
    se.dispatchEvent(at("pointerdown", 110, 60));
    layer.dispatchEvent(at("pointermove", 150, 80));
    layer.dispatchEvent(at("pointerup", 150, 80));
    const after = overlay.state.draft?.shapes[0];
    if (before?.kind === "box" && after?.kind === "box") {
      expect(after.x).toBe(before.x);
      expect(after.y).toBe(before.y);
      expect(after.width).toBe(before.width + 40);
      expect(after.height).toBe(before.height + 20);
    } else {
      throw new Error("expected a box");
    }

    // A text label is drawn inside its own box.
    buttonNamed("Text").click();
    layer.dispatchEvent(at("pointerdown", 20, 200));
    const editor = overlay.root.querySelector(
      ".bf-text-editor",
    ) as HTMLInputElement;
    editor.value = "boxed";
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    const label = overlay.root.querySelector(".bf-draft .bf-label");
    expect(label?.querySelector("rect.bf-label-box")).not.toBeNull();
    expect(label?.querySelector("text")?.textContent).toBe("boxed");
    overlay.destroy();
  });

  test("unsaved work is never thrown away without asking", async () => {
    page(`<main><p class="lede">Pick me</p></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement | undefined;
    const pick = () => {
      buttonNamed("Point at the page")?.click();
      (document.querySelector("p.lede") as HTMLElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    };
    const esc = () =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );

    // An empty draft cancels straight away.
    pick();
    buttonNamed("Cancel")?.click();
    expect(overlay.state.mode).toBe("browsing");

    // With a comment, Cancel, Esc and Close all ask first.
    pick();
    const box = overlay.root.querySelector(
      "#bf-comment",
    ) as HTMLTextAreaElement;
    box.value = "Half written";
    box.dispatchEvent(new Event("input"));
    buttonNamed("Cancel")?.click();
    expect(overlay.root.textContent).toContain("Discard your changes?");
    buttonNamed("Keep editing")?.click();
    expect(overlay.state.mode).toBe("composing");
    expect(
      (overlay.root.querySelector("#bf-comment") as HTMLTextAreaElement).value,
    ).toBe("Half written");

    esc();
    expect(overlay.root.textContent).toContain("Discard your changes?");
    esc(); // Esc again means "keep editing", never "discard".
    expect(overlay.state.mode).toBe("composing");
    expect(overlay.root.textContent).not.toContain("Discard your changes?");

    (
      overlay.root.querySelector(
        'button[aria-label="Close feedback"]',
      ) as HTMLButtonElement
    ).click();
    expect(overlay.root.textContent).toContain("Discard your changes?");

    // Leaving the page asks too.
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);

    buttonNamed("Discard")?.click();
    expect(overlay.state.mode).toBe("closed");
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    overlay.destroy();
  });

  test("minimise hides the panel but keeps the draft", async () => {
    page(`<main><p class="lede">Pick me</p></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement;
    buttonNamed("Point at the page").click();
    (document.querySelector("p.lede") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    const panel = overlay.root.querySelector(".bf-panel") as HTMLElement;
    const toggle = overlay.root.querySelector(
      ".bf-toggle",
    ) as HTMLButtonElement;

    (
      overlay.root.querySelector(
        'button[aria-label="Minimise feedback panel"]',
      ) as HTMLButtonElement
    ).click();
    expect(panel.hidden).toBe(true);
    expect(overlay.root.dataset.state).toBe("minimised");
    expect(overlay.state.mode).toBe("composing");
    expect(overlay.state.draft).not.toBeNull();
    expect(toggle.textContent).toBe("Show feedback (draft)");

    toggle.click();
    expect(panel.hidden).toBe(false);
    expect(overlay.root.dataset.state).toBe("open");
    expect(overlay.state.draft?.textSnippet).toBe("Pick me");
    overlay.destroy();
  });

  test("edit and delete your own items; others have no buttons", async () => {
    page(`<main><h1 id="hero">Welcome</h1></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const own = overlay.root.querySelector('[data-item="1"] .bf-own-actions');
    expect(own).not.toBeNull();
    expect(
      overlay.root.querySelector('[data-item="2"] .bf-own-actions'),
    ).toBeNull();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement;

    buttonNamed("Edit").click();
    expect(overlay.state.mode).toBe("composing");
    expect(overlay.root.querySelector(".bf-panel h2")?.textContent).toBe(
      "Edit feedback",
    );
    // No name field when editing: the author doesn't change.
    expect(
      overlay.root.querySelector('input[aria-label="Your name"]'),
    ).toBeNull();
    const textarea = overlay.root.querySelector(
      "#bf-comment",
    ) as HTMLTextAreaElement;
    expect(textarea.value).toBe('<img src=x onerror="alert(1)">');
    textarea.value = "Reworded";
    textarea.dispatchEvent(new Event("input"));
    buttonNamed("Save changes").click();
    await settle();
    expect(posted.at(-1)?.url).toBe(PATHS.itemEdit);
    expect(posted.at(-1)?.headers["X-CSRF-Token"]).toBe("edit-tok");
    expect(posted.at(-1)?.body).toMatchObject({
      action: "update",
      id: 1,
      comment: "Reworded",
    });
    expect(overlay.state.mode).toBe("browsing");
    expect(
      overlay.root.querySelector('[data-item="1"]')?.textContent,
    ).toContain("edited");

    // Delete asks twice.
    buttonNamed("Delete").click();
    expect(posted.at(-1)?.body).toMatchObject({ action: "update" });
    buttonNamed("Confirm delete").click();
    await settle();
    expect(posted.at(-1)?.body).toEqual({ action: "delete", id: 1 });
    expect(overlay.state.placed.map((p) => [p.item.id, p.number])).toEqual([
      [2, 1],
    ]);
    overlay.destroy();
  });

  test("Escape cancels picking and the page's own clicks come back", async () => {
    page(`<button id="app-button">App</button>`);
    let appClicks = 0;
    document
      .getElementById("app-button")
      ?.addEventListener("click", () => appClicks++);
    const overlay = mountOverlay({ path: "/" });
    overlay.open();
    await settle();
    (
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === "Point at the page",
      ) as HTMLButtonElement
    ).click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(overlay.state.mode).toBe("browsing");
    (document.getElementById("app-button") as HTMLButtonElement).click();
    expect(appClicks).toBe(1);
    overlay.destroy();
  });
});

describe("the overlay: general notes", () => {
  const realFetch = globalThis.fetch;
  let posted: { url: string; body: Record<string, unknown> }[];

  beforeEach(() => {
    posted = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith(PATHS.session)) {
          return Response.json({
            user: { name: "sam@example.test" },
            csrfToken: "tok",
            editToken: "edit-tok",
            captcha: null,
          });
        }
        if (url.startsWith(PATHS.items) && (init?.method ?? "GET") === "GET") {
          return Response.json({
            items: [item({ id: 1, selector: "#hero", textSnippet: "Welcome" })],
            notes: [
              generalItem({
                id: 2,
                path: "/about",
                comment: "Who signs off the copy?",
                mine: true,
              }),
            ],
          });
        }
        const body = JSON.parse(String(init?.body));
        posted.push({ url, body });
        if (url === PATHS.itemEdit) {
          return Response.json({
            item: generalItem({
              id: body.id,
              comment: body.comment,
              editedAt: "2026-12-01T10:00:00.000Z",
              mine: true,
            }),
          });
        }
        return Response.json(
          {
            item:
              body.kind === "general"
                ? generalItem({ id: 3, path: body.path, comment: body.comment })
                : item({ id: 3, comment: body.comment }),
          },
          { status: 201 },
        );
      },
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const settle = () => Bun.sleep(5);

  const opened = async () => {
    page(`<main><h1 id="hero">Welcome</h1><p class="lede">Pick me</p></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement | undefined;
    const write = (text: string) => {
      const box = overlay.root.querySelector(
        "#bf-comment",
      ) as HTMLTextAreaElement;
      box.value = text;
      box.dispatchEvent(new Event("input"));
    };
    const comment = () =>
      (overlay.root.querySelector("#bf-comment") as HTMLTextAreaElement).value;
    return { overlay, buttonNamed, write, comment };
  };

  test("opens onto a text box, and Send without pointing saves a general note", async () => {
    const { overlay, buttonNamed, write } = await opened();
    expect(overlay.state.mode).toBe("browsing");
    expect(overlay.root.querySelector("#bf-comment")).not.toBeNull();
    // This page's pins and every page's notes, counted together.
    expect(overlay.root.querySelector(".bf-toggle")?.textContent).toBe(
      "Feedback (2)",
    );
    expect(overlay.root.textContent).toContain("Who signs off the copy?");
    expect(overlay.root.textContent).toContain("from /about");

    write("Can we add an FAQ?\n\nBefore launch.");
    buttonNamed("Send")?.click();
    await settle();

    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toMatchObject({
      kind: "general",
      path: "/pricing",
      comment: "Can we add an FAQ?\n\nBefore launch.",
    });
    expect(posted[0]?.body.selector).toBeUndefined();
    expect(overlay.state.status).toBe("Thanks, your note was saved.");
    expect(overlay.root.textContent).toContain("from /pricing");
    expect(overlay.root.querySelector(".bf-toggle")?.textContent).toBe(
      "Feedback (3)",
    );
    // No pin is drawn for a note.
    expect(overlay.root.querySelectorAll(".bf-layer .bf-pin")).toHaveLength(1);
    overlay.destroy();
  });

  test("pointing keeps what was written; Back and Remove keep it too", async () => {
    const { overlay, buttonNamed, write, comment } = await opened();
    write("This is too small");

    buttonNamed("Point at the page")?.click();
    expect(overlay.state.mode).toBe("picking");
    buttonNamed("Back")?.click();
    expect(overlay.state.mode).toBe("browsing");
    expect(comment()).toBe("This is too small");

    buttonNamed("Point at the page")?.click();
    (document.querySelector("p.lede") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(overlay.state.mode).toBe("composing");
    expect(comment()).toBe("This is too small");
    expect(overlay.root.textContent).toContain("Pinned to “Pick me”");

    buttonNamed("Remove")?.click();
    expect(overlay.state.mode).toBe("browsing");
    expect(overlay.state.draft).toBeNull();
    expect(comment()).toBe("This is too small");

    buttonNamed("Point at the page")?.click();
    (document.querySelector("p.lede") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    buttonNamed("Send feedback")?.click();
    await settle();
    expect(posted[0]?.body).toMatchObject({
      kind: "pin",
      comment: "This is too small",
      textSnippet: "Pick me",
    });
    overlay.destroy();
  });

  test("a half-written note isn't thrown away without asking", async () => {
    const { overlay, buttonNamed, write } = await opened();
    write("Half a thought");
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(overlay.root.textContent).toContain("Discard your changes?");
    buttonNamed("Keep editing")?.click();
    expect(overlay.state.mode).toBe("browsing");

    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);

    (
      overlay.root.querySelector(
        'button[aria-label="Close feedback"]',
      ) as HTMLButtonElement
    ).click();
    buttonNamed("Discard")?.click();
    expect(overlay.state.mode).toBe("closed");
    overlay.destroy();
  });

  test("your own note is edited in place, with no drawing tools", async () => {
    const { overlay, buttonNamed, write } = await opened();
    buttonNamed("Edit")?.click();
    expect(overlay.state.mode).toBe("composing");
    expect(overlay.root.textContent).toContain("Edit note");
    expect(buttonNamed("Arrow")).toBeUndefined();
    expect(buttonNamed("Remove")).toBeUndefined();

    write("Who signs off the final copy?");
    buttonNamed("Save changes")?.click();
    await settle();
    expect(posted[0]).toMatchObject({
      url: PATHS.itemEdit,
      body: {
        action: "update",
        id: 2,
        comment: "Who signs off the final copy?",
        shapes: [],
        lastRect: null,
      },
    });
    expect(overlay.state.mode).toBe("browsing");
    expect(overlay.root.textContent).toContain("Who signs off the final copy?");
    overlay.destroy();
  });

  test("editing an older note keeps the one being written", async () => {
    const { overlay, buttonNamed, write, comment } = await opened();
    write("A new question");

    buttonNamed("Edit")?.click();
    expect(comment()).toBe("Who signs off the copy?");
    buttonNamed("Cancel")?.click();
    // Cancelling the edit asks nothing and puts the new question back.
    expect(overlay.root.textContent).not.toContain("Discard your changes?");
    expect(overlay.state.mode).toBe("browsing");
    expect(comment()).toBe("A new question");

    buttonNamed("Edit")?.click();
    write("Who signs off the final copy?");
    buttonNamed("Save changes")?.click();
    await settle();
    expect(overlay.state.mode).toBe("browsing");
    expect(comment()).toBe("A new question");

    // Closing mid-edit would lose the held question, so it asks.
    buttonNamed("Edit")?.click();
    (
      overlay.root.querySelector(
        'button[aria-label="Close feedback"]',
      ) as HTMLButtonElement
    ).click();
    expect(overlay.root.textContent).toContain("Discard your changes?");
    overlay.destroy();
  });

  test("closing while pointing asks first, and the question can be answered", async () => {
    const { overlay, buttonNamed, write } = await opened();
    write("Too small");
    buttonNamed("Point at the page")?.click();
    expect(overlay.state.mode).toBe("picking");

    (
      overlay.root.querySelector(
        'button[aria-label="Close feedback"]',
      ) as HTMLButtonElement
    ).click();
    expect(overlay.root.textContent).toContain("Discard your changes?");
    buttonNamed("Discard")?.click();
    expect(overlay.state.mode).toBe("closed");
    overlay.destroy();
  });
});

describe("the overlay: threads, Open and Done", () => {
  const realFetch = globalThis.fetch;
  let posted: { url: string; body: Record<string, unknown> | null }[];
  let threadStatus: "open" | "resolved";
  let canChange: boolean;
  // A closed item someone has since replied on, unseen.
  let replyOnDone: boolean;
  // More closed pins: one on this page, and three more on /contact.
  let moreDone: boolean;
  let threadGets: string[];

  const alexReply = {
    id: 50,
    itemId: 1,
    kind: "reply" as const,
    body: "Fixed on staging. Can you check?",
    author: { name: "Alex", verified: true, admin: true },
    createdAt: new Date().toISOString(),
    mine: false,
  };

  beforeEach(() => {
    posted = [];
    threadStatus = "open";
    canChange = true;
    replyOnDone = false;
    moreDone = false;
    threadGets = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.startsWith(PATHS.session)) {
          return Response.json({
            user: { name: "sam@example.test" },
            csrfToken: "tok",
            editToken: "edit-tok",
            threadToken: "thread-tok",
            seenToken: "seen-tok",
            captcha: null,
          });
        }
        if (url.startsWith(PATHS.items) && method === "GET") {
          return Response.json({
            items: [
              item({
                id: 1,
                selector: "#hero",
                textSnippet: "Welcome",
                unseen: true,
                thread: { replies: 1, last: alexReply },
              }),
            ],
            notes: [generalItem({ id: 2, path: "/about" })],
            done: [
              generalItem({
                id: 3,
                comment: "Prices should include VAT.",
                status: "resolved",
                closedAt: new Date().toISOString(),
                unseen: true,
                thread: {
                  replies: 0,
                  last: {
                    id: 60,
                    itemId: 3,
                    kind: "status",
                    status: "resolved",
                    author: { name: "Alex", verified: true, admin: true },
                    createdAt: new Date().toISOString(),
                  },
                },
              }),
              item({
                id: 4,
                path: "/contact",
                comment: "Use a different font.",
                status: "wont_fix",
                ...(replyOnDone
                  ? {
                      unseen: true,
                      thread: {
                        replies: 1,
                        last: { ...alexReply, id: 70, itemId: 4 },
                      },
                    }
                  : {}),
              }),
              ...(moreDone
                ? [
                    item({
                      id: 5,
                      path: "/pricing",
                      selector: "#hero",
                      textSnippet: "Welcome",
                      comment: "Bigger heading.",
                      status: "resolved",
                    }),
                    ...[6, 7, 8].map((id) =>
                      item({ id, path: "/contact", status: "resolved" }),
                    ),
                  ]
                : []),
            ],
            seenAt: "2026-11-01T00:00:00.000Z",
            loadedAt: "2026-11-02T09:00:00.000Z",
          });
        }
        const threadOf = () => ({
          thread: {
            item: item({
              id: 1,
              selector: "#hero",
              textSnippet: "Welcome",
              status: threadStatus,
              mine: false,
            }),
            entries: [alexReply],
          },
          canChangeStatus: canChange,
        });
        if (url.startsWith(PATHS.thread) && method === "GET") {
          threadGets.push(url);
          return Response.json(threadOf());
        }
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        posted.push({ url, body });
        if (url === PATHS.thread) {
          if (body.status) threadStatus = body.status;
          return Response.json(threadOf(), { status: 201 });
        }
        return new Response(null, { status: 204 });
      },
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const settle = () => Bun.sleep(5);

  const opened = async () => {
    page(`<main><h1 id="hero">Welcome</h1></main>`);
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const buttonNamed = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement | undefined;
    const text = () => overlay.root.textContent ?? "";
    const writeReply = (value: string) => {
      const box = overlay.root.querySelector(
        "#bf-reply",
      ) as HTMLTextAreaElement;
      box.value = value;
      box.dispatchEvent(new Event("input"));
    };
    const row = (id: number) =>
      overlay.root.querySelector(`[data-item="${id}"]`) as HTMLElement;
    return { overlay, buttonNamed, text, writeReply, row };
  };

  test("the banner counts each item once, by what last happened to it", async () => {
    replyOnDone = true;
    const { overlay, text } = await opened();
    // #3 was closed since; #1 and the already-closed #4 have new replies.
    expect(text()).toContain("Since your last visit: 1 done, 2 new replies.");
    overlay.destroy();
  });

  test("the banner, the tabs and what each item's line says", async () => {
    const { overlay, buttonNamed, text, row } = await opened();
    expect(text()).toContain("Since your last visit: 1 done, 1 new reply.");
    expect(buttonNamed("Open 2")?.getAttribute("aria-selected")).toBe("true");
    expect(buttonNamed("Done 2 · 1 new")).toBeDefined();
    expect(row(1).textContent).toContain("Alex replied");
    expect(row(1).classList.contains("bf-entry-new")).toBe(true);

    buttonNamed("Show me")?.click();
    expect(buttonNamed("Done 2 · 1 new")?.getAttribute("aria-selected")).toBe(
      "true",
    );
    // Nothing closed on /pricing; the general notes' group has the new
    // one, so it starts open; /contact's starts folded.
    expect(text()).toContain("Nothing closed on this page yet.");
    expect(text()).toContain("Other pages");
    expect(row(3).textContent).toContain("Resolved by Alex today");
    expect(row(3).getAttribute("aria-label")).toContain(
      "Open the conversation.",
    );
    expect(row(4)).toBeNull();
    const contact = Array.from(
      overlay.root.querySelectorAll<HTMLButtonElement>(".bf-group"),
    ).find((b) => b.textContent?.includes("/contact"));
    expect(contact?.getAttribute("aria-expanded")).toBe("false");
    contact?.click();
    // A pin on another page takes you there.
    expect(row(4).getAttribute("aria-label")).toContain(
      "Go to /contact to see it.",
    );
    expect(row(4).querySelector(".bf-go")).not.toBeNull();
    overlay.destroy();
  });

  test("Done: this page's closed pins first, with drawings; long groups fold", async () => {
    moreDone = true;
    const { overlay, buttonNamed, row } = await opened();
    buttonNamed("Done 6 · 1 new")?.click();
    // #5 is on this page: it opens in place, with its drawings on the page.
    expect(row(5).getAttribute("aria-label")).toContain(
      "Open the conversation.",
    );
    row(5).click();
    expect(overlay.state.mode).toBe("thread");
    const drawn = overlay.root.querySelector(".bf-item-focused");
    expect(drawn?.querySelectorAll("line, rect, text").length).toBeGreaterThan(
      1,
    );
    buttonNamed("Back")?.click();

    const contact = Array.from(
      overlay.root.querySelectorAll<HTMLButtonElement>(".bf-group"),
    ).find((b) => b.textContent?.includes("/contact"));
    expect(contact?.textContent).toContain("4");
    contact?.click();
    expect(row(4)).not.toBeNull();
    expect(row(6)).not.toBeNull();
    expect(row(7)).toBeNull();
    buttonNamed("+ 2 more on /contact")?.click();
    expect(row(8)).not.toBeNull();
    overlay.destroy();
  });

  test("going to another page for an item doesn't count as having seen everything", async () => {
    const { overlay, row } = await opened();
    const assign = mock((_url: string) => {});
    const realAssign = window.location.assign;
    Object.defineProperty(window.location, "assign", {
      value: assign,
      configurable: true,
      writable: true,
    });
    try {
      (
        Array.from(overlay.root.querySelectorAll("button")).find((b) =>
          b.textContent?.startsWith("Done"),
        ) as HTMLButtonElement
      ).click();
      (
        Array.from(
          overlay.root.querySelectorAll<HTMLButtonElement>(".bf-group"),
        ).find((b) => b.textContent?.includes("/contact")) as HTMLButtonElement
      ).click();
      row(4).click();
      expect(assign).toHaveBeenCalledWith("/contact#feedback-4");
      window.dispatchEvent(new Event("pagehide"));
      expect(posted.some((p) => p.url.startsWith(PATHS.seen))).toBe(false);
    } finally {
      Object.defineProperty(window.location, "assign", {
        value: realAssign,
        configurable: true,
        writable: true,
      });
      overlay.destroy();
    }
  });

  test("a link followed while writing a comment doesn't take the panel over", async () => {
    const { overlay } = await opened();
    const box = overlay.root.querySelector(
      "#bf-comment",
    ) as HTMLTextAreaElement;
    box.value = "Half a thought";
    box.dispatchEvent(new Event("input"));
    window.location.hash = "#feedback-4";
    window.dispatchEvent(new Event("hashchange"));
    await settle();
    expect(overlay.state.mode).toBe("browsing");
    expect(box.isConnected && box.value).toBe("Half a thought");
    window.location.hash = "";
    overlay.destroy();
  });

  test("arriving with #feedback-4 opens that item's conversation", async () => {
    page(`<main><h1 id="hero">Welcome</h1></main>`);
    window.location.hash = "#feedback-4";
    const overlay = mountOverlay({ path: "/contact" });
    await Bun.sleep(20);
    expect(overlay.state.mode).toBe("thread");
    expect(threadGets.some((u) => u.endsWith("id=4"))).toBe(true);
    // Back takes the hash off, so a reload doesn't open it again.
    (
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === "Back",
      ) as HTMLButtonElement
    ).click();
    expect(window.location.hash).toBe("");
    overlay.destroy();
  });

  test("an item opens into its thread; replying posts and shows it", async () => {
    const { overlay, buttonNamed, text, writeReply, row } = await opened();
    row(1).click();
    expect(overlay.state.mode).toBe("thread");
    await settle();
    expect(text()).toContain("#1 on this page");
    expect(text()).toContain("Fixed on staging. Can you check?");

    buttonNamed("Reply")?.click();
    expect(text()).toContain("Write a reply first.");
    expect(posted.filter((p) => p.url === PATHS.thread)).toHaveLength(0);

    writeReply("Better, but not at 768px.");
    buttonNamed("Reply")?.click();
    await settle();
    expect(posted.find((p) => p.url === PATHS.thread)?.body).toEqual({
      itemId: 1,
      body: "Better, but not at 768px.",
    });
    expect(text()).toContain("Reply sent.");

    buttonNamed("Back")?.click();
    expect(overlay.state.mode).toBe("browsing");
    overlay.destroy();
  });

  test("marking done asks first, then sends the status", async () => {
    const { overlay, buttonNamed, text, row } = await opened();
    row(1).click();
    await settle();
    buttonNamed("Looks good, it’s done")?.click();
    expect(text()).toContain("Mark this done? It hasn’t been resolved yet.");
    buttonNamed("Not yet")?.click();
    expect(text()).not.toContain("Mark this done?");
    expect(posted).toHaveLength(0);

    buttonNamed("Looks good, it’s done")?.click();
    buttonNamed("Mark done")?.click();
    await settle();
    expect(posted.find((p) => p.url === PATHS.thread)?.body).toEqual({
      itemId: 1,
      status: "resolved",
    });
    expect(text()).toContain("Marked done.");
    // Done now: the way back is to reopen it, with a reply.
    buttonNamed("Reopen with this reply")?.click();
    expect(text()).toContain("Say what still needs changing");
    overlay.destroy();
  });

  test("someone who didn't write it can reply but not change its status", async () => {
    canChange = false;
    const { overlay, buttonNamed, row } = await opened();
    row(1).click();
    await settle();
    expect(buttonNamed("Reply")).toBeDefined();
    expect(buttonNamed("Looks good, it’s done")).toBeUndefined();
    overlay.destroy();
  });

  test("a half-written reply isn't lost on Back, and closing marks it all seen", async () => {
    const { overlay, buttonNamed, text, writeReply, row } = await opened();
    row(1).click();
    await settle();
    writeReply("Half a thought");
    buttonNamed("Back")?.click();
    expect(text()).toContain("Discard your changes?");
    buttonNamed("Discard")?.click();
    expect(overlay.state.mode).toBe("browsing");

    (
      overlay.root.querySelector(
        'button[aria-label="Close feedback"]',
      ) as HTMLButtonElement
    ).click();
    await settle();
    expect(overlay.state.mode).toBe("closed");
    // Up to when the lists were read, not to when the panel closed.
    expect(posted.map((p) => p.url)).toContain(
      `${PATHS.seen}?at=${encodeURIComponent("2026-11-02T09:00:00.000Z")}`,
    );
    overlay.destroy();
  });

  test("Enter on a list item opens it, and Escape goes back", async () => {
    const { overlay, row } = await opened();
    row(1).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(overlay.state.mode).toBe("thread");
    await settle();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(overlay.state.mode).toBe("browsing");
    overlay.destroy();
  });
});

describe("the overlay: updates by email", () => {
  const realFetch = globalThis.fetch;
  type Updates = {
    address: string | null;
    pending: string | null;
    canChange: boolean;
    signInUrl: string | null;
  } | null;
  let updates: Updates;
  let refuse: string | null;
  let posted: { url: string; body: Record<string, unknown> }[];
  let sessions: number;

  beforeEach(() => {
    window.localStorage.clear();
    updates = {
      address: null,
      pending: null,
      canChange: true,
      signInUrl: "/login?next=%2Fpricing",
    };
    refuse = null;
    posted = [];
    sessions = 0;
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith(PATHS.session)) {
          sessions++;
          return Response.json({
            user: null,
            csrfToken: "tok",
            editToken: "e",
            threadToken: "t",
            seenToken: "s",
            updatesToken: "updates-tok",
            updates,
            captcha: null,
          });
        }
        if (url.startsWith(PATHS.items) && !init?.method) {
          return Response.json({ items: [], notes: [], done: [] });
        }
        const body = JSON.parse(String(init?.body ?? "{}"));
        posted.push({ url, body });
        if (url === PATHS.updates) {
          if (refuse) {
            return Response.json(
              { error: { code: "x", message: refuse } },
              { status: 429 },
            );
          }
          updates = {
            address: updates?.address ?? null,
            pending: body.email,
            canChange: true,
            signInUrl: null,
          };
          return Response.json({ updates }, { status: 201 });
        }
        return Response.json(
          { item: generalItem({ id: 90 + posted.length }) },
          { status: 201 },
        );
      },
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const settle = () => Bun.sleep(5);

  const opened = async () => {
    page("<main><h1>Welcome</h1></main>");
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();
    const text = () => overlay.root.textContent ?? "";
    const named = (name: string) =>
      Array.from(overlay.root.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      ) as HTMLButtonElement;
    const fill = (id: string, value: string) => {
      const el = overlay.root.querySelector(id) as HTMLInputElement;
      el.value = value;
      el.dispatchEvent(new Event("input"));
    };
    const comment = async () => {
      fill("#bf-comment", "A thought");
      fill("#bf-name", "Sam");
      named("Send").click();
      await settle();
    };
    const giveAddress = async (address: string) => {
      fill("#bf-updates-email", address);
      overlay.root
        .querySelector("form.bf-updates")
        ?.dispatchEvent(new Event("submit", { cancelable: true }));
      await settle();
    };
    return { overlay, text, named, comment, giveAddress };
  };

  test("offered after sending, not before; then says to check the inbox", async () => {
    const { overlay, text, comment, giveAddress } = await opened();
    expect(text()).not.toContain("Want to know when it’s done?");
    await comment();
    expect(text()).toContain("Want to know when it’s done?");
    expect(
      overlay.root.querySelector(".bf-updates a")?.getAttribute("href"),
    ).toBe("/login?next=%2Fpricing");

    await giveAddress(" sam@example.test ");
    expect(posted.at(-1)).toEqual({
      url: PATHS.updates,
      body: { email: "sam@example.test", path: "/pricing" },
    });
    expect(text()).toContain("Check your email");
    expect(text()).toContain("sam@example.test");

    // Confirmed meanwhile, in the inbox: the next comment picks that up.
    updates = {
      address: "sam@example.test",
      pending: null,
      canChange: true,
      signInUrl: null,
    };
    await comment();
    expect(sessions).toBe(2);
    expect(text()).toContain("Updates go to sam@example.test.");
    overlay.destroy();
  });

  test("a guest's name is remembered once something is sent with it", async () => {
    const nameIn = (overlay: { root: ParentNode }) =>
      (overlay.root.querySelector("#bf-name") as HTMLInputElement).value;
    const first = await opened();
    expect(nameIn(first.overlay)).toBe("");
    const box = first.overlay.root.querySelector(
      "#bf-name",
    ) as HTMLInputElement;
    box.value = "Typed, never sent";
    box.dispatchEvent(new Event("input"));
    first.overlay.destroy();

    const second = await opened();
    expect(nameIn(second.overlay)).toBe("");
    await second.comment();
    second.overlay.destroy();

    const third = await opened();
    expect(nameIn(third.overlay)).toBe("Sam");
    third.overlay.destroy();
  });

  test("a refused address says why and stays in the box", async () => {
    const { overlay, text, comment, giveAddress } = await opened();
    await comment();
    refuse = "Try again tomorrow.";
    await giveAddress("sam@example.test");
    expect(text()).toContain("Try again tomorrow.");
    expect(
      (overlay.root.querySelector("#bf-updates-email") as HTMLInputElement)
        .value,
    ).toBe("sam@example.test");
    overlay.destroy();
  });

  test("no thanks is remembered", async () => {
    const first = await opened();
    await first.comment();
    first.named("No thanks").click();
    expect(first.text()).not.toContain("Want to know");
    first.overlay.destroy();

    const second = await opened();
    await second.comment();
    expect(second.text()).not.toContain("Want to know");
    second.overlay.destroy();
  });

  test("a confirmed address can be changed", async () => {
    updates = {
      address: "old@example.test",
      pending: null,
      canChange: true,
      signInUrl: null,
    };
    const { overlay, text, named, comment, giveAddress } = await opened();
    await comment();
    named("Change").click();
    expect(text()).toContain("Send updates to");
    await giveAddress("new@example.test");
    expect(text()).toContain("new@example.test");
    overlay.destroy();
  });

  test("says nothing about emails on a site that doesn't send them", async () => {
    updates = null;
    const { overlay, text, comment } = await opened();
    await comment();
    expect(text()).toContain("your note was saved");
    expect(text()).not.toMatch(/Want to know|Updates go to/);
    overlay.destroy();
  });
});
