import type { TopologyRef, Vec2, Vec3 } from "@fabcad/geometry";

/**
 * A 2D drawing of the model: a sheet with views (projections of the bodies), dimensions and a
 * title block. This is the saved description only. The lines of a view are derived data: the
 * geometry kernel projects the bodies (hidden line removal) whenever the model changes, and
 * dimensions point at edges and vertices by persistent references, so they follow the model.
 *
 * The package knows nothing of the CAD document: it depends on `@fabcad/geometry` alone. The
 * app stores a `Drawing` as opaque extension data of the document (`DRAWING_EXTENSION_KEY`).
 */
export const DRAWING_EXTENSION_KEY = "drawing";

export type SheetSize = "A4" | "A3" | "A2" | "A1" | "A0";
export type SheetOrientation = "landscape" | "portrait";

/** Long and short side, mm. */
export const SHEET_SIZES: Record<SheetSize, { long: number; short: number }> = {
  A4: { long: 297, short: 210 },
  A3: { long: 420, short: 297 },
  A2: { long: 594, short: 420 },
  A1: { long: 841, short: 594 },
  A0: { long: 1189, short: 841 },
};

/**
 * Where a projected view shows what: in third angle projection the view placed to the right of
 * its parent shows the model seen from the right; in first angle projection, from the left.
 */
export type ProjectionMethod = "third" | "first";

export type ViewOrientation = "front" | "back" | "top" | "bottom" | "left" | "right" | "iso";

export const VIEW_ORIENTATIONS: readonly ViewOrientation[] = [
  "front",
  "back",
  "top",
  "bottom",
  "left",
  "right",
  "iso",
];

/** Side of the parent a projected view is placed on. The diagonals are pictorial views. */
export type ProjectedDirection =
  | "left"
  | "right"
  | "up"
  | "down"
  | "up-left"
  | "up-right"
  | "down-left"
  | "down-right";

export const PROJECTED_DIRECTIONS: readonly ProjectedDirection[] = [
  "left",
  "right",
  "up",
  "down",
  "up-left",
  "up-right",
  "down-left",
  "down-right",
];

interface ViewCommon {
  id: string;
  name: string;
  /** Draw the edges that are covered, dashed. */
  hidden: boolean;
  /** Draw the edges where faces meet smoothly (the ends of fillets), thin. */
  tangent: boolean;
}

export interface BaseView extends ViewCommon {
  type: "base";
  orientation: ViewOrientation;
  /** Drawing size / model size: 0.5 is 1:2. Projected views take the scale of their base. */
  scale: number;
  /** Centre of the view on the sheet: mm from the top left corner, Y down. */
  position: Vec2;
  /** Bodies shown; null shows every body that is visible in the model. */
  bodyIds: string[] | null;
}

export interface ProjectedView extends ViewCommon {
  type: "projected";
  parentId: string;
  direction: ProjectedDirection;
  /**
   * Centre of the view, measured from the centre of its parent (sheet mm, Y down). A view to
   * the left or right stays level with its parent and one above or below stays in line: only
   * the other component is used.
   */
  offset: Vec2;
}

export type DrawingView = BaseView | ProjectedView;

/** A vertex of a body: where the named edges meet (see `makeVertexRef` of the features). */
export interface VertexRefData {
  edges: string[];
  index: number;
  count: number;
  point: Vec3;
}

/** A body as a view shows it: `instanceId` when it is placed by an instance of a component. */
interface BodyAt {
  bodyId: string;
  instanceId?: string;
}

/** An edge of a body, by its persistent reference. */
export interface EdgeAnchorRef extends BodyAt {
  edge: TopologyRef;
}

/**
 * A point of the model a dimension is attached to. `side-a` / `side-b` are the two outermost
 * points of a circle seen from the side (where the outline of a cylinder leaves it).
 */
export type DrawingAnchor =
  | ({ type: "vertex"; vertex: VertexRefData } & BodyAt)
  | ({ type: "edge"; at: "start" | "end" | "mid" | "center" | "side-a" | "side-b" } & EdgeAnchorRef);

export type LinearOrientation = "horizontal" | "vertical" | "aligned" | "perpendicular";

