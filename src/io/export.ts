// Mesh exporters (binary STL, 3MF) and download helper.
import { host } from "../native/host";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import type { BodyMesh } from "../kernel/engine";

export function downloadBlob(data: BlobPart, name: string, type = "application/octet-stream") {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (host) { void host.send(new File([blob], name, { type }), "share"); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function toSTL(meshes: BodyMesh[]): ArrayBuffer {
  let tris = 0;
  for (const m of meshes) tris += m.triangles.length / 3;
  const buf = new ArrayBuffer(84 + tris * 50);
  const dv = new DataView(buf);
  const header = "DadCAD binary STL";
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, tris, true);
  let o = 84;
  for (const m of meshes) {
    const v = m.vertices, t = m.triangles;
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
      const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true); o += 12;
      for (const k of [a, b, c]) { dv.setFloat32(o, v[k], true); dv.setFloat32(o + 4, v[k + 1], true); dv.setFloat32(o + 8, v[k + 2], true); o += 12; }
      dv.setUint16(o, 0, true); o += 2;
    }
  }
  return buf;
}

/** 3MF with one object per body (slicers keep them as separate, arrangeable parts). */
/**
 * `pauses`: pause the print before the layer whose top is at each height (mm) — written the way PrusaSlicer keeps
 * them in a project 3MF (Metadata/Prusa_Slicer_custom_gcode_per_print_z.xml, type 1 = pause), with the message the
 * printer shows. It takes effect when the 3MF is opened as a project; the pause command itself comes from the
 * printer profile.
 */
/**
 * The colours a set of bodies prints in, in filament order: each body's own colour and its painted faces' colours,
 * first come first.
 */
export function printColors(meshes: BodyMesh[], colors: string[]): string[] {
  const out: string[] = [];
  const add = (c: string | null | undefined) => { if (c) { const k = c.toLowerCase(); if (!out.includes(k)) out.push(k); } };
  meshes.forEach((m, i) => {
    // a body whose faces are all painted doesn't print in its own colour
    if (!m.faceColors || m.faceColors.some((c) => !c)) add(colors[i]);
    m.faceColors?.forEach(add);
  });
  return out;
}
/**
 * Painted triangle for PrusaSlicer (`slic3rpe:mmu_segmentation`) and Bambu Studio / OrcaSlicer (`paint_color`): a
 * whole, unsplit triangle in extruder `n` (1-based). Their bit stream is two bits of split (none) then the state —
 * two bits up to 2, else 0b11 and four more bits of n − 3 — written as hex nibbles, last first.
 */
export function paintCode(n: number): string {
  if (n <= 0) return "";
  if (n <= 2) return (n << 2).toString(16).toUpperCase();
  return (n - 3).toString(16).toUpperCase() + "C";
}

