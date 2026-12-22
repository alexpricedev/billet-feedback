// The look every email from this package shares. Built for mail clients, not
// browsers: tables for layout, inline styles, the reader's own system font and
// no images. A <style> block adds dark mode where it's supported (Apple Mail,
// iOS, some others); without it the inline light colours stand.
//
// Everything here takes plain text and escapes it, except the parameters named
// `html`, which take markup built by these same helpers.

import { type FeedbackAuthor, initialsOf } from "./shared";

export const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** Subjects are one line: a newline in one could inject a header. */
export const oneLine = (value: string): string =>
  value.replace(/[\r\n]+/g, " ");

/** How much of each comment or reply an email shows. */
const PREVIEW = 280;

export const preview = (comment: string): string => {
  const flat = comment.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW
    ? `${flat.slice(0, PREVIEW - 1).trimEnd()}…`
    : flat;
};

/** How many replies an email shows on one item: the latest, in order. */
export const REPLIES_SHOWN = 3;

/** The latest replies, and a line for any left out, or "". */
export const latestReplies = <T>(
  replies: T[],
): { shown: T[]; earlier: string } => {
  const left = Math.max(0, replies.length - REPLIES_SHOWN);
  return {
    shown: replies.slice(-REPLIES_SHOWN),
    earlier: left
      ? `${left} earlier ${left === 1 ? "reply" : "replies"} not shown`
      : "",
  };
};

/**
 * Gmail cuts an email off at about 102 KB, taking the footer and its stop link
 * with it. Under that, with room for what a provider adds.
 */
export const MAX_EMAIL_BYTES = 90_000;

/**
 * Render with as many items listed as fit in MAX_EMAIL_BYTES, up to `most`.
 * Measured rather than guessed: escaping and non-Latin text can multiply the
 * size of what people typed.
 */
export const fitEmail = <T extends { html: string }>(
  most: number,
  render: (listed: number) => T,
): T => {
  let listed = most;
  let email = render(listed);
  while (listed > 1 && Buffer.byteLength(email.html) > MAX_EMAIL_BYTES) {
    listed = Math.max(1, Math.floor(listed * 0.8));
    email = render(listed);
  }
  return email;
};

/** An author as the emails show them: a guest's name was typed, not proven. */
export const emailAuthor = (author: FeedbackAuthor): string =>
  author.verified ? author.name : `${author.name} (guest)`;

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const LIGHT = {
  ground: "#f3f4f6",
  card: "#ffffff",
  line: "#e3e5e8",
  quiet: "#f6f7f8",
  ink: "#171717",
  muted: "#5c6066",
  blue: "#0061d5",
  onBlue: "#ffffff",
  green: "#1f7a4d",
  onGreen: "#ffffff",
  amber: "#8f5300",
  avatar: "#e6f1ff",
  onAvatar: "#0057c2",
};

const DARK: typeof LIGHT = {
  ground: "#101113",
  card: "#1b1c1f",
  line: "#33353a",
  quiet: "#25272b",
  ink: "#f2f2f3",
  muted: "#a9adb3",
  blue: "#79b8ff",
  onBlue: "#0b1a2b",
  green: "#5cc48d",
  onGreen: "#0c2417",
  amber: "#f0b45c",
  avatar: "#1e3450",
  onAvatar: "#a9d1ff",
};

type Colour = keyof typeof LIGHT;

// Each class recolours one thing in dark mode: t- text, b- background.
const DARK_CSS = `@media (prefers-color-scheme:dark){${(
  Object.keys(DARK) as Colour[]
)
  .map(
    (name) =>
      `.t-${name}{color:${DARK[name]}!important}.b-${name}{background-color:${DARK[name]}!important}`,
  )
  .join("")}.line{border-color:${DARK.line}!important}}
@media (max-width:480px){.pad{padding-left:20px!important;padding-right:20px!important}.outer{padding:20px 12px!important}.h1{font-size:24px!important}}`;

const text = (colour: Colour, style = ""): string =>
  `class="t-${colour}" style="color:${LIGHT[colour]};${style}"`;

/** An http(s) link. `label` is plain text. */
export const link = (
  url: string,
  label: string,
  colour: Colour = "blue",
  style = "font-weight:600;",
): string =>
  `<a href="${escapeHtml(url)}" ${text(colour, `${style}text-decoration:underline`)}>${escapeHtml(label)}</a>`;

export const heading = (title: string, sub: string): string =>
  `<h1 class="h1 t-ink" style="margin:0;color:${LIGHT.ink};font-size:28px;line-height:1.2;letter-spacing:-0.4px;font-weight:700">${escapeHtml(title)}</h1>
<p ${text("muted", "margin:8px 0 0")}>${escapeHtml(sub)}</p>`;

export const button = (url: string, label: string): string =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px"><tr><td class="b-blue" bgcolor="${LIGHT.blue}" style="background-color:${LIGHT.blue};border-radius:8px"><a href="${escapeHtml(url)}" ${text("onBlue", "display:inline-block;padding:13px 24px;font-weight:600;text-decoration:none")}>${escapeHtml(label)}</a></td></tr></table>`;

