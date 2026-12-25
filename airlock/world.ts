// Fills an empty database Airlock made with what the sample site's people have
// said so far, and says which session each person has.
import { SQL } from "bun";
import { createAuthorDigest } from "../src/author-digest";
import { up } from "../src/migration";
import { up as upDigest } from "../src/migration-digest";
import { up as upGeneral } from "../src/migration-general";
import { up as upThreads } from "../src/migration-threads";
import { up as upUpdates } from "../src/migration-updates";
import {
  addToThread,
  hashAddress,
  hashSession,
  insertItem,
  markSeen,
} from "../src/store";
import { APP_NAME, COOKIE, RAE, SAM, SAM_STOP } from "./people";

const url = new URL(process.env.DATABASE_URL ?? "");
if (
  !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
  !url.pathname.startsWith("/airlock_")
) {
  throw new Error("This only fills a database Airlock made, on this machine");
}

const db = new SQL(url.href, { max: 2 });
for (const migrate of [up, upDigest, upGeneral, upThreads, upUpdates]) {
  await migrate(db);
}

const sam = { userId: SAM.id, userLabel: SAM.label };
const rae = { userId: RAE.id, userLabel: RAE.label, admin: true };
const jo = { guestName: "Jo", sessionHash: hashSession("sample-jo") };
const pin = (selector: string, textSnippet: string, comment: string) => ({
  kind: "pin" as const,
  path: "/",
  viewportWidth: 1280,
  selector,
  textSnippet,
  anchorX: 0.95,
  anchorY: 0.1,
  shapes: [],
  lastRect: { x: 100, y: 130, width: 200, height: 48 },
  comment,
});

const heading = await insertItem(
  db,
  pin(
    "h1",
    "Bread worth getting up for",
    "Love this line. Could it be a bit bigger?",
  ),
  sam,
);
const button = await insertItem(
  db,
  pin(
    "a.book",
    "Contact us",
    "Say “Book a table” here. “Contact us” sounds like a complaint.",
  ),
  sam,
);
await insertItem(
  db,
  {
    kind: "general",
    path: "/menu",
    viewportWidth: 1280,
    comment: "Can we show which breads are vegan?",
  },
  sam,
);
await insertItem(
  db,
  {
    kind: "general",
    path: "/",
    viewportWidth: 390,
    comment: "The photos take a while to load on my phone.",
  },
  jo,
);

// Yesterday: Sam's heading was dealt with, and Sam has seen that and been told.
await addToThread(db, heading.id, rae, {
  body: "Up two sizes. It holds one line on a laptop now.",
  status: "resolved",
});
await markSeen(db, `u:${SAM.id}`);
await createAuthorDigest({
  db,
  pauseMs: 0,
  enabled: () => true,
  siteUrl: "http://localhost",
  appName: APP_NAME,
  emailFor: async () => SAM.email,
  send: async () => {},
}).run();

// Everything so far is from yesterday, at set times a few minutes apart, so
// two runs show the same ones and nothing ties.
await db`UPDATE feedback_item SET
  created_at = date_trunc('day', now()) - interval '14 hours' + id * interval '7 minutes',
  updated_at = date_trunc('day', now()) - interval '14 hours' + id * interval '7 minutes',
  last_activity_at = date_trunc('day', now()) - interval '14 hours' + id * interval '7 minutes',
  closed_at = CASE WHEN closed_at IS NULL THEN NULL
    ELSE date_trunc('day', now()) - interval '10 hours' END`;
await db`UPDATE feedback_entry SET
  created_at = date_trunc('day', now()) - interval '10 hours' + id * interval '1 minute'`;
await db`UPDATE feedback_seen SET seen_at = date_trunc('day', now()) - interval '9 hours'`;
await db`
  INSERT INTO feedback_address (address_hash, token)
  VALUES (${hashAddress(SAM.email)}, ${SAM_STOP})
  ON CONFLICT (address_hash) DO UPDATE SET token = EXCLUDED.token
`;
if (button.id !== 2) throw new Error("the steps expect Sam's button to be #2");

const session = (cookie: string) => ({ cookie, tokens: {} });
await Bun.write(
  process.env.AIRLOCK_OUT ?? "",
  JSON.stringify({
    cookieName: COOKIE,
    users: {
      guest: session("sample-guest"),
      reviewer: session("sample-sam"),
      team: session("sample-rae"),
    },
    signedOut: ["guest"],
  }),
);
await db.close();
