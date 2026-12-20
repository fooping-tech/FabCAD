import { describe, expect, it } from "vitest";
import {
  type Drawing,
  type LinearDimension,
  addDimension,
  addView,
  buildDrawingGeometry,
  defaultDrawing,
  dimensionItems,
  dimensionText,
  directionTowards,
  normalizeDrawing,
  orientationFrame,
  pickDimension,
  pickView,
  projectPoint,
  projectedFrame,
  removeView,
  renderDrawingDxf,
  renderDrawingSvg,
  resolveViews,
  scaleLabel,
  shapePath,
  suggestScale,
  withoutCoveredHidden,
} from "../src";

const edge = { bodyId: "b", edge: { point: { x: 0, y: 0, z: 0 } } };
const anchor = (at: "start" | "end") => ({ type: "edge" as const, ...edge, at });

function sample(): Drawing {
  let d = defaultDrawing();
  const base = addView(d, {
    type: "base",
    orientation: "front",
    scale: 0.5,
    position: { x: 100, y: 150 },
    bodyIds: null,
    hidden: true,
    tangent: false,
  });
  d = base.drawing;
  d = addView(d, {
    type: "projected",
    parentId: base.id,
    direction: "right",
    offset: { x: 80, y: 33 },
    hidden: false,
    tangent: false,
  }).drawing;
  d = addView(d, {
    type: "projected",
    parentId: base.id,
    direction: "up",
    offset: { x: 12, y: -70 },
    hidden: false,
    tangent: false,
  }).drawing;
  return d;
}

describe("view frames", () => {
  it("has right-handed frames with Z up in the side views", () => {
    for (const o of ["front", "back", "left", "right"] as const) {
      expect(orientationFrame(o).yDir).toMatchObject({ x: 0, y: 0, z: 1 });
    }
    const iso = orientationFrame("iso");
    expect(iso.yDir.z).toBeGreaterThan(0.5);
    expect(projectPoint(orientationFrame("front"), { x: 3, y: 9, z: 5 })).toEqual({ x: 3, y: 5 });
  });

  it("projects the standard views from the front in third angle projection", () => {
    const front = orientationFrame("front");
    const close = (a: object, b: object) => {
      for (const [k, v] of Object.entries(b)) for (const [ax, n] of Object.entries(v as object)) {
        expect((a as Record<string, Record<string, number>>)[k]![ax], `${k}.${ax}`).toBeCloseTo(n as number, 9);
      }
    };
    close(projectedFrame(front, "right", "third"), orientationFrame("right"));
    close(projectedFrame(front, "left", "third"), orientationFrame("left"));
    close(projectedFrame(front, "up", "third"), orientationFrame("top"));
    close(projectedFrame(front, "down", "third"), orientationFrame("bottom"));
    close(projectedFrame(front, "up-right", "third"), orientationFrame("iso"));
    // First angle: the view on the right is the one seen from the left.
    close(projectedFrame(front, "right", "first"), orientationFrame("left"));
    close(projectedFrame(front, "up", "first"), orientationFrame("bottom"));
  });

  it("keeps projected views level or in line with their parent", () => {
    const views = resolveViews(sample());
    expect(views).toHaveLength(3);
    expect(views[1]!.position).toEqual({ x: 180, y: 150 });
    expect(views[2]!.position).toEqual({ x: 100, y: 80 });
    expect(views[1]!.scale).toBe(0.5);
    expect(views[2]!.baseId).toBe(views[0]!.view.id);
  });

  it("names the side a point lies on", () => {
    expect(directionTowards({ x: 10, y: 1 })).toBe("right");
    expect(directionTowards({ x: -1, y: -10 })).toBe("up");
    expect(directionTowards({ x: -5, y: 5 })).toBe("down-left");
  });
});

describe("drawing model", () => {
  it("removes a view with its projected views and their dimensions", () => {
    let d = sample();
    d = addDimension(d, { viewId: d.views[1]!.id, type: "linear", a: anchor("start"), b: anchor("end"), orientation: "horizontal", offset: 8 }).drawing;
    const after = removeView(d, d.views[0]!.id);
    expect(after.views).toHaveLength(0);
    expect(after.dimensions).toHaveLength(0);
  });

  it("survives a round trip through JSON and repairs broken data", () => {
    let d = sample();
    d = addDimension(d, { viewId: d.views[0]!.id, type: "diameter", edge, angle: 0.5, length: 20 }).drawing;
    expect(normalizeDrawing(JSON.parse(JSON.stringify(d)))).toEqual(d);
    expect(normalizeDrawing(null)).toEqual(defaultDrawing());
    const broken = normalizeDrawing({
      size: "B5",
      views: [{ id: "view-9", type: "projected", parentId: "nowhere", direction: "up", offset: { x: 0, y: 0 } }],
      dimensions: [{ id: "dim-1", viewId: "view-9", type: "linear" }],
    });
    expect(broken.size).toBe("A3");
    expect(broken.views).toHaveLength(0);
    expect(broken.dimensions).toHaveLength(0);
  });

  it("writes and suggests scales", () => {
    expect(scaleLabel(0.5)).toBe("1:2");
    expect(scaleLabel(2)).toBe("2:1");
    expect(suggestScale(100, { width: 420, height: 297 })).toBe(0.5);
    expect(suggestScale(10, { width: 420, height: 297 })).toBe(5);
  });
});

