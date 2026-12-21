import { describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import {
  type AdminPageProps,
  FeedbackAdmin,
  inboxUrl,
  waitingLine,
} from "../src/admin";
import { toAgentInstructions, toGitHubIssue } from "../src/format";
import { itemFromHash, itemLink, type ThreadEntry } from "../src/shared";
import { generalItem, item } from "./fixtures";

const hostile = item({
  comment: '<script>alert("x")</script>',
  author: { name: "<img src=x onerror=alert(1)>", verified: false },
});

const reply = (overrides: Partial<ThreadEntry> = {}): ThreadEntry =>
  ({
    id: 70,
    itemId: 12,
    kind: "reply",
    body: "<b>Fixed</b> on staging.",
    author: { name: "Alex", verified: true, admin: true },
    createdAt: "2026-12-01T09:00:00.000Z",
    ...overrides,
  }) as ThreadEntry;

const props = (overrides: Partial<AdminPageProps> = {}): AdminPageProps => ({
  rows: [
    { item: hostile, unread: true, agent: toAgentInstructions(hostile) },
    {
      item: generalItem(),
      unread: false,
      agent: toAgentInstructions(generalItem()),
    },
  ],
  view: "open",
  q: "",
  path: null,
  counts: { open: 2, replies: 1 },
  opened: {
    item: hostile,
    entries: [reply()],
    agent: toAgentInstructions(hostile),
    github: toGitHubIssue(hostile),
  },
  tokens: { status: "tok-status", thread: "tok-thread" },
  returnTo: "/admin/feedback?id=12",
  ...overrides,
});

describe("FeedbackAdmin", () => {
  test("escapes comments, replies, names and copy text", () => {
    const html = renderToString(<FeedbackAdmin {...props()} />);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>Fixed");
    expect(html).toContain("&lt;script>");
    expect(html).toContain("(not signed in)");
  });

  test("the list: chips with counts, rows that open an item, and the unread dot", () => {
    const html = renderToString(<FeedbackAdmin {...props()} />);
    expect(html).toContain("Open 2");
    expect(html).toContain("New replies 1");
    expect(html).toContain('href="/admin/feedback?view=done"');
    expect(html).toContain('href="/admin/feedback?id=13"');
    expect(html).toContain("General · #13");
    expect(html).toContain('aria-label="New"');
    // Each row carries its agent text, for copying several as one brief.
    expect(html).toContain('id="bf-agent-12"');
    expect(html).toContain('form="bf-batch"');
    expect(html).toContain('name="_csrf" value="tok-status"');
  });

  test("the opened item: its thread, the reply form and the copy buttons", () => {
    const html = renderToString(<FeedbackAdmin {...props()} />);
    expect(html).toContain("Feedback #12");
    expect(html).toContain("&lt;b>Fixed&lt;/b> on staging.");
    expect(html).toContain('action="/admin/feedback/thread"');
    expect(html).toContain('name="_csrf" value="tok-thread"');
    expect(html).toContain('value="reply_resolve"');
    expect(html).toContain('value="wont_fix"');
    expect(html).not.toContain('name="action" value="open"');
    expect(html).toContain('data-feedback-copy="bf-copy-agent-12"');
    expect(html).toContain('data-feedback-copy="bf-copy-github-12"');
    expect(html).toContain("Pinned to <code>");
    // "Open on the page" opens the item's conversation there.
    expect(html).toContain('href="/pricing#feedback-12"');
  });

  test("item links: the page, then #feedback-<id>, and back again", () => {
    expect(itemLink("/about", 42)).toBe("/about#feedback-42");
    expect(itemFromHash("#feedback-42")).toBe(42);
    expect(itemFromHash("#feedback-")).toBeNull();
    expect(itemFromHash("#feedback-4x")).toBeNull();
    expect(itemFromHash("#top")).toBeNull();
  });

  test("a closed item offers Reopen instead", () => {
    const done = { ...hostile, status: "resolved" as const };
    const html = renderToString(
      <FeedbackAdmin
        {...props({
          opened: { item: done, entries: [], agent: "", github: "" },
        })}
      />,
    );
    expect(html).toContain('name="action" value="open"');
    expect(html).not.toContain('value="reply_resolve"');
  });

  test("a page filter from a digest link shows, with a way to drop it", () => {
    const html = renderToString(
      <FeedbackAdmin {...props({ path: "/pricing", q: "hero" })} />,
    );
    expect(html).toContain("/pricing ×");
    expect(html).toContain('href="/admin/feedback?q=hero"');
    expect(html).toContain('name="path" value="/pricing"');
  });

  test("says so when nothing matches", () => {
    const html = renderToString(
      <FeedbackAdmin {...props({ rows: [], opened: null })} />,
    );
    expect(html).toContain("No feedback matches this filter.");
    expect(html).toContain("Nothing to open.");
  });
});

describe("waitingLine", () => {
  test("says who it's waiting on, or what last happened", () => {
    expect(waitingLine(item())).toBe("Sam · pin · 3 drawings");
    expect(waitingLine(generalItem())).toBe("Sam · from /about");
    expect(waitingLine(item({ thread: { replies: 1, last: reply() } }))).toBe(
      "Waiting on Sam",
    );
    const fromSam = reply({
      author: { name: "Sam", verified: false, admin: false },
    });
    expect(waitingLine(item({ thread: { replies: 1, last: fromSam } }))).toBe(
      "Sam replied",
    );
    const reopened = {
      ...fromSam,
      kind: "status",
      status: "open",
    } as ThreadEntry;
    expect(waitingLine(item({ thread: { replies: 0, last: reopened } }))).toBe(
      "Reopened by Sam",
    );
  });

  test("inboxUrl keeps the view, search and page", () => {
    expect(inboxUrl({ view: "open", q: "", path: null })).toBe(
      "/admin/feedback",
    );
    expect(inboxUrl({ view: "done", q: "a b", path: "/x" }, 4)).toBe(
      "/admin/feedback?view=done&q=a+b&path=%2Fx&id=4",
    );
  });
});
