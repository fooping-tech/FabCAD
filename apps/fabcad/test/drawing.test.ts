import type { GeometryKernel } from "@fabcad/brep";
import {
  type CreatedRef,
  DocumentStore,
  type SketchFeature,
  addExtrude,
  addSketch,
  createDocument,
  updateSketch,
} from "@fabcad/cad-document";
import {
  type DrawingDimension,
  type ViewOrientation,
  addDimension,
  addView,
  buildDrawingGeometry,
  defaultDrawing,
  dimensionText,
  orientationFrame,
  renderDrawingSvg,
  resolveViews,
  viewToSheet,
  withoutCoveredHidden,
} from "@fabcad/drawing";
import { FeatureEngine, solveSketchWithParameters } from "@fabcad/features";
import type { Vec2 } from "@fabcad/geometry";
import { createCircle, createRectangle2Point, detectProfiles, editSketch, profileRefOf, regionAtPoint } from "@fabcad/sketch";
import { createDefaultSolver } from "@fabcad/sketch-solver";
import { beforeAll, describe, expect, it } from "vitest";
import { nodeKernel } from "../../../packages/brep/test/nodeKernel";
import { type NamedGeometry, type ViewContext, pickTarget, resolveDimension, viewExtent } from "../src/drawing/anchors";
import { readDrawing, setDrawing, viewBodies } from "../src/drawing/drawingModel";
import { draftOfOne, draftOfTwo, orientationAt, placementAt } from "../src/drawing/placement";

/**
 * The drawing end to end with the real kernel: a plate with a hole is projected, dimensioned by
 * picking on the sheet, and the dimensions follow when the plate changes.
 */
let kernel: GeometryKernel;
const solver = createDefaultSolver();

beforeAll(async () => {
  kernel = await nodeKernel();
});

/** A plate `width` × 40 × 10 with a hole of diameter 12 at (15, 20). */
async function plate(width: number) {
  const store = new DocumentStore(createDocument());
  const s: CreatedRef = {};
  store.execute(addSketch({ type: "origin", plane: "XY" }, s));
  store.execute(
    updateSketch(s.id!, "Draw", (sketch) => {
      const drawn = editSketch(sketch, (b) => {
        createRectangle2Point(b, { x: 0, y: 0 }, { x: width, y: 40 });
        createCircle(b, { x: 15, y: 20 }, 6);
      });
      return solveSketchWithParameters(drawn, solver, () => undefined).sketch;
    }),
  );
  const sketch = (store.document.features[s.id!] as SketchFeature).sketch;
  const region = regionAtPoint(detectProfiles(sketch), { x: 2, y: 2 })!;
  const e: CreatedRef = {};
  store.execute(addExtrude({ sketchId: s.id!, profiles: [profileRefOf(region)], distance: "10" }, e));
  const engine = new FeatureEngine(kernel, solver);
  const result = await engine.recompute(store.document);
  expect(result.features[e.id!]!.state).toBe("ok");
  const bodyId = e.bodyId!;
  const models: Record<string, NamedGeometry> = {
    [bodyId]: { geometry: engine.bodyGeometry(bodyId)!, names: engine.bodyNames(bodyId)! },
  };
  return { store, engine, bodyId, models };
}

async function context(p: Awaited<ReturnType<typeof plate>>, orientation: ViewOrientation, scale = 2): Promise<ViewContext> {
  const { drawing } = addView(defaultDrawing(), {
    type: "base",
    orientation,
    scale,
    position: { x: 100, y: 100 },
    bodyIds: null,
    hidden: true,
    tangent: false,
  });
  const view = resolveViews(drawing)[0]!;
  const bodies = viewBodies(p.store.document, null, new Set([p.bodyId]));
  expect(bodies).toHaveLength(1);
  const edges = withoutCoveredHidden(await p.engine.projectBodies([{ id: p.bodyId }], view.frame, { hidden: true }));
  return { view, bodies, models: p.models, content: { ...viewExtent(view.frame, bodies, p.models), edges } };
}

/** Where a point of the model's view coordinates lies on the sheet. */
const on = (ctx: ViewContext, x: number, y: number): Vec2 => viewToSheet(ctx.view, ctx.content.center, { x, y });

