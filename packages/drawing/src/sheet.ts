import { type Vec2, add2, cross2, dist2, dot2, len2, norm2, perp2, scale2, sub2 } from "@fabcad/geometry";
import {
  type Drawing,
  type DrawingDimension,
  type LinearOrientation,
  scaleLabel,
  sheetExtent,
} from "./model";
import { type ResolvedView, resolveViews, viewToSheet } from "./views";

/**
 * The drawn sheet: everything on it as lines, arcs, filled arrowheads and text, in mm from the
 * top left corner with Y down. The preview and every export (SVG, DXF, print) are made from
 * this one description, so they cannot differ.
 */
export type LineStyle = "visible" | "hidden" | "tangent" | "dimension" | "frame" | "thin";

/** Arcs: a point is `center + radius · (cos a, sin a)` on the sheet (Y down). */
export type SheetShape =
  | { type: "line"; a: Vec2; b: Vec2 }
  | { type: "arc"; center: Vec2; radius: number; startAngle: number; sweep: number }
  | { type: "polyline"; points: Vec2[]; closed?: boolean };

export interface ItemOwner {
  type: "view" | "dimension";
  id: string;
}

export type DrawingItem =
  | { kind: "stroke"; style: LineStyle; shape: SheetShape; owner?: ItemOwner }
  | { kind: "fill"; points: Vec2[]; owner?: ItemOwner }
  | {
      kind: "text";
      /** Point of the baseline the text is aligned at. */
      position: Vec2;
      text: string;
      /** Font size, mm. */
      size: number;
      align: "start" | "middle" | "end";
      /** Degrees, clockwise on the sheet, about `position`. */
      rotation: number;
      owner?: ItemOwner;
    };

export interface SheetBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface DrawingGeometry {
  width: number;
  height: number;
  items: DrawingItem[];
  /** Where each view lies, for picking it and for marking the selected one. */
  views: { id: string; bounds: SheetBounds }[];
}

/** A projected curve in the coordinates of a view (mm of the model, Y up). */
export type ViewCurve =
  | { type: "line"; a: Vec2; b: Vec2 }
  | { type: "arc"; center: Vec2; radius: number; startAngle: number; sweep: number }
  | { type: "polyline"; points: Vec2[] };

export interface ViewEdges {
  visible: ViewCurve[];
  tangent: ViewCurve[];
  hidden: ViewCurve[];
}

/**
 * The edges without the hidden ones that lie exactly under a visible one (the lower edges of a
 * plate seen from above): drawn, they would only put dashes under the solid line, and a second
 * line into the exported file. Lines under lines and arcs under arcs of the same circle are
 * found; a hidden curve that is covered only in part is kept whole.
 */
