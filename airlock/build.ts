// The panel's script and styles, as an app's own build would make them.
import { rm } from "node:fs/promises";

const outdir = "dist/airlock";
await rm(outdir, { recursive: true, force: true });
const built = await Bun.build({
  entrypoints: ["src/overlay/index.ts"],
  target: "browser",
  outdir,
  naming: "feedback.js",
});
if (!built.success) throw new AggregateError(built.logs, "build failed");
await Bun.write(`${outdir}/feedback.css`, Bun.file("src/overlay/overlay.css"));
await Bun.write(`${outdir}/site.css`, Bun.file("airlock/site.css"));
