/** @jsxImportSource preact */
import type { JSX } from "preact";
import { describeShapes } from "./format";
import {
  authorLabel,
  type FeedbackItem,
  type FeedbackStatus,
  initialsOf,
  itemLink,
  PATHS,
  pageName,
  pageTitle,
  STATUS_LABELS,
  type ThreadEntry,
} from "./shared";
import type { InboxView } from "./store";

// The body of /admin/feedback: an inbox. The list of items is on the left,
// latest activity first; the item opened is on the right, with its thread
// and a reply box. The fork's `renderAdmin` puts it inside its own Layout and
// PageHeader, so it picks up the app's nav, theme and tokens.
//
// Server-rendered with Preact, which escapes every text child and attribute,
// so comments, replies and guest names are safe here. Every action is a plain
// link or form post that comes back to the same view; the overlay bundle adds
// keyboard keys, copying and replying without a reload on top.
//
// Uses Billet's shared classes (btn, badge) plus `bf-` classes from
// overlay.css.

export interface AdminRow {
  /** With its thread summary. */
  item: FeedbackItem;
  /** Something happened, or it arrived, since an admin last opened it. */
  unread: boolean;
  /** The item as agent instructions, for copying several as one brief. */
  agent: string;
}

export interface AdminOpened {
  item: FeedbackItem;
  entries: ThreadEntry[];
  agent: string;
  github: string;
}

export interface AdminPageProps {
  rows: AdminRow[];
  view: InboxView;
  /** The search, as typed. Empty for none. */
  q: string;
  /** One page only, from a digest email's link. Null for every page. */
  path: string | null;
  counts: { open: number; replies: number };
  /** The item shown on the right, or null when the list is empty. */
  opened: AdminOpened | null;
  tokens: { status: string; thread: string };
  /** This view's own URL, for forms to come back to. */
  returnTo: string;
}

const TONES: Record<FeedbackStatus, string> = {
  open: "warning",
  resolved: "success",
  wont_fix: "neutral",
};

const formatDate = (iso: string): string =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** A list URL: this view and search, with one item opened. */
export const inboxUrl = (
  props: Pick<AdminPageProps, "view" | "q" | "path">,
  id?: number | null,
  view: InboxView = props.view,
): string => {
  const params = new URLSearchParams();
  if (view !== "open") params.set("view", view);
  if (props.q) params.set("q", props.q);
  if (props.path) params.set("path", props.path);
  if (id) params.set("id", String(id));
  const query = params.toString();
  return query ? `${PATHS.admin}?${query}` : PATHS.admin;
};

/** Where an item is: its page, or that it's a general note. */
const where = (item: FeedbackItem): string =>
  item.kind === "general" ? "General" : pageTitle(item.path);

/** Who the item is waiting on, or what last happened to it. */
export const waitingLine = (item: FeedbackItem): string => {
  const last = item.thread?.last;
  const author = item.author.name;
  if (!last) {
    if (item.kind === "general")
      return `${author} · from ${pageName(item.path)}`;
    const shapes = item.shapes.length;
    return shapes
      ? `${author} · pin · ${shapes} drawing${shapes === 1 ? "" : "s"}`
      : `${author} · pin`;
  }
  const name = last.author.name;
  if (last.kind === "reply") {
    return last.author.admin ? `Waiting on ${author}` : `${name} replied`;
  }
  if (last.status === "open") {
    return last.author.admin ? "Reopened" : `Reopened by ${name}`;
  }
  if (last.status === "resolved") return `Resolved by ${name}`;
  return `Won't fix · ${name}`;
};

const CopyButton = (props: {
  id: string;
  label: string;
  text: string;
  shortcut?: string;
}): JSX.Element => (
  <span className="bf-copy">
    <button
      type="button"
      className="btn btn-sm"
      data-feedback-copy={props.id}
      aria-keyshortcuts={props.shortcut}
    >
      {props.label}
    </button>
    <textarea
      id={props.id}
      className="bf-copy-text"
      readOnly
      hidden
      rows={8}
      aria-label={props.label}
      value={props.text}
    />
  </span>
);

const CHIPS: { view: InboxView; label: string }[] = [
  { view: "open", label: "Open" },
  { view: "replies", label: "New replies" },
  { view: "pins", label: "Pins" },
  { view: "general", label: "General" },
  { view: "done", label: "Done" },
];

