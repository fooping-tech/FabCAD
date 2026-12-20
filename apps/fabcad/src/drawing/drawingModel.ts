import { type Transform, instanceMatrix } from "@fabcad/assembly";
import type { ShapeTransform } from "@fabcad/brep";
import { type CadDocument, listBodies, listInstances, setExtension } from "@fabcad/cad-document";
import { DRAWING_EXTENSION_KEY, type Drawing, normalizeDrawing } from "@fabcad/drawing";
import { instanceSteps } from "../app/exportModel";

/**
 * The drawing of a document. It lives in the document as opaque extension data, like the
 * settings of the manufacturing workspaces: saved with the project and undoable, unknown to
 * the CAD core. Pure functions.
 */
export function readDrawing(doc: CadDocument): Drawing {
  return normalizeDrawing(doc.extensions[DRAWING_EXTENSION_KEY]);
}

export const setDrawing = (drawing: Drawing, label: string) => setExtension(DRAWING_EXTENSION_KEY, drawing, label);

/** A body as a view shows it: as it is, or placed by an instance of its component. */
export interface ViewBody {
  bodyId: string;
  instanceId?: string;
  name: string;
  /** Row-major placement; null where the body lies as it was modelled. */
  matrix: Transform | null;
  steps: ShapeTransform[];
}

/**
 * The bodies a view shows. `bodyIds` null: what the model shows (visible bodies of the root,
 * and of components once per visible instance). Bodies of a component are always drawn where
 * their instances are.
 */
export function viewBodies(
  doc: CadDocument,
  bodyIds: readonly string[] | null,
  computed: ReadonlySet<string>,
): ViewBody[] {
  const root = doc.assembly.rootComponentId;
  const chosen = bodyIds ? new Set(bodyIds) : null;
  const out: ViewBody[] = [];
  for (const b of listBodies(doc)) {
    if (!computed.has(b.id)) continue;
    if (chosen ? !chosen.has(b.id) : !b.visible) continue;
    if (b.componentId === root) {
      out.push({ bodyId: b.id, name: b.name, matrix: null, steps: [] });
      continue;
    }
    for (const i of listInstances(doc, b.componentId)) {
      if (!i.visible) continue;
      out.push({
        bodyId: b.id,
        instanceId: i.id,
        name: `${i.name}/${b.name}`,
        matrix: instanceMatrix(i.transform),
        steps: instanceSteps(i.transform),
      });
    }
  }
  return out;
}
