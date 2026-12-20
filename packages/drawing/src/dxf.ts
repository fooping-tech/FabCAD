import type { Vec2 } from "@fabcad/geometry";
import type { DrawingGeometry, LineStyle } from "./sheet";

/**
 * The sheet as an ASCII DXF (R12, like the other DXF exports): LINE, ARC, CIRCLE, POLYLINE,
 * SOLID (arrowheads) and TEXT, in millimetres. DXF is Y up, so the sheet is turned over: its
 * lower left corner is the origin.
 */
const LAYERS: Record<LineStyle | "text", { name: string; color: number; linetype: string }> = {
  visible: { name: "VISIBLE", color: 7, linetype: "CONTINUOUS" },
  hidden: { name: "HIDDEN", color: 8, linetype: "DASHED" },
  tangent: { name: "TANGENT", color: 9, linetype: "CONTINUOUS" },
  dimension: { name: "DIMENSION", color: 3, linetype: "CONTINUOUS" },
  frame: { name: "FRAME", color: 7, linetype: "CONTINUOUS" },
  thin: { name: "FRAME", color: 7, linetype: "CONTINUOUS" },
  text: { name: "TEXT", color: 7, linetype: "CONTINUOUS" },
};

/** R12 text is ASCII: other characters are written as \U+XXXX. */
const dxfText = (s: string): string =>
  [...s]
    .map((ch) => {
      const code = ch.codePointAt(0)!;
      if (ch === "°") return "%%d";
      if (ch === "Ø") return "%%c";
      return code < 128 ? ch : `\\U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
    })
    .join("");

export function renderDrawingDxf(geometry: DrawingGeometry): string {
  const out: string[] = [];
  const pair = (code: number, value: string | number): void => {
    out.push(String(code), typeof value === "number" ? String(value) : value);
  };
  const num = (value: number): string => {
    const text = value.toFixed(4);
    return Number(text) === 0 ? (0).toFixed(4) : text;
  };
  const degrees = (radians: number): string => {
    const d = ((radians * 180) / Math.PI) % 360;
    return num(d < 0 ? d + 360 : d);
  };
  const flip = (p: Vec2): Vec2 => ({ x: p.x, y: geometry.height - p.y });
  const point = (p: Vec2, n = 0): void => {
    pair(10 + n, num(p.x));
    pair(20 + n, num(p.y));
    pair(30 + n, num(0));
  };

  pair(0, "SECTION");
  pair(2, "HEADER");
  pair(9, "$ACADVER");
  pair(1, "AC1009");
  pair(9, "$INSUNITS");
  pair(70, 4);
  pair(9, "$EXTMIN");
  point({ x: 0, y: 0 });
  pair(9, "$EXTMAX");
  point({ x: geometry.width, y: geometry.height });
  pair(0, "ENDSEC");

  pair(0, "SECTION");
  pair(2, "TABLES");
  pair(0, "TABLE");
  pair(2, "LTYPE");
  pair(70, 2);
  pair(0, "LTYPE");
  pair(2, "CONTINUOUS");
  pair(70, 0);
  pair(3, "Solid line");
  pair(72, 65);
  pair(73, 0);
  pair(40, num(0));
  pair(0, "LTYPE");
  pair(2, "DASHED");
  pair(70, 0);
  pair(3, "Dashed __ __ __");
  pair(72, 65);
  pair(73, 2);
  pair(40, num(3));
  pair(49, num(2));
  pair(49, num(-1));
  pair(0, "ENDTAB");
  const layers = [...new Map(Object.values(LAYERS).map((l) => [l.name, l])).values()];
  pair(0, "TABLE");
  pair(2, "LAYER");
  pair(70, layers.length);
  for (const l of layers) {
    pair(0, "LAYER");
    pair(2, l.name);
    pair(70, 0);
    pair(62, l.color);
    pair(6, l.linetype);
  }
  pair(0, "ENDTAB");
  pair(0, "ENDSEC");

  pair(0, "SECTION");
  pair(2, "ENTITIES");
  for (const item of geometry.items) {
    if (item.kind === "text") {
      const p = flip(item.position);
      pair(0, "TEXT");
      pair(8, LAYERS.text.name);
      point(p);
      pair(40, num(item.size * 0.72)); // DXF: the height of capitals
      pair(1, dxfText(item.text));
      if (Math.abs(item.rotation) > 1e-9) pair(50, degrees((-item.rotation * Math.PI) / 180));
      if (item.align !== "start") {
        pair(72, item.align === "middle" ? 1 : 2);
        point(p, 1);
      }
      continue;
    }
    if (item.kind === "fill") {
      const [a, b, c] = item.points.map(flip);
      if (!a || !b || !c) continue;
      pair(0, "SOLID");
      pair(8, LAYERS.dimension.name);
      point(a);
      point(b, 1);
      point(c, 2);
      point(c, 3);
      continue;
    }
    const layer = LAYERS[item.style].name;
    const s = item.shape;
    if (s.type === "line") {
      pair(0, "LINE");
      pair(8, layer);
      point(flip(s.a));
      point(flip(s.b), 1);
    } else if (s.type === "polyline") {
      pair(0, "POLYLINE");
      pair(8, layer);
      pair(66, 1);
      point({ x: 0, y: 0 });
      pair(70, s.closed ? 1 : 0);
      for (const p of s.points) {
        pair(0, "VERTEX");
        pair(8, layer);
        point(flip(p));
      }
      pair(0, "SEQEND");
      pair(8, layer);
    } else if (Math.abs(s.sweep) >= 2 * Math.PI - 1e-9) {
      pair(0, "CIRCLE");
      pair(8, layer);
      point(flip(s.center));
      pair(40, num(s.radius));
    } else {
      // Turned over, the angles change sign; DXF arcs run counter-clockwise from start to end.
      const start = -s.startAngle;
      const sweep = -s.sweep;
      pair(0, "ARC");
      pair(8, layer);
      point(flip(s.center));
      pair(40, num(s.radius));
      pair(50, degrees(sweep > 0 ? start : start + sweep));
      pair(51, degrees(sweep > 0 ? start + sweep : start));
    }
  }
  pair(0, "ENDSEC");
  pair(0, "EOF");
  return `${out.join("\n")}\n`;
}