interface DimensionCommon {
  id: string;
  viewId: string;
}

export interface LinearDimension extends DimensionCommon {
  type: "linear";
  a: DrawingAnchor;
  b: DrawingAnchor;
  /**
   * Direction measured along: across or up the sheet, from `a` to `b`, or at a right angle to
   * the straight edge `a` lies on (the distance from that edge to `b`).
   */
  orientation: LinearOrientation;
  /** Signed distance of the dimension line from `a`, sheet mm. */
  offset: number;
}

export interface CircleDimension extends DimensionCommon {
  type: "diameter" | "radius";
  edge: EdgeAnchorRef;
  /** Direction of the leader from the centre: radians on the sheet (Y down). */
  angle: number;
  /** Distance of the text from the centre, sheet mm. */
  length: number;
}

export interface AngleDimension extends DimensionCommon {
  type: "angle";
  a: EdgeAnchorRef;
  b: EdgeAnchorRef;
  /**
   * Where the arc passes, measured from the point the two lines meet at (sheet mm, Y down):
   * it chooses which of the four angles is measured and the radius of the arc.
   */
  position: Vec2;
}

export type DrawingDimension = LinearDimension | CircleDimension | AngleDimension;

export interface TitleBlock {
  /** Empty: the name of the document. */
  title: string;
  number: string;
  author: string;
  date: string;
}

export interface Drawing {
  version: 1;
  size: SheetSize;
  orientation: SheetOrientation;
  projection: ProjectionMethod;
  /** Decimals of the dimension values; trailing zeros are not written. */
  decimals: number;
  titleBlock: TitleBlock;
  views: DrawingView[];
  dimensions: DrawingDimension[];
  /** Number of the next view or dimension id. */
  nextId: number;
}

export function defaultDrawing(): Drawing {
  return {
    version: 1,
    size: "A3",
    orientation: "landscape",
    projection: "third",
    decimals: 2,
    titleBlock: { title: "", number: "", author: "", date: "" },
    views: [],
    dimensions: [],
    nextId: 1,
  };
}

export function sheetExtent(drawing: Pick<Drawing, "size" | "orientation">): { width: number; height: number } {
  const s = SHEET_SIZES[drawing.size];
  return drawing.orientation === "landscape"
    ? { width: s.long, height: s.short }
    : { width: s.short, height: s.long };
}

/** Scales offered, largest first. */
export const STANDARD_SCALES: readonly number[] = [10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01];

/** "1:2", "5:1". Scales that are not a whole ratio are written with decimals. */
export function scaleLabel(scale: number): string {
  const trim = (v: number): string => String(Number(v.toFixed(3)));
  return scale >= 1 ? `${trim(scale)}:1` : `1:${trim(1 / scale)}`;
}

/**
 * The largest standard scale at which a model of the given size (its largest extent, mm)
 * leaves room for a few views on the sheet.
 */
export function suggestScale(extent: number, sheet: { width: number; height: number }): number {
  const room = Math.min(sheet.width, sheet.height) * 0.3;
  if (!(extent > 1e-9)) return 1;
  return STANDARD_SCALES.find((s) => extent * s <= room) ?? STANDARD_SCALES[STANDARD_SCALES.length - 1]!;
}

// ------------------------------------------------------------------- editing

/** Views that hang on a view, directly or through other projected views. */
export function dependentViews(drawing: Drawing, viewId: string): string[] {
  const out: string[] = [];
  const visit = (id: string): void => {
    for (const v of drawing.views) {
      if (v.type === "projected" && v.parentId === id && !out.includes(v.id)) {
        out.push(v.id);
        visit(v.id);
      }
    }
  };
  visit(viewId);
  return out;
}

type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;

export type NewView = Without<DrawingView, "id" | "name"> & { name?: string };

export function addView(drawing: Drawing, view: NewView): { drawing: Drawing; id: string } {
  const id = `view-${drawing.nextId}`;
  const name = view.name ?? `View ${drawing.views.length + 1}`;
  return {
    drawing: {
      ...drawing,
      nextId: drawing.nextId + 1,
      views: [...drawing.views, { ...view, id, name } as unknown as DrawingView],
    },
    id,
  };
}

