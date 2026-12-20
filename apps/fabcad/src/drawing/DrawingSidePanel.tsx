import { listBodies } from "@fabcad/cad-document";
import {
  type BaseView,
  type Drawing,
  type DrawingDimension,
  type LinearOrientation,
  type ProjectionMethod,
  SHEET_SIZES,
  STANDARD_SCALES,
  type SheetOrientation,
  type SheetSize,
  type TitleBlock,
  VIEW_ORIENTATIONS,
  type ViewOrientation,
  dimensionText,
  scaleLabel,
  updateDimension,
  updateView,
} from "@fabcad/drawing";
import { type ReactNode, useId, useState } from "react";
import { modelState, useDocument } from "../app/session";
import { useStore } from "../app/tinyStore";
import { CheckField, Section, SegmentedField } from "../fabrication/fields";
import "../fabrication/fabrication.css";
import { Icon } from "../ui/Icon";
import { deleteDrawingSelection, drawingUi, updateDrawing } from "./drawingState";
import { exportDrawing } from "./exportDrawing";
import { drawingSheet } from "./useDrawingSheet";

const ORIENTATION_LABELS: Record<ViewOrientation, string> = {
  front: "Front",
  back: "Back",
  top: "Top",
  bottom: "Bottom",
  left: "Left",
  right: "Right",
  iso: "Isometric",
};

const DIMENSION_LABELS: Record<DrawingDimension["type"], string> = {
  linear: "Linear",
  diameter: "Diameter",
  radius: "Radius",
  angle: "Angle",
};

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}): ReactNode {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Text that may be emptied; committed on blur or Enter. */
function FreeText({
  label,
  value,
  placeholder,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onCommit: (value: string) => void;
}): ReactNode {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (): void => {
    if (draft === null) return;
    const text = draft.trim();
    setDraft(null);
    if (text !== value) onCommit(text);
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={draft ?? value}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          else if (e.key === "Escape") setDraft(null);
          e.stopPropagation();
        }}
      />
    </div>
  );
}

