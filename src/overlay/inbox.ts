// The admin inbox's keys, ticking and replies without a reload. Everything
// here sits on top of plain links and form posts that work without it.
//
// Text from the page goes back into the page only through textContent.

import { initialsOf, type Thread } from "../shared";
import { h } from "./dom";

const INBOX = "[data-feedback-inbox]";

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  !!target.closest("input, textarea, select, [contenteditable]");

/** The rows' links, in order, and which one is open. */
const rows = (root: Element) => {
  const links = Array.from(
    root.querySelectorAll<HTMLAnchorElement>(".bf-inbox-link"),
  );
  const current = links.findIndex(
    (a) => a.getAttribute("aria-current") === "true",
  );
  return { links, current };
};

/** The ticked rows' agent text, as one brief. */
export const briefFrom = (texts: string[]): string =>
  texts.length === 1
    ? (texts[0] ?? "")
    : [
        `${texts.length} feedback items. Work through them in order; each is separate.`,
        ...texts,
      ].join("\n\n---\n\n");

const updateBatch = (root: Element) => {
  const form = root.querySelector<HTMLFormElement>("[data-feedback-batch]");
  if (!form) return;
  const ticked = Array.from(
    root.querySelectorAll<HTMLInputElement>('input[form="bf-batch"]:checked'),
  );
  const count = form.querySelector("[data-feedback-ticked]");
  const brief = form.querySelector<HTMLButtonElement>("[data-feedback-brief]");
  const area = form.querySelector<HTMLTextAreaElement>("#bf-brief");
  if (ticked.length) form.setAttribute("data-ticked", "");
  else form.removeAttribute("data-ticked");
  if (count) {
    count.textContent = ticked.length
      ? `${ticked.length} selected`
      : "Tick items to act on several at once.";
  }
  if (brief) brief.hidden = ticked.length === 0;
  if (area) {
    area.value = briefFrom(
      ticked.map(
        (box) =>
          (
            document.getElementById(
              `bf-agent-${box.value}`,
            ) as HTMLTextAreaElement | null
          )?.value ?? "",
      ),
    );
  }
};

/** What the server answers a reply sent with Accept: application/json. */
interface ReplyAnswer {
  thread?: Thread;
  agent?: string;
  github?: string;
  waiting?: string;
}

/**
 * Bring the rest of the page up to date with a reply: the copy texts carry
 * it, and the item's row says who it's waiting on and moves to the top, as
 * the list is ordered by latest activity.
 */
const refreshRow = (root: Element, id: string, answer: ReplyAnswer) => {
  const setText = (selector: string, value: string | undefined) => {
    const area = root.querySelector<HTMLTextAreaElement>(selector);
    if (area && typeof value === "string") area.value = value;
  };
  setText(`#bf-copy-agent-${id}`, answer.agent);
  setText(`#bf-copy-github-${id}`, answer.github);
  setText(`#bf-agent-${id}`, answer.agent);
  const box = root.querySelector<HTMLInputElement>(
    `input[form="bf-batch"][value="${id}"]`,
  );
  const row = box?.closest(".bf-inbox-row");
  if (!row) return;
  const waiting = row.querySelector("[data-feedback-waiting]");
  if (waiting && answer.waiting) waiting.textContent = answer.waiting;
  const when = row.querySelector("[data-feedback-when]");
  if (when) when.textContent = "just now";
  row.parentElement?.prepend(row);
};

/** Add a reply to the thread on the page, as just sent. */
const showReply = (root: Element, text: string, answer: ReplyAnswer) => {
  const list = root.querySelector(".bf-thread");
  if (!list) return;
  // The server's copy of the reply names who sent it, as a reload would.
  const sent = answer.thread?.entries?.findLast((e) => e.kind === "reply");
  const name = sent?.author.name;
  list.append(
    h(
      "li",
      { class: "bf-msg" },
      h(
        "span",
        { class: "bf-avatar bf-avatar-team", "aria-hidden": "true" },
        name ? initialsOf(name) : "You",
      ),
      h(
        "div",
        { class: "bf-msg-body" },
        h(
          "p",
          { class: "bf-msg-meta" },
          h("strong", {}, name ?? "You"),
          " · just now",
        ),
        h("p", { class: "bf-msg-text" }, text),
      ),
    ),
  );
};