export function updateView(drawing: Drawing, id: string, patch: Partial<BaseView> | Partial<ProjectedView>): Drawing {
  return {
    ...drawing,
    views: drawing.views.map((v) => (v.id === id ? ({ ...v, ...patch, id: v.id, type: v.type } as DrawingView) : v)),
  };
}

/** Remove a view with the views projected from it and the dimensions on them. */
export function removeView(drawing: Drawing, id: string): Drawing {
  const gone = new Set([id, ...dependentViews(drawing, id)]);
  return {
    ...drawing,
    views: drawing.views.filter((v) => !gone.has(v.id)),
    dimensions: drawing.dimensions.filter((d) => !gone.has(d.viewId)),
  };
}

export type NewDimension = Without<DrawingDimension, "id">;

export function addDimension(drawing: Drawing, dimension: NewDimension): { drawing: Drawing; id: string } {
  const id = `dim-${drawing.nextId}`;
  return {
    drawing: {
      ...drawing,
      nextId: drawing.nextId + 1,
      dimensions: [...drawing.dimensions, { ...dimension, id } as DrawingDimension],
    },
    id,
  };
}

export function updateDimension(drawing: Drawing, id: string, patch: Partial<DrawingDimension>): Drawing {
  return {
    ...drawing,
    dimensions: drawing.dimensions.map((d) =>
      d.id === id ? ({ ...d, ...patch, id: d.id, type: d.type, viewId: d.viewId } as DrawingDimension) : d,
    ),
  };
}

export function removeDimension(drawing: Drawing, id: string): Drawing {
  return { ...drawing, dimensions: drawing.dimensions.filter((d) => d.id !== id) };
}

// ---------------------------------------------------------------- validation

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const vec2 = (v: unknown): Vec2 | null => (isRecord(v) && finite(v.x) && finite(v.y) ? { x: v.x, y: v.y } : null);
const vec3 = (v: unknown): Vec3 | null =>
  isRecord(v) && finite(v.x) && finite(v.y) && finite(v.z) ? { x: v.x, y: v.y, z: v.z } : null;

function bodyAt(v: Record<string, unknown>): { bodyId: string; instanceId?: string } | null {
  if (typeof v.bodyId !== "string") return null;
  return { bodyId: v.bodyId, ...(typeof v.instanceId === "string" ? { instanceId: v.instanceId } : {}) };
}

function edgeRef(v: unknown): EdgeAnchorRef | null {
  if (!isRecord(v) || !isRecord(v.edge) || !vec3(v.edge.point)) return null;
  const at = bodyAt(v);
  return at ? { ...at, edge: v.edge as unknown as TopologyRef } : null;
}

const EDGE_POINTS = ["start", "end", "mid", "center", "side-a", "side-b"];

function anchor(v: unknown): DrawingAnchor | null {
  if (!isRecord(v)) return null;
  if (v.type === "vertex") {
    const at = bodyAt(v);
    const vertex = v.vertex;
    if (!at || !isRecord(vertex)) return null;
    const point = vec3(vertex.point);
    if (!point || !finite(vertex.index) || !finite(vertex.count)) return null;
    const edges = Array.isArray(vertex.edges) ? vertex.edges.filter((e): e is string => typeof e === "string") : [];
    return { type: "vertex", ...at, vertex: { edges, index: vertex.index, count: vertex.count, point } };
  }
  if (v.type === "edge") {
    const ref = edgeRef(v);
    if (!ref || typeof v.at !== "string" || !EDGE_POINTS.includes(v.at)) return null;
    return { type: "edge", ...ref, at: v.at as Extract<DrawingAnchor, { type: "edge" }>["at"] };
  }
  return null;
}

