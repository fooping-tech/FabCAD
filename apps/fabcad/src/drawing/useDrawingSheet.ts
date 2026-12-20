import type { ProjectedEdges } from "@fabcad/brep";
import {
  type Drawing,
  type DrawingGeometry,
  type ResolvedDimension,
  type ViewContent,
  buildDrawingGeometry,
  withoutCoveredHidden,
  resolveViews,
} from "@fabcad/drawing";
import { useEffect, useMemo, useReducer } from "react";
import { modelState, projectBodies, useDocument } from "../app/session";
import { TinyStore, useStore } from "../app/tinyStore";
import { type ViewContext, resolveDimension, viewExtent } from "./anchors";
import { readDrawing, viewBodies } from "./drawingModel";
import { drawingUi } from "./drawingState";

/**
 * The sheet of the document's drawing: the saved description joined with what the kernel
 * projects. Projections (hidden line removal) run in the CAD worker and are kept by what they
 * depend on (the bodies as computed, their placement, the direction), so moving a view or
 * adding a dimension costs nothing, and a change of the model projects again.
 */
const projections = new Map<string, ProjectedEdges>();
const failures = new Map<string, string>();
const pending = new Set<string>();
/** What each view showed last, kept on screen while its new projection is computed. */
const lastOfView = new Map<string, ProjectedEdges>();
const listeners = new Set<() => void>();
const MAX_KEPT = 48;

function request(key: string, run: () => Promise<ProjectedEdges>): void {
  if (projections.has(key) || failures.has(key) || pending.has(key)) return;
  pending.add(key);
  run()
    .then((edges) => {
      projections.set(key, withoutCoveredHidden(edges));
      // The oldest go first: a Map keeps the order of insertion.
      while (projections.size > MAX_KEPT) projections.delete(projections.keys().next().value!);
    })
    .catch((err: unknown) => {
      failures.set(key, err instanceof Error ? err.message : String(err));
    })
    .finally(() => {
      pending.delete(key);
      for (const l of listeners) l();
    });
}

export interface DrawingSheet {
  drawing: Drawing;
  geometry: DrawingGeometry;
  /** By view id: what is needed to pick in a view and to resolve its dimensions. */
  contexts: Record<string, ViewContext>;
  resolved: Record<string, ResolvedDimension | null>;
  /** Views whose lines are still being computed. */
  computing: string[];
  /** By view id: why a view could not be projected. */
  errors: Record<string, string>;
  /** Dimensions whose references are gone. */
  lost: string[];
}

/**
 * The sheet the workspace shows now: the main area computes it and puts it here for the side
 * panel and the exports. Null outside the DRAWING workspace: nothing is projected then.
 */
export const drawingSheet = new TinyStore<{ sheet: DrawingSheet | null }>({ sheet: null });

export function useDrawingSheet(): DrawingSheet {
  const doc = useDocument();
  const models = useStore(modelState, (s) => s.bodies);
  const waiting = useStore(modelState, (s) => s.cached || s.busy || s.kernel !== "ready");
  const preview = useStore(drawingUi, (s) => s.preview);
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    listeners.add(bump);
    return () => void listeners.delete(bump);
  }, []);

  const saved = useMemo(() => readDrawing(doc), [doc.extensions]);
  const drawing = preview ?? saved;

  /** Views with their bodies and the key of their projection. */
  const views = useMemo(() => {
    const computed = new Set(Object.keys(models));
    return resolveViews(drawing).map((view) => {
      const bodies = viewBodies(doc, view.bodyIds, computed);
      const key = JSON.stringify([
        bodies.map((b) => [b.bodyId, models[b.bodyId]?.hash, b.steps]),
        view.frame.direction,
        view.frame.xDir,
        view.view.hidden,
      ]);
      return { view, bodies, key, extent: viewExtent(view.frame, bodies, models) };
    });
  }, [drawing.views, drawing.projection, doc.bodies, doc.assembly, models]);

  useEffect(() => {
    // The engine holds the bodies only once it has computed them.
    if (waiting) return;
    for (const v of views) {
      if (v.bodies.length === 0) continue;
      request(v.key, () =>
        projectBodies(
          v.bodies.map((b) => ({ id: b.bodyId, name: b.name, ...(b.steps.length > 0 ? { steps: b.steps } : {}) })),
          { direction: v.view.frame.direction, xDir: v.view.frame.xDir },
          v.view.view.hidden,
        ),
      );
    }
  }, [views, waiting]);

  return useMemo(() => {
    const contents: Record<string, ViewContent> = {};
    const contexts: Record<string, ViewContext> = {};
    const computing: string[] = [];
    const errors: Record<string, string> = {};
    for (const v of views) {
      const id = v.view.view.id;
      const fresh = v.bodies.length === 0 ? { visible: [], tangent: [], hidden: [] } : projections.get(v.key);
      if (fresh) lastOfView.set(id, fresh);
      else if (failures.has(v.key)) errors[id] = failures.get(v.key)!;
      else computing.push(id);
      const content: ViewContent = { ...v.extent, edges: fresh ?? lastOfView.get(id) ?? null };
      contents[id] = content;
      contexts[id] = { view: v.view, content, bodies: v.bodies, models };
    }
    const resolved: Record<string, ResolvedDimension | null> = {};
    const lost: string[] = [];
    for (const d of drawing.dimensions) {
      const ctx = contexts[d.viewId];
      const r = ctx ? resolveDimension(ctx, d) : null;
      resolved[d.id] = r;
      if (!r) lost.push(d.id);
    }
    const geometry = buildDrawingGeometry(drawing, { views: contents, dimensions: resolved, title: doc.name });
    return { drawing, geometry, contexts, resolved, computing, errors, lost };
  }, [views, drawing, doc.name, models, tick]);
}
