// Pure geometry for the overlay: no DOM access, so it is easy to test.

import type { Rect, Shape } from "../shared";

export interface Point {
  x: number;
  y: number;
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** A click point as fractions (0–1) of the element box. */
export const anchorFractions = (
  click: Point,
  box: Rect,
): { anchorX: number; anchorY: number } => ({
  anchorX: box.width > 0 ? clamp01((click.x - box.x) / box.width) : 0.5,
  anchorY: box.height > 0 ? clamp01((click.y - box.y) / box.height) : 0.5,
});

/** The anchor point back in document coordinates, for the element's current box. */
export const anchorPoint = (
  anchorX: number,
  anchorY: number,
  box: Rect,
): Point => ({
  x: box.x + anchorX * box.width,
  y: box.y + anchorY * box.height,
});

/** A shape drawn in document coordinates, re-expressed relative to `origin`. */
export const toRelative = (shape: Shape, origin: Point): Shape => {
  switch (shape.kind) {
    case "arrow":
      return {
        kind: "arrow",
        x1: round1(shape.x1 - origin.x),
        y1: round1(shape.y1 - origin.y),
        x2: round1(shape.x2 - origin.x),
        y2: round1(shape.y2 - origin.y),
      };
    case "box":
      return {
        kind: "box",
        x: round1(shape.x - origin.x),
        y: round1(shape.y - origin.y),
        width: round1(shape.width),
        height: round1(shape.height),
      };
    case "text":
      return {
        kind: "text",
        x: round1(shape.x - origin.x),
        y: round1(shape.y - origin.y),
        text: shape.text,
      };
  }
};

/** The inverse of `toRelative`: a stored shape placed on the element's current box. */
export const toAbsolute = (shape: Shape, origin: Point): Shape => {
  switch (shape.kind) {
    case "arrow":
      return {
        ...shape,
        x1: shape.x1 + origin.x,
        y1: shape.y1 + origin.y,
        x2: shape.x2 + origin.x,
        y2: shape.y2 + origin.y,
      };
    case "box":
      return { ...shape, x: shape.x + origin.x, y: shape.y + origin.y };
    case "text":
      return { ...shape, x: shape.x + origin.x, y: shape.y + origin.y };
  }
};

/** A box from two drag corners, whichever way the drag went. */
export const boxFromDrag = (a: Point, b: Point): Shape => ({
  kind: "box",
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(b.x - a.x),
  height: Math.abs(b.y - a.y),
});

/** The two back corners of an arrowhead at (x2, y2), as an SVG points string. */
export const arrowHead = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  size = 12,
): string => {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 7;
  const left = {
    x: x2 - size * Math.cos(angle - spread),
    y: y2 - size * Math.sin(angle - spread),
  };
  const right = {
    x: x2 - size * Math.cos(angle + spread),
    y: y2 - size * Math.sin(angle + spread),
  };
  const f = (n: number) => round1(n).toString();
  return `${f(x2)},${f(y2)} ${f(left.x)},${f(left.y)} ${f(right.x)},${f(right.y)}`;
};

/** Drags shorter than this are treated as a click and not kept as a shape. */
export const MIN_DRAG = 6;

export const isTooSmall = (shape: Shape): boolean => {
  if (shape.kind === "arrow") {
    return Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) < MIN_DRAG;
  }
  if (shape.kind === "box") {
    return shape.width < MIN_DRAG || shape.height < MIN_DRAG;
  }
  return false;
};

/** A shape shifted by (dx, dy): how a dragged drawing moves. */
export const translateShape = (shape: Shape, dx: number, dy: number): Shape => {
  switch (shape.kind) {
    case "arrow":
      return {
        ...shape,
        x1: round1(shape.x1 + dx),
        y1: round1(shape.y1 + dy),
        x2: round1(shape.x2 + dx),
        y2: round1(shape.y2 + dy),
      };
    case "box":
      return { ...shape, x: round1(shape.x + dx), y: round1(shape.y + dy) };
    case "text":
      return { ...shape, x: round1(shape.x + dx), y: round1(shape.y + dy) };
  }
};

/** The grab points on a selected drawing: an arrow's ends, a box's corners. */
export type ResizeHandle = "start" | "end" | "nw" | "ne" | "sw" | "se";

/** The handles a shape has, and where each one sits. Text has none. */
export const resizeHandles = (
  shape: Shape,
): { handle: ResizeHandle; at: Point }[] => {
  if (shape.kind === "arrow") {
    return [
      { handle: "start", at: { x: shape.x1, y: shape.y1 } },
      { handle: "end", at: { x: shape.x2, y: shape.y2 } },
    ];
  }
  if (shape.kind === "box") {
    const right = shape.x + shape.width;
    const bottom = shape.y + shape.height;
    return [
      { handle: "nw", at: { x: shape.x, y: shape.y } },
      { handle: "ne", at: { x: right, y: shape.y } },
      { handle: "sw", at: { x: shape.x, y: bottom } },
      { handle: "se", at: { x: right, y: bottom } },
    ];
  }
  return [];
};

/**
 * The shape after dragging one of its handles by (dx, dy). An arrow's end
 * moves on its own; a box's corner moves while the opposite corner stays put,
 * and dragging past it flips the box rather than giving it a negative size.
 */
export const resizeShape = (
  shape: Shape,
  handle: ResizeHandle,
  dx: number,
  dy: number,
): Shape => {
  if (shape.kind === "arrow") {
    return handle === "start"
      ? { ...shape, x1: round1(shape.x1 + dx), y1: round1(shape.y1 + dy) }
      : handle === "end"
        ? { ...shape, x2: round1(shape.x2 + dx), y2: round1(shape.y2 + dy) }
        : shape;
  }
  if (shape.kind === "box") {
    const left = shape.x;
    const top = shape.y;
    const right = shape.x + shape.width;
    const bottom = shape.y + shape.height;
    // The dragged corner, and the one diagonally opposite that stays put.
    const corners: Record<string, [Point, Point]> = {
      nw: [
        { x: left + dx, y: top + dy },
        { x: right, y: bottom },
      ],
      ne: [
        { x: right + dx, y: top + dy },
        { x: left, y: bottom },
      ],
      sw: [
        { x: left + dx, y: bottom + dy },
        { x: right, y: top },
      ],
      se: [
        { x: right + dx, y: bottom + dy },
        { x: left, y: top },
      ],
    };
    const pair = corners[handle];
    if (!pair) return shape;
    const [moved, fixed] = pair;
    const box = boxFromDrag(fixed, moved);
    return box.kind === "box"
      ? {
          kind: "box",
          x: round1(box.x),
          y: round1(box.y),
          width: round1(box.width),
          height: round1(box.height),
        }
      : shape;
  }
  return shape;
};
