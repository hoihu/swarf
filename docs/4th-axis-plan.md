# Plan: a 4th axis (rotary A) on the grblHAL mill

2026-11-29. Martin decided today: no more lathe features; swarf's next work is a rotary A axis
on the hobby grblHAL mill. This is the plan. It changes no code. Later runs implement it as the
small PRs of section 7 (A1, A2, …).

What was read for it: README, docs/ARCHITECTURE.md, both reviews, docs/design/output-mapping.md,
and the code as it is on main at 7595302 (`packages/cam`: schema, program, generate, ops/mill,
sim, check, emit, lint-gcode, pipeline, setups, carry, align, planner; `packages/grbl`: status,
sim, streamer; `packages/agent`: tools, prompt; `apps/web`: form, jog, probe, machine, Viewer,
scene, sim/). Web sources are cited inline. Where a source was only a search summary or could
not be reached, the text says "unconfirmed".

## 1. What 4-axis work makes sense, and in which order

Three kinds, as every CAM system (Fusion, Vectric, Mastercam) divides them: **indexed** (3+1:
X Y Z cut, A turns between cuts at a safe height and stands still), **wrapped** (X, Z and A
together over the axis, flat geometry rolled onto a cylinder) and **simultaneous** (all four,
from a 3D model).

**Indexed first**: it reuses every tested 2.5D operation unchanged, the only new motion being
`G0 A…` alone at a safe height, so no feed mixes millimetres and degrees (the least tested part
of grblHAL's rotary support, section 5). A stands still while cutting, which a hobby rotary with
no brake and some backlash handles best, and a wrong angle makes a wrong part, not a crash.

**Wrapped second**, only after the indexed work has run on Martin's machine and A is known to
behave: it needs A in feed moves and the feed rule. **Simultaneous: not planned**; it needs 3D
model import and 3D finishing (Tier 3).

## 2. Machine config and setup

### What grblHAL needs (the user's job, checked by swarf at connect)

- A firmware build with four axes: `N_AXIS` is a compile-time number, 3 by default
  ([grblHAL core, config.h](https://github.com/grblHAL/core/blob/master/config.h)), on a board
  with a fourth driver output (for example Flexi-HAL, five axes:
  [Expatria Flexi-HAL](https://github.com/Expatria-Technologies/Flexi-HAL); Phil Barrett's
  Teensy 4.1 boards: [grblHAL-teensy-4.x](https://github.com/phil-barrett/grblHAL-teensy-4.x);
  Sienci's SLB has an A output: [SLB manual](https://resources.sienci.com/view/slb-manual)).
  The fourth letter is A by default; a build option can make it another
  ([nuts_bolts.h](https://github.com/grblHAL/core/blob/master/nuts_bolts.h)).
- `$I` then reports `[AXS:4:XYZA]`, and MPos/WPos/WCO carry four numbers
  ([report.c](https://github.com/grblHAL/core/blob/master/report.c)).
- A-axis settings: `$103` steps/degree, `$113` max rate in degrees/min, `$123` acceleration in
  degrees/s², `$133` max travel in degrees, and `$376`, the mask of rotary axes
  ([SLB manual](https://resources.sienci.com/view/slb-manual); units in
  [settings.c](https://github.com/grblHAL/core/blob/master/settings.c)). Steps per degree is
  200 × microsteps × ratio ÷ 360: a common kit (K11-100 chuck, NEMA 23, 6:1, 65 mm centre
  height: [buildyourcnc](https://buildyourcnc.com/item/axes-4th-100mmchuck-65mmCenterheight-0_3DegPerStep))
  at 8 microsteps gives 26.67 steps/degree.
- `$133=0` leaves A without a soft limit: soft limits apply only to a homed axis with a
  non-zero travel
  ([machine_limits.c](https://github.com/grblHAL/core/blob/master/machine_limits.c)).
- A is not in the homing cycle. An axis in none of the homing passes is not required to be
  homed (same file). Sienci tells its users to home A alone or not at all
  ([Vortex quick start](https://resources.sienci.com/view/vx-quick_start_guide/)).

Not supported, and said so in the settings text: a rotary wired to the **Y motor output**
(roller rotaries, Sienci's "Rotary Mode", the Genmitsu roller). swarf needs Y to put the tool
on the axis and to cut off it.

### Machine settings (`Machine.rotary`, optional; absent = today's 3-axis mill)

| Field | Default | Used for |
|---|---|---|
| `letter` | `'A'` (`'A' \| 'B' \| 'C'`) | the word the emitter writes and the lint accepts. Cheap: one string in `emit`, one in the lint options, one in the simulator. |
| `along` | `'x'` (the only value for now) | the axis of rotation. A literal, so `'y'` can be added later without a migration; not built until someone needs it. |
| `chuckSide` | `'left'` | which end of the stock is held. |
| `positive` | `'top-to-back'` | which way the top of the part moves for positive A (see "Direction" below). |
| `chuckDiameter`, `chuckLength` | none; **required** for a rotary job | the chuck check (a cylinder round the axis, from the jaw face away from the stock). |
| `maxRate` | 3600 °/min | time estimate; cap on A speed in wrapped moves. |
| `accel` | 720 °/s² | time estimate. |
| `travel` | `'continuous'`, or `{ min, max }` degrees | `A_RANGE`. |
| `holding` | `'motor'` (or `'clamp'`, section 5) | review notes; clamp codes. |
| `approach` | `'positive'` | every index ends with a move in the positive direction (takes up backlash); `'direct'` switches it off. |
| `tailstock` | none; `{ diameter, length }` when fitted | the tailstock check; the overhang note. |

The mill's `envelope` stays as it is (work coordinates). For rotary work its Z minimum is the
lowest the tool tip may go below the axis; the rotary preset sets it to minus the chuck radius,
which is above the table on any rotary whose chuck clears the table.

### The job: round stock, and where the zero is

A new stock kind for the mill:

```ts
{ kind: 'round', diameter, length, across?: 'round' | 'square' }  // length: out of the jaws
```

`across: 'square'` is a square bar held in the chuck (`diameter` is then its width; the swing
is its diagonal). A job with `round` stock on a machine without `rotary` is an error
(`ROTARY_NOT_SET`).

**The zero of a rotary job** is a new rule beside the existing one, and goes into CLAUDE.md's
invariants in the PR that introduces round stock:

> Rotary (round stock): X0 is the stock's left end (the jaw face when the chuck is on the left),
> Y0 and Z0 are on the axis of rotation. A0 is where the operator set it.

Why on the axis: Z and Y then do not change when the part turns, and do not depend on the
blank's diameter; it is what Vectric recommends for the same reason (link above). Why X0 at the
left end: it keeps "X0 is the left of the stock" true for every mill job, so the operations, the
material grid and the preview need no shifted frame, and **the numbers in the G-code are the
numbers typed into the operation**. The work coordinates are the operation's coordinates at
every angle; the emitter transforms nothing.

Only G54, as today. No G92, no G10 and no G28/G53 in a program.

### Direction of A

Sources disagree. By the right-hand rule on tool motion (NIST/LinuxCNC), positive A makes the
top of the part move towards the back (+Y), so the face that was at the front comes up: A90 is
exactly the existing turn `front-up`, A180 is `over-x`, A270 is `back-up` (`setups.ts`,
`rotate`). Sienci's sample files expect the opposite: positive A turns the top towards the
operator ([SLB manual](https://resources.sienci.com/view/slb-manual)).

swarf's default is `top-to-back`. The setting `positive: 'top-to-front'` makes the emitter
write the angle negated; nothing else changes. A wrong direction cannot crash (the turn is in
free air) but makes a mirrored part, so the setup sheet and the Machine tab say, before the
first run: "jog A +10°: the top must move to the back".

### Setting up at the machine

1. **A in the DRO, jog A** (steps of 0.1°, 1°, 10°, 90°; hold-to-jog as for X Y Z), and
   **"A zero here"** (`G10 L20 P1 A0`; generic across axes in grblHAL's parser, to be confirmed
   on the board).
2. **Find the axis** (Zero by touching, new routine; the cutter and a clip on conductive stock
   as today, G38.2 touches, guarded moves). With a round test bar or the blank in the chuck:
   touch its front side and its back side at the height of the axis, and its top. The midpoint
   of the two sides is Y0; the distance between them less the cutter's diameter is the bar's
   real diameter; the top less half of that is Z0. Then turn A by 180° and do it again: the
   mean of the two is the true axis whatever the bar's run-out, and half the difference *is* the
   run-out, which is reported. No published write-up of exactly this was found; it is plain
   geometry, and gSender ships comparable wizards ("Probe Rotary Z-axis", "Y-axis Alignment":
   [Vortex quick start](https://resources.sienci.com/view/vx-quick_start_guide/)).
3. **Is the axis parallel to X?** The same touches at two X positions (near the jaws, near the
   free end) give how far the axis runs out of line in Y and Z per 100 mm. Reported only; the
   user trams the rotary or the tailstock. No compensation is applied.
4. **X0**: touch the free end face; the routine sets X there to the stock's length (chuck on
   the left) or 0.
5. **By hand**, without a probe circuit: the same steps as instructions with the jog panel's Set
   buttons (touch the top of a bar of measured diameter, set Z to its radius).

The tool-length workflows stay as they are (the zero is moved at each tool change). The
measured-block features (`Job.measured`: turned toolpath, followed top) do not apply to round
stock and are not offered there.

## 3. Data model

### Does "each index = a setup" fit? No, but its machinery does.

A setup in swarf is a re-clamping: the operator takes the block out, the zero is found again,
obstacles and measurements are its own, and it is a separate program that is run by itself.
An index is none of that: same clamping, same zero, and it must be one program, with the turn
as a move inside it. Three more things do not fit: the turns are an enum of quarter and half
turns (a hex needs 60°), a job holds at most 12 setups (a dial has 36 graduations), and
`generate`/`analyze`/`runnable` work on the one setup in hand by design, so a program across
setups would break "the job is one setup".

So: **rotary work is one setup, and the angle belongs to the operation.** What is reused from
setups is the code underneath: the per-column sampling of `carry.ts` (with a rotation by an
angle in place of a `Turn`), `MillMaterial`'s start map and `spans`, and the preview of spans
(`solidsMesh`). Setups and rotary work do not combine at first: `add_setup` on a rotary job is
refused (`ROTARY_SETUPS`); a later setup in the vise is a later question.

### Job

- `Machine.rotary` and `Stock` `round`, as in section 2.
- Every mill operation gets, through `common`:
  - `a`: the angle the part is turned to for this operation, degrees, default 0;
  - `around`: `{ count, start? }`, "the same again at `count` angles evenly round": the
    operation is generated once per angle, as `holesOf` does for a hole pattern. A hex is one
    `mill_face` with `around: { count: 6 }`.
  Either on a block job is an error (`OP_NEEDS_ROTARY`).
- The agent never names a G-code word or a letter; it fills in `a` and `around`.

### generate

- Operations are taken in order. Before the first move of an operation whose angle differs from
  the current one, `generate` adds: retract straight up to the rotary's clear height, then an
  **index move**, then the operation's own moves. Same angle as before: nothing is added.
- The mill operations run as they are, given a frame instead of the block: top = the swing
  radius, X from 0 to the length, Y from −radius to +radius. `mill_face` gets an X range
  (`x0`, `x1`) so that it cuts a flat and not the whole length. Their rule for rapids holds:
  above the safe plane (swing radius + clearance) or inside what the same operation removed.
- Home (the tool-change position) for a rotary job: above the middle of the stock on the axis,
  higher than the chuck, the tailstock and the swing.

### Program

One optional field, on rapids first and on feeds when wrapping arrives:

```ts
| { type: 'rapid'; to: Vec3; a?: number }      // a: the angle this move ends at, degrees
| { type: 'feed';  to: Vec3; f: number; a?: number }   // wrapped phase only
```

`a` is absolute and unwound (370 is ten degrees past a full turn); absent means "stays". An
index move is a rapid whose `to` equals where the tool is and whose `a` differs. `walk()` also
yields the angle a move starts from. Arcs and thread moves never carry `a`. Every consumer
still reads the one IR.

Until the wrapped phase, three rules hold and are enforced twice (in `check.ts` on the Program
and in the lint on the text): `a` only on rapids; such a rapid moves nothing else; the tool is
clear of everything that turns.

### Material

Indexed work, in two steps:

1. First (with round stock): a `RotaryMaterial` holding one `MillMaterial` per angle in use,
   each over the stock's bounding box and started from the round bar (the height map is the
   circle's top; outside the bar the columns are empty). It answers `hit`, `cutPath` and
   `engagement` for "the tool at this point, the part at this angle". Cuts made at other angles
   are not yet seen: the bar is taken as uncut there. That is the careful side for every
   material check (`RAPID_IN_MATERIAL`, `TOO_DEEP`, `DOC_HIGH`, `PLUNGE` all see more metal, not
   less), but the picture is wrong and a cut into an earlier pocket is judged too deep.
2. Then (A9): the part is the round bar less, for every earlier group of operations at one
   angle, whatever lies above that group's cut floor in its own frame. The start map and spans
   of the next group are sampled from that, column by column, as `carry.ts` does over a turn.
   Each group keeps its own clean map, so nothing is resampled twice and errors do not pile up
   over many indexes. As with setups: hollows are told to a grid cell, and under a column's top
   the checks take the part for solid.

Wrapped work needs a second model (A16): the radius left per cell of (X, angle), which is exact
for a tool over the axis. One job may use both; until a combined model exists, a wrapped
operation after indexed cuts starts from the round bar (careful side again) and says so in a
note.

### Checks, emit, runnable

- `simulate` walks the same moves, tracking the angle; the new checks are in section 4.
- `emit` writes an index as one line, `G0 A90`, and says A again after every tool change and at
  a start in the middle (after the rise to the travel height, before going across), because
  the axis may have been jogged meanwhile. The header says the rotary's letter, direction and
  where the zero is.
- `lintGcode(text, kind, { rotary? })`: the lint still reads only the text; from the job it is
  given what it is given today (the kind) plus the rotary's letter, the clear height and the
  limits.
- `runnable()` is unchanged in shape: check errors plus lint findings block. `resumeFrom` keeps
  the angle of the segment it starts at.
- **Run** gets one more condition that only the machine can answer: a program with A words is
  refused unless the connected controller reported four axes with that letter (`[AXS:…]`).

## 4. Safety checks, the simulation and the preview

No existing check is changed or weakened. Round stock on a rotary adds these.

### New diagnostics from the checks (`check.ts`, `generate.ts`)

| Code | Severity | When |
|---|---|---|
| `ROTARY_NOT_SET` | error | round stock, but the machine has no rotary, or its chuck size is not set. No guessing the chuck from the bar (the lathe's `CHUCK_UNKNOWN` guess is not repeated). |
| `OP_NEEDS_ROTARY` | error | `a` or `around` on a block job. |
| `ROTARY_SETUPS` | error | a rotary job with more than one setup. |
| `INDEX_LOW` | error | A turns while the tool (a cylinder from its tip up) is inside what sweeps round: the stock's swing over its length, the chuck over its length, each plus the clearance. |
| `INDEX_MOVES` | error | a move changes A together with X, Y or Z (until the wrapped phase), or a cutting move carries A outside a wrapped operation. A generator bug, caught before it is written. |
| `A_RANGE` | error | an angle outside the rotary's travel, when it is not continuous. |
| `ROTARY_CHUCK` | error | any move, rapids too, brings the tool into the chuck's cylinder. |
| `TAILSTOCK` | error | the same for the tailstock's centre and barrel. |
| `ROTARY_NEAR_CHUCK` | warning | built (S7b): when neither the tool's holder nor the spindle nose is given, a cut (not a rapid) whose cutter edge is within a collet nut's radius of the jaws, on the bar side, below the chuck's top: the nut may meet the chuck. Once per operation. The radius is 25 mm (an ER32 nut, Ø50, the larger and safer guess; 17 mm, an ER20's, was the first plan). When their sizes are given the holder check (S7/G9, `HOLDER_OBSTACLE`) checks them exactly instead. The flute length does not quiet it (S7c, docs/decisions/S7c-near-chuck-flute-gap.md): it is not the tool's stick-out. A typed stick-out (`Tool.stickOut`, S7d) does: the nut is taken from there up. |
| `A_SPEED` | error | wrapped phase: a move asks A to turn faster than `rotary.maxRate`. The generator lowers the feed first and notes it (`SPEED_LIMIT`), so this is a second line of defence. |
| `WRAP_OFF_AXIS` | error | wrapped phase: a wrapped move with the tool not over the axis (Y ≠ 0). |

Review notes (`review.ts`, severity `note`): `ROTARY_OVERHANG` (the stock stands more than 4
diameters out of the jaws with no tailstock), `ROTARY_HELD_BY_MOTOR` (a cut deeper than the
material's depth per pass more than half a radius off the axis, on a rotary held by its motor
only), `ROTARY_NOT_ROUND` (a wrapped operation on stock no operation has turned round).

Unchanged and still in force on rotary jobs: `OUT_OF_RANGE` (the envelope's Z minimum keeps
the tool off the table under the part), `OBSTACLE` (the rotary's housing and the tailstock's
body are entered as ordinary obstacles), `RAPID_IN_MATERIAL`, `PLUNGE`, `TOO_DEEP`, `DOC_HIGH`,
`THREAD_NO_HOLE`. `BELOW_STOCK` does not apply (there is air under the bar).

### New lint rules (`lint-gcode.ts`, text only)

| Code | When |
|---|---|
| `UNSUPPORTED` (existing) | an A word in a program linted without a rotary, or a rotary letter other than the configured one. |
| `A_WITH_AXES` | A on a line that is not G0, or together with X, Y or Z (outside a G93 block, once those exist). |
| `A_LOW` | `G0 A…` while Z is unknown or below the clear height the lint was given. |
| `A_UNKNOWN` | a cut (G1/G2/G3) in a rotary program before A was said since the start or since the last M0. |
| `A_RANGE` | an A value outside the limits the lint was given. |
| `G93_NO_F` | wrapped phase: a G1 in G93 without its own F on the line. |
| `G93_LEFT_ON` | wrapped phase: G93 in force at a G1 without A, at G2/G3, at an M0 or at the end. |
| `A_SPEED` | wrapped phase: degrees ÷ time of a G93 line above the rate the lint was given. |
| `WRAP_Y` | wrapped phase: a G93 line with A while Y is not 0. |

### Feed for moves that mix millimetres and degrees (wrapped phase)

This is the one place where controllers differ, so it is settled here. In G94, grblHAL by
default applies F to the length over all moving axes with millimetres and degrees added as if
they were the same thing; with `$701` bit 0 set, F applies to the linear axes only (the NIST
rule); a move of A alone is degrees per minute
([planner.c](https://github.com/grblHAL/core/blob/master/planner.c),
[changelog](https://github.com/grblHAL/core/blob/master/changelog.md)). The maintainer wrote
that he had no rotary to test with
([discussion 241](https://github.com/grblHAL/core/discussions/241)). A feed written in G94
would therefore mean different speeds depending on a setting, and neither is the speed at the
surface.

swarf writes every wrapped move in **G93 (inverse time)**: each line carries F = 1 ÷ minutes,
worked out from the move's length at the surface (X, Z, and the arc at the radius the tool tip
is at, which is its Z because Z0 is on the axis; this is the usual
degrees-per-minute conversion,
[MMS Online](https://www.mmsonline.com/columns/programming-feed-rate-in-degrees-per-minute),
done per move). G93 means the same on every controller and under either `$701` value. grblHAL
supports it and wants F on every block
([gcode.c](https://github.com/grblHAL/core/blob/master/gcode.c)). G94 is said again right after
the wrapped block, and the lint checks both. Indexed work needs none of this: `G0 A…` runs at
`$113`.

### The simulated controller (`packages/grbl/src/sim.ts`)

- An option `axes: 3 | 4` with the letter. With four: A in the position, in `G0`/`G1`, `$J=`,
  `G10 L2/L20`, four numbers in MPos/WCO/PRB, `[AXS:4:XYZA]` in `$I`, A moving at its own rate
  in degrees/min, never wrapping.
- With three, an A word is answered with an error instead of today's silent `ok`. Which code a
  real three-axis grblHAL gives is to be read from Martin's board; the test only needs "not ok".
- Later: G93 (F as inverse time, required per line), and a G94 feed line that mixes A with
  X/Y/Z is refused, because swarf must never write one.
- Stream every rotary golden part through it (`simrun.test.ts`): no error, the end position
  including A is the program's.

### The simulated workshop and the preview

- `apps/web/src/lib/sim/`: a rotary on the table: housing (box), chuck and bar (cylinders lying
  along X, which `solids.ts` does not have yet: contact and ray casting), the bar a little
  off-centre and off-size, so that "Find the axis" is tested against a truth it does not know.
- Viewer: the rotary's chuck on the table (the lathe's `chuckGroup`, lying along X), the
  tailstock if set, the round stock, and the part **turning with A** while scrubbing, playing
  and following a connected machine. The toolpath is drawn on the part: each move at the angle
  it is cut at, so the lines of a hex lie on its six flats and turn with it. Until A9 the cuts
  of other angles are not shown on the part, and the preview says so.

## 5. G-code rules for grblHAL with A

**What is added to the subset** (README "What works", G-code, is updated in the PR that first
writes each):

- Indexed phase: the word `A` (or the configured letter), only as `G0 A<degrees>` on a line of
  its own, absolute (G90), three decimals.
- Wrapped phase: `G93`, and `A` in `G1` lines inside a G93 block; `G94` said again after it.
- With a clamp: the M-codes of the output mapping, nothing new (below).

**What swarf refuses to write**, and the lint refuses to pass: A in G2/G3; A together with
X/Y/Z in a G0; A in a G94 feed move; G92, G10, G28, G30, G53 (so no homing and no re-zeroing
of A inside a program); G91; canned cycles (grblHAL rejects them with a rotary axis anyway,
[gcode.c](https://github.com/grblHAL/core/blob/master/gcode.c)).

**Wraparound.** grblHAL keeps counting past 360°. The only wrap logic found is `$538`, an
experimental "rewind" on `G28` that re-bases the position modulo 360
([changelog](https://github.com/grblHAL/core/blob/master/changelog.md)); swarf never writes G28,
so it never triggers. swarf does not rely on any rollover or shortest-way behaviour:

- Indexed angles are written within 0 ≤ A < 360 (after `around` and `start` are applied), in
  the order of the operations. From 350 to 10 the axis goes back 340°: slow, harmless (it is at
  the clear height), and never wrong on any controller. With `approach: 'positive'` an index
  that would arrive going backwards goes 5° past and comes forward, as two `G0 A` lines; so
  does the angle said again after a tool change's `M0`, whichever way A was jogged meanwhile.
- Wrapped operations write unwound angles (five turns end at A1800). The next index is again
  within 0…360, so the axis winds back in free air. Sorting to save the winding is a later
  refinement.
- With `travel: { min, max }` every angle must lie inside it (`A_RANGE`).

**At connect**, when the job is a rotary job, swarf reads `$I` and `$$` (it already asks for
both for the session log) and holds **Run** up when: fewer than four axes or another letter
(`ROTARY_NO_AXIS`); the letter not marked rotary in `$376`; a non-zero `$133` smaller than the
program's angles with `travel: 'continuous'` set (`ROTARY_SETTING`). A `$113` below
`rotary.maxRate` is a note (the estimate is then optimistic). These are checks of the machine,
shown in the Machine tab; they are not part of `runnable()`, which cannot see a controller.

**Clamp or brake.** grblHAL has no M10/M11 for a rotary clamp
([gcode.c](https://github.com/grblHAL/core/blob/master/gcode.c)); a clamp is an auxiliary
output. With `holding: 'clamp'` the output mapping (docs/design/output-mapping.md) gets a
function `rotary_clamp` wired to an output; every index is then written as release (the
output's off code), `G4` for its wait, `G0 A…`, clamp (its on code), `G4`. It depends on the
output-mapping PRs M8a–c. A clamp that is on during a wrapped move is a check error. Default:
no clamp, no codes. (In since A14: each switch of the clamp also has a `G4 P0` before it, as
M64/M65 act at once; the clamp is released at every tool change and at the end with the other
outputs; it must be an aux output switched at once, M64/M65, and no other function's.)

**Homing.** swarf never homes A and never requires it homed. The **Home** button sends `$H` as
today; whether that includes A is the controller's configuration.

## 6. Risks, unknowns, and questions for Martin

### Risks

1. **No hardware has run any of this.** Everything is built and tested against the simulated
   controller, which is written from grblHAL's source, not from a board. First run on the
   machine: in air, A turning with no stock, feed override low. A6 is the first PR after which
   a real run makes sense.
2. **grblHAL's rotary code is thinly tested upstream** (the maintainer had no rotary; `$538`
   and `$701` are recent or experimental). The plan avoids the doubtful parts: indexed work
   uses only `G0 A`, wrapped work only G93.
3. **A wrong A direction or a wrong A zero makes a wrong part silently.** Mitigation: the
   direction test before the first run, A said in the header and on the sheet, the preview
   turning the same way.
4. **The spindle nose against the chuck.** Only the cutter is checked today. On a rotary the
   chuck is large, close and hard. The holder check (S7/G9) is in, when the holder's and the nose's
   sizes are given; when they are not, a cut within a collet nut's radius of the jaws warns
   (`ROTARY_NEAR_CHUCK`).
5. **Holding.** A stepper through a belt or worm holds the part against cutting torque only
   elastically, and backlash lets it shift. Mitigation: indexed first, approach from one side,
   notes for heavy cuts off the axis, the usual depths per pass (not raised). Whether the
   material table needs lowering for rotary work is for a test piece to say.
6. **Material across angles** is coarse (a grid cell per index group) and costs time per
   change (estimated a few tenths of a second to a second for a dozen groups; cached like
   `carry.ts`). If it is too slow, the vertical step is coarsened for the picture only, never
   for the checks.
7. **The axis is not where the zero says** (rotary not parallel to X, bar running out). Found
   and reported by "Find the axis"; not compensated.
8. **Two material models** (per-angle height maps, polar map) until they are joined. Kept on
   the careful side as described; the note says what is not seen.

### Questions only Martin can answer, with the default used until he does

| # | Question | Safe default until answered |
|---|---|---|
| Q1 | Which rotary (brand, chuck size, reduction, centre height)? | Nothing assumed. Chuck diameter and length must be typed in before a rotary job passes (`ROTARY_NOT_SET`). `maxRate` 3600 °/min and `accel` 720 °/s² are used for time only. |
| Q2 | Which axis letter does the firmware build use? | A. Configurable (A/B/C); Run is refused if the controller reports another. |
| Q3 | How is it mounted: along X or Y, chuck on which side, which way does positive A turn? | Along X, chuck on the left, top moves to the back. `along: 'y'` is not built; the other two are settings. Direction test before the first run. |
| Q4 | Largest part (diameter, length), and how much Z room is there above the axis with a tool in? | No default part size: the travel envelope in Machine settings decides, and a clear height above it is `OUT_OF_RANGE`. Z minimum of the rotary preset: minus the chuck radius. |
| Q5 | Is there a tailstock, and is it used? | None. More than 4 diameters out of the jaws gets a note. With one set, its centre and barrel are checked. |
| Q6 | A brake or clamp on the rotary? If so, on which output? | Held by the motor: no clamp codes, every index approached in the positive direction, a note on heavy cuts off the axis. |
| Q7 | Which controller board and grblHAL build, with A enabled? What do `$I` and `$$` say (a session log from the Machine tab has both)? | Nothing assumed: Run is refused unless `$I` reports four axes with the letter and `$376` marks it rotary. Until a log exists, the simulator is the only target. |
| Q8 | Does A have a home switch; do X Y Z? | A is never homed; A zero is set by hand per job. The axis position is found per session by touching, not stored in machine coordinates. |
| Q9 | Is the probe circuit (cutter and clip) used on the rotary, or a touch probe? | The existing circuit; and the by-hand instructions always work. |
| Q10 | Which parts first? | Cross holes, then flats (hex, square, D), then keyways: the order of A5, A7, A8. |

## 7. PR plan

Sizes: S under a day and under about 300 lines, M one to three days. Every PR
runs typecheck, test, build and knip, keeps README "What works" and ARCHITECTURE in step, and
leaves every existing golden `.nc` byte-identical unless it says otherwise. Bug fixes found on
the way start with a reproducing test. No PR weakens a check.

### Indexed

A1–A14 (the indexed work, the clamp in A14 included) are merged; see git history.

### Wrapped (after the indexed work has run on the machine)

**A15. Feed moves with A: G93 in the emitter, the lint, the simulator and the planner (M).**
No operation yet; tested on hand-built Programs.
Files: `program.ts`, `emit.ts`, `lint-gcode.ts`, `planner.ts`, `grbl/src/sim.ts`, `check.ts`
(`A_SPEED`, `WRAP_OFF_AXIS`), `arcfit.ts` (never across a move with A), README subset (`G93`).
Tests: the F of each line reproduces the asked surface feed at the tip's radius within 1 %; the
sim's run time matches the planner's; `G93_NO_F`, `G93_LEFT_ON`, `WRAP_Y`, `A_SPEED` each on a
failing text; G94 is in force again after the block.

**A16. A polar material model (M).** Radius per cell of (X, angle); `hit` and `cut` for a tool
over the axis; the mesh for the preview. Tests: a ring groove and a helical groove at known
depth; a rapid into the bar is caught at any angle.

**A17. Engraving round the cylinder (M).** `mill_engrave` and `mill_contour` `on` with
`wrap: true`: the baseline or the drawing's Y becomes an angle at the surface radius. Tests:
golden "ring with text"; depth even all round in the polar model; a drawing taller than the
circumference is an error.

**A18. Turn the stock round (M).** `rotary_round`: an end mill over the axis, X travelling
while A turns, down to a diameter in passes. Tests: golden; the polar model reads the diameter
everywhere; the chuck and tailstock checks; time against the planner.

**A19. Helical slots (S–M).** `rotary_slot`: from (X, angle) to (X, angle) over any number of
turns, the tool's width. Tests: golden "oil groove"; lead and depth read from the model;
unwound angles in the text.

Simultaneous 4-axis: no PR.
