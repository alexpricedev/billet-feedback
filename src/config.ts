// The FEEDBACK_ENABLED switch, FEEDBACK_POSITION and FEEDBACK_DIGEST_TO. Imports only the
// dependency-free shared constants, so a fork's layout and its `validateEnv()`
// can both use it without reaching server code.

import {
  DEFAULT_POSITION,
  type FeedbackPosition,
  isPosition,
  POSITIONS,
} from "./shared";

export { POSITION_META } from "./shared";

type Env = Record<string, string | undefined>;

export const FEEDBACK_ENV_VAR = "FEEDBACK_ENABLED";
export const POSITION_ENV_VAR = "FEEDBACK_POSITION";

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
  if (
    value !== undefined &&
    value !== "" &&
    value !== "false" &&
    value !== "true"
  ) {
    return `${FEEDBACK_ENV_VAR} must be "true" or "false" (got "${value}"). Set it to "true" on staging hosts only.`;
  }
  const position = env[POSITION_ENV_VAR];
  if (position !== undefined && position !== "" && !isPosition(position)) {
    return `${POSITION_ENV_VAR} must be one of ${POSITIONS.join(", ")} (got "${position}").`;
  }
  const bad = splitRecipients(env[DIGEST_TO_ENV_VAR]).find(
    (address) => !LOOKS_LIKE_EMAIL.test(address),
  );
  if (bad !== undefined) {
    return `${DIGEST_TO_ENV_VAR} must be email addresses separated by commas (got "${bad}").`;
  }
  return null;
};

export const DIGEST_TO_ENV_VAR = "FEEDBACK_DIGEST_TO";

// Catches typos and a stray name or semicolon, not RFC 5322: the provider is
// the real judge of an address.
const LOOKS_LIKE_EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export const looksLikeEmail = (value: string): boolean =>
  LOOKS_LIKE_EMAIL.test(value);

const splitRecipients = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

/**
 * Who gets the daily digest: FEEDBACK_DIGEST_TO, split on commas. Empty when
 * it is unset, which turns the digest off.
 */
export const feedbackDigestRecipients = (env: Env = process.env): string[] =>
  splitRecipients(env[DIGEST_TO_ENV_VAR]).filter((address) =>
    LOOKS_LIKE_EMAIL.test(address),
  );

/**
 * Where the Feedback button sits: FEEDBACK_POSITION, or bottom-right when it
 * is unset. `feedbackEnvProblem` stops boot on an unknown value, so the
 * fallback here only matters in tests and tools that skip validation.
 */
export const feedbackPosition = (env: Env = process.env): FeedbackPosition => {
  const value = env[POSITION_ENV_VAR];
  return isPosition(value) ? value : DEFAULT_POSITION;
};
