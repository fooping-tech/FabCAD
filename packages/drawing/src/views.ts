import { type Vec2, type Vec3, add3, cross3, dot3, norm3, scale3, sub3 } from "@fabcad/geometry";
import type { Drawing, DrawingView, ProjectedDirection, ProjectionMethod, ViewOrientation } from "./model";

/**
 * How a view looks at the model: `direction` points from the model to the viewer, `xDir` to
 * the right of the view and `yDir` up. The model's Z axis is up and the front is seen from -Y.
 */
export interface ViewFrame {
  direction: Vec3;
  xDir: Vec3;
  yDir: Vec3;
}

const frame = (direction: Vec3, xDir: Vec3): ViewFrame => {
  const d = norm3(direction);
  const x = norm3(xDir);
  return { direction: d, xDir: x, yDir: cross3(d, x) };
};

/** A frame looking along `direction` that keeps `up` as upright as it can be. */
function uprightFrame(direction: Vec3, up: Vec3): ViewFrame {
  const d = norm3(direction);
  const y = norm3(sub3(up, scale3(d, dot3(up, d))));
  return { direction: d, xDir: cross3(y, d), yDir: y };
}

const X = { x: 1, y: 0, z: 0 };
const Y = { x: 0, y: 1, z: 0 };
const Z = { x: 0, y: 0, z: 1 };
const neg = (v: Vec3): Vec3 => scale3(v, -1);

export function orientationFrame(orientation: ViewOrientation): ViewFrame {
  switch (orientation) {
    case "front":
      return frame(neg(Y), X);
    case "back":
      return frame(Y, neg(X));
    case "top":
      return frame(Z, X);
    case "bottom":
      return frame(neg(Z), X);
    case "right":
      return frame(X, Y);
    case "left":
      return frame(neg(X), neg(Y));
    case "iso":
      return uprightFrame({ x: 1, y: -1, z: 1 }, Z);
  }
}

/** Unit step on the sheet (Y down) towards the side a projected view is placed on. */
export function directionVector(direction: ProjectedDirection): Vec2 {
  return {
    x: direction.includes("left") ? -1 : direction.includes("right") ? 1 : 0,
    y: direction.startsWith("up") ? -1 : direction.startsWith("down") ? 1 : 0,
  };
}

export const isDiagonal = (direction: ProjectedDirection): boolean => direction.includes("-");

/** The side of a view a point of the sheet lies on, measured from the view's centre. */
export function directionTowards(delta: Vec2): ProjectedDirection {
  // Eight sectors of 45°.
  const sector = Math.round(Math.atan2(delta.y, delta.x) / (Math.PI / 4));
  const names: ProjectedDirection[] = [
    "right",
    "down-right",
    "down",
    "down-left",
    "left",
    "up-left",
    "up",
    "up-right",
  ];
  return names[((sector % 8) + 8) % 8]!;
}

/**
 * Frame of a view projected from `parent`. In third angle projection the view on the right
 * shows the model seen from the right, so it is the parent turned a quarter towards that side;
 * first angle projection puts the same view on the opposite side.
 */
export function projectedFrame(
  parent: ViewFrame,
  direction: ProjectedDirection,
  method: ProjectionMethod,
): ViewFrame {
  const step = directionVector(direction);
  const sign = method === "third" ? 1 : -1;
  // Where the viewer moves to, in the parent's right / up.
  const sx = step.x * sign;
  const sy = -step.y * sign;
  if (sx !== 0 && sy !== 0) {
    const towards = add3(parent.direction, add3(scale3(parent.xDir, sx), scale3(parent.yDir, sy)));
    return uprightFrame(towards, parent.yDir);
  }
  if (sx !== 0) return frame(scale3(parent.xDir, sx), scale3(parent.direction, -sx));
  // Above or below: the right of the view stays where it is.
  return frame(scale3(parent.yDir, sy), parent.xDir);
}

export interface ResolvedView {
  view: DrawingView;
  frame: ViewFrame;
  scale: number;
  /** Centre on the sheet, mm, Y down. */
  position: Vec2;
  /** The base view at the end of the chain of parents: it says which bodies are shown. */
  baseId: string;
  bodyIds: string[] | null;
}

/**
 * Frames, scales and positions of all views. Projected views take everything but their place
 * from their parent, and stay level (left / right) or in line (up / down) with it. Views whose
 * chain of parents does not end at a base view are left out.
 */
export function resolveViews(drawing: Drawing): ResolvedView[] {
  const done = new Map<string, ResolvedView | null>();
  const resolve = (view: DrawingView, trail: Set<string>): ResolvedView | null => {
    const known = done.get(view.id);
    if (known !== undefined) return known;
    let out: ResolvedView | null = null;
    if (view.type === "base") {
      out = {
        view,
        frame: orientationFrame(view.orientation),
        scale: view.scale,
        position: view.position,
        baseId: view.id,
        bodyIds: view.bodyIds,
      };
    } else if (!trail.has(view.id)) {
      trail.add(view.id);
      const parentView = drawing.views.find((v) => v.id === view.parentId);
      const parent = parentView ? resolve(parentView, trail) : null;
      if (parent) {
        const step = directionVector(view.direction);
        out = {
          view,
          frame: projectedFrame(parent.frame, view.direction, drawing.projection),
          scale: parent.scale,
          position: {
            x: parent.position.x + (step.x === 0 ? 0 : view.offset.x),
            y: parent.position.y + (step.y === 0 ? 0 : view.offset.y),
          },
          baseId: parent.baseId,
          bodyIds: parent.bodyIds,
        };
      }
    }
    done.set(view.id, out);
    return out;
  };
  return drawing.views.flatMap((v) => resolve(v, new Set()) ?? []);
}

/** A point of the model in the coordinates of a view (mm of the model, Y up). */
export const projectPoint = (f: ViewFrame, p: Vec3): Vec2 => ({ x: dot3(p, f.xDir), y: dot3(p, f.yDir) });

/**
 * Where a point of a view lies on the sheet. `center` is the point of the view (its
 * coordinates) that sits at the view's position: the centre of what it shows.
 */
export const viewToSheet = (view: Pick<ResolvedView, "scale" | "position">, center: Vec2, p: Vec2): Vec2 => ({
  x: view.position.x + (p.x - center.x) * view.scale,
  y: view.position.y - (p.y - center.y) * view.scale,
});

export const sheetToView = (view: Pick<ResolvedView, "scale" | "position">, center: Vec2, p: Vec2): Vec2 => ({
  x: center.x + (p.x - view.position.x) / view.scale,
  y: center.y - (p.y - view.position.y) / view.scale,
});
