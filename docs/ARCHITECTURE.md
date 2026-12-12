# Architecture

```
apps/web          Svelte 5 + Vite + three.js: job panel, 3D preview, chat, Machine mode, simulated workshop
packages/agent    agent loop, tools, prompt, providers (ported from 4k7), MCP tool definitions
packages/cam      job model, operations, toolpath IR, material model, checks, G-code
packages/grbl     grbl/grblHAL status parsing, character-counting streamer, simulated controller, ncSender REST client
tools/server      local relay: MCP server for Claude Code, coding-agent CLI harnesses for the chat
```

## Data flow

```
user text ──► agent ──tool calls──► Job (zod-validated)
                 ▲                     │
                 │ checks              ▼
                 └──────────── generate() ──► Program (moves per operation)
                                       │
                         simulate() ◄──┤──► emit() ──► G-code (.nc)
                       material model  │
                                       └──► three.js preview
```

- **Job** (`cam/src/schema.ts`): machine, tool table, stock and an ordered list of operations.
  A new mill job's machine is the "Generic hobby mill" of `cam/src/templates.ts`, a registry of
  machine templates (each parsed with `Machine`; any number that is not the generic mill's needs
  a source and a line in `verify`, which the registry test enforces). `applyTemplate` takes the
  template's machine but `rotary`, `functions`, `controller` and `spindleNose`, which stay the
  job's; only the user applies one (Machine settings), never the agent. The Richner BLOQ
  entries take travel, rpm and feed from the maker's site; their envelope is the generic mill's
  work zero cut to the published travel.
  Lathe X is a radius internally; the emitter writes diameters (G7), or radii (G8) with
  `xMode: 'radius'`. Mill X0 Y0 is the stock's
  front-left corner, Z0 the top after facing. A mill operation without `zTop` starts from the Z
  of the last `mill_face` before it in the same setup, else from the stock top.
  An imported drawing is a `Shape`: its paths, and `circles` (centre as drawn, Ø), one per
  closed path that is a circle to 0.01 mm (`importers/index.ts`), so a counterbore is two.
  `mill_drill`, `mill_spot`, `mill_pocket_circle` and `mill_thread` take exactly one of centres,
  a `pattern` (bolt circle or grid) or `circles: { shape, diameter }`; `holesOf` (`ops/mill.ts`)
  resolves a pattern to its centres in stock coordinates, and circles to those of that Ø (to
  0.01 mm, as listed), placed like the shape's paths. The ops on one centre are generated once
  per circle, so moves and checks are those of the typed centres.
  A `lathe_thread` may name an ISO metric `standard` (`M8` coarse, `M8x1` fine, `standards.ts`);
  `generate` fills the diameter and pitch not typed (the depth follows the pitch), so moves and
  checks are those of the typed values. A typed value wins; one that contradicts the name is a
  `THREAD_NOT_STANDARD` note. A name not in the table fails validation.
  A mill may have `machine.rotary` (a 4th axis along X: letter, chuck side, direction, chuck size
  that must be typed, rate, travel, holding, tailstock; `docs/4th-axis-plan.md` section 2); absent
  is the 3-axis mill. With it the mill takes round stock (`kind: 'round'`, `diameter`, `length`
  out of the jaws): X0 its left end, Y0 Z0 on the axis, A0 where the operator set it
  (`rotaryOf` in `ops/context.ts`: the bar and the chuck as cylinders along X, the tailstock when
  set as one cylinder from the bar's free end outwards, and the clear height above all of them). Every mill operation but `mill_contour_rect` works on it, from above, the
  bar's top as their top (`mill_face` cuts a flat from `x0` to `x1` with its floor at `z`, in
  passes across the bar from the air beside it, stepping along X; a flat leaves the top the
  operations after it start from as it was; the others make the moves they make on a block
  whose top is the bar's, so their Z
  numbers are from the axis and the depth from the bar's top; `mill_contour` `outside` through
  the bar and `follow` are refused, as nothing holds a piece cut out and the probed top is a
  block's; the review notes
  `ROTARY_HELD_BY_MOTOR` for a cut deeper than one pass more than half a radius off the axis when
  the rotary has no clamp, and `ROTARY_OVERHANG` for a bar more than 4 diameters out of the jaws
  with no tailstock), at the angle `a` (default 0) or at `around.count` angles evenly round
  from `around.start`, each taken into 0…360; home is over the middle of the bar above the clear
  height. `generate` does the operation once per angle; before a new angle it rises straight up
  to the clear height and adds the turn, and with `approach: 'positive'` a turn that would
  arrive going backwards (in the machine's direction) goes 5° past first (not below the
  travel's minimum). `a` or `around` on a job that is not one is `OP_NEEDS_ROTARY`; both at once
  `OP_INVALID`; the label lists the angles. Round stock
  without a rotary is `ROTARY_NOT_SET`, a rotary on a lathe `ROTARY_LATHE`, a rotary job with
  other setups `ROTARY_SETUPS`. The app's stock form offers round stock only on a mill with a
  rotary; how the preview draws and turns the bar is in `apps/web/src/lib/scene.ts`.
- **Operations** (`cam/src/ops/`): each is a pure function from parameters to moves. They only
  rapid where the air is known to be free (above the bar, in front of the face, above the safe
  plane, or inside material the same operation just removed).
- **Program** (`cam/src/program.ts`): moves (rapid, feed, arc in the XY plane on the mill or
  the ZX plane on the lathe, and thread: a spindle-synchronised G33 pass along Z) grouped by operation. Every
  consumer reads this one IR. A rapid may carry `a`, the angle of A it turns the part to (absent:
  it stays); a turn is a rapid alone, `to` where the tool is. `walk` yields the angle each move
  starts at (0 at the start); the planner times a turn at the rotary's rate and acceleration; the
  emitter writes it as `G0 A…` alone, says the angle again after rising to home at the start
  and at each tool change (there, with `approach: 'positive'`, from the same passing angle as
  an index, `passingAngle` in ops/context.ts: A may have been jogged during the stop), and
  lints a rotary job's text with its rotary.
- **Material model** (`cam/src/sim.ts`): lathe = outer and bore radius per 0.05 mm slice of Z;
  mill = a height map, cut with the cutter's own tip (flat, a pointed cutter's cone, an end
  mill's corner radius; the checks' engagement uses the same shape, the holder stays a flat
  cylinder); round stock = `RotaryMaterial`, a height map per angle of A started from
  the bar. Each map keeps its own cuts apart; when A comes to an angle after cuts at others, its
  map is sampled again from them (a point is metal if it lies under every angle's own cuts, turned
  into that angle's frame), so a hole drilled from 0° is air at 180°. To a grid cell, the top of
  each column only (a hollow under it is taken for solid), the higher of two cells where it falls
  between them: never less metal than was really left. Fast enough to rerun
  on every edit and while scrubbing.
- **Materials** (`cam/src/materials.ts`, `feeds.ts`): a small table of conservative hobby-machine
  cutting data per workpiece material and kind of cut, for HSS and carbide; `cuttingData(tool,
  material, machine)` fills in what the tool does not set (a mill's `rigidity` class, light /
  standard / rigid, scales the table's chipload and depth per pass; standard and the lathe are
  the table as it is), `cutting()` turns it into rpm and mm/min for an
  operation (no G96/G95: the speed is set for the largest diameter the operation cuts; kept under
  the spindle's and the chuck's maximum; last, a mill's `spindlePower` lowers the feed, never the
  rpm or depth, to what the spindle gives at that rpm for a full slot, with a note).
- **Checks** (`cam/src/check.ts`): travel, chuck (its size, a warning when it is a guess, and its rated rpm), rapids into material, depth of cut, plunging;
  on a rotary job the rotary's chuck (`ROTARY_CHUCK`: the tool, a cylinder from its tip up,
  inside the chuck's cylinder on any move; `TAILSTOCK` the same for the tailstock's centre and
  barrel when one is set), a turn of A with the tool inside the swing of the
  bar or the chuck plus the clearance (`INDEX_LOW`), a turn that is not a rapid alone
  (`INDEX_MOVES`), and an angle, as written, outside the rotary's travel (`A_RANGE`).
  Mill, when given: the tool's holder (`Tool.holder`: Ø and length, from the typed stick-out,
  `Tool.stickOut`, else from the end of the flutes, `fluteLength`, or from the tip when neither is
  set) and the spindle nose above it
  (`Machine.spindleNose`), as wider cylinders stacked on the cutter, on every move against the
  obstacles and the rotary's chuck (`HOLDER_OBSTACLE`, an error) and against the material left
  (`HOLDER_CLEARANCE`, a warning). Not given: not checked, except that on a rotary job a cut
  whose cutter edge is within a collet nut's radius (25 mm, an ER32 nut) of the jaws, below the
  chuck's top, warns once per operation (`ROTARY_NEAR_CHUCK`); with a typed stick-out the nut
  is taken from that height over the tip, and the warning only comes when it is below the chuck's
  top. A typed stick-out less than the setup sheet's "at least N mm out of the holder" warns
  (`STICKOUT_SHORT`) and the sheet's line for the tool says what was given.
  Outputs (`cam/src/outputs.ts`, docs/design/output-mapping.md): a function an operation or its
  tool wants that the machine has not wired, or does not know (`OUTPUT_UNWIRED`, a warning, an
  error with `controller.unmapped: 'error'`), one on M7 where the controller has none
  (`OUTPUT_NO_M7`), one on an aux output beyond the controller's count when that is known
  (`OUTPUT_AUX_RANGE`), both errors, and one whose output also drives another function
  (`OUTPUT_SHARED`, a warning). A rotary job whose rotary has `holding: 'clamp'`: the function
  `rotary_clamp` with no output (`ROTARY_CLAMP_UNWIRED`), on M7/M8 or a synchronised aux
  (`ROTARY_CLAMP_OUTPUT`), on an output another function has (`ROTARY_CLAMP_SHARED`), beyond the
  aux count (`OUTPUT_AUX_RANGE`), asked for by a tool or operation (`ROTARY_CLAMP_WANTED`, on any
  machine), and a move that turns A while cutting (`ROTARY_CLAMP_WRAPPED`; none is generated yet,
  tested on a hand-built Program): all errors.
