import {
  type DrawingDimension,
  type DrawingItem,
  FONT_FAMILY,
  LINE_STYLES,
  type ResolvedDimension,
  type SheetBounds,
  addDimension,
  addView,
  dimensionItems,
  directionTowards,
  directionVector,
  drawingPaths,
  fillPath,
  pickDimension,
  pickView,
  shapePath,
  updateDimension,
  updateView,
  type Drawing,
  type NewDimension,
} from "@fabcad/drawing";
import type { Vec2 } from "@fabcad/geometry";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "../app/appState";
import { run } from "../app/session";
import { useStore } from "../app/tinyStore";
import { type PickTarget, type ViewContext, pickTarget, resolveDimension } from "./anchors";
import "./drawing.css";
import { setDrawing } from "./drawingModel";
import { addBaseView, drawingUi } from "./drawingState";
import { type DimensionDraft, draftOfOne, draftOfTwo, placementAt } from "./placement";
import { type DrawingSheet, drawingSheet, useDrawingSheet } from "./useDrawingSheet";

/** Picking distance on the screen, px. */
const PICK_PX = 7;
const ACCENT = "#2f6f9e";

interface ViewTransform {
  /** Screen px of the sheet's top left corner. */
  x: number;
  y: number;
  /** px per mm. */
  scale: number;
}

/** A dimension made of a draft and the pointer: what the next click would add. */
function draftedDimension(
  draft: DimensionDraft,
  ctx: ViewContext,
  p: Vec2,
): { dimension: DrawingDimension; resolved: ResolvedDimension } | null {
  const common = { id: "preview", viewId: ctx.view.view.id };
  const start: DrawingDimension =
    draft.type === "linear"
      ? { ...common, type: "linear", a: draft.a, b: draft.b, orientation: draft.fixed ?? "aligned", offset: 0 }
      : draft.type === "angle"
        ? { ...common, type: "angle", a: draft.a, b: draft.b, position: { x: 1, y: 0 } }
        : { ...common, type: draft.type, edge: draft.edge, angle: 0, length: 0 };
  const resolved = resolveDimension(ctx, start);
  if (!resolved) return null;
  const patch = placementAt(
    { type: start.type, ...(draft.type === "linear" && draft.fixed ? { orientation: draft.fixed } : {}) },
    resolved,
    p,
  );
  return patch ? { dimension: { ...start, ...patch } as DrawingDimension, resolved } : null;
}

function Items({ items, color, px }: { items: readonly DrawingItem[]; color: string; px: number }): ReactNode {
  return (
    <g>
      {items.map((item, i) =>
        item.kind === "stroke" ? (
          <path key={i} d={shapePath(item.shape)} fill="none" stroke={color} strokeWidth={Math.max(LINE_STYLES[item.style].width, px)} strokeLinecap="round" />
        ) : item.kind === "fill" ? (
          <path key={i} d={fillPath(item)} fill={color} />
        ) : (
          <SheetText key={i} item={item} color={color} />
        ),
      )}
    </g>
  );
}

function SheetText({ item, color }: { item: Extract<DrawingItem, { kind: "text" }>; color: string }): ReactNode {
  return (
    <text
      x={item.position.x}
      y={item.position.y}
      fontSize={item.size}
      textAnchor={item.align}
      fill={color}
      transform={item.rotation ? `rotate(${item.rotation} ${item.position.x} ${item.position.y})` : undefined}
    >
      {item.text}
    </text>
  );
}

const HINTS = {
  select: "Drag a view or a dimension to move it. Drag the sheet to pan, scroll to zoom.",
  projected: "Click beside the selected view to place a projected view on that side. Esc ends.",
  dimension:
    "Click an edge or a circle, or two points, an edge and a point, or two edges; then click where the dimension goes. Esc cancels.",
} as const;

