import type {
  GeneralItem,
  NewFeedback,
  PinItem,
  PinTarget,
} from "../src/shared";

type NewPin = Extract<NewFeedback, PinTarget>;
type NewGeneral = Extract<NewFeedback, { kind: "general" }>;

export const newFeedback = (overrides: Partial<NewPin> = {}): NewPin => ({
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

export const newGeneral = (
  overrides: Partial<NewGeneral> = {},
): NewGeneral => ({
  kind: "general",
  path: "/about",
  viewportWidth: 1280,
  comment: "Can we add an FAQ page before launch?\n\nNo rush.",
  ...overrides,
});

const itemMeta = {
  id: 12,
  author: { name: "Sam", verified: false },
  status: "open" as const,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
  editedAt: null,
  closedAt: null,
  lastActivityAt: "2026-11-30T10:00:00.000Z",
};

export const item = (overrides: Partial<PinItem> = {}): PinItem => {
  const { captcha: _c, guestName: _g, kind: _k, ...rest } = newFeedback();
  return { ...rest, ...itemMeta, kind: "pin", ...overrides };
};

export const generalItem = (
  overrides: Partial<GeneralItem> = {},
): GeneralItem => {
  const { captcha: _c, guestName: _g, ...rest } = newGeneral();
  return { ...rest, ...itemMeta, id: 13, ...overrides };
};