const Filters = (props: AdminPageProps): JSX.Element => (
  <div className="bf-inbox-filters">
    <nav className="bf-chips" aria-label="Show">
      {CHIPS.map((chip) => {
        const count =
          chip.view === "open"
            ? props.counts.open
            : chip.view === "replies"
              ? props.counts.replies
              : null;
        return (
          <a
            key={chip.view}
            href={inboxUrl(props, null, chip.view)}
            className={
              chip.view === props.view ? "bf-chip bf-chip-on" : "bf-chip"
            }
            aria-current={chip.view === props.view ? "page" : undefined}
          >
            {chip.label}
            {count !== null ? ` ${count}` : ""}
          </a>
        );
      })}
      {props.path && (
        <a
          href={inboxUrl({ ...props, path: null })}
          className="bf-chip bf-chip-on"
          aria-label={`Showing ${pageName(props.path)} only. Show every page.`}
        >
          {pageTitle(props.path)} ×
        </a>
      )}
    </nav>
    <form method="get" action={PATHS.admin} className="bf-inbox-search">
      {props.view !== "open" && (
        <input type="hidden" name="view" value={props.view} />
      )}
      {props.path && <input type="hidden" name="path" value={props.path} />}
      <label htmlFor="bf-q" className="sr-only">
        Search feedback
      </label>
      <input
        id="bf-q"
        type="search"
        name="q"
        value={props.q}
        placeholder="Search comments, replies, pages, people"
        aria-keyshortcuts="/"
      />
      <button type="submit" className="btn btn-sm">
        Search
      </button>
    </form>
  </div>
);

const Batch = (props: AdminPageProps): JSX.Element => (
  <form
    id="bf-batch"
    method="post"
    action={PATHS.adminStatus}
    className="bf-batch"
    data-feedback-batch
  >
    <input type="hidden" name="_csrf" value={props.tokens.status} />
    <input type="hidden" name="return_to" value={props.returnTo} />
    <span className="bf-batch-count" data-feedback-ticked aria-live="polite">
      Tick items to act on several at once.
    </span>
    <button
      type="button"
      className="btn btn-sm"
      data-feedback-brief
      data-feedback-copy="bf-brief"
      hidden
    >
      Copy as one agent brief
    </button>
    <textarea
      id="bf-brief"
      className="bf-copy-text"
      readOnly
      hidden
      rows={8}
      aria-label="The ticked items as one agent brief"
    />
    <button type="submit" name="status" value="resolved" className="btn btn-sm">
      Resolve ticked
    </button>
  </form>
);

const Row = (props: { row: AdminRow; page: AdminPageProps }): JSX.Element => {
  const { item, unread, agent } = props.row;
  const opened = props.page.opened?.item.id === item.id;
  return (
    <li
      className={opened ? "bf-inbox-row bf-inbox-row-on" : "bf-inbox-row"}
      data-feedback-row={String(item.id)}
    >
      <input
        type="checkbox"
        form="bf-batch"
        name="id"
        value={String(item.id)}
        aria-label={`Tick #${item.id}`}
      />
      <a
        href={inboxUrl(props.page, item.id)}
        className="bf-inbox-link"
        aria-current={opened ? "true" : undefined}
      >
        <span className="bf-inbox-top">
          <strong>
            {where(item)} · #{item.id}
          </strong>
          <span className="bf-meta" data-feedback-when>
            {formatDate(item.lastActivityAt)}
          </span>
        </span>
        <span className="bf-inbox-comment">{item.comment}</span>
        <span className="bf-meta" data-feedback-waiting>
          {waitingLine(item)}
        </span>
      </a>
      {unread ? (
        <span className="bf-dot" role="img" aria-label="New" />
      ) : (
        <span className="bf-dot-space" />
      )}
      <textarea
        id={`bf-agent-${item.id}`}
        hidden
        readOnly
        aria-label={`#${item.id} as agent instructions`}
        value={agent}
      />
    </li>
  );
};

const Message = (props: {
  name: string;
  /** The name alone, without "(not signed in)", for the initials. */
  initialsOf: string;
  team: boolean;
  at: string;
  text: string;
}): JSX.Element => (
  <li className="bf-msg">
    <span
      className={props.team ? "bf-avatar bf-avatar-team" : "bf-avatar"}
      aria-hidden="true"
    >
      {initialsOf(props.initialsOf)}
    </span>
    <div className="bf-msg-body">
      <p className="bf-msg-meta">
        <strong>{props.name}</strong> · {formatDate(props.at)}
      </p>
      <p className="bf-msg-text">{props.text}</p>
    </div>
  </li>
);

const statusEvent = (entry: ThreadEntry & { kind: "status" }): string => {
  const name = entry.author.name;
  if (entry.status === "resolved") return `${name} marked this done`;
  if (entry.status === "wont_fix") return `${name} marked this won't fix`;
  return `${name} reopened this`;
};