describe("dimensions", () => {
  const linear = (orientation: LinearDimension["orientation"], offset = -10): LinearDimension => ({
    id: "dim-1",
    viewId: "v",
    type: "linear",
    a: anchor("start"),
    b: anchor("end"),
    orientation,
    offset,
  });
  const r = { type: "linear" as const, a: { x: 10, y: 50 }, b: { x: 40, y: 10 } };

  it("measures in millimetres of the model, whatever the scale", () => {
    expect(dimensionText(linear("horizontal"), r, 0.5, 2)).toBe("60");
    expect(dimensionText(linear("vertical"), r, 0.5, 2)).toBe("80");
    expect(dimensionText(linear("aligned"), r, 0.5, 2)).toBe("100");
    expect(dimensionText(linear("aligned"), r, 3, 2)).toBe("16.67");
    // The distance from a level edge to a point above it.
    expect(dimensionText(linear("perpendicular"), { ...r, direction: { x: 1, y: 0 } }, 1, 2)).toBe("40");
    const circle = { type: "circle" as const, center: { x: 0, y: 0 }, radius: 6 };
    expect(dimensionText({ id: "d", viewId: "v", type: "diameter", edge, angle: 0, length: 10 }, circle, 2, 2)).toBe("Ø6");
    expect(dimensionText({ id: "d", viewId: "v", type: "radius", edge, angle: 0, length: 10 }, circle, 2, 2)).toBe("R3");
  });

  it("measures the angle on the side the arc was placed", () => {
    const lines = {
      type: "angle" as const,
      a: [{ x: 0, y: 0 }, { x: 10, y: 0 }] as [{ x: number; y: number }, { x: number; y: number }],
      b: [{ x: 0, y: 0 }, { x: 10, y: -10 }] as [{ x: number; y: number }, { x: number; y: number }],
    };
    const dim = (position: { x: number; y: number }) => ({ id: "d", viewId: "v", type: "angle" as const, a: edge, b: edge, position });
    expect(dimensionText(dim({ x: 10, y: -3 }), lines, 1, 2)).toBe("45°");
    expect(dimensionText(dim({ x: -10, y: -3 }), lines, 1, 2)).toBe("135°");
    const items = dimensionItems(dim({ x: 10, y: -3 }), lines, 1, 2);
    expect(items.some((i) => i.kind === "stroke" && i.shape.type === "arc")).toBe(true);
  });

  it("draws extension lines, a dimension line, two arrowheads and the value", () => {
    const items = dimensionItems(linear("horizontal"), r, 1, 2);
    expect(items.filter((i) => i.kind === "stroke")).toHaveLength(3);
    expect(items.filter((i) => i.kind === "fill")).toHaveLength(2);
    const text = items.find((i) => i.kind === "text");
    expect(text).toMatchObject({ text: "30", align: "middle", rotation: 0 });
    // Vertical dimensions read from the bottom up.
    const vertical = dimensionItems(linear("vertical"), r, 1, 2).find((i) => i.kind === "text");
    expect(vertical).toMatchObject({ rotation: -90 });
  });
});

