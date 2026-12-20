import { transformPoint } from "@fabcad/assembly";
import { type BodyGeometry, type MeshEdgeGroup, circleAxis, edgePolyline } from "@fabcad/brep";
import {
  type DrawingAnchor,
  type DrawingDimension,
  type EdgeAnchorRef,
  type ResolvedDimension,
  type ResolvedView,
  type ViewContent,
  projectPoint,
  viewToSheet,
} from "@fabcad/drawing";
import { makeEdgeRef, makeVertexRef, resolveEdgeRef, resolveVertexRef, type BodyNames } from "@fabcad/features";
import { type Vec2, type Vec3, cross3, dist2, dot3, len3, norm3, scale3, sub3, add3 } from "@fabcad/geometry";
import type { ViewBody } from "./drawingModel";

/**
 * Where the document meets the drawing: what of the model can be dimensioned in a view, and
 * where the references of a dimension lie on the sheet now. Dimensions keep persistent
 * references (`TopologyRef`) to edges and vertices, never positions, so they follow the model.
 * Pure functions.
 */
export interface NamedGeometry {
  geometry: BodyGeometry;
  names: BodyNames;
}

/** A view with what it shows, ready to map the model onto the sheet. */
export interface ViewContext {
  view: ResolvedView;
  content: ViewContent;
  bodies: ViewBody[];
  models: Record<string, NamedGeometry | undefined>;
}

const place = (body: ViewBody, p: Vec3): Vec3 => (body.matrix ? transformPoint(body.matrix, p) : p);
const turn = (body: ViewBody, v: Vec3): Vec3 =>
  body.matrix ? sub3(transformPoint(body.matrix, v), transformPoint(body.matrix, { x: 0, y: 0, z: 0 })) : v;

const toSheet = (ctx: ViewContext, body: ViewBody, p: Vec3): Vec2 =>
  viewToSheet(ctx.view, ctx.content.center, projectPoint(ctx.view.frame, place(body, p)));

/** How a circular edge is seen: straight on (a circle), from the side (a line), or at a slant. */
function circleAspect(ctx: ViewContext, body: ViewBody, g: BodyGeometry, e: MeshEdgeGroup): "face" | "side" | "slant" | null {
  if (e.curve !== "circle" || !e.center || e.radius === undefined) return null;
  const axis = e.axis ?? circleAxis(g, e);
  if (!axis) return null;
  const along = Math.abs(dot3(norm3(turn(body, axis)), ctx.view.frame.direction));
  return along > 1 - 1e-9 ? "face" : along < 1e-6 ? "side" : "slant";
}

/**
 * Whether a circular edge is part of a whole circle. A circle of a sketch reaches the body as
 * two arcs, so the arcs of the body on the same circle are added up.
 */
function wholeCircle(g: BodyGeometry, e: MeshEdgeGroup): boolean {
  if (e.closed) return true;
  if (e.curve !== "circle" || !e.center || e.radius === undefined) return false;
  const axis = e.axis ?? circleAxis(g, e);
  let length = 0;
  for (const o of g.edges) {
    if (o.curve !== "circle" || !o.center || o.radius === undefined) continue;
    if (Math.abs(o.radius - e.radius) > 1e-6 || len3(sub3(o.center, e.center)) > 1e-6) continue;
    const other = o.axis ?? circleAxis(g, o);
    if (axis && other && Math.abs(dot3(axis, other)) < 1 - 1e-6) continue;
    length += o.length;
  }
  return length >= 2 * Math.PI * e.radius - 1e-4;
}

/** The two points of a circle seen from the side that lie furthest apart in the view. */
function sidePoints(ctx: ViewContext, body: ViewBody, g: BodyGeometry, e: MeshEdgeGroup): [Vec3, Vec3] | null {
  const axis = e.axis ?? circleAxis(g, e);
  if (!axis || !e.center || e.radius === undefined) return null;
  // In the body's own coordinates: the view direction turned back is not needed, because the
  // cross product is taken after placing.
  const n = cross3(norm3(turn(body, axis)), ctx.view.frame.direction);
  if (len3(n) < 1e-9) return null;
  const c = place(body, e.center);
  const r = scale3(norm3(n), e.radius);
  return [add3(c, r), sub3(c, r)];
}

const project = (ctx: ViewContext, placed: Vec3): Vec2 =>
  viewToSheet(ctx.view, ctx.content.center, projectPoint(ctx.view.frame, placed));

// ------------------------------------------------------------------- picking

export type PickTarget =
  | { kind: "point"; viewId: string; anchor: DrawingAnchor; at: Vec2 }
  /**
   * A straight edge, or a circle seen from the side: its two ends. `ref` is set for straight
   * edges, which can also take part in angles and distances measured from the edge.
   */
  | { kind: "line"; viewId: string; anchors: [DrawingAnchor, DrawingAnchor]; a: Vec2; b: Vec2; ref?: EdgeAnchorRef }
  /** A circle or arc seen straight on. */
  | { kind: "circle"; viewId: string; ref: EdgeAnchorRef; center: Vec2; radius: number; full: boolean };

