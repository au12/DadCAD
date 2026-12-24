// Fourteen parts of the sort people really make: a box, brackets, a plate with a boss, a pocket, a slot, a hook… used
// wherever something must work on every edge of an ordinary part (edges.test.ts).
const part = (id: string, shape: string, params: Record<string, number>, at: number[], op: string) => ({
  id, name: id, type: "primitive", shape, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
  plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" }, offset: at.map(String), rotate: "0", centered: false,
  op, targets: op === "new" ? [] : ["b"],
});
const box = (id: string, width: number, depth: number, height: number, at: number[], op: string) => part(id, "box", { width, depth, height }, at, op);
const rod = (id: string, diameter: number, height: number, at: number[], op: string) => part(id, "cylinder", { diameter, height }, at, op);
const base = (w: number, d: number, h: number) => box("b", w, d, h, [0, 0, 0], "new");

export const everyday: Record<string, any[]> = {
  "box": [base(40, 30, 20)],
  "L-bracket": [base(40, 30, 5), box("c", 5, 30, 25, [-17.5, 0, 5], "join")],
  "flat L": [base(40, 15, 6), box("c", 15, 25, 6, [-12.5, 20, 0], "join")],
  "T": [base(40, 30, 5), box("c", 5, 30, 25, [0, 0, 5], "join")],
  "plate with a round boss": [base(40, 30, 5), rod("c", 14, 12, [0, 0, 5], "join")],
  "plate with a square boss": [base(40, 30, 5), box("c", 14, 14, 12, [0, 0, 5], "join")],
  "box with a pocket": [base(40, 30, 20), box("c", 30, 20, 15, [0, 0, 5], "cut")],
  "plate with a hole": [base(40, 30, 5), rod("c", 10, 9, [0, 0, -2], "cut")],
  "box with a slot": [base(40, 30, 20), box("c", 10, 40, 10, [0, 0, 10], "cut")],
  "step": [base(40, 30, 20), box("c", 20, 40, 10, [10, 0, 10], "cut")],
  "stepped shaft": [rod("b", 30, 10, [0, 0, 0], "new"), rod("c", 18, 15, [0, 0, 10], "join"), rod("d", 10, 10, [0, 0, 25], "join")],
  "box with a corner cut": [base(40, 30, 20), box("c", 20, 20, 10, [15, 10, 10], "cut")],
  "cross": [base(40, 12, 6), box("c", 12, 40, 6, [0, 0, 0], "join")],
  "hook": [base(10, 20, 50), box("c", 30, 20, 10, [20, 0, 0], "join"), box("d", 8, 20, 15, [31, 0, 10], "join")],
};
