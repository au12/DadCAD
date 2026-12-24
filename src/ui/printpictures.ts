// The drawings on the Print check's cards: what goes wrong on the left, how it comes right on the right. Side views on a
// bed, in the part's blue, with red for trouble. Plain paths, coloured from styles.css (.pp-…), so they follow the theme.
import type { Picture } from "../print/check";

/** the cards' own, and a few besides (`trial`: the Test print page's) */
type Drawn = Picture | "shelfTurn" | "squash" | "trial";
/** drawn 100 wide and 104 high, the bed at 94 */
type Draw = [wrong: string, right: string];
const part = (d: string) => `<path class="pp-part" d="${d}"/>`;
const bad = (d: string) => `<path class="pp-bad" d="${d}"/>`;
const badFill = (d: string) => `<path class="pp-badfill" d="${d}"/>`;
const ink = (d: string) => `<path class="pp-ink" d="${d}"/>`;
const layers = (y0: number, y1: number, x0: number, x1: number, step = 6) => { let d = ""; for (let y = y0; y <= y1; y += step) d += `M${x0} ${y}H${x1}`; return `<path class="pp-layer" d="${d}"/>`; };
const tick = (x: number, y: number) => `<path class="pp-ok" d="M${x} ${y}l9 10 18-21"/>`;
const drops = (xs: number[], y: number, n = 14) => bad(xs.map((x, i) => `M${x} ${y}v${n + (i % 2) * 5}`).join(""));

