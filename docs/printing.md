# What the Print check goes by

*Inspect → Print check* and the look DadCAD takes before an export use one set of rules (`src/print/check.ts`), so they
can't say different things about the same part. This page lists every limit, what it's for and where it comes from.

Three levels: **red**, it won't come out as drawn; **amber**, it prints, but weak, rough or not quite as meant; and
*nice to have*, which never counts against the part. Whatever you leave as it is ("It's meant to be") stays off the list
until it changes by more than a tenth.

The numbers below are for the usual 0.4 mm nozzle and 0.2 mm layers. Those that depend on the nozzle, the layer height or
the printer follow what you set under *Change* in the check, or Settings → Printer. Two of them, the steepest overhang and
the longest bridge, you can find out for your own printer with a small print: Settings → Printer → *Calibrate*.

## What hangs in the air

Measured on the part itself, not on its triangles: how far a face sticks out from the nearest wall that holds it, or how
wide the gap between two walls is in the direction a slicer would string its lines.

| What | Fine | Amber | Red | Why there |
|---|---|---|---|---|
| Ledge (a level face held at one side) | up to two lines (0.9 mm) | to 5 mm | past 5 mm | Two lines hold on by themselves [1]. MIT's tests of a Bambu P1S have ledges getting messy at 6 to 7 mm [2] |
| Slope | up to your printer's steepest (45°) | – | past it | Prusa gives 45 to 60° for most printers, and up to 75° for its newest [3] |
| Bridge (held at both ends) | up to 10 mm | to 30 mm | past 30 mm | 10 mm is where both Hydra Research [1] and Hubs [4] put it. Many printers cross more: calibrate, and yours counts |
| Flat face with no wall at all | – | – | always | Its first layer has nothing to land on |
| Hole on its side | up to Ø6 | to Ø20 | past Ø20 | The top of a round hole is a short bridge: under 6 mm it closes over by itself, and at about 20 mm it falls in |
| Round along the bottom edge | – | any size | – | It starts almost level, so its first layers hang. Prusa says to use a bevel there [3] |

A body that stands on another is held up by it, there and nowhere else.

## What's too small

| What | Fine | Amber | Red | Why there |
|---|---|---|---|---|
| Wall standing up | two lines (0.8 mm) or more | one line | thinner than the nozzle | A slicer draws a wall as lines side by side. One is left out when it's thinner than a line [3]; two is the least that holds together [1] [4] |
| Floor or roof | three layers (0.6 mm) or more | one or two layers | less than a layer | Lying down it's layers that count, not lines |
| Slot or gap in one part | 0.2 mm or wider | – | under 0.2 mm (half a line on a bigger nozzle) | Lines spread as they're laid. Prusa counts on 0.2 mm of accuracy [3] |
| Between two parts printed together | 0.3 mm or more | less | – | Print-in-place hinges come free from 0.3 mm [3], MIT's from 0.3 to 0.4 [2] |
| Pin | Ø1.8 (four lines) or more | to two lines | under Ø0.9 | Four lines is Hydra Research's least [1]. Hubs is stricter, Ø3 [4] |
| Hole | Ø2 or more | to Ø0.8 | under Ø0.8 | Ø2 is Hubs' least [4]. Printed holes come out small, and the smallest close |
| Text | 0.6 mm deep, 5 mm tall | cut under 0.5 deep, raised under 0.4; strokes under a line | – | Two layers are easily lost in the surface |

A wall is measured straight in from its surface to the far side, put back on the true surface where that's round, and
allowed a fiftieth of a line. Two faces count as the two sides of a wall when they're within 25° of facing away from each
other, so a thread's crest or a bevel's tip isn't one.

## Whether it stays on the bed

| What | Said when |
|---|---|
| Bigger than the bed, or taller than the printer | It doesn't fit the printer you picked, turned a quarter or not |
| Starts in mid-air | A body isn't on the bed, and doesn't stand on one that is |
| Nothing flat to stand on | Under 1 mm² touches the bed |
| Tall and thin | More than twelve times as tall as its foot is wide |
| Small foot | It stands on less than 6% of the room it takes up, and is over 10 mm tall |
| Corners may lift (*nice to have*) | A flat bottom over 150 mm long: plastic shrinks as it cools. Rounded corners help [1] |
| First layer squashes out (*nice to have*) | A square bottom edge. A 0.4 mm bevel hides the lip |

## Whether it holds together

- **Not a closed solid** and **bodies that overlap or touch** come from the kernel, which knows which edges have a face on
  only one side and how much space two bodies share.
- **Only just touching**: two parts of one body that meet along a line, with nothing behind it.
- **Strength**: a print splits most easily between its layers. Mark a pull, a bend or a twist under *Strength* and the
  check compares the way it's loaded with the way the layers lie. It says which way is stronger, not how strong.

## Which way up

The six sides, the biggest flat faces and the ways that lay your loads along the layers are each put through the same
check. The one that leaves least to put right is offered, and only when it's better than how the part stands now.

## Fits

A hole printed on its side comes out smaller than one printed upright, and both smaller than drawn. *Calibrate* finds out
by how much with a peg and a row of holes a tenth of a millimetre apart, once for each way, and an export then widens every
round hole and thread room by that. *Test print* does the same for one hole, peg, thread or clip of the part in hand: a few
grams, in up to seven sizes, and the one that fits goes into the design.

## Sources

1. Hydra Research, *Design Rules for FFF 3D Printing* ([cheat sheet](https://louisville.edu/amist/amist-print-farm/design-rules-for-fff-3d-printing-cheat-sheet), [article](https://john-kray.squarespace.com/design-rules))
2. MIT Center for Bits and Atoms, class tests of a Bambu P1S ([week 3](https://fab.cba.mit.edu/classes/863.25/Architecture/week-3.html))
3. Prusa Research, [Modeling with 3D printing in mind](https://help.prusa3d.com/article/modeling-with-3d-printing-in-mind_164135)
4. Hubs (Protolabs Network), FDM design guideline ([copy at the University of Zurich](https://www.amf.uzh.ch/dam/jcr:fd1ee024-1a98-488b-89ec-ffd85befa786/Design-Guideline-FDM.pdf))

Limits without a number beside them (a hole on its side past 20 mm, a foot under 6%, twelve times as tall as wide) are
DadCAD's own, from what people report going wrong. If one is off for your printer, please
[say so](https://github.com/au12/dadcad/issues).
