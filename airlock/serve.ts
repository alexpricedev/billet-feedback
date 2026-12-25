// The sample site, with every email it would send written down for Airlock
// instead. Nothing here leaves the machine.
import { appendFile } from "node:fs/promises";
import { SQL } from "bun";
import { startSite } from "./site";

const home = process.env.APP_URL ?? "";
const outbox = process.env.AIRLOCK_OUTBOX;
if (!outbox) throw new Error("Airlock starts this: see airlock/map.ts");

startSite({
  db: new SQL(process.env.DATABASE_URL ?? "", { max: 2 }),
  port: Number(process.env.PORT),
  home,
  send: async ({ to, subject, html }) => {
    const links = [...html.matchAll(/href="([^"]+)"/g)]
      .map((m) => (m[1] ?? "").replaceAll("&amp;", "&"))
      .filter((href) => href.startsWith(home))
      .map((href) => href.slice(home.length));
    await appendFile(
      outbox,
      `${JSON.stringify({ to, subject, links, html })}\n`,
    );
  },
});
