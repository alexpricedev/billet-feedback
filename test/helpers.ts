import { SQL } from "bun";
import { down, up } from "../src/migration";
import { up as upDigest } from "../src/migration-digest";
import { up as upGeneral } from "../src/migration-general";
import { down as downThreads, up as upThreads } from "../src/migration-threads";
import { down as downUpdates, up as upUpdates } from "../src/migration-updates";

// resetSchema drops and recreates the table, so the tests refuse to run against
// anything but a throwaway database. Put the URL in .env.test.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required for the database tests");
}

const databaseName = (url: string): string => {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    return "";
  }
};

const name = databaseName(databaseUrl);
if (!name.endsWith("-test")) {
  throw new Error(
    `billet-feedback tests drop and recreate their table, so they refuse to run against "${name || databaseUrl}". Point DATABASE_URL at a database whose name ends in "-test".`,
  );
}

export const db = new SQL(databaseUrl, { max: 3 });

/**
 * Billet's `db` is a Proxy that throws when a query binds an array or a plain
 * object, because Bun would store "a,b" or "[object Object]". The package has
 * to work through it unchanged, so every test uses this.
 */
export const guarded = new Proxy(db, {
  apply(target, thisArg, args: unknown[]) {
    const [first, ...values] = args;
    if (first && typeof first === "object" && "raw" in first) {
      for (const value of values) {
        if (
          Array.isArray(value) ||
          (value !== null &&
            typeof value === "object" &&
            Object.getPrototypeOf(value) === Object.prototype)
        ) {
          throw new Error("guarded pool: refused an array or plain object");
        }
      }
    }
    return Reflect.apply(target, thisArg, args);
  },
}) as SQL;

export const resetSchema = async (): Promise<void> => {
  await downUpdates(db);
  await downThreads(db);
  await down(db);
  await up(db);
  await upDigest(db);
  await upGeneral(db);
  await upThreads(db);
  await upUpdates(db);
};

export const truncate = async (): Promise<void> => {
  await db`TRUNCATE feedback_item, feedback_entry, feedback_seen, feedback_told, feedback_address, feedback_subscriber, feedback_confirmation RESTART IDENTITY`;
};
