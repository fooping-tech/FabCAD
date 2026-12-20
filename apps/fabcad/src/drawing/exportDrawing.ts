import { type DrawingGeometry, renderDrawingDxf, renderDrawingSvg } from "@fabcad/drawing";
import { toast } from "../app/appState";
import { documentStore, downloadBlob, safeFileName } from "../app/session";
import { drawingSheet } from "./useDrawingSheet";

function ready(): DrawingGeometry | null {
  const current = drawingSheet.get().sheet;
  if (!current || current.drawing.views.length === 0) {
    toast("The drawing has no view yet. Add a Base View in the DRAWING workspace.", "warning");
    return null;
  }
  if (current.computing.length > 0) {
    toast("The views are still being computed. Try again in a moment.", "warning");
    return null;
  }
  return current.geometry;
}

/**
 * Write the sheet as SVG or DXF, or hand it to the browser's print dialog (which also saves
 * PDF) at the size of the sheet. All three come from the `DrawingGeometry` the preview shows.
 */
export function exportDrawing(format: "svg" | "dxf" | "print"): void {
  const geometry = ready();
  if (!geometry) return;
  const name = `${safeFileName(documentStore.document.name)}-drawing`;
  if (format === "svg") {
    downloadBlob(renderDrawingSvg(geometry), `${name}.svg`, "image/svg+xml");
    toast("Exported the drawing as SVG.");
    return;
  }
  if (format === "dxf") {
    downloadBlob(renderDrawingDxf(geometry), `${name}.dxf`, "application/dxf");
    toast("Exported the drawing as DXF.");
    return;
  }
  printSvg(renderDrawingSvg(geometry), geometry, name);
}

/**
 * Export from a menu. The sheet is computed by the DRAWING workspace (projecting the model in
 * every workspace would slow modelling down), so from elsewhere the user is sent there.
 */
export function exportDrawingFrom(workspace: string, format: "svg" | "dxf" | "print"): void {
  if (workspace !== "drawing") toast("Open the DRAWING workspace to export the drawing.", "warning");
  else exportDrawing(format);
}

/** Print through a hidden frame that holds nothing but the sheet, one page of its size. */
function printSvg(svg: string, geometry: DrawingGeometry, title: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    toast("This browser cannot print from here. Export SVG instead.", "error");
    return;
  }
  doc.open();
  doc.write(
    `<!doctype html><html><head><title>${title.replace(/[<&]/g, "")}</title><style>` +
      `@page{size:${geometry.width}mm ${geometry.height}mm;margin:0}` +
      `html,body{margin:0}svg{display:block;width:${geometry.width}mm;height:${geometry.height}mm}` +
      `</style></head><body>${svg.replace(/^<\?xml[^>]*\?>\s*/, "")}</body></html>`,
  );
  doc.close();
  const done = (): void => frame.remove();
  win.addEventListener("afterprint", done);
  // In case the browser never reports the end of printing.
  setTimeout(done, 5 * 60 * 1000);
  win.focus();
  win.print();
}
