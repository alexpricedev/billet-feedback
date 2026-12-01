import type { FeedbackItem, NewFeedback } from "../src/shared";

export const newFeedback = (
  overrides: Partial<NewFeedback> = {},
): NewFeedback => ({
  path: "/pricing",
  viewportWidth: 1280,
  selector: "main > section:nth-of-type(2) > h2",
  textSnippet: "Simple pricing",
  anchorX: 0.4,
  anchorY: 0.55,
  shapes: [
    { kind: "arrow", x1: -80, y1: -40, x2: 10, y2: 5 },
    { kind: "box", x: -4, y: -4, width: 220, height: 48 },
    { kind: "text", x: -80, y: -50, text: "too big" },
  ],
  lastRect: { x: 100, y: 600, width: 212, height: 40 },
  comment: "The heading wraps badly on tablets.",
  ...overrides,
});

export const item = (overrides: Partial<FeedbackItem> = {}): FeedbackItem => {
  const { captcha: _c, guestName: _g, ...rest } = newFeedback();
  return {
    ...rest,
    id: 12,
    author: { name: "Sam", verified: false },
    status: "open",
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-11-30T10:00:00.000Z",
    editedAt: null,
    ...overrides,
  };
};
