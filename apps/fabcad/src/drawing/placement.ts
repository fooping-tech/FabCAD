import {
  type DrawingAnchor,
  type DrawingDimension,
  type EdgeAnchorRef,
  type LinearOrientation,
  type ResolvedDimension,
  linearDirection,
  linesApex,
} from "@fabcad/drawing";
import { type Vec2, cross2, dot2, len2, norm2, perp2, sub2 } from "@fabcad/geometry";
import type { PickTarget } from "./anchors";

/**
 * From clicks to dimensions: what the picked geometry is to be dimensioned as, and where a
 * dimension goes for a position of the pointer. Pure functions.
 */

/** A dimension without its place, as the picks decide it. */
export type DimensionDraft =
  | { type: "linear"; a: DrawingAnchor; b: DrawingAnchor; fixed?: LinearOrientation }
  | { type: "diameter" | "radius"; edge: EdgeAnchorRef }
  | { type: "angle"; a: EdgeAnchorRef; b: EdgeAnchorRef };

const parallel = (a: [Vec2, Vec2], b: [Vec2, Vec2]): boolean =>
  Math.abs(cross2(norm2(sub2(a[1], a[0])), norm2(sub2(b[1], b[0])))) < 1e-6;

/** What a single pick can be dimensioned as on its own. */
export function draftOfOne(t: PickTarget): DimensionDraft | null {
  if (t.kind === "circle") return { type: t.full ? "diameter" : "radius", edge: t.ref };
  if (t.kind === "line") return { type: "linear", a: t.anchors[0], b: t.anchors[1] };
  return null;
}

/**
 * What two picks are dimensioned as: the angle between two edges that are not parallel, the
 * distance from a straight edge to a point or a parallel edge, or the distance of two points.
 */
export function draftOfTwo(first: PickTarget, second: PickTarget): DimensionDraft | null {
  if (first.viewId !== second.viewId) return null;
  if (first.kind === "circle" || second.kind === "circle") {
    // A circle stands for its centre.
    const centre = (t: PickTarget): PickTarget =>
      t.kind === "circle" ? { kind: "point", viewId: t.viewId, at: t.center, anchor: { type: "edge", ...t.ref, at: "center" } } : t;
    return draftOfTwo(centre(first), centre(second));
  }
  if (first.kind === "point" && second.kind === "point") {
    return { type: "linear", a: first.anchor, b: second.anchor };
  }
  if (first.kind === "point") return draftOfTwo(second, first);
  // `first` is a line from here on.
  if (first.kind !== "line") return null;
  if (second.kind === "line" && first.ref && second.ref && !parallel([first.a, first.b], [second.a, second.b])) {
    return { type: "angle", a: first.ref, b: second.ref };
  }
  const b = second.kind === "point" ? second.anchor : second.kind === "line" ? second.anchors[0] : null;
  if (!b) return null;
  if (first.ref) return { type: "linear", a: { type: "edge", ...first.ref, at: "mid" }, b, fixed: "perpendicular" };
  return { type: "linear", a: first.anchors[0], b };
}

/**
 * Whether a linear dimension placed at `p` measures across, up or along: across when the
 * pointer is above or below the two points, up when beside them, along otherwise.
 */
export function orientationAt(r: Extract<ResolvedDimension, { type: "linear" }>, p: Vec2): LinearOrientation {
  const dx = Math.abs(r.b.x - r.a.x);
  const dy = Math.abs(r.b.y - r.a.y);
  if (dy < 1e-6) return "horizontal";
  if (dx < 1e-6) return "vertical";
  const insideX = p.x >= Math.min(r.a.x, r.b.x) && p.x <= Math.max(r.a.x, r.b.x);
  const insideY = p.y >= Math.min(r.a.y, r.b.y) && p.y <= Math.max(r.a.y, r.b.y);
  if (insideX && !insideY) return "horizontal";
  if (insideY && !insideX) return "vertical";
  return "aligned";
}

/** The fields that say where a dimension is, for the pointer at `p` on the sheet. */
export function placementAt(
  d: Pick<DrawingDimension, "type"> & { orientation?: LinearOrientation },
  r: ResolvedDimension,
  p: Vec2,
): Partial<DrawingDimension> | null {
  if (d.type === "linear" && r.type === "linear") {
    const orientation = d.orientation ?? orientationAt(r, p);
    const u = linearDirection(r, orientation);
    return { orientation, offset: dot2(sub2(p, r.a), perp2(u)) } as Partial<DrawingDimension>;
  }
  if ((d.type === "diameter" || d.type === "radius") && r.type === "circle") {
    const v = sub2(p, r.center);
    return { angle: Math.atan2(v.y, v.x), length: len2(v) } as Partial<DrawingDimension>;
  }
  if (d.type === "angle" && r.type === "angle") {
    const apex = linesApex(r);
    if (!apex) return null;
    const v = sub2(p, apex);
    return len2(v) < 1e-6 ? null : ({ position: v } as Partial<DrawingDimension>);
  }
  return null;
}