function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2));
  return Math.hypot(p.x - a.x - abx * t, p.y - a.y - aby * t);
}

/**
 * What of a view lies under a point of the sheet, within `tolerance`: a point (vertex, centre
 * of a circle, side of a cylinder) or an edge.
 */
export function pickTarget(ctx: ViewContext, p: Vec2, tolerance: number): PickTarget | null {
  const viewId = ctx.view.view.id;
  let point: PickTarget | null = null;
  let pointD = tolerance;
  let edge: PickTarget | null = null;
  let edgeD = tolerance;
  const tryPoint = (at: Vec2, anchor: () => DrawingAnchor | null): void => {
    const d = dist2(at, p);
    if (d >= pointD) return;
    const a = anchor();
    if (!a) return;
    pointD = d;
    point = { kind: "point", viewId, anchor: a, at };
  };
  for (const body of ctx.bodies) {
    const model = ctx.models[body.bodyId];
    if (!model) continue;
    const g = model.geometry;
    const at = { bodyId: body.bodyId, ...(body.instanceId ? { instanceId: body.instanceId } : {}) };
    const edgeRef = (index: number): EdgeAnchorRef | null => {
      const ref = makeEdgeRef(model, index);
      return ref ? { ...at, edge: ref } : null;
    };
    for (let i = 0; i < g.vertices.length / 3; i++) {
      const v = { x: g.vertices[i * 3]!, y: g.vertices[i * 3 + 1]!, z: g.vertices[i * 3 + 2]! };
      tryPoint(toSheet(ctx, body, v), () => {
        const ref = makeVertexRef(model, body.bodyId, i);
        return ref
          ? { type: "vertex", ...at, vertex: { edges: ref.edges ?? [], index: i, count: g.vertices.length / 3, point: ref.point } }
          : null;
      });
    }
    g.edges.forEach((e, index) => {
      const aspect = circleAspect(ctx, body, g, e);
      if (aspect === "face" && e.center && e.radius !== undefined) {
        const center = toSheet(ctx, body, e.center);
        const radius = e.radius * ctx.view.scale;
        tryPoint(center, () => {
          const ref = edgeRef(index);
          return ref ? { type: "edge", ...ref, at: "center" } : null;
        });
        const points = edgePolyline(g, e).map((q) => toSheet(ctx, body, q));
        let d = Infinity;
        for (let k = 0; k + 1 < points.length; k++) d = Math.min(d, distanceToSegment(p, points[k]!, points[k + 1]!));
        if (d < edgeD) {
          const ref = edgeRef(index);
          if (ref) {
            edgeD = d;
            edge = { kind: "circle", viewId, ref, center, radius, full: wholeCircle(g, e) };
          }
        }
        return;
      }
      if (aspect === "side" && wholeCircle(g, e)) {
        const sides = sidePoints(ctx, body, g, e);
        if (!sides) return;
        const a = project(ctx, sides[0]);
        const b = project(ctx, sides[1]);
        const anchors = (): [DrawingAnchor, DrawingAnchor] | null => {
          const ref = edgeRef(index);
          return ref ? [{ type: "edge", ...ref, at: "side-a" }, { type: "edge", ...ref, at: "side-b" }] : null;
        };
        tryPoint(a, () => anchors()?.[0] ?? null);
        tryPoint(b, () => anchors()?.[1] ?? null);
        const d = distanceToSegment(p, a, b);
        if (d < edgeD) {
          const both = anchors();
          if (both) {
            edgeD = d;
            edge = { kind: "line", viewId, anchors: both, a, b };
          }
        }
        return;
      }
      if (e.curve !== "line") return;
      const a = toSheet(ctx, body, e.from);
      const b = toSheet(ctx, body, e.to);
      // An edge seen end on is a point: its vertices are picked instead.
      if (dist2(a, b) < 1e-6) return;
      const d = distanceToSegment(p, a, b);
      if (d < edgeD) {
        const ref = edgeRef(index);
        if (ref) {
          edgeD = d;
          edge = { kind: "line", viewId, ref, a, b, anchors: [{ type: "edge", ...ref, at: "start" }, { type: "edge", ...ref, at: "end" }] };
        }
      }
    });
  }
  // A point wins when the pointer is about as near to it as to the edge: corners are easy to
  // hit. On a circle the circle itself is nearly always meant (its vertices are only where
  // its arcs join, and a small circle keeps them and its centre within reach of any click on
  // it), so there the point has to be hit closely.
  const found = edge as PickTarget | null;
  const reach = tolerance * (found?.kind === "circle" ? 0.15 : 0.4);
  if (point && found && pointD > edgeD + reach) return found;
  return point ?? edge;
}