/** Main area of the DRAWING workspace: the sheet, zoomable, with its views and dimensions. */
export function DrawingMain(): ReactNode {
  const sheet = useDrawingSheet();
  const ui = useStore(drawingUi, (s) => s);
  const hostRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<ViewTransform | null>(null);
  const [pointer, setPointer] = useState<Vec2 | null>(null);
  const { geometry, drawing } = sheet;

  useEffect(() => {
    drawingSheet.set({ sheet });
  }, [sheet]);
  useEffect(() => () => drawingSheet.set({ sheet: null }), []);
  // A selection whose view or dimension is gone (undo, delete) is dropped.
  useEffect(() => {
    const s = drawingUi.get().selection;
    if (!s) return;
    const exists =
      s.type === "view" ? drawing.views.some((v) => v.id === s.id) : drawing.dimensions.some((d) => d.id === s.id);
    if (!exists) drawingUi.set({ selection: null });
  }, [drawing]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = (): void => setSize({ width: host.clientWidth, height: host.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const fit = useCallback((): void => {
    if (size.width === 0 || size.height === 0) return;
    const scale = Math.min((size.width - 48) / geometry.width, (size.height - 72) / geometry.height);
    setView({
      scale,
      x: (size.width - geometry.width * scale) / 2,
      y: (size.height - geometry.height * scale) / 2 + 8,
    });
  }, [size.width, size.height, geometry.width, geometry.height]);
  // Fit when first shown and whenever the sheet changes its size.
  const fitted = useRef("");
  useEffect(() => {
    const key = `${geometry.width}x${geometry.height}`;
    if (size.width > 0 && fitted.current !== key) {
      fitted.current = key;
      fit();
    }
  }, [fit, geometry.width, geometry.height, size.width]);

  const toSheet = (e: { clientX: number; clientY: number }): Vec2 => {
    const rect = hostRef.current!.getBoundingClientRect();
    const v = view!;
    return { x: (e.clientX - rect.left - v.x) / v.scale, y: (e.clientY - rect.top - v.y) / v.scale };
  };
  const tolerance = view ? PICK_PX / view.scale : 1;

  // In development, where the sheet lies on the screen, for driving the page from a script.
  useEffect(() => {
    if (!import.meta.env.DEV || !view) return;
    const host = window as unknown as { __fabcadDrawing?: unknown };
    host.__fabcadDrawing = {
      sheetToScreen: (p: Vec2) => {
        const rect = hostRef.current!.getBoundingClientRect();
        return { x: rect.left + view.x + p.x * view.scale, y: rect.top + view.y + p.y * view.scale };
      },
      sheet: () => drawingSheet.get().sheet,
    };
  }, [view]);

  const zoomAt = (clientX: number, clientY: number, factor: number): void => {
    setView((v) => {
      if (!v) return v;
      const rect = hostRef.current!.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const scale = Math.max(0.2, Math.min(80, v.scale * factor));
      const k = scale / v.scale;
      return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  };
  // React listens to wheel passively: the page would scroll or zoom instead.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    return () => host.removeEventListener("wheel", onWheel);
  }, []);

  // ----------------------------------------------------------------- picking

  /** What the dimension tool would pick at a point: in the view of the first pick, if any. */
  const targetAt = (p: Vec2): PickTarget | null => {
    const first = drawingUi.get().firstPick;
    let best: PickTarget | null = null;
    for (const ctx of Object.values(sheet.contexts)) {
      if (first && ctx.view.view.id !== first.viewId) continue;
      const t = pickTarget(ctx, p, tolerance);
      // Points win over edges, also across views that overlap.
      if (t && (!best || (t.kind === "point" && best.kind !== "point"))) best = t;
    }
    return best;
  };

  const hover = useMemo(
    () => (ui.tool === "dimension" && pointer && !ui.draft ? targetAt(pointer) : null),
    [ui.tool, ui.draft, ui.firstPick, pointer, sheet.contexts, tolerance],
  );

  const drafted = useMemo(() => {
    if (ui.tool !== "dimension" || !pointer) return null;
    const pending = ui.draft ?? (ui.firstPick && !hover ? oneDraft(ui.firstPick) : null);
    const ctx = pending ? sheet.contexts[pending.viewId] : undefined;
    const made = pending && ctx ? draftedDimension(pending.draft, ctx, pointer) : null;
    return made && ctx ? { ...made, scale: ctx.view.scale } : null;
  }, [ui.tool, ui.draft, ui.firstPick, hover, pointer, sheet.contexts]);

  const commitDimension = (pending: { viewId: string; draft: DimensionDraft }, p: Vec2): void => {
    const ctx = sheet.contexts[pending.viewId];
    const made = ctx ? draftedDimension(pending.draft, ctx, p) : null;
    if (!made) {
      toast("This cannot be dimensioned here.", "warning");
      drawingUi.set({ draft: null, firstPick: null });
      return;
    }
    const { id: _id, ...fields } = made.dimension;
    const added = addDimension(drawing, fields as NewDimension);
    run(setDrawing(added.drawing, "Add dimension"));
    drawingUi.set({ draft: null, firstPick: null, selection: { type: "dimension", id: added.id } });
  };

  const dimensionClick = (p: Vec2): void => {
    const s = drawingUi.get();
    if (s.draft) {
      commitDimension(s.draft, p);
      return;
    }
    const target = targetAt(p);
    if (!s.firstPick) {
      if (!target) return;
      const alone = target.kind === "circle" ? draftOfOne(target) : null;
      if (alone) drawingUi.set({ draft: { viewId: target.viewId, draft: alone } });
      else drawingUi.set({ firstPick: target });
      return;
    }
    if (target) {
      const draft = draftOfTwo(s.firstPick, target);
      if (draft) drawingUi.set({ draft: { viewId: target.viewId, draft }, firstPick: null });
      else toast("These two cannot be dimensioned together.", "warning");
      return;
    }
    // Empty space after one edge: the length of that edge goes here.
    const alone = oneDraft(s.firstPick);
    if (alone) commitDimension(alone, p);
  };

  const projectedGhost = useMemo(() => {
    if (ui.tool !== "projected" || ui.selection?.type !== "view" || !pointer) return null;
    const parent = geometry.views.find((v) => v.id === ui.selection!.id);
    const ctx = sheet.contexts[ui.selection.id];
    if (!parent || !ctx) return null;
    const origin = ctx.view.position;
    const direction = directionTowards({ x: pointer.x - origin.x, y: pointer.y - origin.y });
    const step = directionVector(direction);
    const center = { x: step.x === 0 ? origin.x : pointer.x, y: step.y === 0 ? origin.y : pointer.y };
    const w = (parent.bounds.maxX - parent.bounds.minX) / 2;
    const h = (parent.bounds.maxY - parent.bounds.minY) / 2;
    return { parentId: parent.id, direction, origin, center, w, h };
  }, [ui.tool, ui.selection, pointer, geometry.views, sheet.contexts]);

  // ------------------------------------------------------------------ pointer

  const drag = useRef<
    | { kind: "pan"; x: number; y: number; from: ViewTransform }
    | { kind: "view" | "dimension"; id: string; start: Vec2; base: Drawing; moved: boolean }
    | null
  >(null);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!view || (e.target as HTMLElement).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toSheet(e);
    setPointer(p);
    const pan = (): void => {
      drag.current = { kind: "pan", x: e.clientX, y: e.clientY, from: view };
    };
    if (e.button !== 0) {
      pan();
      return;
    }
    const s = drawingUi.get();
    if (s.tool === "dimension") {
      dimensionClick(p);
      return;
    }
    if (s.tool === "projected" && projectedGhostAt(p)) return;
    const dimension = pickDimension(geometry, p, tolerance);
    const picked = dimension ?? pickView(geometry, p, tolerance);
    if (!picked) {
      drawingUi.set({ selection: null });
      pan();
      return;
    }
    const kind = dimension ? "dimension" : "view";
    drawingUi.set({ selection: { type: kind, id: picked } });
    drag.current = { kind, id: picked, start: p, base: drawing, moved: false };
  };

  /** Projected View tool: add the view the ghost shows. */
  const projectedGhostAt = (p: Vec2): boolean => {
    const s = drawingUi.get();
    if (s.selection?.type !== "view") return false;
    const ctx = sheet.contexts[s.selection.id];
    if (!ctx) return false;
    const offset = { x: p.x - ctx.view.position.x, y: p.y - ctx.view.position.y };
    if (Math.hypot(offset.x, offset.y) < 5) return true;
    const parent = ctx.view.view;
    const added = addView(drawing, {
      type: "projected",
      parentId: parent.id,
      direction: directionTowards(offset),
      offset,
      hidden: parent.hidden,
      tangent: parent.tangent,
    });
    run(setDrawing(added.drawing, "Add projected view"));
    return true;
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!view) return;
    const d = drag.current;
    if (d?.kind === "pan") {
      setView({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
      return;
    }
    const p = toSheet(e);
    setPointer(p);
    if (!d) return;
    const delta = { x: p.x - d.start.x, y: p.y - d.start.y };
    if (!d.moved && Math.hypot(delta.x, delta.y) * view.scale < 3) return;
    d.moved = true;
    if (d.kind === "view") {
      const v = d.base.views.find((o) => o.id === d.id);
      if (!v) return;
      const patch =
        v.type === "base"
          ? { position: { x: v.position.x + delta.x, y: v.position.y + delta.y } }
          : { offset: { x: v.offset.x + delta.x, y: v.offset.y + delta.y } };
      drawingUi.set({ preview: updateView(d.base, d.id, patch) });
    } else {
      const dimension = d.base.dimensions.find((o) => o.id === d.id);
      const resolved = sheet.resolved[d.id];
      if (!dimension || !resolved) return;
      const patch = placementAt(dimension, resolved, p);
      if (patch) drawingUi.set({ preview: updateDimension(d.base, d.id, patch) });
    }
  };

  const onPointerUp = (): void => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.kind === "pan") return;
    const preview = drawingUi.get().preview;
    if (d.moved && preview) run(setDrawing(preview, d.kind === "view" ? "Move view" : "Move dimension"));
    drawingUi.set({ preview: null });
  };

  // ------------------------------------------------------------------- render

  const paths = useMemo(() => drawingPaths(geometry), [geometry]);
  const selected = ui.selection;
  const isSelected = (owner: { type: string; id: string } | undefined): boolean =>
    !!owner && !!selected && owner.type === selected.type && owner.id === selected.id && owner.type === "dimension";
  const px = view ? 1 / view.scale : 1;
  const box = (b: SheetBounds, pad: number): { x: number; y: number; width: number; height: number } => ({
    x: b.minX - pad,
    y: b.minY - pad,
    width: b.maxX - b.minX + 2 * pad,
    height: b.maxY - b.minY + 2 * pad,
  });

  return (
    <div
      ref={hostRef}
      className={`drawing-main tool-${ui.tool}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => !drag.current && setPointer(null)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {view && (
        <svg width={size.width} height={size.height} role="img" aria-label="Drawing sheet">
          <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`} fontFamily={FONT_FAMILY}>
            <rect className="drawing-paper" width={geometry.width} height={geometry.height} />
            <g fill="none" strokeLinecap="round" strokeLinejoin="round">
              {paths.map((p) => {
                const style = LINE_STYLES[p.style];
                return (
                  <path
                    key={p.key}
                    d={p.d}
                    stroke={isSelected(p.owner) ? ACCENT : "#111"}
                    // Never thinner than a hairline on the screen, however far zoomed out.
                    strokeWidth={Math.max(style.width, (p.style === "visible" || p.style === "frame" ? 1.1 : 0.7) * px)}
                    strokeDasharray={style.dash}
                  />
                );
              })}
            </g>
            {geometry.items.map((item, i) =>
              item.kind === "fill" ? (
                <path key={i} d={fillPath(item)} fill={isSelected(item.owner) ? ACCENT : "#111"} />
              ) : item.kind === "text" ? (
                <SheetText key={i} item={item} color={isSelected(item.owner) ? ACCENT : "#111"} />
              ) : null,
            )}
            {geometry.views.map((v) => {
              const on = selected?.type === "view" && selected.id === v.id;
              const busy = sheet.computing.includes(v.id);
              const error = sheet.errors[v.id];
              if (!on && !busy && !error) return null;
              return (
                <g key={v.id}>
                  <rect
                    {...box(v.bounds, 3)}
                    className={`drawing-view-box${on ? " on" : ""}`}
                    strokeWidth={px}
                    strokeDasharray={`${4 * px} ${3 * px}`}
                  />
                  {(busy || error) && (
                    <text
                      x={(v.bounds.minX + v.bounds.maxX) / 2}
                      y={v.bounds.maxY + 3 + 12 * px}
                      fontSize={11 * px}
                      textAnchor="middle"
                      className={error ? "drawing-note error" : "drawing-note"}
                    >
                      {error ?? "Computing…"}
                    </text>
                  )}
                </g>
              );
            })}
            {projectedGhost && (
              <g className="drawing-ghost">
                <line
                  x1={projectedGhost.origin.x}
                  y1={projectedGhost.origin.y}
                  x2={projectedGhost.center.x}
                  y2={projectedGhost.center.y}
                  strokeWidth={px}
                  strokeDasharray={`${3 * px} ${3 * px}`}
                />
                <rect
                  x={projectedGhost.center.x - projectedGhost.w}
                  y={projectedGhost.center.y - projectedGhost.h}
                  width={projectedGhost.w * 2}
                  height={projectedGhost.h * 2}
                  strokeWidth={1.5 * px}
                />
              </g>
            )}
            {ui.firstPick && <Target target={ui.firstPick} px={px} />}
            {hover && <Target target={hover} px={px} />}
            {drafted && (
              <Items
                items={dimensionItems(drafted.dimension, drafted.resolved, drafted.scale, drawing.decimals, undefined)}
                color={ACCENT}
                px={px}
              />
            )}
          </g>
        </svg>
      )}
      <div className="drawing-hint" role="status">
        {HINTS[ui.tool]}
      </div>
      <div className="view-tools">
        <div className="view-card">
          <div className="view-row">
            <button onClick={() => zoomAt(size.width / 2 + (hostRef.current?.getBoundingClientRect().left ?? 0), size.height / 2 + (hostRef.current?.getBoundingClientRect().top ?? 0), 1 / 1.3)} title="Zoom out" aria-label="Zoom out">
              −
            </button>
            <button onClick={fit} title="Show the whole sheet">
              Fit
            </button>
            <button onClick={() => zoomAt(size.width / 2 + (hostRef.current?.getBoundingClientRect().left ?? 0), size.height / 2 + (hostRef.current?.getBoundingClientRect().top ?? 0), 1.3)} title="Zoom in" aria-label="Zoom in">
              +
            </button>
          </div>
        </div>
      </div>
      {drawing.views.length === 0 && (
        <div className="overlay-note">
          <div className="overlay-card">
            <h3>No views yet</h3>
            <p>A drawing starts with a base view of the model. Projected views and dimensions are added to it.</p>
            <button className="btn accent" onClick={addBaseView}>
              Add Base View
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** One pick as a dimension of its own, with the view it is in. */
function oneDraft(target: PickTarget): { viewId: string; draft: DimensionDraft } | null {
  const draft = draftOfOne(target);
  return draft ? { viewId: target.viewId, draft } : null;
}

/** Marks what the dimension tool has picked or would pick. */
function Target({ target, px }: { target: PickTarget; px: number }): ReactNode {
  if (target.kind === "point") {
    return <circle className="drawing-target point" cx={target.at.x} cy={target.at.y} r={4 * px} strokeWidth={1.5 * px} />;
  }
  if (target.kind === "line") {
    return <line className="drawing-target" x1={target.a.x} y1={target.a.y} x2={target.b.x} y2={target.b.y} strokeWidth={3 * px} />;
  }
  return <circle className="drawing-target" cx={target.center.x} cy={target.center.y} r={target.radius} strokeWidth={3 * px} />;
}

export type { DrawingSheet };
