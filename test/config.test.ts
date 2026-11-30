import { describe, expect, test } from "bun:test";
import { feedbackEnabled, feedbackEnvProblem } from "../src/config";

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
