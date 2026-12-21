import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import { type AdminPageProps, FeedbackAdmin } from "../src/admin";
import { toAgentInstructions, toGitHubIssue } from "../src/format";
import { briefFrom, initInbox } from "../src/overlay/inbox";
import { generalItem, item } from "./fixtures";

const one = item({ id: 1, comment: "First" });
const two = generalItem({ id: 2, comment: "Second" });
const three = item({ id: 3, comment: "Third" });

const props = (): AdminPageProps => ({
  rows: [one, two, three].map((i) => ({
    item: i,
    unread: false,
    agent: `agent text for #${i.id}`,
  })),
  view: "open",
  q: "",
  path: null,
  counts: { open: 3, replies: 0 },
  opened: {
    item: two,
    entries: [],
    agent: toAgentInstructions(two),
    github: toGitHubIssue(two),
  },
  tokens: { status: "s", thread: "t" },
  returnTo: "/admin/feedback?id=2",
});

const mountInbox = () => {
  // Server-rendered markup, as the fork's layout would serve it.
  document.body.innerHTML = renderToString(<FeedbackAdmin {...props()} />);
  initInbox(document);
  const root = document.querySelector("[data-feedback-inbox]") as HTMLElement;
  const press = (key: string, target: EventTarget = document.body) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  const box = (id: number) =>
    document.querySelector(
      `input[form="bf-batch"][value="${id}"]`,
    ) as HTMLInputElement;
  return { root, press, box };
};

describe("the admin inbox script", () => {
  const realFetch = globalThis.fetch;
  let assigned: string[];
  const realAssign = window.location.assign;

  beforeEach(() => {
    assigned = [];
    window.location.assign = ((url: string) => {
      assigned.push(url);
    }) as typeof window.location.assign;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    window.location.assign = realAssign;
    document.body.replaceChildren();
  });

  test("shows the keys, and J and K move between items", () => {
    const { root, press } = mountInbox();
    expect(
      (root.querySelector("[data-feedback-keys]") as HTMLElement).hidden,
    ).toBe(false);
    press("j");
    press("k");
    expect(assigned.map((u) => new URL(u, "http://x").search)).toEqual([
      "?id=3",
      "?id=1",
    ]);
  });

  test("keys do nothing while typing", () => {
    const { press } = mountInbox();
    const reply = document.querySelector("#bf-admin-reply") as HTMLElement;
    press("j", reply);
    expect(assigned).toEqual([]);
  });

  test("ticking shows the batch bar and builds one brief", () => {
    const { root, box, press } = mountInbox();
    const bar = root.querySelector("[data-feedback-batch]") as HTMLElement;
    const brief = root.querySelector(
      "[data-feedback-brief]",
    ) as HTMLButtonElement;
    expect(brief.hidden).toBe(true);

    box(1).checked = true;
    box(1).dispatchEvent(new Event("change", { bubbles: true }));
    // X ticks the opened item, #2.
    press("x");
    expect(box(2).checked).toBe(true);
    expect(bar.hasAttribute("data-ticked")).toBe(true);
    expect(bar.textContent).toContain("2 selected");
    expect(brief.hidden).toBe(false);
    expect(
      (document.querySelector("#bf-brief") as HTMLTextAreaElement).value,
    ).toBe(briefFrom(["agent text for #1", "agent text for #2"]));
  });

  test("a reply is sent without a reload and shown in the thread", async () => {
    const sent: { url: string; accept: string | null; body: FormData }[] = [];
    globalThis.fetch = mock(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        sent.push({
          url: String(url),
          accept: new Headers(init?.headers).get("accept"),
          body: init?.body as FormData,
        });
        return Response.json({
          thread: {
            entries: [
              {
                id: 9,
                kind: "reply",
                author: { name: "Site Editor", verified: true, admin: true },
                body: "On it.",
                createdAt: new Date().toISOString(),
              },
            ],
          },
          canChangeStatus: true,
          agent: "agent text with the reply",
          github: "github text with the reply",
          waiting: "Waiting on Sam",
        });
      },
    ) as unknown as typeof fetch;
    const { root } = mountInbox();
    const form = root.querySelector("[data-feedback-reply]") as HTMLFormElement;
    const textarea = form.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "On it.";
    const replyButton = form.querySelector(
      'button[value="reply"]',
    ) as HTMLButtonElement;
    form.dispatchEvent(
      new SubmitEvent("submit", {
        bubbles: true,
        cancelable: true,
        submitter: replyButton,
      }),
    );
    await Bun.sleep(5);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("/admin/feedback/thread");
    expect(sent[0]?.accept).toBe("application/json");
    expect(sent[0]?.body.get("body")).toBe("On it.");
    expect(sent[0]?.body.get("action")).toBe("reply");
    expect(root.querySelector(".bf-thread")?.textContent).toContain("On it.");
    // Signed as the team member who sent it, as it shows after a reload.
    const mine = root.querySelector(".bf-thread .bf-msg:last-child");
    expect(mine?.querySelector(".bf-avatar")?.textContent).toBe("SE");
    expect(mine?.querySelector("strong")?.textContent).toBe("Site Editor");
    expect(textarea.value).toBe("");
    expect(form.textContent).toContain("Reply sent.");
    // The rest of the page catches up: copy texts, the row's line, its place.
    const value = (selector: string) =>
      (document.querySelector(selector) as HTMLTextAreaElement).value;
    expect(value("#bf-copy-agent-2")).toBe("agent text with the reply");
    expect(value("#bf-copy-github-2")).toBe("github text with the reply");
    expect(value("#bf-agent-2")).toBe("agent text with the reply");
    const first = root.querySelector(".bf-inbox-row") as HTMLElement;
    expect(
      first.querySelector('input[type="checkbox"]')?.getAttribute("value"),
    ).toBe("2");
    expect(first.querySelector("[data-feedback-waiting]")?.textContent).toBe(
      "Waiting on Sam",
    );
    expect(first.querySelector("[data-feedback-when]")?.textContent).toBe(
      "just now",
    );
  });

  test("resolving comes back to the next item", () => {
    const { root } = mountInbox();
    const form = root.querySelector("[data-feedback-reply]") as HTMLFormElement;
    const resolve = form.querySelector(
      'button[value="resolved"]',
    ) as HTMLButtonElement;
    const event = new SubmitEvent("submit", {
      bubbles: true,
      cancelable: true,
      submitter: resolve,
    });
    form.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(
      (form.querySelector('input[name="return_to"]') as HTMLInputElement).value,
    ).toBe("/admin/feedback?id=3");
  });

  test("one brief is the item itself; several get a heading", () => {
    expect(briefFrom(["a"])).toBe("a");
    expect(briefFrom(["a", "b"])).toBe(
      "2 feedback items. Work through them in order; each is separate.\n\n---\n\na\n\n---\n\nb",
    );
  });
});
