import { describe, expect, test } from "bun:test";
import {
  feedbackDigestRecipients,
  feedbackEnabled,
  feedbackEnvProblem,
  feedbackPosition,
} from "../src/config";

describe("FEEDBACK_ENABLED", () => {
  test("is off unless exactly true", () => {
    expect(feedbackEnabled({})).toBe(false);
    expect(feedbackEnabled({ FEEDBACK_ENABLED: "" })).toBe(false);
    expect(feedbackEnabled({ FEEDBACK_ENABLED: "false" })).toBe(false);
    expect(feedbackEnabled({ FEEDBACK_ENABLED: "TRUE" })).toBe(false);
    expect(feedbackEnabled({ FEEDBACK_ENABLED: "true" })).toBe(true);
  });

  test("a value that is neither true nor false is a boot error", () => {
    expect(feedbackEnvProblem({})).toBeNull();
    expect(feedbackEnvProblem({ FEEDBACK_ENABLED: "true" })).toBeNull();
    expect(feedbackEnvProblem({ FEEDBACK_ENABLED: "false" })).toBeNull();
    expect(feedbackEnvProblem({ FEEDBACK_ENABLED: "yes" })).toContain(
      'must be "true" or "false"',
    );
  });
});

describe("FEEDBACK_POSITION", () => {
  test("defaults to bottom-right and accepts the five positions", () => {
    expect(feedbackPosition({})).toBe("bottom-right");
    for (const p of [
      "bottom-right",
      "bottom-left",
      "top-right",
      "top-left",
      "bottom-center",
    ]) {
      expect(feedbackPosition({ FEEDBACK_POSITION: p })).toBe(p as never);
      expect(feedbackEnvProblem({ FEEDBACK_POSITION: p })).toBeNull();
    }
  });

  test("an unknown position is a boot error", () => {
    expect(feedbackEnvProblem({ FEEDBACK_POSITION: "middle" })).toContain(
      "FEEDBACK_POSITION must be one of",
    );
    expect(feedbackPosition({ FEEDBACK_POSITION: "middle" })).toBe(
      "bottom-right",
    );
  });
});

describe("FEEDBACK_DIGEST_TO", () => {
  test("is a comma-separated list, empty when unset", () => {
    expect(feedbackDigestRecipients({})).toEqual([]);
    expect(feedbackDigestRecipients({ FEEDBACK_DIGEST_TO: "" })).toEqual([]);
    expect(
      feedbackDigestRecipients({
        FEEDBACK_DIGEST_TO: " a@example.test, b@example.test ,",
      }),
    ).toEqual(["a@example.test", "b@example.test"]);
  });

  test("anything that isn't an address is a boot error", () => {
    expect(
      feedbackEnvProblem({ FEEDBACK_DIGEST_TO: "a@example.test" }),
    ).toBeNull();
    for (const bad of [
      "alex",
      "a@example.test; b@example.test",
      "Alex <a@example.test>",
    ]) {
      expect(feedbackEnvProblem({ FEEDBACK_DIGEST_TO: bad })).toContain(
        "FEEDBACK_DIGEST_TO must be email addresses",
      );
    }
  });
});