// ----------------------------------------------------------------- resolving

function shownBody(ctx: ViewContext, at: { bodyId: string; instanceId?: string }): { body: ViewBody; model: NamedGeometry } | null {
  const body = ctx.bodies.find((b) => b.bodyId === at.bodyId && b.instanceId === at.instanceId);
  const model = ctx.models[at.bodyId];
  return body && model ? { body, model } : null;
}

function resolveEdge(ctx: ViewContext, ref: EdgeAnchorRef): { body: ViewBody; g: BodyGeometry; edge: MeshEdgeGroup } | null {
  const shown = shownBody(ctx, ref);
  if (!shown) return null;
  const found = resolveEdgeRef(ref.edge, shown.model);
  const edge = found ? shown.model.geometry.edges[found.index] : undefined;
  return edge ? { body: shown.body, g: shown.model.geometry, edge } : null;
}

/** Where an anchor lies on the sheet now. Null when what it pointed at is gone. */
export function resolveAnchor(ctx: ViewContext, anchor: DrawingAnchor): Vec2 | null {
  if (anchor.type === "vertex") {
    const shown = shownBody(ctx, anchor);
    if (!shown) return null;
    const p = resolveVertexRef({ type: "vertex", bodyId: anchor.bodyId, ...anchor.vertex }, shown.model);
    return p ? toSheet(ctx, shown.body, p) : null;
  }
  const r = resolveEdge(ctx, anchor);
  if (!r) return null;
  const { body, g, edge } = r;
  switch (anchor.at) {
    case "start":
      return toSheet(ctx, body, edge.from);
    case "end":
      return toSheet(ctx, body, edge.to);
    case "mid":
      return toSheet(ctx, body, edge.midpoint);
    case "center":
      return edge.center ? toSheet(ctx, body, edge.center) : null;
    case "side-a":
    case "side-b": {
      const sides = sidePoints(ctx, body, g, edge);
      return sides ? project(ctx, sides[anchor.at === "side-a" ? 0 : 1]) : null;
    }
  }
}

/** The two ends of a straight edge on the sheet. */
function resolveLine(ctx: ViewContext, ref: EdgeAnchorRef): [Vec2, Vec2] | null {
  const r = resolveEdge(ctx, ref);
  if (!r || r.edge.curve !== "line") return null;
  const a = toSheet(ctx, r.body, r.edge.from);
  const b = toSheet(ctx, r.body, r.edge.to);
  return dist2(a, b) < 1e-6 ? null : [a, b];
}

/**
 * A dimension on the sheet as the model is now. Null when a reference was lost, or the view no
 * longer shows it the way the dimension needs (a circle no longer seen straight on, an edge
 * seen end on).
 */
export function resolveDimension(ctx: ViewContext, d: DrawingDimension): ResolvedDimension | null {
  if (d.type === "linear") {
    const a = resolveAnchor(ctx, d.a);
    const b = resolveAnchor(ctx, d.b);
    // Two points that fall on one another (an edge seen end on) have no distance to show.
    if (!a || !b || dist2(a, b) < 1e-6) return null;
    if (d.orientation !== "perpendicular") return { type: "linear", a, b };
    const line = d.a.type === "edge" ? resolveLine(ctx, d.a) : null;
    return line
      ? { type: "linear", a, b, direction: { x: line[1].x - line[0].x, y: line[1].y - line[0].y }, span: line }
      : null;
  }
  if (d.type === "angle") {
    const a = resolveLine(ctx, d.a);
    const b = resolveLine(ctx, d.b);
    return a && b ? { type: "angle", a, b } : null;
  }
  const r = resolveEdge(ctx, d.edge);
  if (!r || circleAspect(ctx, r.body, r.g, r.edge) !== "face" || !r.edge.center || r.edge.radius === undefined) return null;
  return { type: "circle", center: toSheet(ctx, r.body, r.edge.center), radius: r.edge.radius * ctx.view.scale };
}

/** Centre and half size of bodies as a view sees them, from their bounding boxes. */
export function viewExtent(
  frame: ResolvedView["frame"],
  bodies: readonly ViewBody[],
  models: Record<string, { geometry: BodyGeometry } | undefined>,
): { center: Vec2; halfSize: Vec2 } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const body of bodies) {
    const bounds = models[body.bodyId]?.geometry.bounds;
    if (!bounds) continue;
    for (let i = 0; i < 8; i++) {
      const p = projectPoint(
        frame,
        place(body, {
          x: i & 1 ? bounds.max.x : bounds.min.x,
          y: i & 2 ? bounds.max.y : bounds.min.y,
          z: i & 4 ? bounds.max.z : bounds.min.z,
        }),
      );
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  if (minX > maxX) return { center: { x: 0, y: 0 }, halfSize: { x: 0, y: 0 } };
  return {
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    halfSize: { x: (maxX - minX) / 2, y: (maxY - minY) / 2 },
  };
}