export function withoutCoveredHidden(edges: ViewEdges, tolerance = 1e-4): ViewEdges {
  const visible = [...edges.visible, ...edges.tangent];
  const onSegment = (p: Vec2, a: Vec2, b: Vec2): boolean => distanceToSegment(p, a, b) <= tolerance;
  const turnTo = (c: Extract<ViewCurve, { type: "arc" }>, angle: number): number => {
    const t = (((angle - c.startAngle) * Math.sign(c.sweep || 1)) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    return t;
  };
  const covered = (h: ViewCurve): boolean =>
    visible.some((v) => {
      if (h.type === "line" && v.type === "line") return onSegment(h.a, v.a, v.b) && onSegment(h.b, v.a, v.b);
      if (h.type === "arc" && v.type === "arc") {
        if (dist2(h.center, v.center) > tolerance || Math.abs(h.radius - v.radius) > tolerance) return false;
        if (Math.abs(v.sweep) >= 2 * Math.PI - 1e-9) return true;
        const slack = tolerance / Math.max(v.radius, tolerance);
        const within = (angle: number): boolean => {
          const t = turnTo(v, angle);
          return t <= Math.abs(v.sweep) + slack || t >= 2 * Math.PI - slack;
        };
        return (
          Math.abs(h.sweep) <= Math.abs(v.sweep) + slack &&
          within(h.startAngle) &&
          within(h.startAngle + h.sweep / 2) &&
          within(h.startAngle + h.sweep)
        );
      }
      return false;
    });
  return { ...edges, hidden: edges.hidden.filter((h) => !covered(h)) };
}

/** What a view shows, in its own coordinates. */
export interface ViewContent {
  /** The point that sits at the view's position on the sheet: the centre of the bodies. */
  center: Vec2;
  /** Half the width and height of the bodies as the view sees them. */
  halfSize: Vec2;
  /** Null while the projection is being computed. */
  edges: ViewEdges | null;
}

/**
 * A dimension with its references found, on the sheet. For "perpendicular" linear dimensions
 * `direction` is the direction of the edge the distance is measured from and `span` its two
 * ends: the extension line starts at the end of the edge, not in the middle of it.
 */
export type ResolvedDimension =
  | { type: "linear"; a: Vec2; b: Vec2; direction?: Vec2; span?: [Vec2, Vec2] }
  | { type: "circle"; center: Vec2; radius: number }
  | { type: "angle"; a: [Vec2, Vec2]; b: [Vec2, Vec2] };

export const MARGIN = 10;
export const DIMENSION_TEXT = 3.5;
const ARROW_LENGTH = 3;
const ARROW_HALF_WIDTH = 0.5;
const EXTENSION_GAP = 1;
const EXTENSION_PAST = 1.5;
const TEXT_GAP = 0.8;

/** A value as it is written: rounded, without trailing zeros. */
export function formatValue(value: number, decimals: number): string {
  const text = value.toFixed(decimals);
  const trimmed = text.includes(".") ? text.replace(/\.?0+$/, "") : text;
  return trimmed === "-0" ? "0" : trimmed;
}

function arrow(tip: Vec2, towards: Vec2, owner: ItemOwner | undefined): DrawingItem {
  const d = norm2(towards);
  const back = sub2(tip, scale2(d, ARROW_LENGTH));
  const n = scale2(perp2(d), ARROW_HALF_WIDTH);
  return { kind: "fill", points: [tip, add2(back, n), sub2(back, n)], ...(owner ? { owner } : {}) };
}

const stroke = (shape: SheetShape, style: LineStyle, owner?: ItemOwner): DrawingItem => ({
  kind: "stroke",
  style,
  shape,
  ...(owner ? { owner } : {}),
});

/** Rotation (degrees) at which text along `u` reads from the bottom or the right of the sheet. */
function readableRotation(u: Vec2): number {
  let deg = (Math.atan2(u.y, u.x) * 180) / Math.PI;
  if (deg > 90 + 1e-6) deg -= 180;
  if (deg <= -90 + 1e-6) deg += 180;
  // Vertical text reads from the bottom up.
  return Math.abs(deg - 90) < 1e-6 ? -90 : deg;
}

/** Text along a line, centred at `at` and lifted off the line. */
function textAlong(at: Vec2, u: Vec2, text: string, owner: ItemOwner | undefined): DrawingItem {
  const rotation = readableRotation(u);
  const r = (rotation * Math.PI) / 180;
  // "Up" of the rotated text on the sheet.
  const up = { x: Math.sin(r), y: -Math.cos(r) };
  return {
    kind: "text",
    position: add2(at, scale2(up, TEXT_GAP)),
    text,
    size: DIMENSION_TEXT,
    align: "middle",
    rotation,
    ...(owner ? { owner } : {}),
  };
}

/** The direction a linear dimension measures along, on the sheet. */
export function linearDirection(
  r: Extract<ResolvedDimension, { type: "linear" }>,
  orientation: LinearOrientation,
): Vec2 {
  if (orientation === "horizontal") return { x: 1, y: 0 };
  if (orientation === "vertical") return { x: 0, y: 1 };
  if (orientation === "perpendicular" && r.direction && len2(r.direction) > 1e-9) return perp2(norm2(r.direction));
  const d = sub2(r.b, r.a);
  return len2(d) > 1e-9 ? norm2(d) : { x: 1, y: 0 };
}

/** What a dimension measures, in mm of the model or in degrees. Null when it measures nothing. */
export function dimensionValue(d: DrawingDimension, r: ResolvedDimension, scale: number): number | null {
  if (d.type === "linear" && r.type === "linear") {
    return Math.abs(dot2(sub2(r.b, r.a), linearDirection(r, d.orientation))) / scale;
  }
  if ((d.type === "diameter" || d.type === "radius") && r.type === "circle") {
    return ((d.type === "diameter" ? 2 : 1) * r.radius) / scale;
  }
  if (d.type === "angle" && r.type === "angle") {
    const rays = angleRays(r, d.position);
    return rays ? (Math.acos(Math.max(-1, Math.min(1, dot2(rays.ra, rays.rb)))) * 180) / Math.PI : null;
  }
  return null;
}

export function dimensionText(d: DrawingDimension, r: ResolvedDimension, scale: number, decimals: number): string {
  const value = dimensionValue(d, r, scale);
  if (value === null) return "?";
  const text = formatValue(value, decimals);
  return d.type === "diameter" ? `Ø${text}` : d.type === "radius" ? `R${text}` : d.type === "angle" ? `${text}°` : text;
}

/** Where the two lines of an angle dimension meet. Null for parallel lines. */
export function linesApex(r: Extract<ResolvedDimension, { type: "angle" }>): Vec2 | null {
  return angleRays(r, { x: 1, y: 0 })?.apex ?? null;
}

/** The two rays from where the lines meet that enclose `position`. */
function angleRays(
  r: Extract<ResolvedDimension, { type: "angle" }>,
  position: Vec2,
): { apex: Vec2; ra: Vec2; rb: Vec2 } | null {
  const da = norm2(sub2(r.a[1], r.a[0]));
  const db = norm2(sub2(r.b[1], r.b[0]));
  const det = cross2(da, db);
  if (Math.abs(det) < 1e-9) return null;
  const t = cross2(sub2(r.b[0], r.a[0]), db) / det;
  const apex = add2(r.a[0], scale2(da, t));
  // position = alpha · da + beta · db
  const alpha = cross2(position, db) / det;
  const beta = cross2(da, position) / det;
  return { apex, ra: scale2(da, alpha < 0 ? -1 : 1), rb: scale2(db, beta < 0 ? -1 : 1) };
}

/** Lines, arrowheads and text of one dimension. Empty when it cannot be drawn. */
export function dimensionItems(
  d: DrawingDimension,
  r: ResolvedDimension,
  scale: number,
  decimals: number,
  owner: ItemOwner | undefined = { type: "dimension", id: d.id },
): DrawingItem[] {
  const text = dimensionText(d, r, scale, decimals);
  const items: DrawingItem[] = [];
  const line = (a: Vec2, b: Vec2): void => {
    if (dist2(a, b) > 1e-9) items.push(stroke({ type: "line", a, b }, "dimension", owner));
  };

  if (d.type === "linear" && r.type === "linear") {
    const u = linearDirection(r, d.orientation);
    const n = perp2(u);
    const footA = add2(r.a, scale2(n, d.offset));
    const footB = add2(footA, scale2(u, dot2(sub2(r.b, r.a), u)));
    // A distance measured from an edge: where the dimension line meets the edge itself no
    // extension line is needed, and beyond its ends the line starts at the nearer end.
    let fromA: Vec2 | null = r.a;
    if (d.orientation === "perpendicular" && r.span) {
      const t = r.span.map((q) => dot2(sub2(q, footA), n));
      if (Math.min(...t) <= 0 && Math.max(...t) >= 0) fromA = null;
      else fromA = Math.abs(t[0]!) < Math.abs(t[1]!) ? r.span[0] : r.span[1];
    }
    for (const [from, foot] of [
      [fromA, footA],
      [r.b, footB],
    ] as const) {
      if (!from) continue;
      const gap = dist2(from, foot);
      if (gap < 1e-9) continue;
      const dir = norm2(sub2(foot, from));
      line(add2(from, scale2(dir, Math.min(EXTENSION_GAP, gap))), add2(foot, scale2(dir, EXTENSION_PAST)));
    }
    const span = dist2(footA, footB);
    const along = span > 1e-9 ? norm2(sub2(footB, footA)) : u;
    if (span >= 2.5 * ARROW_LENGTH) {
      line(footA, footB);
      items.push(arrow(footA, scale2(along, -1), owner), arrow(footB, along, owner));
    } else {
      // No room between the feet: the arrows point inwards from outside.
      const tail = ARROW_LENGTH * 2;
      line(sub2(footA, scale2(along, tail)), add2(footB, scale2(along, tail)));
      items.push(arrow(footA, along, owner), arrow(footB, scale2(along, -1), owner));
    }
    items.push(textAlong(scale2(add2(footA, footB), 0.5), along, text, owner));
    return items;
  }

  if ((d.type === "diameter" || d.type === "radius") && r.type === "circle") {
    const dir = { x: Math.cos(d.angle), y: Math.sin(d.angle) };
    const on = add2(r.center, scale2(dir, r.radius));
    const opposite = sub2(r.center, scale2(dir, r.radius));
    const end = add2(r.center, scale2(dir, d.length));
    const outside = d.length > r.radius + 1e-6;
    const from = d.type === "diameter" ? opposite : r.center;
    line(from, outside ? end : on);
    items.push(arrow(on, dir, owner));
    if (d.type === "diameter") items.push(arrow(opposite, scale2(dir, -1), owner));
    if (outside) {
      // A short level shelf, then the text.
      const side = dir.x < 0 ? -1 : 1;
      const shelf = add2(end, { x: side * 2, y: 0 });
      line(end, shelf);
      items.push({
        kind: "text",
        position: { x: shelf.x + side * 0.8, y: shelf.y + DIMENSION_TEXT * 0.35 },
        text,
        size: DIMENSION_TEXT,
        align: side > 0 ? "start" : "end",
        rotation: 0,
        ...(owner ? { owner } : {}),
      });
    } else {
      items.push(textAlong(end, dir, text, owner));
    }
    return items;
  }

  if (d.type === "angle" && r.type === "angle") {
    const rays = angleRays(r, d.position);
    const radius = len2(d.position);
    if (!rays || radius < 1e-6) return [];
    const { apex, ra, rb } = rays;
    const start = Math.atan2(ra.y, ra.x);
    let sweep = Math.atan2(rb.y, rb.x) - start;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    items.push(stroke({ type: "arc", center: apex, radius, startAngle: start, sweep }, "dimension", owner));
    const turn = sweep >= 0 ? 1 : -1;
    const ends: [Vec2, Vec2, [Vec2, Vec2]][] = [
      [ra, scale2(perp2(ra), -turn), r.a],
      [rb, scale2(perp2(rb), turn), r.b],
    ];
    for (const [ray, tangent, segment] of ends) {
      const p = add2(apex, scale2(ray, radius));
      if (Math.abs(sweep) * radius >= 2.5 * ARROW_LENGTH) items.push(arrow(p, tangent, owner));
      // Lengthen the edge up to the arc where the arc lies beyond its end.
      const along = segment.map((q) => dot2(sub2(q, apex), ray));
      const far = Math.max(...along);
      const near = Math.min(...along);
      if (radius > far + 1e-6) {
        line(add2(apex, scale2(ray, Math.max(far, 0) + EXTENSION_GAP)), add2(p, scale2(ray, EXTENSION_PAST)));
      } else if (radius < near - 1e-6) {
        line(add2(apex, scale2(ray, near - EXTENSION_GAP)), sub2(p, scale2(ray, EXTENSION_PAST)));
      }
    }
    const mid = start + sweep / 2;
    const out = { x: Math.cos(mid), y: Math.sin(mid) };
    const at = add2(apex, scale2(out, radius + TEXT_GAP + DIMENSION_TEXT * 0.5));
    items.push({
      kind: "text",
      position: { x: at.x, y: at.y + DIMENSION_TEXT * 0.35 },
      text,
      size: DIMENSION_TEXT,
      align: "middle",
      rotation: 0,
      ...(owner ? { owner } : {}),
    });
    return items;
  }
  return [];
}

// --------------------------------------------------------------------- views

function curveToSheet(view: ResolvedView, center: Vec2, c: ViewCurve): SheetShape {
  const map = (p: Vec2): Vec2 => viewToSheet(view, center, p);
  if (c.type === "line") return { type: "line", a: map(c.a), b: map(c.b) };
  if (c.type === "polyline") return { type: "polyline", points: c.points.map(map) };
  // Y is turned over on the way to the sheet, and with it the sense of rotation.
  return {
    type: "arc",
    center: map(c.center),
    radius: c.radius * view.scale,
    startAngle: -c.startAngle,
    sweep: -c.sweep,
  };
}

export function viewBounds(view: ResolvedView, content: ViewContent): SheetBounds {
  const w = Math.max(content.halfSize.x * view.scale, 2);
  const h = Math.max(content.halfSize.y * view.scale, 2);
  return {
    minX: view.position.x - w,
    minY: view.position.y - h,
    maxX: view.position.x + w,
    maxY: view.position.y + h,
  };
}

function viewItems(view: ResolvedView, content: ViewContent): DrawingItem[] {
  const owner: ItemOwner = { type: "view", id: view.view.id };
  const edges = content.edges;
  if (!edges) return [];
  const items: DrawingItem[] = [];
  // Hidden lines first, so that visible ones are drawn over them.
  if (view.view.hidden) for (const c of edges.hidden) items.push(stroke(curveToSheet(view, content.center, c), "hidden", owner));
  if (view.view.tangent) for (const c of edges.tangent) items.push(stroke(curveToSheet(view, content.center, c), "tangent", owner));
  for (const c of edges.visible) items.push(stroke(curveToSheet(view, content.center, c), "visible", owner));
  return items;
}

// --------------------------------------------------------------- title block

export const TITLE_BLOCK = { width: 170, height: 21 };

function titleBlockItems(drawing: Drawing, width: number, height: number, fallbackTitle: string): DrawingItem[] {
  const items: DrawingItem[] = [];
  const x1 = width - MARGIN;
  const y1 = height - MARGIN;
  const x0 = x1 - Math.min(TITLE_BLOCK.width, width - 2 * MARGIN);
  const y0 = y1 - TITLE_BLOCK.height;
  const rowY = y0 + 12;
  const w = x1 - x0;
  const line = (ax: number, ay: number, bx: number, by: number, style: LineStyle = "thin"): void => {
    items.push(stroke({ type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } }, style));
  };
  const label = (x: number, y: number, text: string): void => {
    items.push({ kind: "text", position: { x: x + 1.2, y: y + 2.8 }, text, size: 1.8, align: "start", rotation: 0 });
  };
  const value = (x: number, y: number, text: string, size: number): void => {
    if (text) items.push({ kind: "text", position: { x: x + 1.5, y }, text, size, align: "start", rotation: 0 });
  };
  line(x0, y0, x1, y0, "frame");
  line(x0, y0, x0, y1, "frame");
  line(x0, rowY, x1, rowY);
  // Upper row: title and drawing number.
  const numberX = x0 + w * 0.65;
  line(numberX, y0, numberX, rowY);
  label(x0, y0, "TITLE");
  value(x0, rowY - 2.6, drawing.titleBlock.title || fallbackTitle, 5);
  label(numberX, y0, "DWG NO.");
  value(numberX, rowY - 2.6, drawing.titleBlock.number, 4);
  // Lower row.
  const base = drawing.views.find((v) => v.type === "base");
  const cells: [number, string, string][] = [
    [0.3, "DRAWN", drawing.titleBlock.author],
    [0.2, "DATE", drawing.titleBlock.date],
    [0.14, "SCALE", base?.type === "base" ? scaleLabel(base.scale) : ""],
    [0.1, "SIZE", drawing.size],
    [0.26, "PROJECTION · UNIT", `${drawing.projection === "third" ? "3RD ANGLE" : "1ST ANGLE"} · mm`],
  ];
  let x = x0;
  for (const [share, name, text] of cells) {
    if (x > x0) line(x, rowY, x, y1);
    label(x, rowY, name);
    value(x, y1 - 1.8, text, 3);
    x += w * share;
  }
  return items;
}

