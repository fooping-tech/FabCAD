import type { Vec2 } from "@fabcad/geometry";
import type { DrawingGeometry, DrawingItem, ItemOwner, LineStyle, SheetShape } from "./sheet";

/** Line widths (mm) and dashes of the line styles, after ISO 128. */
export const LINE_STYLES: Record<LineStyle, { width: number; dash?: string }> = {
  visible: { width: 0.35 },
  hidden: { width: 0.18, dash: "2 1" },
  tangent: { width: 0.13 },
  dimension: { width: 0.13 },
  frame: { width: 0.5 },
  thin: { width: 0.18 },
};

const num = (v: number): string => {
  const t = v.toFixed(3);
  return Number(t) === 0 ? "0" : t.replace(/\.?0+$/, "");
};
const pt = (p: Vec2): string => `${num(p.x)} ${num(p.y)}`;

/** SVG path data of one shape. */
export function shapePath(shape: SheetShape): string {
  if (shape.type === "line") return `M${pt(shape.a)}L${pt(shape.b)}`;
  if (shape.type === "polyline") {
    return shape.points.map((p, i) => `${i === 0 ? "M" : "L"}${pt(p)}`).join("") + (shape.closed ? "Z" : "");
  }
  const at = (a: number): Vec2 => ({
    x: shape.center.x + shape.radius * Math.cos(a),
    y: shape.center.y + shape.radius * Math.sin(a),
  });
  const r = num(shape.radius);
  // With Y down, growing angles turn clockwise on the screen: SVG's sweep flag 1.
  const flag = shape.sweep > 0 ? 1 : 0;
  const start = at(shape.startAngle);
  if (Math.abs(shape.sweep) >= 2 * Math.PI - 1e-9) {
    const half = at(shape.startAngle + Math.PI);
    return `M${pt(start)}A${r} ${r} 0 1 ${flag} ${pt(half)}A${r} ${r} 0 1 ${flag} ${pt(start)}`;
  }
  const large = Math.abs(shape.sweep) > Math.PI ? 1 : 0;
  return `M${pt(start)}A${r} ${r} 0 ${large} ${flag} ${pt(at(shape.startAngle + shape.sweep))}`;
}

export interface DrawingPath {
  key: string;
  style: LineStyle;
  owner?: ItemOwner;
  d: string;
}

/** The strokes joined into one path per owner and line style, in drawing order. */
export function drawingPaths(geometry: DrawingGeometry): DrawingPath[] {
  const paths = new Map<string, DrawingPath & { parts: string[] }>();
  for (const item of geometry.items) {
    if (item.kind !== "stroke") continue;
    const key = `${item.owner ? `${item.owner.type}:${item.owner.id}` : "sheet"}/${item.style}`;
    let path = paths.get(key);
    if (!path) {
      path = { key, style: item.style, ...(item.owner ? { owner: item.owner } : {}), d: "", parts: [] };
      paths.set(key, path);
    }
    path.parts.push(shapePath(item.shape));
  }
  return [...paths.values()].map(({ parts, ...p }) => ({ ...p, d: parts.join("") }));
}

export const fillPath = (item: Extract<DrawingItem, { kind: "fill" }>): string =>
  `${item.points.map((p, i) => `${i === 0 ? "M" : "L"}${pt(p)}`).join("")}Z`;

const escapeXml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const FONT_FAMILY = "Helvetica, Arial, 'Noto Sans JP', sans-serif";

export interface DrawingSvgOptions {
  /** Fill the sheet with white. Default true. */
  background?: boolean;
}

/** The sheet as an SVG document in millimetres. Pure string building. */
export function renderDrawingSvg(geometry: DrawingGeometry, options: DrawingSvgOptions = {}): string {
  const { width, height } = geometry;
  const out: string[] = [];
  out.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}mm" height="${num(height)}mm" viewBox="0 0 ${num(width)} ${num(height)}">`,
  );
  if (options.background !== false) out.push(`<rect width="${num(width)}" height="${num(height)}" fill="#fff"/>`);
  out.push(`<g fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round">`);
  for (const p of drawingPaths(geometry)) {
    const s = LINE_STYLES[p.style];
    const dash = s.dash ? ` stroke-dasharray="${s.dash}"` : "";
    const id = p.owner ? ` data-${p.owner.type}="${escapeXml(p.owner.id)}"` : "";
    out.push(`<path class="${p.style}"${id} stroke-width="${s.width}"${dash} d="${p.d}"/>`);
  }
  out.push(`</g>`);
  out.push(`<g fill="#000" stroke="none">`);
  for (const item of geometry.items) if (item.kind === "fill") out.push(`<path d="${fillPath(item)}"/>`);
  out.push(`</g>`);
  out.push(`<g fill="#000" stroke="none" font-family="${escapeXml(FONT_FAMILY)}">`);
  for (const item of geometry.items) {
    if (item.kind !== "text") continue;
    const rotate =
      Math.abs(item.rotation) > 1e-9
        ? ` transform="rotate(${num(item.rotation)} ${pt(item.position)})"`
        : "";
    out.push(
      `<text x="${num(item.position.x)}" y="${num(item.position.y)}" font-size="${num(item.size)}" text-anchor="${item.align}"${rotate}>${escapeXml(item.text)}</text>`,
    );
  }
  out.push(`</g>`);
  out.push(`</svg>`);
  return `${out.join("\n")}\n`;
}