describe("sheet", () => {
  const drawing = (() => {
    let d = sample();
    d = addDimension(d, { viewId: d.views[0]!.id, type: "linear", a: anchor("start"), b: anchor("end"), orientation: "horizontal", offset: 20 }).drawing;
    return d;
  })();
  const square = [
    { type: "line" as const, a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
    { type: "arc" as const, center: { x: 50, y: 25 }, radius: 10, startAngle: 0, sweep: Math.PI / 2 },
  ];
  const content = { center: { x: 50, y: 25 }, halfSize: { x: 50, y: 25 }, edges: { visible: square, tangent: [], hidden: square } };
  const geometry = buildDrawingGeometry(drawing, {
    views: { "view-1": content, "view-2": { ...content, edges: null } },
    dimensions: { "dim-4": { type: "linear", a: { x: 75, y: 162.5 }, b: { x: 125, y: 162.5 } } },
    title: "Bracket",
  });

  it("places the view at its position and scale, Y turned over", () => {
    expect(geometry.width).toBe(420);
    expect(geometry.views.map((v) => v.id)).toEqual(["view-1", "view-2"]);
    expect(geometry.views[0]!.bounds).toEqual({ minX: 75, minY: 137.5, maxX: 125, maxY: 162.5 });
    const line = geometry.items.find((i) => i.kind === "stroke" && i.style === "visible" && i.shape.type === "line");
    expect(line).toMatchObject({ shape: { a: { x: 75, y: 162.5 }, b: { x: 125, y: 162.5 } } });
    const arc = geometry.items.find((i) => i.kind === "stroke" && i.style === "visible" && i.shape.type === "arc");
    // Counter-clockwise in the view is a negative sweep on the sheet.
    expect(arc).toMatchObject({ shape: { radius: 5, sweep: -Math.PI / 2 } });
    if (arc?.kind === "stroke") expect(shapePath(arc.shape)).toBe("M105 150A5 5 0 0 0 100 145");
  });

  it("picks views and dimensions", () => {
    expect(pickView(geometry, { x: 100, y: 150 })).toBe("view-1");
    expect(pickView(geometry, { x: 300, y: 20 })).toBeNull();
    expect(pickDimension(geometry, { x: 100, y: 182.4 }, 1)).toBe("dim-4");
    expect(pickDimension(geometry, { x: 100, y: 100 }, 1)).toBeNull();
  });

  it("writes the same sheet as SVG and DXF", () => {
    const svg = renderDrawingSvg(geometry);
    expect(svg).toContain('width="420mm"');
    expect(svg).toContain('stroke-dasharray="2 1"');
    expect(svg).toContain(">Bracket</text>");
    expect(svg).toContain(">100</text>");
    expect(svg).toContain(">1:2</text>");
    const dxf = renderDrawingDxf(geometry);
    expect(dxf).toContain("HIDDEN");
    expect(dxf).toContain("Bracket");
    expect(dxf).toMatch(/ARC\n8\nVISIBLE/);
    expect(dxf.trimEnd().endsWith("EOF")).toBe(true);
    // Turned over for DXF: the line at sheet y = 162.5 lies 134.5 above the lower edge.
    expect(dxf).toContain("134.5000");
  });
});

describe("distance from an edge", () => {
  const dim: LinearDimension = { id: "d", viewId: "v", type: "linear", a: anchor("start"), b: anchor("end"), orientation: "perpendicular", offset: 0 };
  // A vertical edge from (0, 0) to (0, 40), measured to a point 70 to its right.
  const r = { type: "linear" as const, a: { x: 0, y: 20 }, b: { x: 70, y: 20 }, direction: { x: 0, y: 40 }, span: [{ x: 0, y: 0 }, { x: 0, y: 40 }] as [{ x: number; y: number }, { x: number; y: number }] };
  const lines = (offset: number) =>
    dimensionItems({ ...dim, offset }, r, 1, 2).flatMap((i) => (i.kind === "stroke" && i.shape.type === "line" ? [i.shape] : []));

  it("starts the extension line at the end of the edge, and needs none along the edge", () => {
    // The offset is measured along the edge from its middle: 50 is 30 beyond the end at y = 0.
    const beyond = lines(50);
    expect(beyond.some((l) => Math.abs(l.a.x) < 1e-9 && Math.abs(l.a.y - -1) < 1e-9)).toBe(true);
    expect(beyond.every((l) => !(Math.abs(l.a.x) < 1e-9 && l.a.y > 1))).toBe(true);
    // Within the edge: only the dimension line and the extension line of the point remain.
    const within = lines(10);
    expect(within.filter((l) => Math.abs(l.a.x) < 1e-9 && Math.abs(l.b.x) < 1e-9)).toHaveLength(0);
  });
});

describe("hidden edges under visible ones", () => {
  it("are left out when a visible line or arc covers them completely", () => {
    const line = (ax: number, bx: number, y = 0) => ({ type: "line" as const, a: { x: ax, y }, b: { x: bx, y } });
    const arc = (startAngle: number, sweep: number, radius = 5) => ({ type: "arc" as const, center: { x: 0, y: 0 }, radius, startAngle, sweep });
    const out = withoutCoveredHidden({
      visible: [line(0, 100), arc(0, Math.PI)],
      tangent: [],
      hidden: [line(100, 20), line(50, 120), line(0, 100, 3), arc(Math.PI, -1), arc(-0.5, 1), arc(1, 1, 6)],
    });
    // Kept: the line that reaches beyond, the one beside, the arc that leaves, the other circle.
    expect(out.hidden).toEqual([line(50, 120), line(0, 100, 3), arc(-0.5, 1), arc(1, 1, 6)]);
    expect(out.visible).toHaveLength(2);
  });
});
