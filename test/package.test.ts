import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

const readJson = async (path: string): Promise<Record<string, unknown>> =>
  JSON.parse(await Bun.file(join(root, path)).text()) as Record<
    string,
    unknown
  >;

/** Source with comments removed, so prose about a rule doesn't trip it. */
const code = async (file: string): Promise<string> =>
  (await Bun.file(join(root, file)).text())
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const overlayFiles = (): string[] =>
  readdirSync(join(root, "src/overlay"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join("src/overlay", f));

describe("package manifest", () => {
  test("defines the scripts CI relies on", async () => {
    const scripts = (await readJson("package.json")).scripts as Record<
      string,
      string
    >;
    for (const name of ["build", "check", "test"]) {
      expect(scripts[name]).toBeString();
    }
  });

  test("every export target exists on disk", async () => {
    const pkg = await readJson("package.json");
    const targets: string[] = [pkg.module as string, pkg.types as string];
    for (const entry of Object.values(pkg.exports as Record<string, unknown>)) {
      if (typeof entry === "string") targets.push(entry);
      else targets.push(...Object.values(entry as Record<string, string>));
    }
    for (const target of targets) {
      expect(existsSync(join(root, target))).toBe(true);
    }
  });
});

describe("browser overlay", () => {
  test("pulls in nothing from bun or the server side", async () => {
    for (const file of [...overlayFiles(), "src/shared.ts", "src/config.ts"]) {
      const source = await code(file);
      expect(source).not.toInclude('from "bun"');
      expect(source).not.toMatch(
        /from "\.\.\/(feedback|store|format|validate|migration|admin)"/,
      );
      expect(source).not.toMatch(/from "node:/);
    }
  });

  test("never writes HTML from a string", async () => {
    // Comments and guest names are untrusted; the overlay only uses textContent.
    for (const file of overlayFiles()) {
      const source = await code(file);
      expect(source).not.toMatch(
        /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/,
      );
    }
  });

  test("bundles for the browser", () => {
    // A subprocess, because the happy-dom preload confuses Bun.build's resolver.
    const run = Bun.spawnSync(
      [
        "bun",
        "build",
        "src/overlay/index.ts",
        "--target",
        "browser",
        "--minify",
      ],
      { cwd: root },
    );
    expect(run.exitCode).toBe(0);
    // A guard against pulling in something large by accident.
    expect(run.stdout.length).toBeLessThan(40_000);
  });
});
