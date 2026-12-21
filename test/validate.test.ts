import { describe, expect, test } from "bun:test";
import { LIMITS } from "../src/shared";
import {
  readPath,
  validateNewFeedback,
  validateThreadPost,
} from "../src/validate";
import { newFeedback, newGeneral } from "./fixtures";

const errorsFor = (body: unknown) => {
  const result = validateNewFeedback(body);
  return result.ok ? {} : result.errors;
};

describe("validateNewFeedback", () => {
  test("accepts a well-formed item", () => {
    const result = validateNewFeedback(newFeedback({ guestName: "  Sam  " }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.guestName).toBe("Sam");
      expect(result.value.kind).toBe("pin");
      if (result.value.kind === "pin") {
        expect(result.value.shapes).toHaveLength(3);
      }
    }
  });

  test("a body with no kind is a pin, as before general notes", () => {
    const { kind: _k, ...old } = newFeedback();
    const result = validateNewFeedback(old);
    expect(result.ok && result.value.kind).toBe("pin");
  });

  test("accepts a general note with no element at all", () => {
    const result = validateNewFeedback(newGeneral({ guestName: "Sam" }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({
        kind: "general",
        path: "/about",
        viewportWidth: 1280,
        comment: "Can we add an FAQ page before launch?\n\nNo rush.",
        guestName: "Sam",
        captcha: undefined,
      });
    }
  });

  test("a general note drops element fields it was sent", () => {
    const result = validateNewFeedback({
      ...newGeneral(),
      selector: "body",
      shapes: [{ kind: "box", x: 0, y: 0, width: 1, height: 1 }],
    });
    expect(result.ok && "selector" in result.value).toBe(false);
    expect(result.ok && "shapes" in result.value).toBe(false);
  });

  test("a general note still needs its page and a comment", () => {
    const errors = errorsFor(newGeneral({ path: "nope", comment: " " }));
    expect(errors.path).toBeDefined();
    expect(errors.comment).toBeDefined();
  });

  test("refuses an unknown kind", () => {
    expect(errorsFor({ ...newGeneral(), kind: "sticky" }).kind).toBeDefined();
  });

  test("refuses things that aren't objects", () => {
    for (const body of [null, [], "x", 3]) {
      expect(validateNewFeedback(body).ok).toBe(false);
    }
  });

  test("needs a comment, within the limit", () => {
    expect(errorsFor(newFeedback({ comment: "   " })).comment).toBeDefined();
    expect(
      errorsFor(newFeedback({ comment: "x".repeat(LIMITS.comment + 1) }))
        .comment,
    ).toBeDefined();
  });

  test("strips control characters but keeps newlines in comments", () => {
    const result = validateNewFeedback(
      newFeedback({ comment: "line one\u0000\nline\u001b two" }),
    );
    expect(result.ok && result.value.comment).toBe("line one\nline two");
  });

  test("guest names become one clean line", () => {
    const result = validateNewFeedback(
      newFeedback({ guestName: "Sam\n\u0007Smith" }),
    );
    expect(result.ok && result.value.guestName).toBe("Sam Smith");
    expect(
      errorsFor(newFeedback({ guestName: "x".repeat(LIMITS.guestName + 1) }))
        .guestName,
    ).toBeDefined();
  });

  test("anchors are fractions", () => {
    expect(errorsFor(newFeedback({ anchorX: 1.2 })).anchor).toBeDefined();
    expect(errorsFor(newFeedback({ anchorY: -0.1 })).anchor).toBeDefined();
  });

  test("refuses unknown or malformed shapes, and too many", () => {
    const bad = (shapes: unknown) =>
      errorsFor({ ...newFeedback(), shapes }).shapes;
    expect(bad([{ kind: "circle", x: 1, y: 1 }])).toBeDefined();
    expect(
      bad([{ kind: "arrow", x1: 1, y1: 1, x2: "a", y2: 1 }]),
    ).toBeDefined();
    expect(
      bad([{ kind: "box", x: 0, y: 0, width: -1, height: 2 }]),
    ).toBeDefined();
    expect(bad([{ kind: "text", x: 0, y: 0, text: "  " }])).toBeDefined();
    expect(
      bad([{ kind: "arrow", x1: 1e9, y1: 1, x2: 1, y2: 1 }]),
    ).toBeDefined();
    expect(
      bad(
        Array.from({ length: LIMITS.shapes + 1 }, () => ({
          kind: "box",
          x: 0,
          y: 0,
          width: 1,
          height: 1,
        })),
      ),
    ).toBeDefined();
  });

  test("viewport width is a positive whole number", () => {
    expect(
      errorsFor(newFeedback({ viewportWidth: 0 })).viewportWidth,
    ).toBeDefined();
    expect(
      errorsFor(newFeedback({ viewportWidth: 10.5 })).viewportWidth,
    ).toBeDefined();
  });
});

describe("readPath", () => {
  test("accepts page paths only", () => {
    expect(readPath("/")).toBe("/");
    expect(readPath("/admin/users")).toBe("/admin/users");
    for (const bad of [
      "",
      "pricing",
      "//evil.test/x",
      "https://evil.test/",
      "/a b",
      "/a?b=1",
      "/a#b",
      "/a\\b",
      "/a\u0000",
      7,
      null,
    ]) {
      expect(readPath(bad)).toBeNull();
    }
  });
});

describe("validateThreadPost", () => {
  test("a reply, a status, or both; cleaned", () => {
    expect(validateThreadPost({ itemId: 3, body: " Hi\u0007 " })).toEqual({
      ok: true,
      value: {
        itemId: 3,
        body: "Hi",
        status: null,
        guestName: undefined,
        captcha: undefined,
      },
    });
    const both = validateThreadPost({
      itemId: "3",
      body: "No",
      status: "open",
      guestName: " Sam ",
    });
    expect(both.ok && both.value).toMatchObject({
      itemId: 3,
      status: "open",
      guestName: "Sam",
    });
  });

  test("refuses nothing to say, won't fix, a bad id and a long reply", () => {
    const errorsOf = (raw: unknown) => {
      const r = validateThreadPost(raw);
      return r.ok ? null : r.errors;
    };
    expect(errorsOf({ itemId: 1, body: "  " })).toEqual({
      body: "Write a reply.",
    });
    expect(errorsOf({ itemId: 1, status: "wont_fix" })).toHaveProperty(
      "status",
    );
    expect(errorsOf({ itemId: 0, body: "x" })).toHaveProperty("itemId");
    expect(errorsOf({ itemId: 1, body: "x".repeat(5001) })).toHaveProperty(
      "body",
    );
    expect(errorsOf([])).toEqual({ body: "Expected a JSON object." });
  });
});
