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