- **Outputs in the G-code** (`outputs.ts` `switcher`, used by `emit()`): a segment wants
  `op.functions ?? tool.functions ?? []`, mapped through `machine.functions`. At its start, after
  the spindle and its dwell (or a `G4 P0` when none came just before), what is no longer wanted
  goes off (`M9`, switching back on what stays; `M65 P n`), then what is new comes on (`M8`, `M7`,
  `M64 P n` or `M62 P n` when synchronised), then `G4 P<wait>` for the longest wait of those.
  An unwired function is only a comment. Before every tool change and before the end: `G4 P0`
  (so they follow the moves before them), `M9` and `M65 P n`; at the end for every output the
  program used. Nothing is left to M30 or a reset. Only these words come from structured fields;
  a function's name appears in comments only, without brackets or line breaks.
  In the app (`apps/web/src/lib/form.ts`, `OutputsSettings.svelte`) tools and operations choose
  from the machine's functions in a dropdown (never `rotary_clamp`); Setup → Machine settings →
  Outputs wires them from a fixed list of outputs, and every edit is parsed as `Machine`.
  The preview's coolant stream runs only in segments that switch a wired flood or mist on
  (`coolantOn`). By hand (`apps/web/src/lib/switches.ts`): Stop sends `M9` and `M65 P n` for every
  aux output a function is wired to, once the controller has restarted (`Streamer.stop(after)`);
  the line laser switches its function's own output (aux at once, M64/M65; M8 or M7, off M9) and,
  unwired, asks for one and sends nothing.
  The rotary's clamp (`holding: 'clamp'`, `rotary_clamp` on aux P n): before a turn of A
  (the backlash take-up's two turns are one index) `G4 P0`, `M65 P n`, `G4 P<wait>`; before the
  next line that moves something else `G4 P0`, `M64 P n`, `G4 P<wait>` (the `G4 P0` because
  M64/M65 act at once: the clamp must not let go while the tool is still coming up, nor close
  while A still turns). It is released with every other output before a tool change (the
  operator may jog A at the M0, and A is said again after it, so it is released and clamped
  there anew) and at the end. The lint, given the clamp's output, refuses a turn with it on
  (`A_CLAMPED`), a cut with it off (`A_UNCLAMPED`), and switching it other than by M64/M65 after
  a `G4` (`CLAMP_NOT_IN_STEP`). Held by the motor (the default): no clamp, no lines.
  Errors block the agent from finishing (fix budget 4), the G-code download (Job panel and
  File menu), the relay's `save_gcode` (the tab checks the job and writes the G-code; the relay
  only writes the file), `get_gcode` (whole or one operation: the errors, no G-code) and
  **Run program**. Checks, the lint and the review (`cam/src/review.ts`, severity `note`) all
  report the one `Diagnostic` (`cam/src/diagnostic.ts`).