export function to3MF(meshes: BodyMesh[], names: string[], colors: string[], thumbnailPng?: Uint8Array, pauses: { z: number; note: string }[] = []): Uint8Array {
  const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
  let objects = "", items = "";
  const mats = colors.map((c, i) => `<base name="${esc(names[i] ?? "Body")}" displaycolor="${c.toUpperCase()}FF"/>`).join("");
  // more than one colour: a colour group (3MF materials extension) for viewers and Cura, plus the slicers' own paint
  // on every triangle so PrusaSlicer, Bambu Studio and OrcaSlicer put each colour on its own filament
  const palette = printColors(meshes, colors).slice(0, 16);
  const multi = palette.length > 1;
  const CG = meshes.length + 2;
  const cgroup = multi ? `<m:colorgroup id="${CG}">${palette.map((c) => `<m:color color="${c.toUpperCase()}FF"/>`).join("")}</m:colorgroup>` : "";
  meshes.forEach((m, i) => {
    const id = i + 2;
    const vs: string[] = [];
    const weld = new Map<string, number>();
    const remap = new Uint32Array(m.vertices.length / 3);
    for (let k = 0; k < m.vertices.length / 3; k++) {
      const x = m.vertices[k * 3], y = m.vertices[k * 3 + 1], z = m.vertices[k * 3 + 2];
      const key = `${x.toFixed(5)},${y.toFixed(5)},${z.toFixed(5)}`;
      let idx = weld.get(key);
      if (idx == null) { idx = vs.length; weld.set(key, idx); vs.push(`<vertex x="${+x.toFixed(5)}" y="${+y.toFixed(5)}" z="${+z.toFixed(5)}"/>`); }
      remap[k] = idx;
    }
    // the colour of each triangle, as its place in the palette
    const own = Math.max(0, palette.indexOf((colors[i] ?? "").toLowerCase()));
    const triCol = new Int32Array(m.triangles.length / 3).fill(own);
    if (multi && m.faceColors) for (let g = 0; g < m.faceColors.length; g++) {
      const c = m.faceColors[g]; if (!c) continue;
      const k = palette.indexOf(c.toLowerCase()); if (k < 0) continue;
      triCol.fill(k, m.faceGroups[g * 2], m.faceGroups[g * 2] + m.faceGroups[g * 2 + 1]);
    }
    const ts: string[] = [];
    for (let k = 0; k < m.triangles.length; k += 3) {
      const a = remap[m.triangles[k]], b = remap[m.triangles[k + 1]], c = remap[m.triangles[k + 2]];
      if (a === b || b === c || a === c) continue;
      if (!multi) { ts.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`); continue; }
      const col = triCol[k / 3], code = paintCode(col + 1);
      ts.push(`<triangle v1="${a}" v2="${b}" v3="${c}" pid="${CG}" p1="${col}" paint_color="${code}" slic3rpe:mmu_segmentation="${code}"/>`);
    }
    objects += `<object id="${id}" name="${esc(names[i] ?? "Body")}" type="model" pid="${multi ? CG : 1}" pindex="${multi ? own : i}"><mesh><vertices>${vs.join("")}</vertices><triangles>${ts.join("")}</triangles></mesh></object>`;
    items += `<item objectid="${id}"/>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"${multi ? ` xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"` : ""}><metadata name="Application">DadCAD</metadata><resources><basematerials id="1">${mats}</basematerials>${cgroup}${objects}</resources><build>${items}</build></model>`;
  // package thumbnail: slicers and file browsers show it
  const thumbRel = thumbnailPng ? `<Relationship Target="/Metadata/thumbnail.png" Id="rel1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>` : "";
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>${thumbRel}</Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>${thumbnailPng ? `<Default Extension="png" ContentType="image/png"/>` : ""}</Types>`;
  const files: Record<string, Uint8Array> = { "[Content_Types].xml": strToU8(types), "_rels/.rels": strToU8(rels), "3D/3dmodel.model": strToU8(model) };
  if (thumbnailPng) files["Metadata/thumbnail.png"] = thumbnailPng;
  if (pauses.length) {
    const codes = [...pauses].sort((a, b) => a.z - b.z).map((p) => `<code print_z="${+p.z.toFixed(3)}" type="1" extruder="1" color="" extra="${esc(p.note)}" gcode="M601"/>`).join("\n");
    files["Metadata/Prusa_Slicer_custom_gcode_per_print_z.xml"] = strToU8(`<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_print_z bed_idx="0">\n${codes}\n<mode value="SingleExtruder"/>\n</custom_gcodes_per_print_z>\n`);
  }
  return zipSync(files, { level: 6 });
}

export function safeName(s: string) { return s.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || "part"; }

/** data: URL → bytes */
export function dataUrlBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(",") + 1);
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** a parsed XML element: local tag name (no prefix), raw attributes and children */
interface XNode { tag: string; attrs: Record<string, string>; kids: XNode[] }
/**
 * A small XML reader (enough for 3MF models): it works in a worker or in Node, where there's no DOMParser, and keeps
 * only element names, attributes and nesting.
 */
export function parseXml(text: string): XNode {
  const root: XNode = { tag: "#root", attrs: {}, kids: [] };
  const stack = [root];
  // (a name starts after a space: otherwise a long run of letters and digits — a damaged file's — is tried from every
  // letter of it)
  const attrRe = /(?:^|\s)([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  const ent = (v: string) => (v.includes("&") ? v.replace(/&(lt|gt|amp|quot|apos);/g, (_, e) => ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" })[e as "lt"]) : v);
  // tags found by scanning, each stretch of the text looked at once: a regex scanned on to the end of the file for every
  // "<" a damaged file left unclosed, and a 2 MB model took 85 s to refuse (found by fuzzing)
  let i = 0, gt = -1;
  const endOf = (open: string, close: string) => { const e = text.indexOf(close, i + open.length); return e < 0 ? -1 : e + close.length; };
  while ((i = text.indexOf("<", i)) >= 0) {
    if (text.startsWith("<!--", i) || text.startsWith("<![CDATA[", i) || text.startsWith("<?", i)) {
      const e = text.startsWith("<!--", i) ? endOf("<!--", "-->") : text.startsWith("<?", i) ? endOf("<?", "?>") : endOf("<![CDATA[", "]]>");
      if (e < 0) break;
      i = e; continue;
    }
    if (gt < i) gt = text.indexOf(">", i);
    if (gt < 0) break;
    // (a "<" opened again before this one closed: this one was never closed)
    const lt = text.indexOf("<", i + 1);
    if (lt >= 0 && lt < gt) { i = lt; continue; }
    const body = text.slice(i + 1, gt);
    i = gt + 1;
    if (body.startsWith("!")) continue;   // a declaration
    // (its parts by position, not one regex that can try every split of a long tag)
    let b = body.trimEnd();
    const closing = b.startsWith("/"), selfClosing = !closing && b.endsWith("/");
    if (selfClosing) b = b.slice(0, -1);
    const nm = /^\/?([\w:.-]+)/.exec(b);
    if (!nm) continue;
    const local = nm[1].includes(":") ? nm[1].slice(nm[1].indexOf(":") + 1) : nm[1];
    if (closing) { if (stack.length > 1) stack.pop(); continue; }
    const rest = b.slice(nm[0].length);
    const attrs: Record<string, string> = {};
    // (and a tag that runs on for pages is a damaged one: its attributes aren't looked for)
    if (rest && rest.length < 65536) { let a: RegExpExecArray | null; attrRe.lastIndex = 0; while ((a = attrRe.exec(rest))) attrs[a[1]] = ent(a[3] ?? a[4] ?? ""); }
    const node: XNode = { tag: local, attrs, kids: [] };
    stack[stack.length - 1].kids.push(node);
    // (nesting is capped: a file nested thousands deep would overflow whatever walks it)
    if (!selfClosing && stack.length < 200) stack.push(node);
  }
  return root;
}
const xAll = (n: XNode, tag: string, out: XNode[] = []): XNode[] => { for (const k of n.kids) { if (k.tag === tag) out.push(k); xAll(k, tag, out); } return out; };
/** an attribute by its local name (3MF extensions prefix some: p:path, p:UUID) */
const xAttr = (n: XNode, name: string): string | null => {
  if (name in n.attrs) return n.attrs[name];
  for (const k in n.attrs) if (k.endsWith(":" + name)) return n.attrs[k];
  return null;
};

/**
 * Read a 3MF package into binary STL buffers, one per build item (object × its build transform). Components are
 * flattened, including ones kept in other model files of the package (Bambu Studio and OrcaSlicer put each object in
 * its own file). Units are converted to millimetres. The items keep where they sit on the plate relative to each
 * other; the plate as a whole is moved so it's centred on the origin, resting on the ground.
 */
export function read3MF(data: Uint8Array): { name: string; stl: Uint8Array }[] {
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(data); }
  catch (e: any) { throw new Error(`That 3MF isn't a zip archive it can open (${e?.message ?? e})`); }
  const modelPaths = Object.keys(files).filter((k) => /\.model$/i.test(k));
  const rootPath = modelPaths.find((k) => /^3D\/3dmodel\.model$/i.test(k)) ?? modelPaths.find((k) => /^3D\//i.test(k));
  if (!rootPath) throw new Error("No 3D model inside that 3MF");
  const models = new Map<string, XNode | null>();
  const modelOf = (path: string): XNode | null => {
    const key = path.replace(/^\//, "");
    if (models.has(key)) return models.get(key)!;
    const f = Object.keys(files).find((k) => k.toLowerCase() === key.toLowerCase());
    let root: XNode | null = null;
    if (f) { const doc = parseXml(strFromU8(files[f])); root = doc.kids.find((k) => k.tag === "model") ?? null; }
    models.set(key, root);
    return root;
  };
  const model = modelOf(rootPath);
  if (!model) throw new Error("The 3MF model couldn't be read");
  const unitScale = (m: XNode) => ({ micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 } as Record<string, number>)[m.attrs.unit || "millimeter"] ?? 1;
  type M = number[]; // 3x4 affine, row-major (3MF order: m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32)
  const ident: M = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  const parseT = (s: string | null): M => { if (!s) return ident; const v = s.trim().split(/\s+/).map(Number); return v.length === 12 && v.every(Number.isFinite) ? v : ident; };
  const mul = (a: M, b: M): M => { // apply a then b (row-vector convention used by 3MF)
    const r: M = new Array(12).fill(0);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) {
      let s = i === 3 ? b[9 + j] : 0;
      for (let k = 0; k < 3; k++) s += a[i * 3 + k] * b[k * 3 + j];
      r[i * 3 + j] = s;
    }
    return r;
  };
  const apply = (m: M, x: number, y: number, z: number): [number, number, number] => [x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]];
  const objIndex = new Map<XNode, Map<string, XNode>>();
  const objectsOf = (m: XNode) => {
    let ix = objIndex.get(m);
    if (!ix) { ix = new Map(); for (const o of xAll(m, "object")) ix.set(o.attrs.id || "", o); objIndex.set(m, ix); }
    return ix;
  };
  // (an object that contains itself is skipped, and there's a limit on the triangles a file can unfold into)
  const MAX_TRIS = 4_000_000 * 9;
  const onPath = new Set<XNode>();
  let total = 0;
  const collect = (m: XNode, id: string, t: M, tris: number[], depth = 0) => {
    const o = objectsOf(m).get(id); if (!o || depth > 16 || onPath.has(o)) return;
    onPath.add(o);
    try { collectIn(m, o, t, tris, depth); } finally { onPath.delete(o); }
  };
  const collectIn = (m: XNode, o: XNode, t: M, tris: number[], depth: number) => {
    const tt = t;
    const mesh = o.kids.find((k) => k.tag === "mesh");
    if (mesh) {
      const vs = xAll(mesh, "vertex").map((v) => apply(tt, +v.attrs.x, +v.attrs.y, +v.attrs.z));
      for (const tr of xAll(mesh, "triangle")) {
        const a = vs[+tr.attrs.v1], b = vs[+tr.attrs.v2], c = vs[+tr.attrs.v3];
        if (a && b && c) { tris.push(...a, ...b, ...c); total += 9; }
      }
      if (total > MAX_TRIS) throw new Error("That 3MF unfolds into too many triangles to bring in");
    }
    for (const c of xAll(o, "component")) {
      const path = xAttr(c, "path");
      const sub = path ? modelOf(path) : m;
      if (sub) collect(sub, c.attrs.objectid || "", mul(parseT(c.attrs.transform || null), t), tris, depth + 1);
    }
  };
  const items = xAll(model, "item");
  const list = items.length
    ? items.filter((it) => it.attrs.printable !== "0").map((it) => ({ id: it.attrs.objectid || "", t: parseT(it.attrs.transform || null) }))
    : [...objectsOf(model).keys()].map((id) => ({ id, t: ident }));
  const parts: { name: string; tris: number[] }[] = [];
  const us = unitScale(model);
  for (const it of list) {
    const tris: number[] = [];
    collect(model, it.id, it.t, tris);
    if (us !== 1) for (let k = 0; k < tris.length; k++) tris[k] *= us;
    if (tris.length) parts.push({ name: objectsOf(model).get(it.id)?.attrs.name || `Object ${parts.length + 1}`, tris });
  }
  if (!parts.length) throw new Error("That 3MF has no meshes");
  // the plate's layout, centred on the origin and resting on the ground
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let k = 0; k < p.tris.length; k++) { const a = k % 3; if (p.tris[k] < lo[a]) lo[a] = p.tris[k]; if (p.tris[k] > hi[a]) hi[a] = p.tris[k]; }
  const shift = [-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]];
  return parts.map((p) => {
    const n = p.tris.length / 9;
    const buf = new ArrayBuffer(84 + n * 50); const dv = new DataView(buf);
    dv.setUint32(80, n, true);
    let o = 84;
    const tr = p.tris;
    for (let k = 0; k < tr.length; k += 9) {
      const ux = tr[k + 3] - tr[k], uy = tr[k + 4] - tr[k + 1], uz = tr[k + 5] - tr[k + 2];
      const wx = tr[k + 6] - tr[k], wy = tr[k + 7] - tr[k + 1], wz = tr[k + 8] - tr[k + 2];
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true); o += 12;
      for (let q = 0; q < 9; q++) { dv.setFloat32(o, tr[k + q] + shift[q % 3], true); o += 4; }
      o += 2;
    }
    return { name: p.name, stl: new Uint8Array(buf) };
  });
}