const Opened = (props: {
  opened: AdminOpened;
  page: AdminPageProps;
}): JSX.Element => {
  const { item, entries, agent, github } = props.opened;
  const open = item.status === "open";
  return (
    <section className="bf-inbox-item" aria-labelledby="bf-opened-title">
      <header className="bf-inbox-head">
        <div>
          <p className="bf-meta">
            <a href={item.path}>
              {item.path === "/" ? (
                pageTitle(item.path)
              ) : (
                <code>{item.path}</code>
              )}
            </a>{" "}
            ·{" "}
            {item.kind === "general"
              ? "General note"
              : `${item.viewportWidth}px wide`}{" "}
            · {formatDate(item.createdAt)}
            {item.editedAt ? " · edited" : ""}
          </p>
          <h2 id="bf-opened-title">Feedback #{item.id}</h2>
        </div>
        <span className="badge" data-tone={TONES[item.status]}>
          {STATUS_LABELS[item.status]}
        </span>
      </header>

      {item.kind === "pin" && (
        <p className="bf-meta">
          Pinned to <code>{item.selector}</code>
          {item.textSnippet ? ` (“${item.textSnippet}”)` : ""}
          {item.shapes.length ? ` · ${describeShapes(item.shapes)}` : ""}
        </p>
      )}

      <ol className="bf-thread" aria-label="Conversation">
        <Message
          name={authorLabel(item.author)}
          initialsOf={item.author.name}
          team={false}
          at={item.createdAt}
          text={item.comment}
        />
        {entries.map((entry) =>
          entry.kind === "reply" ? (
            <Message
              key={entry.id}
              name={
                entry.author.verified
                  ? entry.author.name
                  : authorLabel(entry.author)
              }
              initialsOf={entry.author.name}
              team={entry.author.admin}
              at={entry.createdAt}
              text={entry.body}
            />
          ) : (
            <li
              key={entry.id}
              className={
                entry.status === "resolved"
                  ? "bf-event bf-event-done"
                  : "bf-event"
              }
            >
              {statusEvent(entry)} · {formatDate(entry.createdAt)}
            </li>
          ),
        )}
      </ol>

      <form
        method="post"
        action={PATHS.adminThread}
        className="bf-inbox-reply"
        data-feedback-reply
      >
        <input type="hidden" name="_csrf" value={props.page.tokens.thread} />
        <input type="hidden" name="id" value={String(item.id)} />
        <input type="hidden" name="return_to" value={props.page.returnTo} />
        <label htmlFor="bf-admin-reply" className="sr-only">
          Reply to {item.author.name}
        </label>
        <textarea
          id="bf-admin-reply"
          name="body"
          rows={3}
          placeholder={`Reply to ${item.author.name}…`}
        />
        <div className="bf-inbox-actions">
          <button
            type="submit"
            name="action"
            value="reply"
            className="btn btn-sm btn-primary"
          >
            Reply
          </button>
          {open ? (
            <>
              <button
                type="submit"
                name="action"
                value="reply_resolve"
                className="btn btn-sm"
              >
                Reply and resolve
              </button>
              <button
                type="submit"
                name="action"
                value="resolved"
                className="btn btn-sm"
                aria-keyshortcuts="R"
                data-feedback-key="r"
              >
                Resolve
              </button>
              <button
                type="submit"
                name="action"
                value="wont_fix"
                className="btn btn-sm"
                aria-keyshortcuts="W"
                data-feedback-key="w"
              >
                Won't fix
              </button>
            </>
          ) : (
            <button
              type="submit"
              name="action"
              value="open"
              className="btn btn-sm"
            >
              Reopen
            </button>
          )}
          <CopyButton
            id={`bf-copy-agent-${item.id}`}
            label="Copy for agent"
            text={agent}
            shortcut="C"
          />
          <CopyButton
            id={`bf-copy-github-${item.id}`}
            label="Copy as GitHub ticket"
            text={github}
          />
          <a className="btn btn-sm" href={itemLink(item.path, item.id)}>
            Open on the page
          </a>
        </div>
      </form>
      <p className="bf-meta bf-keys" data-feedback-keys hidden>
        Keys: J and K for next and previous, R to resolve, W for won't fix, C to
        copy for an agent, X to tick, / to search.
      </p>
    </section>
  );
};

export const FeedbackAdmin = (props: AdminPageProps): JSX.Element => (
  <div className="bf-admin bf-inbox" data-feedback-inbox>
    <div className="bf-inbox-list">
      <Filters {...props} />
      <Batch {...props} />
      {props.rows.length === 0 ? (
        <p className="admin-empty">No feedback matches this filter.</p>
      ) : (
        <ol className="bf-inbox-rows" aria-label="Feedback">
          {props.rows.map((row) => (
            <Row key={row.item.id} row={row} page={props} />
          ))}
        </ol>
      )}
    </div>
    {props.opened ? (
      <Opened opened={props.opened} page={props} />
    ) : (
      <section className="bf-inbox-item bf-inbox-empty">
        <p className="bf-meta">Nothing to open.</p>
      </section>
    )}
  </div>
);