- **Checks that work out their own fix** (`cam/src/suggest.ts`, mill): `suggest(job, d)` for
  an `OBSTACLE` or `OUT_OF_RANGE` error on a `mill_pocket_rect` or `mill_contour_rect` takes
  one side of the rectangle in (`w` or `h`; `x` or `y` with the size, so the far side stays); on
  a `mill_pocket_circle` it makes the `diameter` smaller about the same centre (never below the
  tool's Ø; the centre does not move); on a `mill_slot` it brings one end along the slot towards
  the other (never shorter than the tool's Ø; the slot does not move or turn; a `mill_face` has
  no sides of its own and gets none). It goes in 0.1 mm steps up to half the size, bisecting
  with the uncached analysis as the oracle (at most 20 analyses, 1.5 s), and finds the smallest
  edit after which the job has no error at all and the op still parses. Then it takes that a
  further 0.5 mm in (1 mm on a diameter), if the job is still clean there and within the bound:
  "Ends at X44.5 instead of X50: clears clamp 1 by 0.50 mm." If not, or the budget runs out
  there, it offers the edit right at the limit and says "… with no margin to spare". It is
  `null` otherwise, and for warnings, other codes, the lathe and jobs with several setups.
  Only the failing op's own sides change, never a check, limit, machine, clamp, stock or tool,
  and it runs after the checks, so it changes nothing that blocks. The agent's checks text
  (`formatDiagnostics` with the job) adds "Fix: …" to such an error; the Job panel shows it
  under the error of the operation that is open. Text only: no Apply yet.
- **What it will measure** (`cam/src/measure.ts`): `measureLathe` reads the final
  `LatheMaterial` slice by slice; `measureMill` reads a block's `MillMaterial` height map as
  4-connected patches at one Z (±0.02), keeps those at least 5 cells wide, and calls the highest
  the top. A top patch off the block's edge with most of its rim cut through is the outline.
  Display only: nothing checks against it (the part contract below is the lathe's).
- **What a pocket leaves, and rest machining** (`cam/src/rest.ts`): `leftAfter` runs
  the material model to the end of the selected pocket (rect, circle, drawing) and `restLeft`
  lists the height-map cells inside its outline (shrunk by half a cell; islands excluded) still
  more than `REST_MARGIN` (0.3 mm) above its floor: area, highest metal, extent. Computed after
  the operation, so it is what a smaller tool would take next.
  A pocket with `rest: true` cuts only that: `generate` simulates the program so far and
  `restMoves` filters the pocket's own generated moves (no second pocket algorithm). Straight
  feeds are judged in pieces one tool radius long, from the very points and distance test the
  material model cuts with, against the cells inside the outline (0.01 mm in from it) more than
  `REST_MARGIN` above the floor and above the move; pieces that cut nothing are dropped. Between
  kept stretches: straight up to the safe plane, over, rapid to 1 mm above the top, plunge feed
  down onto the end of a move that cut nothing; a dropped stretch shorter than that detour is cut
  as generated. Nothing in reach: no moves and the note `REST_NOTHING_LEFT`. Round stock: no
  effect, note `REST_ROUND`. The checks, lint and `runnable` see the result like any other moves.
- **The part contract** (`cam/src/intent.ts`): `Job.intent` lists stated dimensions (only
  `kind: 'diameter'` at a Z, lathe). `intentChecks(job, analysis)` reads the final `LatheMaterial`
  there and gives `INTENT_OFF` (an error, so it blocks like every check error) when the Ø is off by
  more than `tol` (default 0.05) plus one slice, `INTENT_UNMEASURED` (a note) where the model
  cannot tell. Run in `analyze` with the other checks.
- **Measured finish** (`generate(job, part)`, `analyze(job, part)`): a `lathe_turn` with
  `finishBy: 'measured'` makes the job two programs, split at that turn. Part 1 (the default, and
  all of any other job) is the operations up to it, the turn only roughed (its last pass leaves
  the allowance; `Analysis.measure` says the Ø expected). Part 2 is the turn's finish pass, at
  r − (measured − expected)/2, and every operation after it; `simulate` (with `part: 2`) starts
  it from a copy of part 1's final `LatheMaterial`, and `resumeFrom` and `runnable` follow
  `Analysis.part`. `MEASURE_PENDING` (no reading) and `MEASURE_OUT_OF_RANGE` (more than ±0.3 mm on
  the Ø) are errors of part 2; the contract is checked on part 2 only. No stop in the Program IR,
  no new G-code words.
- **The gate** (`cam/src/pipeline.ts`): `runnable(job, analysis, { fromSegment? })` emits the
  program (or the rest of it from a segment, see `resumeFrom`) and answers `{ ok: true, text,
  lineOfMove }` or `{ ok: false, errors }`: the check errors plus the lint's findings, each an
  error with its line. Every output above takes its text from it, and `machine.run` takes only
  its ok result (a branded type), not a string. What only the controller can answer is a second
  gate in the app (`apps/web/src/lib/rotarygate.ts`, in `machine.run` and the Run button): a
  program with A runs only where `$I` said the axis and `$$` marks it rotary (`$376`) with a travel
  (`$13n`) of 0 or long enough; never through ncSender.
- **G-code lint** (`cam/src/lint-gcode.ts`): `lintGcode(text, kind)` reads only the emitted text,
  so it does not share check.ts's assumptions: modes (G21 G90 G94, the plane, G7/G8 and G97 on
  the lathe) before the first move, F > 0 before G1–G3 and K on G33, M3/M4 with S > 0 before a
  cut (M5 and the M0 of a tool change turn it off), only the subset emit.ts writes (M62–M65 alone
  on their line with one whole-number P, below `auxOutputs` when known), M5 then
  M30/M2 at the end with no motion after and no output still on; geometry: G2/G3 from a known start whose end lies on
  the circle within 8 µm (I is a radius in G7), G33 moving Z and not X (no pull-out yet), and on
  the mill no sideways G0 below Z0 lower than a Z rapided to since the last cut. No rapid rule
  for the lathe: where the air is free there depends on the bar. Run inside `runnable`.
- **The block as measured** (`cam/src/align.ts`): `Job.measured` (angle, touched top) is applied
  in `emit()`: the program turned about the zero, followed cuts in short pieces at the surface's
  height. `analyze` aligns the program once (`Analysis.aligned`) and `runnable` emits that very
  program. The material checks and the preview stay on the block as drawn; the travel and
  obstacle checks run on the drawn and on the aligned program (both are in work coordinates), so
  a measured block can only add errors. `alignmentChecks` says what is left open.
- **Setups** (`cam/src/setups.ts`, `carry.ts`): the job is one setup; the others wait in
  `job.setups` and switching swaps them. `carried(job)` gives the setup in hand its start: the
  part of the setup before, turned, as columns of metal (`MillMaterial.spans`) with the height
  map on top; cached on everything that decides it.
- **Agent** (`agent/src/loop.ts`): the 4k7 loop. The model sees a compact job state with every
  user message, edits through tools that answer with fresh checks, may ask one question per turn,
  and is sent back to fix errors when it tries to finish with any. On a mill with a rotary,
  `set_stock` takes round stock (refused elsewhere), and the job state names the rotary and the
  angle of each operation (`A90°`, `A 6 × round from 0°`). Outputs: the agent sets `functions`
  (ids only) on tools and operations through `set_tool` / `add_operation` / `update_operation`;
  the job state lists the machine's functions with the unwired ones marked (`functions: flood,
  mist, air (not wired)`) and what each tool switches, never the outputs, and it has no tool to
  edit the machine. Its prompt says not to drop an unwired function to silence the check and
  never to set `rotary_clamp` (`ROTARY_CLAMP_WANTED` blocks it anyway).

## Roadmap

Tier 1 (this): parametric 2-axis lathe and 2.5D mill operations, checks, preview, agent.

Tier 2, toward everyday use (done: forms, MCP for Claude Code, the app chat answered by Claude
Code, Copilot CLI, Codex CLI or OpenCode headless, multi-start threads, lathe arcs as G18 G2/G3, a material library for speeds and feeds, streaming over Web Serial, planner time estimate, ramp/helix entry, nose radius on
chamfers, external and internal threading as G33 passes, boring, lathe profiles, contour tabs, WebSocket streaming, running through ncSender over its REST API, a review card per assistant turn, DXF/SVG import with contours and pockets of any outline, lathe profiles from drawings, arc fitting, bores and bosses probed as XY datums):
- A thread pull-out (G33 with X moving), internal profiles.

Tier 3 (only by reusing libraries): STEP import (build123d / OpenCascade), 3D finishing.
Adaptive clearing exists in a simple form (`cam/src/ops/adaptive.ts`: fronts grown from the
entry with Clipper offsets); constant engagement angle and blended links are not done.
