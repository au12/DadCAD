// "What units is this file in?" — asked when a file doesn't say (STL, OBJ, a DXF without $INSUNITS, a pixel SVG),
// with the size each answer would give, and the likeliest one picked already.
import { h } from "./dom";

export interface UnitChoice { label: string; note?: string; scale: number }

/**
 * `dims`: the drawing's or model's size as read (file units). Resolves with the scale to millimetres, or null if
 * cancelled.
 */
export function askUnits(title: string, what: string, dims: number[], choices: UnitChoice[], pick: number): Promise<number | null> {
  return new Promise((resolve) => {
    let cur = pick;
    const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)).replace(/\.?0+$/, "");
    const size = (s: number) => dims.map((d) => fmt(d * s)).join(" × ") + " mm";
    const list = h("div", { class: "unit-choices", role: "radiogroup" });
    const render = () => {
      list.replaceChildren(...choices.map((c, i) => h("button", { class: "unit-choice" + (i === cur ? " on" : ""), role: "radio", "aria-checked": String(i === cur), onclick: () => { cur = i; render(); } },
        h("span", { class: "uc-dot" }), h("span", { class: "uc-text" }, h("strong", null, c.label), h("small", null, (c.note ? c.note + " · " : "") + size(c.scale))))));
    };
    render();
    const done = (v: number | null) => { modal.onDismiss = undefined; modal.remove(); resolve(v); };
    const card = h("div", { class: "modal-card" },
      h("header", { class: "panel-head" }, h("h2", null, title)),
      h("p", { class: "note" }, what),
      list,
      h("div", { class: "row-actions end" },
        h("button", { class: "btn ghost", onclick: () => done(null) }, "Cancel"),
        h("button", { class: "btn primary", onclick: () => done(choices[cur].scale) }, "Import")));
    const modal: HTMLElement & { onDismiss?: () => void } = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title }, card);
    // closed some other way (Esc, the phone's Back, another dialog): as Cancel — the import waiting on it doesn't hang
    modal.onDismiss = () => resolve(null);
    document.body.append(modal);
  });
}

/** mesh files (STL, OBJ) carry no units: the likely ones from the size */
export function meshUnitChoices(maxDim: number): { choices: UnitChoice[]; pick: number } {
  const choices: UnitChoice[] = [
    { label: "Millimetres", note: "most 3D-printing files", scale: 1 },
    { label: "Inches", scale: 25.4 },
    { label: "Centimetres", scale: 10 },
    { label: "Metres", note: "some scans and CAD exports", scale: 1000 },
  ];
  // a part a few millimetres across was probably drawn in inches; one under a millimetre, in metres
  const pick = maxDim < 1 ? 3 : maxDim < 8 ? 1 : 0;
  return { choices, pick };
}