const today = (): string => {
  const d = new Date();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

function ViewSection({ drawing, viewId }: { drawing: Drawing; viewId: string }): ReactNode {
  const doc = useDocument();
  const computed = useStore(modelState, (s) => s.bodies);
  const view = drawing.views.find((v) => v.id === viewId);
  if (!view) return null;
  const change = (patch: Partial<BaseView>, label: string): void =>
    updateDrawing((d) => updateView(d, view.id, patch), label);
  const bodies = listBodies(doc).filter((b) => computed[b.id]);
  const scales = view.type === "base" && !STANDARD_SCALES.includes(view.scale) ? [view.scale, ...STANDARD_SCALES] : STANDARD_SCALES;
  return (
    <Section title="View">
      <div className="form">
        <FreeText label="Name" value={view.name} onCommit={(name) => name && change({ name }, "Rename view")} />
        {view.type === "base" ? (
          <>
            <Select
              label="Orientation"
              value={view.orientation}
              options={VIEW_ORIENTATIONS.map((o) => ({ value: o, label: ORIENTATION_LABELS[o] }))}
              onChange={(orientation) => change({ orientation }, "Change view orientation")}
            />
            <Select
              label="Scale"
              value={String(view.scale)}
              options={scales.map((s) => ({ value: String(s), label: scaleLabel(s) }))}
              onChange={(s) => change({ scale: Number(s) }, "Change view scale")}
            />
          </>
        ) : (
          <p className="field-hint">
            Projected from {drawing.views.find((v) => v.id === view.parentId)?.name ?? "a view"}: it takes
            the scale and the bodies of its base view, and stays in line with its parent.
          </p>
        )}
        <CheckField label="Hidden lines" checked={view.hidden} onChange={(hidden) => change({ hidden }, "Change hidden lines")} />
        <CheckField
          label="Tangent edges"
          checked={view.tangent}
          onChange={(tangent) => change({ tangent }, "Change tangent edges")}
        />
        {view.type === "base" && (
          <>
            <CheckField
              label="All visible bodies"
              checked={view.bodyIds === null}
              onChange={(all) =>
                change({ bodyIds: all ? null : bodies.filter((b) => b.visible).map((b) => b.id) }, "Change bodies of view")
              }
            />
            {view.bodyIds !== null &&
              bodies.map((b) => (
                <div key={b.id} style={{ paddingLeft: 16 }}>
                  <CheckField
                    label={b.name}
                    checked={view.bodyIds!.includes(b.id)}
                    onChange={(on) =>
                      change(
                        { bodyIds: on ? [...view.bodyIds!, b.id] : view.bodyIds!.filter((id) => id !== b.id) },
                        "Change bodies of view",
                      )
                    }
                  />
                </div>
              ))}
          </>
        )}
        <button className="btn" onClick={deleteDrawingSelection}>
          Delete view
        </button>
      </div>
    </Section>
  );
}

const LINEAR: readonly { value: LinearOrientation; label: string; title: string }[] = [
  { value: "horizontal", label: "Horiz.", title: "Measured across the sheet" },
  { value: "vertical", label: "Vert.", title: "Measured up the sheet" },
  { value: "aligned", label: "Aligned", title: "Measured from point to point" },
];

function DimensionSection({ drawing, dimension, text }: { drawing: Drawing; dimension: DrawingDimension; text: string | null }): ReactNode {
  return (
    <Section title="Dimension">
      <div className="form">
        <dl className="kv">
          <dt>Type</dt>
          <dd>{DIMENSION_LABELS[dimension.type]}</dd>
          <dt>Value</dt>
          <dd>{text ?? "—"}</dd>
          <dt>View</dt>
          <dd>{drawing.views.find((v) => v.id === dimension.viewId)?.name}</dd>
        </dl>
        {text === null && (
          <p className="field-hint">
            The edge or point this dimension was attached to is gone, or the view no longer shows it.
            Delete the dimension, or undo the change of the model.
          </p>
        )}
        {dimension.type === "linear" && dimension.orientation !== "perpendicular" && (
          <SegmentedField
            label="Measure"
            value={dimension.orientation}
            options={LINEAR}
            onChange={(orientation) =>
              updateDrawing((d) => updateDimension(d, dimension.id, { orientation }), "Change dimension")
            }
          />
        )}
        <button className="btn" onClick={deleteDrawingSelection}>
          Delete dimension
        </button>
      </div>
    </Section>
  );
}

/** Content of the left side panel in the DRAWING workspace. */
export function DrawingSidePanel(): ReactNode {
  const doc = useDocument();
  const sheet = useStore(drawingSheet, (s) => s.sheet);
  const selection = useStore(drawingUi, (s) => s.selection);
  if (!sheet) return null;
  const { drawing } = sheet;
  const set = (patch: Partial<Drawing>, label: string): void => updateDrawing((d) => ({ ...d, ...patch }), label);
  const title = (patch: Partial<TitleBlock>): void =>
    updateDrawing((d) => ({ ...d, titleBlock: { ...d.titleBlock, ...patch } }), "Change title block");
  const textOf = (d: DrawingDimension): string | null => {
    const r = sheet.resolved[d.id];
    const scale = sheet.contexts[d.viewId]?.view.scale;
    return r && scale ? dimensionText(d, r, scale, drawing.decimals) : null;
  };
  const depth = (id: string): number => {
    const v = drawing.views.find((o) => o.id === id);
    return v?.type === "projected" ? 1 + depth(v.parentId) : 0;
  };
  const selectedDimension = selection?.type === "dimension" ? drawing.dimensions.find((d) => d.id === selection.id) : undefined;

  return (
    <div className="fab-side">
      <Section title="Sheet" badge={<span className="badge">{drawing.size}</span>}>
        <div className="form">
          <Select<SheetSize>
            label="Size"
            value={drawing.size}
            options={(Object.keys(SHEET_SIZES) as SheetSize[]).map((s) => ({
              value: s,
              label: `${s} — ${SHEET_SIZES[s].long} × ${SHEET_SIZES[s].short} mm`,
            }))}
            onChange={(size) => set({ size }, "Change sheet size")}
          />
          <SegmentedField<SheetOrientation>
            label="Orientation"
            value={drawing.orientation}
            options={[
              { value: "landscape", label: "Landscape" },
              { value: "portrait", label: "Portrait" },
            ]}
            onChange={(orientation) => set({ orientation }, "Change sheet orientation")}
          />
          <SegmentedField<ProjectionMethod>
            label="Projection"
            value={drawing.projection}
            options={[
              { value: "third", label: "3rd angle", title: "The view on the right shows the right side (Japan, USA)" },
              { value: "first", label: "1st angle", title: "The view on the right shows the left side (Europe)" },
            ]}
            onChange={(projection) => set({ projection }, "Change projection method")}
          />
          <Select
            label="Decimals"
            value={String(drawing.decimals)}
            options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: n === 0 ? "0" : `0.${"0".repeat(n - 1)}1` }))}
            onChange={(n) => set({ decimals: Number(n) }, "Change decimals")}
          />
        </div>
      </Section>

      <Section title="Views" badge={<span className="badge">{drawing.views.length}</span>}>
        {drawing.views.length === 0 ? (
          <p className="empty">Add a Base View from the toolbar.</p>
        ) : (
          <ul className="drawing-list">
            {drawing.views.map((v) => {
              const on = selection?.type === "view" && selection.id === v.id;
              return (
                <li key={v.id} style={{ paddingLeft: depth(v.id) * 12 }}>
                  <button
                    className={`row${on ? " on" : ""}`}
                    aria-pressed={on}
                    onClick={() => drawingUi.set({ selection: { type: "view", id: v.id } })}
                  >
                    <span>{v.name}</span>
                    <span className="sub">
                      {v.type === "base" ? `${ORIENTATION_LABELS[v.orientation]} · ${scaleLabel(v.scale)}` : `Projected ${v.direction}`}
                      {sheet.computing.includes(v.id) ? " · …" : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {selection?.type === "view" && <ViewSection drawing={drawing} viewId={selection.id} />}

      <Section
        title="Dimensions"
        defaultOpen={drawing.dimensions.length > 0}
        badge={
          sheet.lost.length > 0 ? (
            <span className="badge warn">{sheet.lost.length} lost</span>
          ) : (
            <span className="badge">{drawing.dimensions.length}</span>
          )
        }
      >
        {drawing.dimensions.length === 0 ? (
          <p className="empty">Use Dimension and click edges or points of a view.</p>
        ) : (
          <ul className="drawing-list">
            {drawing.dimensions.map((d) => {
              const on = selection?.type === "dimension" && selection.id === d.id;
              const text = textOf(d);
              return (
                <li key={d.id}>
                  <button
                    className={`row${on ? " on" : ""}${text === null ? " lost" : ""}`}
                    aria-pressed={on}
                    onClick={() => drawingUi.set({ selection: { type: "dimension", id: d.id } })}
                  >
                    <span>{text ?? "Lost reference"}</span>
                    <span className="sub">
                      {DIMENSION_LABELS[d.type]} · {drawing.views.find((v) => v.id === d.viewId)?.name}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {selectedDimension && (
        <DimensionSection drawing={drawing} dimension={selectedDimension} text={textOf(selectedDimension)} />
      )}

      <Section title="Title block" defaultOpen={false}>
        <div className="form">
          <FreeText label="Title" value={drawing.titleBlock.title} placeholder={doc.name} onCommit={(v) => title({ title: v })} />
          <FreeText label="Drawing no." value={drawing.titleBlock.number} onCommit={(v) => title({ number: v })} />
          <FreeText label="Drawn by" value={drawing.titleBlock.author} onCommit={(v) => title({ author: v })} />
          <FreeText label="Date" value={drawing.titleBlock.date} placeholder={today()} onCommit={(v) => title({ date: v })} />
          <button className="btn" onClick={() => title({ date: today() })}>
            Set date to today
          </button>
        </div>
      </Section>

      <Section title="Export">
        <div className="form">
          <div style={{ display: "flex", gap: 6 }}>
            <button className="btn accent" style={{ flex: 1 }} onClick={() => exportDrawing("print")}>
              <Icon name="export" size={14} /> Print / PDF
            </button>
            <button className="btn" style={{ flex: 1 }} onClick={() => exportDrawing("svg")}>
              SVG
            </button>
            <button className="btn" style={{ flex: 1 }} onClick={() => exportDrawing("dxf")}>
              DXF
            </button>
          </div>
          <p className="field-hint">
            All three are the sheet as shown, in mm at full size. Print / PDF opens the browser's
            print dialog with the page set to the sheet: choose “Save as PDF” there.
          </p>
        </div>
      </Section>
    </div>
  );
}
