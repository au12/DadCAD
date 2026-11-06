// Every tool icon, as the inside of a 24 × 24 svg: the solids of icons3d.ts, with the flat sketch / constraint
// drawings (icons-flat.ts) and the app / timeline / view ones (icons-app.ts) drawn over them by name.
import { ICONS3D as SOLIDS } from "./icons3d";
import { I as FLAT } from "./icons-flat";
import { I as APP } from "./icons-app";

const draw = (set: Record<string, () => { svg(): string }>) => Object.fromEntries(Object.entries(set).map(([k, f]) => [k, f().svg()]));
export const ICONS3D: Record<string, string> = { ...SOLIDS, ...draw(FLAT), ...draw(APP) };
