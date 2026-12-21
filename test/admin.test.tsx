import { describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import { type AdminPageProps, FeedbackAdmin } from "../src/admin";
import { toAgentInstructions, toGitHubIssue } from "../src/format";
import { generalItem, item } from "./fixtures";

const props = (overrides: Partial<AdminPageProps> = {}): AdminPageProps => {
  const hostile = item({
    comment: '<script>alert("x")</script>',
    author: { name: "<img src=x onerror=alert(1)>", verified: false },
  });
  return {
    items: [
      {
        item: hostile,
        agent: toAgentInstructions(hostile),
        github: toGitHubIssue(hostile),
      },
    ],
    paths: [{ path: "/pricing", open: 1, total: 1 }],
    filter: { path: null, status: "open" },
    pageCopy: null,
    statusCsrfToken: "tok-123",
    returnTo: "/admin/feedback",
    ...overrides,
  };
};

describe("FeedbackAdmin", () => {
  test("escapes comments, names and copy text", () => {
    const html = renderToString(<FeedbackAdmin {...props()} />);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script>");
    expect(html).toContain("(not signed in)");
  });

  test("marks a general note, and keeps the page it was written on", () => {
    const note = generalItem();
    const html = renderToString(
      <FeedbackAdmin
        {...props({
          items: [
            {
              item: note,
              agent: toAgentInstructions(note),
              github: toGitHubIssue(note),
            },
          ],
        })}
      />,
    );
    expect(html).toContain("General note");
    expect(html).toContain('href="/about"');
    expect(html).not.toContain("1280px");
  });

  test("each row has both copy buttons and status forms with the token", () => {
    const html = renderToString(<FeedbackAdmin {...props()} />);
    expect(html).toContain('data-feedback-copy="bf-copy-agent-12"');
    expect(html).toContain('id="bf-copy-agent-12"');
    expect(html).toContain('data-feedback-copy="bf-copy-github-12"');
    expect(html).toContain('name="_csrf" value="tok-123"');
    expect(html).toContain('action="/admin/feedback/status"');
    // Offers the other two statuses, not the current one.
    expect(html).toContain('value="resolved"');
    expect(html).toContain('value="wont_fix"');
    expect(html).not.toMatch(/name="status" value="open"/);
  });

  test("shows the page-wide copy action only when filtered to a page", () => {
    expect(renderToString(<FeedbackAdmin {...props()} />)).not.toContain(
      "bf-copy-page",
    );
    const html = renderToString(
      <FeedbackAdmin
        {...props({
          filter: { path: "/pricing", status: "open" },
          pageCopy: { path: "/pricing", count: 1, agent: "all of it" },
        })}
      />,
    );
    expect(html).toContain('data-feedback-copy="bf-copy-page"');
    expect(html).toContain("Copy all open as agent instructions");
  });

  test("says so when nothing matches", () => {
    const html = renderToString(<FeedbackAdmin {...props({ items: [] })} />);
    expect(html).toContain("No feedback matches this filter.");
  });
});
