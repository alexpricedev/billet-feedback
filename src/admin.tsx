/** @jsxImportSource preact */
import type { JSX } from "preact";
import {
  authorLabel,
  type FeedbackItem,
  type FeedbackStatus,
  PATHS,
  STATUS_LABELS,
  STATUSES,
} from "./shared";

// The body of /admin/feedback. The fork's `renderAdmin` puts it inside its own
// Layout and PageHeader, so it picks up the app's nav, theme and tokens.
//
// Server-rendered with Preact, which escapes every text child and attribute,
// so comments and guest names are safe here. The copy text sits in a
// read-only <textarea> (escaped the same way); the overlay bundle wires the
// copy buttons, and without it the textareas are still there to select by hand.
//
// Uses Billet's shared classes (data-table, btn, badge) plus a few `bf-`
// classes from overlay.css.

export interface AdminItem {
  item: FeedbackItem;
  agent: string;
  github: string;
}

export interface AdminPageProps {
  items: AdminItem[];
  paths: { path: string; open: number; total: number }[];
  filter: { path: string | null; status: FeedbackStatus | "all" };
  /** "All open items for this page", when the list is filtered to one page. */
  pageCopy: { path: string; count: number; agent: string } | null;
  statusCsrfToken: string;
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

const CopyButton = (props: {
  id: string;
  label: string;
  text: string;
}): JSX.Element => (
  <span className="bf-copy">
    <button type="button" className="btn btn-sm" data-feedback-copy={props.id}>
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

const StatusForm = (props: {
  item: FeedbackItem;
  token: string;
  returnTo: string;
}): JSX.Element => (
  <form method="post" action={PATHS.adminStatus} className="bf-status-form">
    <input type="hidden" name="_csrf" value={props.token} />
    <input type="hidden" name="id" value={String(props.item.id)} />
    <input type="hidden" name="return_to" value={props.returnTo} />
    {STATUSES.filter((s) => s !== props.item.status).map((status) => (
      <button
        key={status}
        type="submit"
        name="status"
        value={status}
        className="btn btn-sm btn-ghost"
      >
        Mark {STATUS_LABELS[status].toLowerCase()}
      </button>
    ))}
  </form>
);

const Filters = (props: AdminPageProps): JSX.Element => (
  <form method="get" action={PATHS.admin} className="bf-filters">
    <label>
      <span>Page</span>
      <select name="path">
        <option value="" selected={props.filter.path === null}>
          All pages
        </option>
        {props.paths.map((p) => (
          <option
            key={p.path}
            value={p.path}
            selected={props.filter.path === p.path}
          >
            {p.path} ({p.open} open)
          </option>
        ))}
      </select>
    </label>
    <label>
      <span>Status</span>
      <select name="status">
        {[...STATUSES, "all" as const].map((s) => (
          <option key={s} value={s} selected={props.filter.status === s}>
            {s === "all" ? "All" : STATUS_LABELS[s]}
          </option>
        ))}
      </select>
    </label>
    <button type="submit" className="btn btn-sm">
      Filter
    </button>
  </form>
);

export const FeedbackAdmin = (props: AdminPageProps): JSX.Element => (
  <div className="bf-admin">
    <Filters {...props} />

    {props.pageCopy && (
      <div className="bf-page-copy">
        <span>
          {props.pageCopy.count} open on <code>{props.pageCopy.path}</code>
        </span>
        <CopyButton
          id="bf-copy-page"
          label="Copy all open as agent instructions"
          text={props.pageCopy.agent}
        />
      </div>
    )}

    <div className="admin-table-wrap">
      <table className="data-table bf-table">
        <caption className="sr-only">Feedback</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Page</th>
            <th scope="col">Comment</th>
            <th scope="col">Author</th>
            <th scope="col">Status</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {props.items.length === 0 ? (
            <tr>
              <td colSpan={6} className="admin-empty">
                No feedback matches this filter.
              </td>
            </tr>
          ) : (
            props.items.map(({ item, agent, github }) => (
              <tr key={item.id}>
                <td>{item.id}</td>
                <td>
                  <a href={item.path}>
                    <code>{item.path}</code>
                  </a>
                  <div className="bf-meta">
                    {item.kind === "general"
                      ? "General note"
                      : `${item.viewportWidth}px`}{" "}
                    · {formatDate(item.createdAt)}
                    {item.editedAt ? " · edited" : ""}
                  </div>
                </td>
                <td className="bf-comment">{item.comment}</td>
                <td>{authorLabel(item.author)}</td>
                <td>
                  <span className="badge" data-tone={TONES[item.status]}>
                    {STATUS_LABELS[item.status]}
                  </span>
                </td>
                <td className="bf-actions">
                  <CopyButton
                    id={`bf-copy-agent-${item.id}`}
                    label="Copy as agent instructions"
                    text={agent}
                  />
                  <CopyButton
                    id={`bf-copy-github-${item.id}`}
                    label="Copy as GitHub ticket"
                    text={github}
                  />
                  <StatusForm
                    item={item}
                    token={props.statusCsrfToken}
                    returnTo={props.returnTo}
                  />
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  </div>
);