// --------------------------------------------------------------------- sheet

export interface DrawingInput {
  /** By view id. Views without an entry are not drawn. */
  views: Record<string, ViewContent | undefined>;
  /** By dimension id. Null or missing: the reference was lost; the dimension is not drawn. */
  dimensions: Record<string, ResolvedDimension | null | undefined>;
  /** Title when the title block has none: the name of the document. */
  title: string;
}

export function buildDrawingGeometry(drawing: Drawing, input: DrawingInput): DrawingGeometry {
  const { width, height } = sheetExtent(drawing);
  const items: DrawingItem[] = [];
  items.push(
    stroke(
      {
        type: "polyline",
        closed: true,
        points: [
          { x: MARGIN, y: MARGIN },
          { x: width - MARGIN, y: MARGIN },
          { x: width - MARGIN, y: height - MARGIN },
          { x: MARGIN, y: height - MARGIN },
        ],
      },
      "frame",
    ),
  );
  items.push(...titleBlockItems(drawing, width, height, input.title));
  const resolved = resolveViews(drawing);
  const views: DrawingGeometry["views"] = [];
  for (const view of resolved) {
    const content = input.views[view.view.id];
    if (!content) continue;
    views.push({ id: view.view.id, bounds: viewBounds(view, content) });
    items.push(...viewItems(view, content));
  }
  for (const d of drawing.dimensions) {
    const r = input.dimensions[d.id];
    const view = resolved.find((v) => v.view.id === d.viewId);
    if (r && view) items.push(...dimensionItems(d, r, view.scale, drawing.decimals));
  }
  return { width, height, items, views };
}

