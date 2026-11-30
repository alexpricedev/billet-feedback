import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { initCopyButtons } from "../src/overlay/copy";
import {
  anchorFractions,
  anchorPoint,
  arrowHead,
  boxFromDrag,
  isTooSmall,
  toAbsolute,
  toRelative,
} from "../src/overlay/geometry";
import { mountOverlay } from "../src/overlay/overlay";
import {
  buildSelector,
  findByText,
  resolveElement,
  textSnippet,
} from "../src/overlay/selector";
import { PATHS } from "../src/shared";
import { item } from "./fixtures";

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
          return Response.json({ user: null, csrfToken: "tok", captcha: null });
        }
        if (url.startsWith(PATHS.items) && (init?.method ?? "GET") === "GET") {
          return Response.json({
            items: [
              item({
                id: 1,
                selector: "#hero",
                textSnippet: "Welcome",
                comment: '<img src=x onerror="alert(1)">',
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
    overlay.root.remove();
  });

  test("pick an element, write a comment, send it with the CSRF header", async () => {
    page(
      `<main><p class="lede">Pick me</p><a href="/elsewhere">link</a></main>`,
    );
    const overlay = mountOverlay({ path: "/pricing" });
    overlay.open();
    await settle();

    const add = Array.from(overlay.root.querySelectorAll("button")).find(
      (b) => b.textContent === "Add feedback",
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
    overlay.root.remove();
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
        (b) => b.textContent === "Add feedback",
      ) as HTMLButtonElement
    ).click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(overlay.state.mode).toBe("browsing");
    (document.getElementById("app-button") as HTMLButtonElement).click();
    expect(appClicks).toBe(1);
    overlay.root.remove();
  });
});
