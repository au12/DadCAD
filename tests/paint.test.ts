// Paint: faces and bodies, carried through moves, patterns and joins; colour groups and slicer paint in 3MF
import { build, check, box, XY } from "./lib";
import { paintCode, printColors, to3MF } from "../src/io/export";
import { unzipSync, strFromU8 } from "fflate";

const RED = "#d23f3a", BLUE = "#2e6fd0";
const paint = (id: string, faces: any[], bodies: string[], color: string) => ({ id, name: "Paint", type: "paint", faces, bodies, color });
{
  // a 20 mm cube with its top painted red
  const t = await build([box("b", 20, 20, 20), paint("p", [{ body: "b", p: [0, 0, 20] }], [], RED)]);
  const m = t.r.bodies.find((b) => b.id === "b")!;
  const painted = (m.faceColors ?? []).filter(Boolean);
  check("paint one face", !t.problems.length && painted.length === 1 && painted[0] === RED, JSON.stringify(m.faceColors) + t.problems.join(";"));
}
{
  // paint the top, then move it and pattern it (joined): every copy's top stays red
  const t = await build([
    box("b", 20, 20, 20),
    paint("p", [{ body: "b", p: [0, 0, 20] }], [], RED),
    { id: "mv", name: "Move", type: "move", bodies: ["b"], translate: ["0", "0", "5"], angle: "0", axis: "Z", pivot: ["0", "0", "0"], copy: false },
    { id: "pt", name: "Pattern", type: "pattern", bodies: ["b"], kind: "linear", dir: "X", count: "3", spacing: "30", dir2: "none", count2: "1", spacing2: "0", axis: "Z", center: ["0", "0", "0"], angle: "360", join: true },
  ]);
  const m = t.r.bodies.find((b) => b.id === "b")!;
  check("paint follows a move and a joined pattern", !t.problems.length && (m.faceColors ?? []).filter((c) => c === RED).length === 3, JSON.stringify(m.faceColors) + t.problems.join(";"));
}
{
  // a blue body joined onto an unpainted one keeps its blue faces only
  const t = await build([
    box("a", 20, 20, 10),
    box("c", 10, 10, 10, { at: [0, 0, 10] }),
    paint("p", [], ["c"], BLUE),
    { id: "cb", name: "Combine", type: "combine", target: "a", tools: ["c"], op: "join", keepTools: false },
  ]);
  const m = t.r.bodies.find((b) => b.id === "a")!;
  const blue = (m.faceColors ?? []).filter((c) => c === BLUE).length, plain = (m.faceColors ?? []).filter((c) => !c).length;
  check("a painted body joined on stays painted where it was", !t.problems.length && blue >= 5 && plain >= 5, `${blue} blue, ${plain} plain ` + t.problems.join(";"));
  // 3MF: a colour group, and every triangle painted for the slicers
  const pal = printColors([m], ["#7aa2c9"]);
  const zip = unzipSync(to3MF([m], ["Part"], ["#7aa2c9"]));
  const xml = strFromU8(zip["3D/3dmodel.model"]);
  const tris = (xml.match(/<triangle /g) ?? []).length, paintTris = (xml.match(/paint_color="/g) ?? []).length;
  check("3MF: colour group with both colours", pal.length === 2 && /<m:colorgroup id="\d+"><m:color color="#7AA2C9FF"\/><m:color color="#2E6FD0FF"\/><\/m:colorgroup>/.test(xml), xml.slice(0, 600));
  check("3MF: every triangle carries slicer paint", tris > 0 && paintTris === tris && xml.includes('paint_color="8"') && xml.includes('slic3rpe:mmu_segmentation="4"'));
}
check("slicer paint codes", paintCode(1) === "4" && paintCode(2) === "8" && paintCode(3) === "0C" && paintCode(4) === "1C" && paintCode(16) === "DC");
void XY;
