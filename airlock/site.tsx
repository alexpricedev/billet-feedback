// A small made-up bakery site with the feedback package mounted, for Airlock to
// drive. It stands in for a real app: people are known by a fixed cookie, and
// `/later/…` makes the end of the day come round when a walkthrough needs it.
import type { SQL } from "bun";
import type { ComponentChildren } from "preact";
import { renderToString } from "preact-render-to-string";
import { FeedbackAdmin } from "../src/admin";
import { createAuthorDigest } from "../src/author-digest";
import { createDigest, type DigestEmail } from "../src/digest";
import { createFeedback, type FeedbackSession } from "../src/feedback";
import { addToThread, listItems } from "../src/store";
import { APP_NAME, COOKIE, RAE, SAM, SESSIONS } from "./people";

const TOKEN = "sample";

const sessionOf = (req: Request): FeedbackSession | null => {
  const sent = req.headers.get("cookie") ?? "";
  const id = sent.match(new RegExp(`${COOKIE}=([\\w-]+)`))?.[1];
  if (!id) return null;
  return { sessionId: id, user: SESSIONS[id] ?? null };
};

const page = (title: string, body: ComponentChildren, status = 200) =>
  new Response(
    `<!doctype html>${renderToString(
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <title>{`${title} · ${APP_NAME}`}</title>
          <link rel="icon" href="data:," />
          <link rel="stylesheet" href="/assets/site.css" />
          <link rel="stylesheet" href="/assets/feedback.css" />
        </head>
        <body>
          {body}
          <script type="module" src="/assets/feedback.js" />
        </body>
      </html>,
    )}`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

const Header = () => (
  <header className="site-head">
    <a href="/" className="site-name">
      {APP_NAME}
    </a>
    <nav>
      <a href="/">Home</a>
      <a href="/menu">Menu</a>
    </nav>
  </header>
);

/** What Rae says to each comment, once the day has gone by. */
const answerTo = (comment: string) => {
  if (comment.includes("Book a table")) {
    return { body: "Done. It says “Book a table” now.", status: "resolved" };
  }
  if (comment.includes("opening hours")) {
    return { body: "Good idea. They’re on there now.", status: "resolved" };
  }
  if (comment.includes("vegan")) {
    return { body: "Yes. Do you want nuts marked as well?", status: null };
  }
  return null;
};

export const startSite = (options: {
  db: SQL;
  port: number;
  home: string;
  send: (email: DigestEmail) => Promise<void>;
}) => {
  const { db, home, send } = options;
  const updates = createAuthorDigest({
    db,
    send,
    pauseMs: 0,
    emailFor: async (id) => (id === SAM.id ? SAM.email : null),
    siteUrl: home,
    appName: APP_NAME,
  });
  const digest = createDigest({
    db,
    send,
    recipients: () => [RAE.email],
    adminUrl: `${home}/admin/feedback`,
    appName: APP_NAME,
  });
  const feedback = createFeedback({
    db,
    updates,
    readSession: async (req) => sessionOf(req),
    startSession: async (req) => sessionOf(req),
    csrfToken: async () => TOKEN,
    checkCsrf: async () => ({ ok: true }),
    renderAdmin: (_req, props) =>
      page(
        "Feedback",
        <>
          <Header />
          <main className="admin">
            <h1>Feedback</h1>
            <FeedbackAdmin {...props} />
          </main>
        </>,
      ),
    onError: (message, err) => {
      throw new Error(message, { cause: err });
    },
  });

  /** What's been marked done shows on the site, as it would. */
  const isDone = async (words: string) =>
    (await listItems(db)).some(
      (i) => i.status === "resolved" && i.comment.includes(words),
    );

  const homePage = async () => (
    <>
      <Header />
      <main>
        <h1>Bread worth getting up for</h1>
        <p className="lede">
          Sourdough, buns and good coffee, baked on Mill Lane every morning but
          Monday.
        </p>
        <a className="book" href="/menu">
          {(await isDone("Book a table")) ? "Book a table" : "Contact us"}
        </a>
        {(await isDone("opening hours")) && (
          <p className="hours">Open Tuesday to Sunday, 7am to 3pm</p>
        )}
        <section className="cards">
          <article>
            <h2>Country loaf</h2>
            <p>Slow, dark and chewy. Keeps for four days.</p>
          </article>
          <article>
            <h2>Cardamom bun</h2>
            <p>Out of the oven at eight. Gone by ten.</p>
          </article>
          <article>
            <h2>Seeded rye</h2>
            <p>Dense, malty, and very good with cheese.</p>
          </article>
        </section>
      </main>
    </>
  );

  const menuPage = () => (
    <>
      <Header />
      <main>
        <h1>Menu</h1>
        <p className="lede">Everything is baked the same morning.</p>
        <ul className="menu">
          <li>Country loaf, £4.80</li>
          <li>Cardamom bun, £3.20</li>
          <li>Seeded rye, £5.10</li>
        </ul>
      </main>
    </>
  );

  /** Stands in for the clock: a real app's scheduled jobs do this. */
  const later = (time: string, what: string) =>
    page(
      time,
      <main className="later">
        <p>Later that day</p>
        <h1>{time}</h1>
        <p>{what}</p>
      </main>,
    );

  const later1700 = async () => {
    await digest.job.run();
    return later("5:00 pm", "The team’s daily email goes out.");
  };
  const later1730 = async () => {
    for (const item of await listItems(db)) {
      const answer = item.status === "open" && answerTo(item.comment);
      if (!answer) continue;
      await addToThread(
        db,
        item.id,
        { userId: RAE.id, userLabel: RAE.label, admin: true },
        { body: answer.body, status: answer.status as "resolved" | null },
      );
    }
    await updates.job.run();
    return later(
      "5:30 pm",
      "Rae has worked through the comments. Everyone with news is emailed once.",
    );
  };

  const asset = (name: string) => () =>
    new Response(Bun.file(`dist/airlock/${name}`));

  return Bun.serve({
    port: options.port,
    routes: {
      ...feedback.routes,
      ...feedback.adminRoutes,
      "/": async () => page("Home", await homePage()),
      "/menu": () => page("Menu", menuPage()),
      "/later/1700": later1700,
      "/later/1730": later1730,
      "/assets/site.css": asset("site.css"),
      "/assets/feedback.css": asset("feedback.css"),
      "/assets/feedback.js": asset("feedback.js"),
    },
    fetch: () => page("Not found", <main>Not found</main>, 404),
  });
};
