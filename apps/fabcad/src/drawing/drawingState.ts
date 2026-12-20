import {
  type NewView,
  type Drawing,
  addView,
  orientationFrame,
  removeDimension,
  removeView,
  sheetExtent,
  suggestScale,
} from "@fabcad/drawing";
import { toast } from "../app/appState";
import { documentStore, modelState, run } from "../app/session";
import { TinyStore } from "../app/tinyStore";
import { type PickTarget, viewExtent } from "./anchors";
import { readDrawing, setDrawing, viewBodies } from "./drawingModel";
import type { DimensionDraft } from "./placement";

export type DrawingTool = "select" | "projected" | "dimension";

export type DrawingSelection = { type: "view" | "dimension"; id: string } | null;

/** UI-only state of the DRAWING workspace (never saved in the document). */
export interface DrawingUiState {
  tool: DrawingTool;
  selection: DrawingSelection;
  /** Dimension tool: what was picked first, while a second pick or a place is awaited. */
  firstPick: PickTarget | null;
  /** Dimension tool: decided by the picks, waiting for the click that places it. */
  draft: { viewId: string; draft: DimensionDraft } | null;
  /** The drawing while something is dragged: shown instead of the document's, saved on release. */
  preview: Drawing | null;
}

export const drawingUi = new TinyStore<DrawingUiState>({
  tool: "select",
  selection: null,
  firstPick: null,
  draft: null,
  preview: null,
});

/** Change the drawing as one undoable step. */
export function updateDrawing(change: (drawing: Drawing) => Drawing, label: string): void {
  const current = readDrawing(documentStore.document);
  const next = change(current);
  if (next !== current) run(setDrawing(next, label));
}

export function setDrawingTool(tool: DrawingTool): void {
  const s = drawingUi.get();
  if (tool === "projected" && s.selection?.type !== "view") {
    toast("Select the view to project from first.", "warning");
    return;
  }
  drawingUi.set({ tool: s.tool === tool ? "select" : tool, firstPick: null, draft: null, preview: null });
}

/** Esc: drop the picks of the running tool first, then the tool, then the selection. */
export function drawingEscape(): void {
  const s = drawingUi.get();
  if (s.draft || s.firstPick) drawingUi.set({ draft: null, firstPick: null });
  else if (s.tool !== "select") drawingUi.set({ tool: "select" });
  else drawingUi.set({ selection: null });
}

export function deleteDrawingSelection(): void {
  const { selection } = drawingUi.get();
  if (!selection) return;
  drawingUi.set({ selection: null, tool: "select", firstPick: null, draft: null });
  if (selection.type === "view") updateDrawing((d) => removeView(d, selection.id), "Delete view");
  else updateDrawing((d) => removeDimension(d, selection.id), "Delete dimension");
}

/**
 * Add a base view of everything the model shows: the front, at a scale that leaves room for
 * projected views, placed in the lower left part of the sheet (where the front view goes in
 * third angle projection) or beside the views already there.
 */
export function addBaseView(): void {
  const doc = documentStore.document;
  const models = modelState.get().bodies;
  const bodies = viewBodies(doc, null, new Set(Object.keys(models)));
  if (bodies.length === 0) {
    toast("There is no visible body to draw. Design one in the DESIGN workspace first.", "warning");
    return;
  }
  // The size of everything shown together, as the front, the top and the side see it.
  const extent = Math.max(
    ...(["front", "top", "right"] as const).flatMap((o) => {
      const { halfSize } = viewExtent(orientationFrame(o), bodies, models);
      return [halfSize.x * 2, halfSize.y * 2];
    }),
  );
  const drawing = readDrawing(doc);
  const sheet = sheetExtent(drawing);
  const bases = drawing.views.filter((v) => v.type === "base").length;
  const view: NewView = {
    type: "base",
    orientation: "front",
    scale: suggestScale(extent, sheet),
    position: {
      x: Math.min(sheet.width * 0.3 + bases * 30, sheet.width - 40),
      y: Math.min(sheet.height * 0.55 + bases * 20, sheet.height - 50),
    },
    bodyIds: null,
    hidden: false,
    tangent: false,
  };
  const added = addView(drawing, view);
  run(setDrawing(added.drawing, "Add base view"));
  drawingUi.set({ selection: { type: "view", id: added.id }, tool: "select", firstPick: null, draft: null });
}