const DRAW: Record<Drawn, Draw> = {
  shelf: [part("M16 94V22H92V34H30V94Z") + bad("M31 34.5H92") + drops([40, 52, 64, 76, 88], 41, 10), part("M16 94V22H92V34H78L30 82V94Z") + tick(64, 66)],
  shelfTurn: [part("M16 94V22H92V34H30V94Z") + bad("M31 34.5H92") + drops([40, 52, 64, 76, 88], 41, 10), part("M10 94V80H74V18H88V94Z") + tick(26, 44)],
  bridge: [part("M8 94V30H92V94H78V44Q50 62 22 44V94Z") + bad("M22 45Q50 63 78 45"), part("M8 94V30H92V94H78V44H22V94Z") + ink("M50 45V94") + tick(29, 66)],
  air: [part("M30 24H70V44H30Z") + bad("M30 44.5H70") + drops([36, 50, 64], 52, 14), part("M30 24H70V44L56 62V94H44V62L30 44Z") + tick(68, 72)],
  hole: [part("M10 94V20H90V94Z") + `<path class="pp-air" d="M29 58A21 21 0 0 0 71 58A21 21 0 0 0 64 46Q50 54 36 46A21 21 0 0 0 29 58Z"/>` + bad("M36 46Q50 54 64 46"),
    part("M10 94V20H90V94Z") + `<path class="pp-air" d="M50 28L71 58A21 21 0 1 1 29 58Z"/>` + tick(38, 60)],
  round: [part("M10 30H90V72Q90 94 68 94H32Q10 94 10 72Z") + bad("M12 80Q17 92 30 94M88 80Q83 92 70 94") + drops([8, 92], 88, 5), part("M10 30H90V78L74 94H26L10 78Z") + tick(36, 60)],
  slope: [part("M12 94V74L84 38H92V94H70V56L28 78V94Z") + bad("M30 79L70 58") + drops([42, 56], 76, 8), part("M12 94V46L60 22H92V94H78V36L36 78V94Z") + tick(42, 82)],
  thin: [part("M10 94V82H90V94Z") + part("M48 82V44H51V82Z") + part("M50 40L66 12L69 14L54 42Z") + bad("M40 44L46 41M62 46L57 43"), part("M10 94V82H90V94Z") + part("M43 82V16H57V82Z") + ink("M50 18V80") + tick(64, 48)],
  sheet: [part("M10 94V30H24V91H76V30H90V94Z") + bad("M24 92.5H76") + drops([38, 50, 62], 74, 8), part("M10 94V30H24V82H76V30H90V94Z") + ink("M25 86H75M25 90H75") + tick(37, 56)],
  gap: [part("M8 94V34H48V94Z") + part("M52 94V34H92V94Z") + badFill("M48 34H52V94H48Z") + bad("M42 46L58 52M42 64L58 70M42 82L58 88"), part("M8 94V34H42V94Z") + part("M58 94V34H92V94Z") + tick(37, 18)],
  fused: [part("M10 94V34H32V94Z") + part("M68 94V34H90V94Z") + part("M34 94V18H66V94Z") + badFill("M32 34H34V94H32ZM66 34H68V94H66Z") + bad("M27 50L39 54M27 72L39 76M61 50L73 54M61 72L73 76"), part("M10 94V34H28V94Z") + part("M72 94V34H90V94Z") + part("M37 94V18H63V94Z") + tick(37, 54)],
  pin: [part("M10 94V76H90V94Z") + part("M48 76V56H52V76Z") + part("M51 52L64 18L68 20L55 54Z") + bad("M40 56L46 53M64 58L59 55"), part("M10 94V76H90V94Z") + part("M41 76V18H59V76Z") + tick(66, 46)],
  tiny: [part("M10 94V34H90V94Z") + badFill("M48 34H52V94H48Z") + bad("M42 50L58 56M42 74L58 80"), part("M10 94V34H38V94Z") + part("M62 94V34H90V94Z") + tick(37, 18)],
  solid: [`<path class="pp-fill" d="M14 94V26H86V94Z"/>` + ink("M38 26H14V94H86V26H62") + bad("M38 26L31 17M62 26L69 17M44 26h1M50 26h0M55 26h1"), part("M14 94V26H86V94Z") + tick(38, 58)],
  touching: [part("M10 60V94H50V60Z") + part("M50 24V60H90V24Z") + bad("M50 60m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"), part("M10 50V94H60V74H90V24H40V50Z") + tick(38, 60)],
  overlap: [part("M10 40V94H60V40Z") + part("M42 20V74H90V20Z") + badFill("M42 40H60V74H42Z"), part("M10 40V94H60V74H90V20H42V40Z") + tick(36, 58)],
  bed: [part("M-6 94V66H106V94Z") + bad("M-6 60H8M92 60H106M2 55L-6 60L2 65M98 55L106 60L98 65"), part("M4 94V66H46V94Z") + part("M54 94V66H96V94Z") + ink("M46 80H54") + tick(37, 34)],
  floating: [part("M28 18H72V50H28Z") + bad("M50 58V84M43 77L50 85L57 77"), part("M28 62H72V94H28Z") + tick(37, 34)],
  foot: [part("M42 94V62H12V34H88V62H58V94Z") + bad("M42 94.5H58") + bad("M30 82Q24 88 30 94M70 82Q76 88 70 94"), part("M12 94V66H42V34H58V66H88V94Z") + tick(66, 44)],
  tall: [part("M44 94L52 10H60L56 94Z") + bad("M36 22Q30 16 36 10M72 22Q78 16 72 10") + bad("M44 94.5H56"), part("M6 94V80H94V94Z") + tick(37, 52)],
  roll: [`<circle class="pp-part" cx="50" cy="60" r="34"/>` + bad("M44 94.5H56") + bad("M14 84Q6 74 10 62M10 62L4 68M10 62L16 67"), part("M26 94A38 38 0 1 1 74 94Z") + tick(37, 58)],
  text: [part("M8 94V48H92V94Z") + `<path class="pp-air" d="M24 48h14v4H24zM46 48h10v4H46zM64 48h14v4H64z"/>` + bad("M22 40l8 5M40 40l-6 5"), part("M8 94V48H92V94Z") + `<path class="pp-air" d="M24 47h14v18H24zM46 47h10v18H46zM64 47h14v18H64z"/>` + tick(37, 24)],
  small: [part("M46 94V86H54V94Z") + bad("M36 76L44 83M64 76L56 83"), part("M20 94V34H80V94Z") + tick(37, 62)],
  load: [part("M34 94V18H70V34H52V94Z") + layers(24, 90, 35, 51) + bad("M30 62L56 58") + bad("M84 26H98M92 20L98 26L92 32"), part("M6 94V74H82V42H98V94Z") + layers(78, 90, 8, 96, 5) + tick(28, 48)],
  corner: [part("M4 84Q50 98 96 84V70Q50 84 4 70Z") + bad("M8 92V86M4 89L8 85L12 89M92 92V86M88 89L92 85L96 89"), part("M4 94V80H96V94Z") + ink("M-3 94H103") + tick(37, 52)],
  trial: [part("M4 94V30H96V94Z") + `<path class="pp-air" d="M62 58a11 11 0 1 0 22 0a11 11 0 1 0 -22 0"/>` + `<path class="pp-ink" stroke-dasharray="4 3" d="M54 38H92V78H54Z"/>`,
    [0, 34, 68].map((x, i) => part(`M${x + 1} 94V62H${x + 31}V94Z`) + `<path class="pp-air" d="M${x + 16 - 6.5 - i} 78a${6.5 + i} ${6.5 + i} 0 1 0 ${13 + 2 * i} 0a${6.5 + i} ${6.5 + i} 0 1 0 ${-13 - 2 * i} 0"/>`).join("") + tick(37, 44)],
  squash: [part("M14 26H86V88Q92 89 92 94H8Q8 89 14 88Z") + bad("M12 86Q5 88 6 95M88 86Q95 88 94 95"), part("M14 26H86V84L78 94H22L14 84Z") + tick(37, 56)],
};

/** the picture for a card: wrong → right */
export function printPicture(kind: Drawn): string {
  const [a, b] = DRAW[kind] ?? DRAW.shelf, side = (x: number, s: string) => `<g transform="translate(${x} 0)"><path class="pp-bed" d="M-6 95.5H106"/>${s}</g>`;
  return `<svg class="pp" viewBox="0 0 272 108" fill="none" aria-hidden="true">${side(14, a)}<path class="pp-arrow" d="M128 58h15m-6-6 6 6-6 6"/>${side(158, b)}</svg>`;
}
export const PICTURES = Object.keys(DRAW) as Drawn[];