const say = (form: HTMLFormElement, text: string, error = false) => {
  let line = form.querySelector<HTMLElement>("[data-feedback-said]");
  if (!line) {
    line = h("p", {
      class: "bf-meta",
      "data-feedback-said": "",
      role: error ? "alert" : "status",
    });
    form.append(line);
  }
  line.setAttribute("role", error ? "alert" : "status");
  line.textContent = text;
};

/** Wire the inbox, if this page has one. Safe to call on any page. */
export const initInbox = (doc: Document = document): void => {
  const root = doc.querySelector(INBOX);
  if (!root) return;
  const keys = root.querySelector<HTMLElement>("[data-feedback-keys]");
  if (keys) keys.hidden = false;

  root.addEventListener("change", (event) => {
    if (
      event.target instanceof HTMLInputElement &&
      event.target.getAttribute("form") === "bf-batch"
    ) {
      updateBatch(root);
    }
  });
  updateBatch(root);

  const reply = root.querySelector<HTMLFormElement>("[data-feedback-reply]");
  reply?.addEventListener("submit", (event) => {
    const submitter = (event as SubmitEvent).submitter;
    const action =
      submitter instanceof HTMLButtonElement ? submitter.value : "reply";
    if (action !== "reply") {
      // A status change reloads the page, which moves on to the next item.
      const { links, current } = rows(root);
      const next = links[current + 1] ?? links[current - 1];
      const back = reply.querySelector<HTMLInputElement>(
        'input[name="return_to"]',
      );
      if (next && back) {
        const url = new URL(next.href, window.location.href);
        back.value = url.pathname + url.search;
      }
      return;
    }
    event.preventDefault();
    const box = reply.querySelector<HTMLTextAreaElement>(
      'textarea[name="body"]',
    );
    const text = box?.value.trim() ?? "";
    if (!text) {
      say(reply, "Write a reply first.", true);
      box?.focus();
      return;
    }
    const data = new FormData(reply);
    data.set("action", "reply");
    data.set("body", text);
    // Not reply.action: the buttons are named "action", which shadows it.
    void fetch(reply.getAttribute("action") ?? window.location.href, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      body: data,
    })
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          throw new Error(body?.error?.message ?? "Couldn't send that reply.");
        }
        const answer = (await res.json().catch(() => ({}))) as ReplyAnswer;
        showReply(root, text, answer);
        const id =
          reply.querySelector<HTMLInputElement>('input[name="id"]')?.value;
        if (id) refreshRow(root, id, answer);
        if (box) box.value = "";
        say(reply, "Reply sent.");
      })
      .catch((err: unknown) => {
        say(
          reply,
          err instanceof Error ? err.message : "Couldn't send that reply.",
          true,
        );
      });
  });

  doc.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTyping(event.target)) return;
    const { links, current } = rows(root);
    const click = (selector: string) => {
      const target = root.querySelector<HTMLElement>(selector);
      if (!target) return false;
      event.preventDefault();
      target.click();
      return true;
    };
    switch (event.key) {
      case "j":
      case "k": {
        const next = links[current + (event.key === "j" ? 1 : -1)];
        if (next) {
          event.preventDefault();
          window.location.assign(next.href);
        }
        return;
      }
      case "r":
        click('[data-feedback-key="r"]');
        return;
      case "w":
        click('[data-feedback-key="w"]');
        return;
      case "c":
        click('button[data-feedback-copy^="bf-copy-agent-"]');
        return;
      case "x": {
        const row = links[current]?.closest(".bf-inbox-row");
        const box = row?.querySelector<HTMLInputElement>(
          'input[type="checkbox"]',
        );
        if (box) {
          event.preventDefault();
          box.checked = !box.checked;
          updateBatch(root);
        }
        return;
      }
      case "/": {
        const search = root.querySelector<HTMLInputElement>("#bf-q");
        if (search) {
          event.preventDefault();
          search.focus();
          search.select();
        }
        return;
      }
    }
  });
};