/** A block under a hairline, as each item or group is. */
export const section = (html: string): string =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px"><tr><td class="line" style="border-top:1px solid ${LIGHT.line};padding-top:28px">
${html}
</td></tr></table>`;

export type Happened = "done" | "reply" | "reopened" | "wont_fix";

export const HAPPENED: Record<Happened, { label: string; colour: Colour }> = {
  done: { label: "Done", colour: "green" },
  reply: { label: "New reply", colour: "blue" },
  reopened: { label: "Reopened", colour: "amber" },
  wont_fix: { label: "Won’t fix", colour: "muted" },
};

/** What happened to an item: a green tick for done, a dot for the rest. */
export const happenedLine = (what: Happened, detail: string): string => {
  const { label, colour } = HAPPENED[what];
  const mark =
    what === "done"
      ? `<td class="b-green t-onGreen" width="20" height="20" align="center" valign="middle" bgcolor="${LIGHT.green}" style="width:20px;height:20px;border-radius:10px;background-color:${LIGHT.green};color:${LIGHT.onGreen};font-size:12px;line-height:20px;font-weight:700">✓</td>`
      : `<td width="20" align="center" valign="middle" ${text(colour, "width:20px;font-size:13px;line-height:20px")}>●</td>`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${mark}<td style="padding-left:8px;font-size:13px;line-height:20px"><strong ${text(colour)}>${label}</strong> <span ${text("muted", "padding-left:4px")}>${escapeHtml(detail)}</span></td></tr></table>`;
};

const avatar = (name: string, team: boolean): string => {
  const [back, front]: [Colour, Colour] = team
    ? ["ink", "card"]
    : ["avatar", "onAvatar"];
  return `<td width="28" valign="top" style="width:28px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="b-${back} t-${front}" width="28" height="28" align="center" valign="middle" bgcolor="${LIGHT[back]}" style="width:28px;height:28px;border-radius:14px;background-color:${LIGHT[back]};color:${LIGHT[front]};font-size:11px;line-height:28px;font-weight:700">${escapeHtml(initialsOf(name))}</td></tr></table></td>`;
};

/** Someone's words, with their initials. `metaHtml` follows the name. */
export const said = (
  author: FeedbackAuthor & { admin?: boolean },
  body: string,
  options: { boxed?: boolean; metaHtml?: string } = {},
): string => {
  const inner = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${avatar(author.name, author.admin ?? false)}<td valign="top" style="padding-left:12px"><div style="font-size:13px"><strong ${text("ink")}>${escapeHtml(emailAuthor(author))}</strong>${options.metaHtml ? ` ${options.metaHtml}` : ""}</div><div ${text("ink")}>${escapeHtml(preview(body))}</div></td></tr></table>`;
  if (options.boxed === false) {
    return `<div style="margin-top:16px">${inner}</div>`;
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px"><tr><td class="b-quiet" bgcolor="${LIGHT.quiet}" style="background-color:${LIGHT.quiet};border-radius:8px;padding:14px 16px">${inner}</td></tr></table>`;
};

/** Grey 13px text, for details beside a name. */
export const detail = (value: string): string =>
  `<span ${text("muted", "font-size:13px")}>${escapeHtml(value)}</span>`;

/** The whole email: the site's name, the content in a card, and the footer. */
export const emailPage = (options: {
  appName: string;
  subject: string;
  /** Shown after the subject in an inbox list. */
  preheader: string;
  html: string;
  footerHtml: string;
}): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(options.subject)}</title>
<style>${DARK_CSS}</style>
</head>
<body class="b-ground" style="margin:0;padding:0;background-color:${LIGHT.ground}">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(preview(options.preheader))}</div>
<table role="presentation" class="b-ground" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${LIGHT.ground}" style="background-color:${LIGHT.ground}"><tr><td class="outer" align="center" style="padding:32px 16px 40px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;font-family:${FONT};font-size:15px;line-height:1.5;text-align:left">
<tr><td class="b-card line t-ink" bgcolor="${LIGHT.card}" style="background-color:${LIGHT.card};border:1px solid ${LIGHT.line};border-radius:12px;color:${LIGHT.ink}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="pad line t-ink" style="padding:18px 0 18px 40px;border-bottom:1px solid ${LIGHT.line};color:${LIGHT.ink};font-size:16px;font-weight:700">${escapeHtml(options.appName)}</td><td class="pad line t-muted" align="right" style="padding:18px 40px 18px 0;border-bottom:1px solid ${LIGHT.line};color:${LIGHT.muted};font-size:13px">Feedback</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="pad" style="padding:32px 40px 36px">
${options.html}
</td></tr></table>
</td></tr>
<tr><td class="pad t-muted" style="padding:20px 40px 0;color:${LIGHT.muted};font-size:13px">${options.footerHtml}</td></tr>
</table>
</td></tr></table>
</body>
</html>`;

/** A small page in the same style, for a link opened from an email. */
export const noticePage = (options: {
  title: string;
  body: string;
  /** One button that posts back to the same URL. */
  action?: { label: string; value: string };
}): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${escapeHtml(options.title)}</title>
<style>
body{margin:0;padding:32px 16px;background:${LIGHT.ground};color:${LIGHT.ink};font:16px/1.5 ${FONT}}
main{max-width:480px;margin:0 auto;padding:32px;background:${LIGHT.card};border:1px solid ${LIGHT.line};border-radius:12px}
h1{margin:0;font-size:24px;line-height:1.2}
p{margin:8px 0 0;color:${LIGHT.muted}}
button{margin-top:24px;min-height:44px;padding:0 20px;border:0;border-radius:8px;background:${LIGHT.blue};color:${LIGHT.onBlue};font:inherit;font-weight:600;cursor:pointer}
@media (prefers-color-scheme:dark){body{background:${DARK.ground};color:${DARK.ink}}main{background:${DARK.card};border-color:${DARK.line}}p{color:${DARK.muted}}button{background:${DARK.blue};color:${DARK.onBlue}}}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(options.title)}</h1>
<p>${escapeHtml(options.body)}</p>
${options.action ? `<form method="post"><button name="action" value="${escapeHtml(options.action.value)}">${escapeHtml(options.action.label)}</button></form>` : ""}
</main>
</body>
</html>`;