// ------------------------------------------------------------------- picking

function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub2(b, a);
  const l2 = dot2(ab, ab);
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, dot2(sub2(p, a), ab) / l2));
  return dist2(p, add2(a, scale2(ab, t)));
}

export function distanceToShape(shape: SheetShape, p: Vec2): number {
  if (shape.type === "line") return distanceToSegment(p, shape.a, shape.b);
  if (shape.type === "polyline") {
    let best = Infinity;
    const n = shape.points.length;
    for (let i = 0; i + 1 < n + (shape.closed ? 1 : 0); i++) {
      best = Math.min(best, distanceToSegment(p, shape.points[i]!, shape.points[(i + 1) % n]!));
    }
    return best;
  }
  const d = sub2(p, shape.center);
  let turn = Math.atan2(d.y, d.x) - shape.startAngle;
  if (shape.sweep < 0) turn = -turn;
  turn = ((turn % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (turn <= Math.abs(shape.sweep) + 1e-9) return Math.abs(len2(d) - shape.radius);
  const end = shape.startAngle + shape.sweep;
  return Math.min(
    dist2(p, add2(shape.center, { x: shape.radius * Math.cos(shape.startAngle), y: shape.radius * Math.sin(shape.startAngle) })),
    dist2(p, add2(shape.center, { x: shape.radius * Math.cos(end), y: shape.radius * Math.sin(end) })),
  );
}

/** Distance from a point to an item; 0 inside the (estimated) box of a text. */
export function distanceToItem(item: DrawingItem, p: Vec2): number {
  if (item.kind === "stroke") return distanceToShape(item.shape, p);
  if (item.kind === "fill") return distanceToShape({ type: "polyline", points: item.points, closed: true }, p);
  // The box of the text in its own, unrotated frame.
  const r = (-item.rotation * Math.PI) / 180;
  const d = sub2(p, item.position);
  const local = { x: d.x * Math.cos(r) - d.y * Math.sin(r), y: d.x * Math.sin(r) + d.y * Math.cos(r) };
  const w = item.text.length * item.size * 0.6;
  const x0 = item.align === "start" ? 0 : item.align === "middle" ? -w / 2 : -w;
  const dx = Math.max(x0 - local.x, 0, local.x - (x0 + w));
  const dy = Math.max(-item.size - local.y, 0, local.y - item.size * 0.2);
  return Math.hypot(dx, dy);
}

/** The dimension nearest to a point of the sheet, within `tolerance` mm. */
export function pickDimension(geometry: DrawingGeometry, p: Vec2, tolerance: number): string | null {
  let best: string | null = null;
  let bestD = tolerance;
  for (const item of geometry.items) {
    if (item.owner?.type !== "dimension") continue;
    const d = distanceToItem(item, p);
    if (d < bestD) {
      bestD = d;
      best = item.owner.id;
    }
  }
  return best;
}

/** The view whose box holds a point of the sheet: the smallest one when boxes overlap. */
export function pickView(geometry: DrawingGeometry, p: Vec2, tolerance = 0): string | null {
  let best: string | null = null;
  let bestArea = Infinity;
  for (const v of geometry.views) {
    const b = v.bounds;
    if (p.x < b.minX - tolerance || p.x > b.maxX + tolerance || p.y < b.minY - tolerance || p.y > b.maxY + tolerance) continue;
    const area = (b.maxX - b.minX) * (b.maxY - b.minY);
    if (area < bestArea) {
      bestArea = area;
      best = v.id;
    }
  }
  return best;
}