function dimension(v: unknown, views: ReadonlySet<string>): DrawingDimension | null {
  if (!isRecord(v) || typeof v.id !== "string" || typeof v.viewId !== "string" || !views.has(v.viewId)) return null;
  const common = { id: v.id, viewId: v.viewId };
  if (v.type === "linear") {
    const a = anchor(v.a);
    const b = anchor(v.b);
    const orientation = text(v.orientation);
    if (!a || !b || !finite(v.offset)) return null;
    if (!["horizontal", "vertical", "aligned", "perpendicular"].includes(orientation)) return null;
    return { ...common, type: "linear", a, b, orientation: orientation as LinearOrientation, offset: v.offset };
  }
  if (v.type === "diameter" || v.type === "radius") {
    const edge = edgeRef(v.edge);
    if (!edge || !finite(v.angle) || !finite(v.length)) return null;
    return { ...common, type: v.type, edge, angle: v.angle, length: Math.max(0, v.length) };
  }
  if (v.type === "angle") {
    const a = edgeRef(v.a);
    const b = edgeRef(v.b);
    const position = vec2(v.position);
    if (!a || !b || !position) return null;
    return { ...common, type: "angle", a, b, position };
  }
  return null;
}

/** Validate stored data and fill in defaults for anything missing or out of range. */
export function normalizeDrawing(input: unknown): Drawing {
  const base = defaultDrawing();
  if (!isRecord(input)) return base;
  const views: DrawingView[] = [];
  const raw = Array.isArray(input.views) ? input.views : [];
  for (const v of raw) {
    if (!isRecord(v) || typeof v.id !== "string" || views.some((o) => o.id === v.id)) continue;
    const common = { id: v.id, name: text(v.name, v.id), hidden: v.hidden === true, tangent: v.tangent === true };
    if (v.type === "base") {
      const position = vec2(v.position);
      if (!position) continue;
      views.push({
        ...common,
        type: "base",
        orientation: VIEW_ORIENTATIONS.includes(v.orientation as ViewOrientation)
          ? (v.orientation as ViewOrientation)
          : "front",
        scale: finite(v.scale) && v.scale > 1e-6 && v.scale <= 1000 ? v.scale : 1,
        position,
        bodyIds: Array.isArray(v.bodyIds) ? v.bodyIds.filter((id): id is string => typeof id === "string") : null,
      });
    } else if (v.type === "projected") {
      const offset = vec2(v.offset);
      if (!offset || typeof v.parentId !== "string") continue;
      if (!PROJECTED_DIRECTIONS.includes(v.direction as ProjectedDirection)) continue;
      views.push({
        ...common,
        type: "projected",
        parentId: v.parentId,
        direction: v.direction as ProjectedDirection,
        offset,
      });
    }
  }
  // A projected view needs a base at the end of its chain of parents.
  const rooted = (view: DrawingView, seen = new Set<string>()): boolean => {
    if (view.type === "base") return true;
    if (seen.has(view.id)) return false;
    seen.add(view.id);
    const parent = views.find((o) => o.id === view.parentId);
    return parent ? rooted(parent, seen) : false;
  };
  const kept = views.filter((v) => rooted(v));
  const ids = new Set(kept.map((v) => v.id));
  const dimensions: DrawingDimension[] = [];
  for (const d of Array.isArray(input.dimensions) ? input.dimensions : []) {
    const ok = dimension(d, ids);
    if (ok && !dimensions.some((o) => o.id === ok.id)) dimensions.push(ok);
  }
  const numbers = [...kept, ...dimensions].map((o) => Number(/(\d+)$/.exec(o.id)?.[1] ?? 0));
  const title = isRecord(input.titleBlock) ? input.titleBlock : {};
  return {
    version: 1,
    size: typeof input.size === "string" && input.size in SHEET_SIZES ? (input.size as SheetSize) : base.size,
    orientation: input.orientation === "portrait" ? "portrait" : "landscape",
    projection: input.projection === "first" ? "first" : "third",
    decimals: finite(input.decimals) ? Math.max(0, Math.min(4, Math.round(input.decimals))) : base.decimals,
    titleBlock: {
      title: text(title.title),
      number: text(title.number),
      author: text(title.author),
      date: text(title.date),
    },
    views: kept,
    dimensions,
    nextId: Math.max(finite(input.nextId) ? Math.floor(input.nextId) : 1, ...numbers.map((n) => n + 1), 1),
  };
}
