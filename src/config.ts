// The FEEDBACK_ENABLED switch. Imports nothing, so a fork's `bundles.ts` (which
// must not reach server code) and its `validateEnv()` can both use it.

type Env = Record<string, string | undefined>;

export const FEEDBACK_ENV_VAR = "FEEDBACK_ENABLED";

/**
 * True only when FEEDBACK_ENABLED is exactly "true". Off by default: unset,
 * empty or "false" all mean off.
 */
export const feedbackEnabled = (env: Env = process.env): boolean =>
  env[FEEDBACK_ENV_VAR] === "true";

/**
 * A problem with FEEDBACK_ENABLED, or null. Same shape as the checkers Billet's
 * `validateEnv()` calls (`(…) => string | null`), so the fork adds one `if`
 * block that logs it and exits.
 *
 * A value that is neither "true" nor "false" is an error rather than "off":
 * someone who typed `FEEDBACK_ENABLED=yes` on staging meant it on, and silently
 * ignoring that is worse than refusing to boot.
 */
export const feedbackEnvProblem = (env: Env = process.env): string | null => {
  const value = env[FEEDBACK_ENV_VAR];
  if (value === undefined || value === "" || value === "false") return null;
  if (value === "true") return null;
  return `${FEEDBACK_ENV_VAR} must be "true" or "false" (got "${value}"). Set it to "true" on staging hosts only.`;
};