const dimension = (ctx: ViewContext, draft: NonNullable<ReturnType<typeof draftOfOne>>, p: Vec2): DrawingDimension => {
  const start = (
    draft.type === "linear"
      ? { id: "d", viewId: ctx.view.view.id, type: "linear", a: draft.a, b: draft.b, orientation: draft.fixed ?? "aligned", offset: 0 }
      : draft.type === "angle"
        ? { id: "d", viewId: ctx.view.view.id, type: "angle", a: draft.a, b: draft.b, position: { x: 1, y: 0 } }
        : { id: "d", viewId: ctx.view.view.id, type: draft.type, edge: draft.edge, angle: 0, length: 0 }
  ) as DrawingDimension;
  const r = resolveDimension(ctx, start)!;
  expect(r).not.toBeNull();
  const fixed = draft.type === "linear" && draft.fixed ? { orientation: draft.fixed } : {};
  return { ...start, ...placementAt({ type: start.type, ...fixed }, r, p) } as DrawingDimension;
};

const text = (ctx: ViewContext, d: DrawingDimension): string | null => {
  const r = resolveDimension(ctx, d);
  return r ? dimensionText(d, r, ctx.view.scale, 2) : null;
};

describe("drawing of a body", () => {
  it("projects the top view: outline and hole, nothing hidden", async () => {
    const p = await plate(60);
    const ctx = await context(p, "top");
    expect(ctx.content.center).toEqual({ x: 30, y: 20 });
    expect(ctx.content.halfSize).toEqual({ x: 30, y: 20 });
    const { visible, hidden } = ctx.content.edges!;
    expect(visible.filter((c) => c.type === "line")).toHaveLength(4);
    const arcs = visible.filter((c) => c.type === "arc");
    expect(arcs.length).toBeGreaterThan(0);
    expect(arcs.every((c) => c.type === "arc" && Math.abs(c.radius - 6) < 1e-6)).toBe(true);
    // The lower edges lie under the upper ones: they are not drawn a second time, dashed.
    expect(hidden).toHaveLength(0);
    // From the front the hole is hidden.
    const front = await context(p, "front");
    expect(front.content.edges!.visible).toHaveLength(4);
    expect(front.content.edges!.hidden.length).toBeGreaterThan(0);
  });

  it("dimensions what is picked on the sheet, at the size of the model", async () => {
    const p = await plate(60);
    const ctx = await context(p, "top");
    // The lower edge, placed below: the width.
    const edge = pickTarget(ctx, on(ctx, 40, 0), 1)!;
    expect(edge.kind).toBe("line");
    const width = dimension(ctx, draftOfOne(edge)!, on(ctx, 30, -8));
    expect(width).toMatchObject({ type: "linear", orientation: "horizontal" });
    expect(text(ctx, width)).toBe("60");
    // The hole: a whole circle, although the body has it as two arcs.
    const hole = pickTarget(ctx, on(ctx, 15 + 6 * Math.SQRT1_2, 20 + 6 * Math.SQRT1_2), 1)!;
    expect(hole).toMatchObject({ kind: "circle", full: true });
    expect(text(ctx, dimension(ctx, draftOfOne(hole)!, on(ctx, 30, 35)))).toBe("Ø12");
    // From the left edge to the centre of the hole.
    const left = pickTarget(ctx, on(ctx, 0, 30), 1)!;
    const centre = pickTarget(ctx, on(ctx, 15, 20), 1)!;
    expect(centre.kind).toBe("point");
    const position = dimension(ctx, draftOfTwo(left, centre)!, on(ctx, 8, 45));
    expect(position).toMatchObject({ orientation: "perpendicular" });
    expect(text(ctx, position)).toBe("15");
    // Two corners, with the pointer beside them: the diagonal, then the height.
    const a = pickTarget(ctx, on(ctx, 0, 0), 1)!;
    const b = pickTarget(ctx, on(ctx, 60, 40), 1)!;
    expect([a.kind, b.kind]).toEqual(["point", "point"]);
    const corners = draftOfTwo(a, b)!;
    expect(text(ctx, dimension(ctx, corners, on(ctx, 70, 20)))).toBe("40");
    expect(text(ctx, dimension(ctx, corners, on(ctx, 70, 50)))).toBe("72.11");
    // Two edges that are not parallel: their angle.
    const lower = pickTarget(ctx, on(ctx, 40, 0), 1)!;
    expect(text(ctx, dimension(ctx, draftOfTwo(lower, left)!, on(ctx, 5, 5)))).toBe("90°");
  });

  it("keeps the dimensions on their edges when the model changes", async () => {
    const p = await plate(60);
    const ctx = await context(p, "top");
    const width = dimension(ctx, draftOfOne(pickTarget(ctx, on(ctx, 40, 0), 1)!)!, on(ctx, 30, -8));
    const hole = dimension(ctx, draftOfOne(pickTarget(ctx, on(ctx, 15 - 6 * Math.SQRT1_2, 20 + 6 * Math.SQRT1_2), 1)!)!, on(ctx, 30, 35));
    // The same drawing on a wider plate.
    const wider = await plate(85);
    const after = await context(wider, "top");
    expect(text(after, width)).toBe("85");
    expect(text(after, hole)).toBe("Ø12");
    // Seen from the front the hole is no circle: its diameter cannot be shown there.
    expect(text(await context(wider, "front"), hole)).toBeNull();
    // A body that is not in the view: the reference is lost, nothing is drawn.
    expect(resolveDimension({ ...after, bodies: [] }, width)).toBeNull();
  });

  it("is saved in the document and drawn from one geometry", async () => {
    const p = await plate(60);
    const ctx = await context(p, "top");
    let drawing = addView(defaultDrawing(), { ...ctx.view.view, name: "Top" } as never).drawing;
    const made = dimension({ ...ctx, view: resolveViews(drawing)[0]! }, draftOfOne(pickTarget(ctx, on(ctx, 40, 0), 1)!)!, on(ctx, 30, -8));
    const { id: _id, ...fields } = made;
    drawing = addDimension(drawing, fields as never).drawing;
    p.store.execute(setDrawing(drawing, "Add drawing"));
    const read = readDrawing(JSON.parse(JSON.stringify(p.store.document)));
    expect(read).toEqual(drawing);
    const view = resolveViews(read)[0]!;
    const d = read.dimensions[0]!;
    const geometry = buildDrawingGeometry(read, {
      views: { [view.view.id]: ctx.content },
      dimensions: { [d.id]: resolveDimension({ ...ctx, view }, d) },
      title: "Plate",
    });
    const svg = renderDrawingSvg(geometry);
    expect(svg).toContain(">60</text>");
    expect(svg).toContain(">Plate</text>");
    expect(svg).toContain(">2:1</text>");
    p.store.undo();
    expect(readDrawing(p.store.document).views).toHaveLength(0);
  });

  it("chooses across, up or along from where the pointer is", () => {
    const r = { type: "linear" as const, a: { x: 0, y: 0 }, b: { x: 30, y: 40 } };
    expect(orientationAt(r, { x: 15, y: 60 })).toBe("horizontal");
    expect(orientationAt(r, { x: -20, y: 20 })).toBe("vertical");
    expect(orientationAt(r, { x: 50, y: -10 })).toBe("aligned");
    expect(orientationAt({ ...r, b: { x: 30, y: 0 } }, { x: 50, y: 50 })).toBe("horizontal");
    expect(orientationFrame("top").direction).toEqual({ x: 0, y: 0, z: 1 });
  });
});

describe("picking small circles", () => {
  it("takes the circle, not the vertex on it, when the view is small on the sheet", async () => {
    const p = await plate(60);
    // At 1:5 the hole is 2.4 mm across: its vertices are within reach of any click on it.
    const ctx = await context(p, "top", 0.2);
    const at = (angle: number): Vec2 => on(ctx, 15 + 6 * Math.cos(angle), 20 + 6 * Math.sin(angle));
    expect(pickTarget(ctx, at(Math.PI / 4), 2.5)).toMatchObject({ kind: "circle", full: true });
    expect(pickTarget(ctx, on(ctx, 15, 20), 2.5)).toMatchObject({ kind: "point" });
    expect(pickTarget(ctx, on(ctx, 0.2, 0.2), 2.5)).toMatchObject({ kind: "point" });
  });
});
