// The browser entry. The fork lists this file in its BUNDLES with
// `inLayout: () => process.env.FEEDBACK_ENABLED === "true"`, so it is only on
// the page when the flag is on.
//
// Imports nothing from "bun" or the server side; test/package.test.ts checks.

import { PATHS } from "../shared";
import { initCopyButtons } from "./copy";
import { initInbox } from "./inbox";
import { mountOverlay } from "./overlay";

export { initCopyButtons } from "./copy";
export { initInbox } from "./inbox";
export { mountOverlay } from "./overlay";

const boot = (): void => {
  initCopyButtons();
  // The admin list is where feedback is read, not written.
  if (window.location.pathname === PATHS.admin) {
    initInbox();
    return;
  }
  mountOverlay();
};

if (
  typeof document !== "undefined" &&
  !(globalThis as { __BF_NO_BOOT__?: boolean }).__BF_NO_BOOT__
) {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
