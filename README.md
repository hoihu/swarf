# swarf

AI-assisted CAM for a hobby CNC lathe or mill running grblHAL. You describe the part in your own
words; an agent builds it from parametric operations; a deterministic generator turns those into
toolpaths, checks them and writes plain G-code; you review the 3D preview and run the file with
the sender you already use.

The model never writes G-code. It fills in operations (face, turn Ø20 to Z-30, pocket 40×20…),
which are tested code, so the worst an AI mistake can do is pick a wrong value, and the checks
and the preview show that before anything reaches the machine.

```
npm install
npm start          # builds the app, logs Claude Code in if needed, serves it and opens it in
                   # Chrome or Edge (they alone reach a machine over USB), its chat answered by
                   # Claude Code (Ctrl-C stops it)
npm run dev        # the web app at http://localhost:5173, for working on it
npm run typecheck  # CI runs typecheck, test and build; knip is a local check (npm run verify: all four)
npm test           # vitest over all five workspaces (cam, grbl, agent, server, web)
npm run build      # the web app (vite build)
npm run knip       # no unused files, exports or dependencies (knip.jsonc)
npm run check:ui   # Playwright walks through the simulated workshop (scripts/check-*.cjs,
                   # tour.cjs) against a dev server; npx playwright install chromium once
```

## Finding your way

The header switches between the two places the app is used:

- **Job**, at the desk: the job on the left (Operations, Setup, Tools, G-code), the preview in
  the middle, the assistant on the right.
- **Machine**, at the machine: the controller on the left (connect, position, run, overrides,
  moving by hand, console), the preview in the middle, and **Setting up** on the right: tool
  changes, zero by touching, the camera, listening to the cut. Each of those folds away and
  says where it stands while shut ("T2 is in", "circuit tested", "chatter"); a tool change the
  program is waiting for opens its part by itself. The dot beside Machine shows the
  controller's state from anywhere.

**File** holds what concerns the job as a whole: a new job or an example, open and save, the
setup sheet, the G-code download. On a phone the three panes are one at a time, switched at the
bottom.

## Who answers the chat

- **A coding agent on this computer** (no API key, your own login and plan): Claude Code, GitHub
  Copilot CLI, Codex CLI or OpenCode, picked under **Assistant**. Run `npm start` (it builds the
  app, runs the server and opens the link it prints; or `npm run build && npm run server` and open
  the link yourself). Claude Code must be logged in on this computer: `npm start` checks
  (`claude auth status`) and offers `claude auth login` if not; the server says so at its start,
  under **Assistant**, and in the chat's error, and logging in later needs no restart. The server runs the CLI headlessly for each message with swarf as its
  only MCP server: no shell, no files, no web, just the CAM tools, which act on the open tab.
  Conversations continue; if the checks still find errors when the agent finishes, the app sends it
  back to fix them (twice at most). Set `SWARF_CLAUDE_BIN`, `SWARF_COPILOT_BIN`,
  `SWARF_CODEX_BIN` or `SWARF_OPENCODE_BIN` if a CLI is not on the PATH.
  Copilot, Codex and OpenCode have no single "only these tools" switch, so the server turns off
  what each would add, the user's own MCP servers included. `npm run check:copilot`,
  `npm run check:codex` and `npm run check:opencode` run the real CLIs (offline, against a stand-in model API, no login needed)
  and fail if a new version offers the model anything else.
- **A model API with your key**, under **Assistant**: Anthropic, OpenAI, OpenRouter, Gemini, a local
  Ollama/LM Studio, or any compatible gateway. The key stays in the browser.
- Neither: an offline demo with three scripted requests (a pin on the lathe, a pocket on the mill, a hex on round stock in the rotary).

By default the chat uses the chosen coding agent whenever the server is running and has it, and the API otherwise.

Whichever assistant answers (and Claude Code through MCP) can note a problem with swarf itself, an
unexpected refusal, an unclear message, a missing feature or an idea, with `report_problem`. It
changes nothing in the job; the notes collect under **Assistant feedback** at the top of the
Assistant pane (kept in this browser, `apps/web/src/lib/feedback.ts`), each with Dismiss and
**Open as GitHub issue**, which opens a prefilled issue for you to check and submit; nothing is sent by itself.

## Claude Code in the terminal drives the app (MCP)

swarf ships a small MCP server. Claude Code starts it; it relays every tool call to the open app
tab, so you watch the part appear in the preview while Claude Code works (the 4k7 pattern).

```
claude mcp add swarf -- node /path/to/swarf/tools/server/src/main.ts
```

Inside this checkout the bundled `.mcp.json` does that already. Ask Claude Code for a part; the
first tool call answers with a link (`http://localhost:7790/#connect=…`) that opens the app
connected to it (`npm run build` first, or it points at `npm run dev`). The header then shows
"Claude Code connected". Tools: `get_context`, the job edits, `get_gcode` and `save_gcode`, which
writes the .nc file next to your project (both refused while the job has errors).

The server listens on 127.0.0.1 only, accepts the tab only from localhost pages, and only with
the access key from `~/.swarf/server.json`.

## How the preview looks

The 3D preview shows the work in its surroundings: the mill's table with its T-slots, cutters
with flutes one can see turn in an ER collet and nut of the size their shank needs, a chuck with jaws that goes round, the work's material (aluminium,
steel, brass, plastic) with cut surfaces bright and the raw stock's skin duller, a cut floor the
darker the deeper it lies (so a pocket seen from the side reads as one). Press play and
it cuts (beside the slider: quickly, the whole program in about ten seconds, or at its own
time, from 50× down to real time and a quarter of it): **chips** fly off the cutter in the material's own way (curls of aluminium, blued steel,
a spray of brass needles, long white strings of plastic), tumble, land on the work and the table
and fade after a while; **fresh cuts glow** orange where the cutter has just been and fade in
two and a half seconds, so one sees where and how it cuts (Look → Fresh cuts glow); with **coolant** on, a hose looks at the cutter and the stream splashes
off it wherever the program has flood or mist on (a tool's or operation's `functions`, wired on the machine; dry operations stay dry), or the connected machine reports it; **sound** (off unless switched on) hums with the spindle and hisses with the cut. The
same happens while a connected machine runs. Then the preview follows the machine, not Play: the
cutter is the one the machine has in, it glides from one status report to the next (a fifth of a
second behind), and the playing speed is shut (on the simulator, it has its own speed).

**Look** (top right of the preview) picks the surroundings: a painted workshop, a studio, a
night shift under the machine's own lamp, or none. Or your own: **drop a picture of your
workshop onto the preview**. It stands behind the machine and is what the metal reflects; a 360°
panorama (twice as wide as high, a phone's photo sphere) surrounds the machine and turns with the
view. The picture stays in this browser only. Turn the view by dragging, zoom with the wheel, pan with the
right button; **3D / Top / Front / Side** (End on the lathe) jump to fixed viewpoints, and the
view you leave is kept per kind of machine, over reloads and for the next job's stock (3D
forgets it). None of this touches the checks or the G-code
(`apps/web/src/lib/workshop/`).

## Run it on the machine

The **Machine** tab streams the program to a grblHAL controller over USB (Web Serial: Chrome or
Edge on a computer) or over the network (the board's WebSocket server, `$307`, usually port 81). It uses grbl's character-counting protocol, learns the receive buffer size
from `$I`, polls status for the DRO and the tool marker in the preview, and offers hold, resume,
stop, feed override, unlock, home and a command line. It refuses to start while the job has
errors or the controller is not idle. A program that turns the rotary runs only where the
controller said, at connect, that it has that axis (`[AXS:..]` in `$I`) and marks it rotary
(`$376` in `$$`), with no travel limit (`$133`) shorter than the program's angles; otherwise Run
is held up with the reason (`ROTARY_NO_AXIS`, `ROTARY_SETTING`), and always through ncSender,
which does not pass those answers on (`apps/web/src/lib/rotarygate.ts`). The protocol logic lives in `packages/grbl` and is tested
against a pretend controller.

`packages/grbl` also has a client for [ncSender](https://github.com/siganberg/ncSender)'s REST API
(port 8090 on the LAN): it checks that ncSender answers and has a controller connected, hands it a
whole program (`load-temp`, not saved in its library), starts only what it loaded itself, holds,
resumes, stops, sends a command and polls the machine and job state. A lost link is reported as
such, never as the job having stopped. On the Machine tab, **Connect to ncSender** takes its
address (`host`, `host:port` or `http://host:port`, port 8090 if none, remembered): if ncSender
answers but has no controller connected it says so and goes no further (it never asks ncSender to
connect one). Run hands it the checked program named after the job, the pause for the first tool
left out as over USB, and starts it; the DRO, state and progress come from polling it every 0.4 s;
Hold, Resume and Stop are ncSender's. A program with tool changes is refused (the controller
would hold at the M0 with no way to set the new tool's length from here). Jogging, probing,
zeroing and overrides stay in ncSender; commands and Unlock/Home go through its `send-command`,
their answers not seen here. The browser needs swarf over http, not https, and ncSender to allow
other pages to call it (CORS). ncSender has no
authentication: anyone on the network can start or stop a job through it.

**Controller settings → Compare with controller** (mill jobs) sets Machine settings beside what
the controller says about itself, and only reads: over USB or the network it asks `$I` and `$$`
(when the controller is idle and no job is under way); through ncSender it GETs `/api/firmware`
and `/api/server-state`, the settings and axes ncSender read when it connected to the controller
(never `?refresh`, which has ncSender query the controller again). One row per setting: the X/Y/Z
max rates `$110`–`$112` against the rapid rate, acceleration `$120`–`$122`, travel `$130`–`$132`
against the envelope's size, spindle `$30`/`$31` against max/min rpm, and the axes (A in `[AXS:..]`
iff the profile has a rotary), each a match, a difference or missing. A max feed above an axis's
max rate or a max rpm above `$30` is an error; an envelope larger than the travel, a min rpm below
`$31`, a different rapid rate or a rotary with no A a warning; the rest a note
(`packages/cam/src/controller.ts`, `packages/grbl/src/readback.ts`). With a rotary, its max rate
(`$113` for A) is compared too. The comparison does not block Run, and nothing is ever written to
the controller. A row that differs can be ticked; **Adopt selected** lists each change (old → new)
and, once confirmed, takes them into the machine profile, never making it less safe: the rapid
rate and acceleration become the slowest axis ticked, the max feed comes down to that axis rate
if it is above it, max rpm and the envelope's size (its min, the work zero, kept) only come down,
min rpm only goes up. A result that is not a valid machine adopts nothing and says why.

- **Tool changes.** The way to the tool-change position (straight up to a travel height above
  the rapids and above every known obstacle, then to X0 Y0; on the lathe along Z away from the
  chuck, then out) is part of the program: checked and shown like every other move. There the
  program waits. The M0 is not sent to the controller (a controller paused by M0 takes no jog and
  no zero setting): everything before it is finished, the spindle is off, and the machine is free
  to jog, touch off and set the new tool's Z. **Resume** goes on: the program says its modes
  again (G21 G90 G94 G54, the plane; G97 on the lathe) and the tool first rises straight up to
  the travel height from wherever touching off left it, before it moves across.
- **Tool lengths.** "Tool changes" (Machine → Setting up) carries the work zero over to the new
  tool, by moving the zero (G10 L20) by how the new tool's tip sits against the old one's; no
  tool length offset in the controller is used. Three ways:
  - *Stored offsets*, for tools that come back to the same place every time (a quick-change tool
    post on the lathe, fixed holders): make one tool the reference, touch each other tool off
    once by hand and store that; from then on one click at each change. On the lathe X and Z.
  - *A tool setter* on the mill (a switch on the table, wired to the probe input), for collets:
    jog over it once ("the setter is under the tool now"), take a reading of the first tool, and
    at every change **Measure it on the setter**: guarded moves there, a fast and a slow touch,
    and Z zero moves by the difference of the two readings.
  - *By hand*, as before: touch the new tool off (the plate, or the jog panel's Set buttons).
  Resume asks before going on with a tool whose zero has not been carried over. From above the
  travel height (after the setter) Resume goes across first, so the program's move to the
  travel height does not come down on the setter.
- **First run.** The switch beside Run (off by default) streams the same checked program with
  rapids at 25 % (grbl's rapid override, back to 100 % when the run ends, is stopped or fails) and
  stops before the first cut of every operation (`firstRunStops`, packages/cam/src/sheet.ts): every
  line before it done, the machine idle, the tool where it will go in. It says what comes next in
  the job's words (operation, tool, and on a rotary the angle A stands at) and where the tool
  should be against the stock ("The tool should be 0.5 mm above the top, 23.2 mm right of and
  18.2 mm behind the front-left corner.", read from the checked text); **Go on** continues.
  Nothing is added to the program: the stops are waits between lines. Not through ncSender, which
  streams the program itself.
- **Proven on this setup.** A first run that ends done, from the start, through every stop with
  Go on and with no error, alarm, hold, crash or lost link, marks the program proven on this setup:
  beside Run it says "Proven on this setup (first run <date>)"; with First run off and not proven,
  "Not proven on this setup yet: First run recommended". The key (`provenKey`,
  packages/cam/src/proven.ts) is the checked text as it was run, the machine profile (but its
  name), the tools the program uses, the stock, the clamps and which setup it is: change any of them
  and it is unproven again. Kept in this browser (the last 200, apps/web/src/lib/proven.ts).
  Display only: it turns no check, stop, gate or first-run rapid off, and the agent cannot see or
  set it.
- **Run diary.** When a run ends (or is stopped: the operations it got to, the last one marked)
  the Machine tab shows per operation the time planned (the setup sheet's estimate) against the
  time it ran, and the feed override used (min–max %), with the totals (`runReport`,
  packages/cam/src/sheet.ts, from what the streamer saw). The time goes by the lines the controller
  has taken in, a little ahead of the tool; holds, stops and tool changes are not counted. For this
  session only, and only read: nothing is planned from it. Not through ncSender.
- **Start again in the middle.** After a stop or a broken tool, **Start at** picks the
  operation to go on from (it offers the one the machine stopped in, found from where it
  stands). The rest of the program begins like a tool change: the tool is asked for, the modes
  said, up to the travel height, across, spindle. What came before is taken as done; only what
  will run can hold the start up.
- **Stop** sends nothing more, holds motion (so the position stays true), and resets the
  controller once it stands (or after 1.5 s if it will not): what it had buffered is dropped and
  the spindle stops. After the reset it sends `M9` and `M65 P n` for every aux output the machine
  wires a function to (the rotary clamp's too, released as at the end of a program; nothing for
  unwired functions), whatever the controller's reset does with them. Not yet through ncSender,
  whose own stop resets. It is not an emergency stop.
- **An error from the controller** (a line it refuses) holds and resets at once: it would
  otherwise skip that line and run on with the next ones from the wrong place.
- **A controller that stops answering** (cable, power, network) is noticed within two seconds,
  the job is marked failed and the tab says that nothing can be stopped from here.
- Closing or reloading the page while a program runs asks first.

**Move by hand** (Machine, on the left): a button per axis and direction, in steps of 0.01, 0.1, 1
or 10 mm or for as long as the button is held; optionally the arrow keys (Page Up/Down for Z).
Holding does not send one long move to be cancelled on release: it feeds a tenth of a second of
travel at a time and keeps a quarter of a second queued, so if the cancel is ever lost (cable,
a hung tab) the machine stops by itself within that. Letting go, the pointer leaving the button,
the window losing focus or Esc all stop it at once. Below it: make the place where the tool
stands a given X, Y or Z of the work zero (G10 L20), and the spindle on and off. On a mill with a
rotary its letter (A) is in the DRO in degrees, jogs in steps of 0.1, 1, 10 or 90° or held, at
360 to 3600 °/min (up to the rotary's rate), and "A here is" sets A in the work offset only; A is
never homed. The panel says to jog A +10° before the first run and watch which way the top goes. All of it is
open while the controller is idle, so also at a tool change, and shut while the program runs or
a touching or camera routine moves the machine (`apps/web/src/lib/jog.ts`,
`scripts/check-jog.cjs`).

After every assistant turn the chat shows what changed (operations added, changed, removed) with
**Keep** and **Revert this turn**, and the numbers that moved, before → after: planned time, tool
changes (the setup sheet's count, the first tool included), errors, warnings and notes
(`scoreJob` in `packages/cam/src/diff.ts`; display only).

No machine at hand: **Connect a simulated mill/lathe** runs a pretend grblHAL in the browser that
moves in real time, reports MPos and WCO, spindle and probe input, and jogs (`packages/grbl/src/sim.ts`). It can also be built with a rotary fourth axis A (reported beside X Y Z, turning at its own rate, never wrapping at 360°; a rotary job's program streams through it; the app connects it when the job's machine has a rotary); with three axes it refuses a line with an A word. The feed override (10–200 %) and the rapid override (100, 50 or 25 %) slow it down as they would a real one; **The simulator runs** (beside it, also while a program runs) makes it 2 to 20 times as fast as real time, to see a long program through. Soft limits are off in it, as by default; with `$20=1` (homing on, `$22=1`) and after `$H` (which marks it homed without moving) a move beyond the travel (`$130`–`$132`, in negative space from the home corner) raises ALARM:2 without moving, as grblHAL does (reset, then `$X`), and a jog beyond gives error:15; A has no travel there, and G2/G3 are checked at their end point only. On
the simulated mill you choose what is on the table: the block alone, two steel blocks beside it,
low edge clamps against a stop, strap clamps across its ends (step blocks, T-bolts and nuts
standing 36 mm above the top) or a machine vise, drawn in the preview while the simulator is connected (they move with the work
zero). The block itself is never quite where the job
says (0.8 mm off, turned 0.25°, 0.37 mm low, tilted). The probe touches the same solids the
simulated camera draws and its laser lights (`apps/web/src/lib/sim/`); the simulated camera's
picture lags the machine like a webcam's and has sensor noise, and the laser's fan casts shadows.
A real machine stops when it hits something; the simulated one says so and goes on: "Simulated
crash: the tool ran into the left strap…". The tests run whole programs this way, tool changes
included (`apps/web/test/simrun.test.ts`, in a browser `scripts/check-run.cjs`).

## When something goes wrong: the session log

The app writes down everything that passes between it and the controller from the moment the
page is opened: each line sent and received with its time, real-time commands by name (hold,
reset, overrides), and what the app itself did in between (Run pressed, a tool change, Stop, a
lost link). Status polls are left out, and a status report that repeats unchanged is counted
instead of repeated.

**Save a log** (Machine → Console, or the link on the connect screen after a lost connection)
downloads it as a text file. If the controller is idle it is first asked for its build info,
settings, offsets and modes (`$I`, `$$`, `$#`, `$G`), so they are in the file; the job is at the
end, so the run can be tried again elsewhere. The header says which build of the app and which
browser it was.

The log lives in the page's memory (the last 40 000 lines): save it **before** reloading or
closing the tab. It contains the job and the machine's settings and nothing else from the
computer.

## Listen to the cut

**Listen to the cut** (Machine → Setting up) opens the microphone (the laptop's will do; the browser asks) and
shows what it hears up to 6 kHz. A cutter that cuts cleanly sounds at the rate its teeth meet
the work and at multiples of it; the panel draws those as lines, from the spindle speed the
controller reports and the teeth of the tool that is in (one edge on the lathe). Chatter is the
tool or the work ringing at a pitch of its own: a strong, narrow peak between the lines that
stays put for a second or so.

When it hears one it says so with the pitch, and offers the spindle speeds at which the teeth
fall in step with the ring (60 × pitch ÷ teeth ÷ 1, 2, 3 …), nearest first, within the machine's
range and half to one and a half times the programmed speed. A button sets that speed with the
controller's **spindle override** while the program runs; "Back to 100 %" undoes it.

- A hobby spindle seldom turns at what was asked: the turning rate is corrected by up to 5 % to
  where the teeth's multiples really are, when at least two of them agree.
- "This is the machine in air" (spindle running, nothing cutting) learns the tones of the
  spindle, a pump or the drive, and leaves them out.
- The feed is not changed: slowing the spindle makes each chip thicker. If the ring only moves
  to another pitch, the cut is too heavy for the setup: less depth or width, a shorter tool,
  better holding.

Tested on made-up sound (clean cuts, rings, a spindle 4 % slow, a pump, a lathe:
`apps/web/test/chatter.test.ts`) and in a browser with a sound file as the microphone and the
simulated controller (`scripts/check-listen.cjs`). It has not heard a real cut. A phone or
laptop microphone, a noisy shop, an interrupted cut or a ring that happens to sit on a multiple
of the tooth rate can all fool it, both ways.

## Zero by touching (mill)

With the cutter wired to grblHAL's probe input, "Zero by touching" (Machine → Setting up) touches off with G38.2 (fast, back
off, slow; positioning near the work as guarded G38.3 moves): **Z on a touch plate** of known
thickness; on conductive stock with a clip, **the top at 3 × 3 points** (how flat and level it is,
then Z zero on the highest point or the average) and **the front-left corner** (top, left side,
front side twice: X, Y and Z zero, and how far the block is turned). On the simulator, against a
block 0.37 mm low, tilted and turned 0.25°: Z to the micrometre, the corner to 0.001 mm, the turn
to 0.001° (`scripts/check-probe.cjs`). Checking the top leaves out points under the job's
obstacles; one where the way down is blocked (a strap over the edge) is left out and reported
with the height it touched at, and a point far off the others (a chip) is reported and left out
of the figures. **The centre of a bore or a boss** (nominal Ø and probe depth typed): from above
its centre, inside the bore or from outside the boss (lifting over it between the sides), it
touches +X −X, +Y −Y through the middle found, then X again through the centre; X0 Y0 go on the
centre (Z stays) and it tells the diameter along X and Y and how far out of round it is (nothing is
compensated). A touch that finds nothing within its search distance stops it, no zero set.
The corner, bore and boss routines first go through their moves on the part as expected (the new
X0 Y0 where the cutter starts) and refuse, before anything moves, if a move or a touch's search
would bring the cutter closer than the machine's clearance to a clamp or jaw of the job (the
same test as the toolpaths' clamp check), naming it and the move.

**Round stock in the rotary** (clip on the bar): "Find the axis" touches the front, the back and
the top near the jaws and near the free end, turns A by 180° and touches them again, then the end
face. The mean of the two turns is the axis whatever the bar's run-out: Y0 and Z0 go on it (in
the middle of the touched length), X on the end face. It reports the bar's diameter, how far its
centre runs off the axis, and how far the axis runs out of line with X per 100 mm in Y and Z
(reported only: tram the rotary or the tailstock). Before anything moves it goes through its moves
on the bar as expected (X0 at its left end, its axis on Y0 Z0) and refuses, naming it and the move,
if a move or a touch's search would bring the cutter closer than the machine's clearance to the
rotary's chuck, a tailstock (one typed sits at the free end, so the end face cannot be touched) or
an obstacle of the job, or if A would turn with the cutter that close to the bar or the chuck (the
toolpaths' chuck, tailstock and `INDEX_LOW` tests). On the simulator, against a bar 0.3 mm
off-centre, 0.2 mm undersize, its axis 0.15 mm per 100 mm out of line: the axis to 0.001 mm, the
diameter and run-out to the micrometre.

### Using what was measured

Two of the measurements can be kept with the job and are then applied when the G-code is written:

- **The block's angle.** After "Find the front-left corner", if the front edge is turned against
  X, "Turn the toolpath with the block" keeps the angle (up to 5°). The whole program is turned by
  it about X0 Y0, arcs staying arcs, instead of you squaring the block.
- **The top.** After "Check the top" (3 × 3, or the finer 6 × 4), "Keep this top for engraving"
  keeps the touched points. An engraving (text, or a drawing's lines) with "Follow the measured
  top" switched on then keeps its depth against that surface: its cuts go out in pieces of at
  most 1 mm, each raised or lowered by what the top is off there. Between the points the top is
  estimated (a plane through all of them, corrected near each point by what it was off).

The preview and the checks go on showing the block as drawn; the G-code's head, the G-code tab
and the setup sheet say what is applied, and the checks note how far the turned moves land from
where the preview has them. The travel and the clamps are checked on the program as written too,
turned and following the top. The measurements belong to one
clamping: "Forget" them when the block comes out. An operation that is to follow a top that was
not touched, or was touched somewhere else, gets a note; a top standing higher than the travel
height is an error.

On the simulated mill with a block turned 0.8° and tilted 0.4 mm per 100 mm, an engraving asked
0.2 mm deep came out 0.187 to 0.189 mm under the real top everywhere; cut flat it would have
been 0.13 to 0.42 mm (`scripts/check-measured.cjs`).

## A camera on the work area

**Camera** (Machine → Setting up) draws the toolpath, the raw stock and the work zero over the
live picture of a webcam pointed at the work area, so a wrong work zero, a clamp in the way or too
little stock shows before the spindle starts. While a first run waits at a stop, the view
**Toolpath on camera** marks with a magenta ring and cross where the checked program has the tool
tip there (it is not compared with the real tool). Calibration, in two steps (OpenCV in the browser,
loaded only here):

1. **Lens:** print the ChArUco board (the app makes the page, A4 at 100 %) and show it to the
   camera from many angles; views are kept as they come. Gives focal length, centre and distortion.
2. **Where the camera is**, in machine coordinates: stick the printed tool marker to the spindle or
   tool post, jog to the middle of the work area, and press Measure. The machine moves the marker
   through a grid (mill: 3 × 3 × 2, lathe: 4 × 4 in X and Z) and the camera finds it each time; then
   you click the tool tip at four points, which gives the marker's offset from the tip. Because the
   pose is in machine coordinates, the overlay follows a new work zero (from the controller's WCO)
   without measuring again. On the mill a quicker way: lay the table marker on the stock at a known
   spot.

3. **Check the setup** (mill): the camera finds the block's four top edges near where the job has
   them and reports where its front-left corner really is (the job's X0 Y0), its length and width
   and whether it sits square, with **Use this size** for the job's stock. It needs Z zero on the
   block's top and reads to about 0.1–0.3 mm. On the simulated camera: within 0.1 mm of the truth.

4. **Line laser** (mill): a line laser on the spindle head, switched by the output its function
   `laser` is wired to in Machine settings → Outputs (an aux output: `M64 P n`/`M65 P n`; or M8 or M7,
   off with M9; a new machine has it unwired, and then the laser asks for an output and switches nothing),
   slanting down onto the work. Calibrated once over the probed top (the line at four heights
   gives the sheet's place); then **Scan the setup** sweeps the line across the block and 35 mm
   around it: a point cloud in the 3D preview, how flat the top is, and what stands beside the
   block or lies on it (clamps, straps, vise jaws), which **Add to the job** turns into obstacles.
   Something with steps is a box per step (a strap at 10 mm, its nut at 18, the bolt at 36), and
   whatever lies on the top is left out of the top's figures and flagged as in the way of facing.
   Every move, rapids too, is checked against them (OBSTACLE), and so are the tool's holder and
   the spindle nose when their sizes are given (HOLDER_OBSTACLE). On the simulator: the sheet to
   0.02 mm, the top's average to 0.001 mm, single points ±0.25 mm, the clamps' height to 0.1 mm
   and their outline to about 1 mm (`scripts/check-laser.cjs [outdir] [setup]`); with the strap
   clamps, bolt, nut, strap and step block each within 0.05 mm of their height, the vise jaws
   within 0.15 mm. The top's slope reads to about 0.05 mm per 100 mm. With a real
   camera: keep the exposure low enough that the line does not turn white on bright metal.
   The tests scan every simulated setup without a browser too, by casting the laser's rays at
   the same solids (with its shadows and what the camera cannot see), and run the checks on what
   the scan found: facing over vise jaws passes, a deep contour into them does not, straps are in
   the way of facing (`apps/web/test/simsetups.test.ts`).

5. **Round things.** Their axis is known (the spindle's), so the picture only has to give the
   outline: across the axis the two edges of the silhouette, along it where the body ends.
   - **The cutter in the spindle** (mill): "Check the tool" in the Camera section, or "Is it the
     right tool? Ask the camera" during a tool change. It measures the cutter's diameter over the
     20 mm above its tip and compares it with the tool the job wants; if it does not fit, it
     names the job's tool it looks like. It also reads where the tip is against where the zero
     has it, which shows a tool whose length was not carried over. Raise the cutter in front of
     something plain first.
   - **The bar in the chuck** (lathe): "Check the bar" reads its diameter, how far it stands out
     of the chuck (from the chuck's face to the bar's) and where the raw face is, compares them
     with the job's stock, and "Use what the camera sees as the stock" takes them over.

   On the simulated camera: cutters of Ø5, 6 and 10 read within 0.2 mm and their tips within
   0.1 mm, a Ø5 drill in place of a Ø6 end mill is called out, and a bar 0.6 mm thinner and
   3.5 mm further out than the job says reads to 0.1 mm (`scripts/check-round.cjs`;
   `apps/web/test/caliper.test.ts` does the same on ray-cast pictures through a distorting
   lens). That is a clean picture. In a real one, flutes, chips, coolant and a cluttered
   background move the edges: take a diameter as good to about half a millimetre (it tells Ø6
   from Ø8, not Ø6 from Ø6.35), and the tip as a check on the length, never as the zero.

The lens is undone on the GPU for the overlay. A **simulated camera** (a known lens with
distortion, looking at the simulated machine, holding the board up during the lens step) runs the
whole flow without hardware and is how it is tested.

## What works

| | |
|---|---|
| Lathe | face, turn a diameter (roughing + finishing pass, shoulder; or finished by measuring, `finishBy: 'measured'`: two programs, see below), profile (a whole outline with steps, tapers, chamfers and radii: roughing, semi-finish and a nose-radius-compensated finish), 45° chamfer, groove, boring, external and internal threads, single or multi-start, named as ISO metric coarse or fine (`standard: 'M8'`, `'M8x1'`) or by pitch (G33 passes, flank or radial infeed, spring passes), part off, drill on centre with pecking |
| Mill (2.5D) | face, rectangular and circular pocket, rectangular contour inside/outside with holding tabs, a finishing pass on the walls at full depth (`finish`) and climb or conventional (`direction`) for pockets and contours, drill holes with pecking, at typed centres or a `pattern` (a bolt circle: count on a pitch-circle Ø from a start angle; or a grid, a row when ny is 1), as are spotting, circular pockets and thread milling; after a face the operations start from the faced top unless given their own `zTop`; and any imported outline: cut it out (holes included, with tabs), run inside it, follow its lines (engraving), or pocket it around islands; slots (the tool's width, or wider with round ends); spotting, chamfering along an edge (a drawing, a rectangle, a circle) and engraving text in a built-in single-line font, all with a pointed cutter (tool type `chamfer`: chamfer mill, V-bit, spot drill); thread milling, internal and external, right- and left-hand (tool type `threadmill`). No tapping cycle |
| Drawings | DXF (lines, arcs, circles, polylines with bulges, ellipses, splines, blocks; units from the file) and SVG (paths, shapes, transforms, mm sizes). Mill: placed on the stock and shown in the preview; its circles (CIRCLE entities, and closed paths of arcs that are circles to 0.01 mm) are kept with centre and Ø and listed by size, "8 × Ø5.5, 2 × Ø8", in the job state and the Job panel; drilling, spotting, circular pockets and thread milling can name them (`circles: { shape, diameter }`, the Ø as listed) instead of typed centres, and are done at each. Lathe: a side view of the part (full outline or the half above the axis) becomes a profile |
| G-code size | runs of short lines on a circle (or helix) are written as G2/G3 arcs within 5 µm: XY on the mill, ZX (G18) on the lathe, where I stays a radius in diameter mode as grblHAL reads it |
| Speeds and feeds | from the workpiece material (aluminium, free-cutting steel, steel, stainless, brass, plastic) × the tool (HSS or carbide, turning / grooving / threading / drilling / milling): cutting speed, feed per rev or per tooth, depth per pass. A tool's own values override the table; a mill's rigidity in Machine settings (Light ×0.7 chip / ×0.6 depth, Standard as the table, Rigid ×1.2 / ×1.4) scales the rest; everything is clamped to the machine, and on a mill with its spindle power set a feed that would ask more power than the spindle has at that rpm is lowered, with a note |
| Entry and finish | ramped entry for pockets and contours, helical entry for circular pockets; lathe chamfers compensated for the insert's nose radius |
| Time | estimated like grbl's planner: acceleration and junction deviation, forward and backward pass |
| Checks | machine travel, chuck collision, the mill tool's holder and the spindle nose against clamps, the rotary's chuck and the material when their sizes are given (`HOLDER_OBSTACLE` an error, `HOLDER_CLEARANCE` a warning; not given, a cut near the rotary's jaws warns, `ROTARY_NEAR_CHUCK`), rapids into material, boring into solid material, boring bars that don't fit or reach, cuts deeper than the flutes or the depth of cut for the material, plunging with a non-centre-cutting endmill, impossible operations, outputs (a function a tool or operation wants that the machine has not wired: a warning and a comment in the G-code, an error with `controller.unmapped: 'error'`; M7 on a controller without it and an aux output beyond its count: errors; an output two functions share: a warning), the part contract (lathe: a diameter the user stated, `job.intent`, that the finished part misses by more than its tolerance, default ±0.05 mm, plus one slice is an error, `INTENT_OFF`; a note where there is no material to measure), a measured finish's program 2 without a reading (`MEASURE_PENDING`) or with one more than ±0.3 mm off (`MEASURE_OUT_OF_RANGE`); a separate lint of the written G-code text alone (modes before the first move, feed and spindle before cutting, only the boring subset, M5 and M30 at the end with every output off, M62–M65 with one whole-number P within the controller's aux outputs, on a rotary held by a clamp no turn of A with the clamp on and no cut with it off, arcs that end on their circle, thread passes along Z only, no sideways mill rapid below Z0 lower than the last retract); its findings block like check errors and are listed under the G-code tab |
| G-code | a "boring" subset that runs the same on grblHAL, LinuxCNC and most others. This is the full list the emitter writes: G0 G1 G2 G3 (XY arcs with I J on the mill, ZX arcs with I K on the lathe), G33 Z K (thread passes, needs spindle sync), G4 P (dwells: the spindle getting to speed, an output's wait, `G4 P0` so an output switches after the moves before it), G17 (mill) / G18 (lathe), G7 / G8 (lathe X as diameter / radius), G21, G90, G94, G54, G97, S with M3, M5, M0 (tool changes), M7 M8 M9 (mist, flood, off) and M62 M63 M64 M65 P n (aux outputs; P a whole number) for the functions a tool or operation switches (`functions`, wired per machine in `machine.functions`; docs/design/output-mapping.md; in the app an "Outputs" dropdown on the tool and on the operation, "as the tool" by default, and Setup → Machine settings → Outputs wiring each function to not wired, M8, M7 or aux P n, at once or synchronised, with its wait, "+ function" and the controller's M7, aux count and warn/block for an unwired function) and the rotary's clamp, M30; words X Y Z I J K F S P; on a rotary job the rotary's letter (A), only as `G0 A…` alone on its line, at or above the clear height. The G-code lint also lets M2 (end) and M4 (spindle reversed) through, which the emitter does not write. No G96/G95, cutter compensation, canned cycles or tool length offsets |
| Preview | three.js: toolpath (feeds blue, rapids orange), the part as it is cut (fresh cuts glow and fade), timeline scrubber, tool marker, coolant only where the program switches flood or mist on |
| Job files | Save the job as a file (`<name>.swarf.json`: machine, stock, tools, operations, drawings, notes) and open it again, here or on another computer. A file is checked like any other input before it becomes the job |
| Machine templates | Setup → Machine settings → "Start from template" (mill only): a machine to start from, with a line about it, the values still to verify on the machine and the sources of its numbers. Apply takes the template's travel, speeds, feeds and the rest, keeps the job's rotary, outputs wiring, controller and spindle nose (and its tools, stock and operations), says what changed, and the checks judge the job on the new machine (a smaller travel gives `OUT_OF_RANGE`). "Generic hobby mill" (the mill a new job starts with) and the Richner BLOQ 5³ and 4³, each with the steel (6000 rpm) or standard (18000 rpm) spindle, preselected the BLOQ 5³ steel: travel, rpm and feed from richner-precision.ch, the rest the generic mill's and listed to verify. The assistant cannot apply one |
| Tool library | your own cutters, entered once: "Keep in the library" on a tool, "Add to the job" in any later job (lathe tools keep their stored offset in the tool post). Kept in this browser; saved and read as a file to move it |
| Setup sheet | one printable page per job: stock, where the zero is, what holds the work, the tools in the order the program asks for them and how far each must reach, every operation with rpm, feed, depth and time, and when any switches an output, what each tool and operation switches and on which output, a drawing with the zero and the cuts; for round stock in the rotary also which way +A turns, the angles in the order they are cut and the height A turns at |
| Pictures | a photo of a part or a hand sketch with dimensions, attached to a chat message: the assistant reads the written dimensions and proposes stock and operations |
| Review | "Worth a look": what a machinist would stop at before running (order, slender tools and parts, holding, thin floors), computed with numbers; Review asks the assistant to weigh it. "What it will measure": on the lathe the diameters, bores and lengths read from the material model (to ±0.05 mm, nose radius and thread flanks not modelled); on the mill the top, each floor's depth and size, and the cut-out outline (to one cell) |
| Camera checks | the cutter in the spindle after a change (diameter against the tool the job wants, tip against the zero), the bar in the chuck (diameter, stick-out, raw face against the job's stock) |
| Chatter | the microphone tells a ring between the teeth's own tones from a clean cut, and offers the spindle speeds in step with it as spindle override |
| Setups | a part in several clampings: the block turned (flipped, a face up), each setup with its own zero, operations, clamps and sheet page; points carried over a turn |
| Adaptive clearing | pockets with `strategy: adaptive`: a small bite over the whole depth of the flutes, spreading from a helix, instead of rings level by level |
| Rotary (4th axis) | the mill's Machine settings know a rotary chuck along X (axis letter, chuck side, which way +A turns, chuck size, rate, travel, tailstock), stored with the job. Round stock (`kind: 'round'`, Ø and length out of the jaws; X0 its left end, Y0 Z0 on the axis) is held in it: so far drilled and spotted from above (`mill_drill`, `mill_spot`) and given flats (`mill_face` from `x0` to `x1` along the bar, `z` the floor: a D-flat, or a hex or square with `around`, labelled e.g. "6 flats, 17 across"), and slotted, pocketed, engraved, chamfered and thread-milled (`mill_slot` for a keyway or flutes round a knob, `mill_pocket_rect`, `mill_pocket_circle`, `mill_pocket`, `mill_contour` `on` and `inside`, and `outside` short of going through, `mill_engrave`, `mill_chamfer`, `mill_thread`: the same moves as on a block with the same numbers, depths from the bar's top, so a 3.5 mm deep keyway in a Ø20 bar has `zBottom` 6.5; refused: a contour `outside` through the bar, since nothing holds the piece cut out, `follow`, and `mill_contour_rect`; a deep cut well off the axis on a rotary held by its motor gets the note `ROTARY_HELD_BY_MOTOR`; a rotary held by a clamp (`holding: 'clamp'`) has the function `rotary_clamp` wired to an aux output, and every turn of A is written as release (`M65 P n`), its wait, the turn, clamp (`M64 P n`), its wait, each switch after a `G4 P0`, released with every output at a tool change and the end; unwired, on M7/M8 or a synchronised or shared output it is an error, and the lint refuses a turn with it on and a cut with it off; a bar more than 4 diameters out of the jaws with no tailstock `ROTARY_OVERHANG`) at an angle (`a`) or at n angles evenly round (`around`), the tool rising to the clear height before each turn of A and, arriving backwards, going 5° past and coming forward to take up the backlash (`approach`), checked against the bar, the chuck (`ROTARY_CHUCK`) and the tailstock when one is set (`TAILSTOCK`: its centre and barrel, from the bar's free end, and the clear height is above it too; the holder and the spindle nose too when their sizes are given, `HOLDER_OBSTACLE`, and when they are not, a cut within a collet nut's radius, 25 mm, of the jaws below the chuck's top is the warning `ROTARY_NEAR_CHUCK`), the G-code saying A0 at the start and the angle again after each tool change once the tool is up at the home height (after a tool change from 5° short, as an index arriving backwards, since A may have been jogged). Round stock without a rotary is `ROTARY_NOT_SET`, a rotary on a lathe `ROTARY_LATHE`, a rotary job with other setups `ROTARY_SETUPS`; a turn of A with the tool low is `INDEX_LOW`, one that moves the tool too `INDEX_MOVES`, an angle outside the rotary's travel `A_RANGE`, an angle on a block job `OP_NEEDS_ROTARY`. In the app: chosen in the stock form on a mill with a rotary, and previewed as the bar along X between the rotary's chuck and the tailstock if one is set, as the cuts at every angle left it (the top and the underside each as seen from above; a hole drilled through showing), the toolpath drawn on it, each move where it is cut, and the part and its toolpath turning with A as the program is scrubbed or played, or with a connected machine's A when it reports one. The checks see the part as the cuts at every angle left it: a hole drilled from 0° is air at 180°, a flat cut at 0° is gone at 90° (to a grid cell; a hollow under a column's top counts as solid); and angles are not in the operation form. On the Machine tab: A in the DRO, jog and zero, finding the axis by touching (see "Zero by touching"), and Run only on a controller with the axis as rotary (see "Run it on the machine"). The assistant knows it: on a mill with a rotary it sets round stock with `set_stock` (refused on a lathe or a mill without one), its job state names the rotary and each operation's angle, and its prompt and the MCP instructions say where the zero is, what `a` and `around` mean and the order (a bar that runs true, flats, then the holes in them). Not yet in the camera view of the simulated workshop ([plan](docs/4th-axis-plan.md)) |
| Agent | Claude or any OpenAI-compatible model; edits are validated, every edit answers with the checks, and the turn is not finished while errors remain. Outputs: it sets a tool's or operation's `functions` (flood, mist, air, … by id) when asked, sees the machine's functions and which are not wired, never the outputs, and cannot edit the machine; an unwired one it reports rather than drops. The offline demo knows "flood on" |

Threading needs grblHAL in lathe mode with an index + pulse encoder ($32=2, $38, PID tuned), and
"Spindle sync" switched on under Setup → Machine settings. Passes start far enough out for Z to
reach speed, since grblHAL does not correct the sync while accelerating. There is no pull-out at
the end of a pass: end at a groove, or the thread runs out on the shank. A thread named by its
standard takes the diameter and pitch from the ISO 261/262 table (`cam/src/standards.ts`; ISO metric
only); a typed pitch or diameter wins, and where it contradicts the name the checks note
`THREAD_NOT_STANDARD`.

Not yet: profiles from DXF for the mill. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## A part in several setups

On a three-axis mill the tool only comes from above. A hole in a side face, or anything on the
underside, means taking the block out, turning it and clamping it again: another **setup**,
with its own zero.

The job pane starts with the setups of the part. **+ Setup** adds one after the setup in hand:
you say how the block is turned, as you would do it standing in front of the machine (flipped
over left to right or front to back, the front, back, left or right face up, a quarter turn on
the table), and the new setup starts with the block as the setup before leaves it, lying the new
way: the stock less what was faced off, or the part alone where an outline was cut round it to
full depth. Everything else works on the setup in hand: operations, clamps and notes, the
checks, the preview, the G-code, the machine. Tools, material, drawings and machine settings
are shared. The whole part is one job file.

- **The zero** of every setup is the same rule: X0 Y0 at the front-left corner of the block as
  it lies, Z0 on its finished top. "Where is what?" under the setups says in words where the
  faces went, and converts a point of the setup before into this one, so a hole is carried over
  a turn and not mirrored: 10 mm from the left and 5 from the front on the top is, front face
  up, X10 Y(thickness) Z-5.
- **At the machine** the setup is named above Run, with how to turn the block, and can be
  switched there; the G-code's head and file name carry its number and name.
- **The setup sheet** has a page per setup, the later ones starting with how to turn the block.
- **The assistant** can add and switch setups (it is told to plan them before the operations:
  what must line up goes in one setup, the first cuts the faces the next is pushed against).

**The part comes over as it was left.** A new setup remembers which piece of the setup before
its block is, and starts from that piece with everything cut into it. Each setup cuts from
above, so what it leaves is whatever lies under its height map; turned, that is no longer a
height map (a pocket in the old top is a hollow in a side wall), so the part is kept per column
as the stretches of Z that are metal. The preview shows it: the pocket in the wall, a hole as a
tunnel, the underside's holes coming through. The checks start from it too: a hole drilled
where the setup before already drilled is air, an outline cut round the part in the first setup
is the block of the second. A change in an earlier setup reaches the later ones. Working this
out takes a few tenths of a second once per change of the earlier setups; "Start from a plain
block instead" (under "where is what?") cuts the link.

What it does not do: under the top of a column the checks still take the block for solid, so a
cutter that breaks into a hollow from above is checked as if metal were there (the careful
side; the picture shows the truth once the top is cut away). Hollows are told to the size of
a grid cell (0.2 to 0.3 mm). Nothing checks that features of different setups meet where you
meant them to: look at the preview. Setups are for the mill; the lathe has one clamping per
job. And as everything: tried on the simulator only.

## Adaptive clearing

Pockets (rectangular, circular, a drawing's outline with islands) take a **strategy**:

- **rings** (the default): passes parallel to the wall, level by level. The first pass of every
  level is a slot as wide as the cutter, and in each inside corner the cutter is wrapped in
  material.
- **adaptive**: the cutter comes down in a helix where the pocket has most room, to the full
  depth of a level, and the cleared area then grows by one bite at a time. Each pass runs along
  the edge of (what is cleared, grown by the bite), kept inside the pocket; where that edge is
  the wall and nothing is left there, it is skipped, and the cutter crosses what is cleared to
  where the pass goes on. So there is never more than the bite beside the cutter, and it takes
  it over the whole depth: `load` is the bite as a fraction of the diameter (0.15 by default),
  a level is as deep as the flutes (two diameters at most; `stepDown` sets it). The thin chip is
  fed faster for the same chip thickness (×1.4 at 0.15, at most ×2, up to the machine's feed).

The example pocket (40 × 20, 8 deep, Ø6 in aluminium): 154 s in rings of three levels, 102 s
adaptive in one, and the widest strip any pass takes is 2.6 mm instead of 6. `finish` works as
before: the walls keep the allowance and get one pass at full depth at the end.

What it is not: commercial adaptive clearing keeps the angle of engagement constant and blends
every move. This is the simple form, fronts that spread like ripples. The helix on the way down
is still a slot (at the ramp angle), a new ring is entered at a slant over four bites, and the
strip is somewhat wider than the bite on the tight first rings. A pocket that leaves the cutter
less than 0.4 diameters to move sideways is refused: use rings there. The depth-per-pass note
of the checks is not applied to adaptive pockets (depth is the point); the flutes' length still
is. Whether your machine likes a full-flute cut at 15 % is for a test piece to say, not for me.

## From a photo or a sketch

Attach a picture to a message (the picture button beside the message box; pasting or dropping
one works too, four at most): a hand sketch with its dimensions, a drawing on paper, a photo of
the part to copy. The assistant reads the dimensions that are written on it, says which it read,
and proposes the stock and the operations; a dimension the part needs and the picture does not
give, it asks for. It is told never to take a size by measuring the picture. A photo without any
dimensions gets a description and a request for sizes, not a guess.

Pictures are made smaller before they are sent (1568 pixels on the longer side, JPEG). With a
model API they go with the message; a coding agent on this computer (Claude Code and the others)
gets words only, so it fetches them with the tool `look_at_pictures`. This needs a model that
reads images. Check what it read against the sketch: a 3 read as an 8 makes a part that passes
every check.

## A second pair of eyes

The checks find errors. **Worth a look** (under the operations) lists what is not an error but
what a machinist would stop at before pressing start, computed from the job with its numbers:

- the order (facing after other cuts, spotting after drilling, a chamfer before the wall beside
  it is cut, parting off before the end);
- a cutter that goes deeper than four times its diameter (a drill: eight), a boring bar that
  reaches further than four times its thickness;
- on the lathe, where the part gets thin with length hanging beyond it (more than 4 to 1),
  parting off more than three diameters from the jaws, an external thread that ends at no relief
  groove;
- a pocket that leaves a floor under 1 mm, an outside contour through the block with no tabs,
  nothing entered about what holds the block;
- a small cutter the spindle cannot turn half as fast as it would like, one operation that takes
  most of the time.

**Review** (beside Send) asks the assistant to go through the job with that list in hand, weigh
it for this part, add what a list cannot see, and say what it would change first and why. It
changes nothing unless you then ask it to. With no model connected, Review shows the list as it
is. The list is rules of thumb: a part can be fine with a flag and bad without one.

**What it will measure** (lathe, under the operations) reads the part as the simulated cuts leave
it, from the face towards the chuck: each diameter with the Zs it runs between and its length,
each chamfer, radius or taper as one entry from Ø to Ø, the bores, and the overall length to the
part-off. Hold it against the sketch. It is the material model's reading, not a measured part:
Z to one slice (0.05 mm), and the tool's nose radius (which moves where a chamfer meets a
diameter by a few tenths), chamfer detail finer than a slice and thread flanks are not modelled.

On the mill (block stock) the same list reads the height map: the top (and whether it was faced
all over), each floor cut below it as one entry, shallow to deep, with its depth and its size in X
and Y (Ø where it is round to within two cells; holes through say so), and the outside size of a
part cut out through the stock on tabs. X and Y are to one cell of the model (0.2 mm on a small
block, coarser on a big one); floors narrower than five cells (chamfers, drill points, the ledge
at a thread's end) are left out rather than guessed at. Round stock in the rotary gets no list.

Select a pocket on the mill and its row says what it leaves inside its outline: "Left after this
op: N mm², up to H mm high", with those cells drawn orange on the pocket floor in the preview:
the corners a round cutter cannot reach, for a smaller tool to take. Metal less than 0.3 mm above
the floor counts as clean; nothing is shown when nothing is left. Tick **Rest only (cut what
earlier ops left)** on the smaller tool's pocket (`rest: true`) and it cuts just that: its usual
passes, kept only where they take metal off, with a retract over the safe plane between the
stretches. A pocket after a Ø10 with a Ø4 cuts about a fifth of the full Ø4 path and leaves the
same 3 mm² in the corners. With nothing left in its reach it cuts nothing and says so; on round
stock it has no effect.

**The part contract** (lathe, diameters for now) holds the job to what the user said. Each entry
of `intent` in the job file, `{ "kind": "diameter", "at": -10, "value": 12, "tol": 0.02, "source":
"pin Ø12" }`, is read off the same material model at that Z after every edit; a part that misses
it by more than its tolerance (default ±0.05 mm) plus one slice is a check error, `INTENT_OFF`, and
blocks the G-code like any other, with no switch to turn it down. If the stated value was read
wrongly, correct the entry. Where there is no material at that Z, or on a mill job, it is a note
(`INTENT_UNMEASURED`). The entries are typed in the job file for now; the assistant has no tool for
them yet.

**Finished by measuring** (lathe, `lathe_turn` with `finishBy: 'measured'`; the core only, the app
has no screen for it yet). The job is cut as two ordinary programs, each checked in full and
written only if it passes. Program 1 is everything up to that turn's last roughing pass, which
leaves the allowance on (`finish`, 0.2 mm on the radius by default), so the part should then
measure the diameter plus twice that; it ends retracted with the spindle off. Measure it and type
the reading into the operation (`measured`). Program 2 starts from what program 1 left, takes the
finish pass moved by what the reading says the tool cuts large or small, and then does the rest
of the job. Until there is a reading program 2 is refused (`MEASURE_PENDING`); a reading more
than 0.3 mm off on the diameter is an error too (`MEASURE_OUT_OF_RANGE`), never clamped. Nothing
is written while a program runs, and there is no stop inside one. One measured turn per job.

## Files, your tools, and the sheet for the machine

**The job as a file.** The job is kept in the browser while you work; Save (in the File menu) downloads it as `<name>.swarf.json`, Open reads one back. The job you had goes
on the undo stack. A file that does not fit the schema is refused with the field that is wrong,
and nothing opens while a program is under way on the machine.

**Your tool library.** In the Tools tab, open a tool and choose "Keep in the library". The
library is per machine kind and lives in this browser; under the job's tools it lists what you
have, with "Add to the job" (the tool comes under its own number if that is free, else the next
one). A tool that is in the job under the same name is recognised, and "Update in the library"
appears when you changed it. A lathe tool is kept with its stored offset, so a quick-change
holder is measured once. "Save the library as a file" and "Add tools from a file" carry it to
another browser. Offsets are against that machine's reference tool: they mean nothing on another
machine, and are wrong after the reference tool is reground or moved in its holder.

**Tools from a Fusion 360 library.** On the mill, "Import Fusion library…" reads a Fusion 360
tool library (`.json`, the format many tool makers publish) into your library: flat, ball and
bull nose end mills, drills, spot drills and chamfer mills, with diameter, corner radius (a ball's
is half its Ø when the file gives none), flutes, flute length, point angle and tip (inches become mm), named from the description, vendor and product id, numbered as in the file,
HSS unless the file says carbide. Only the sizes come in: speeds and feeds are swarf's, from the
material and your machine, never the vendor's. Holders, probes, lathe tools and other kinds are skipped, and so is a
tool whose values do not fit or whose name is already in your library; the message lists each with
the reason. Overall length and the holder are not taken: give the holder on the tool.

**The setup sheet.** File → Setup sheet shows one page and prints it (or saves a PDF) through
the browser's dialog: stock and material, the zero in words, the clamps and jaws the job knows of
(on the lathe, where the jaws are and how close the tools come; on the rotary, which way +A turns, the angles in the order they are cut, as the machine is told them, and the height the tool rises to before A turns), your setup notes (Setup → How it is held, or tell the assistant), the tools in the order the program stops for them with a box to
tick, how far each goes and the least stick-out that keeps the holder above the stock and the
clamps (on round stock, above the bar, the rotary's chuck and a tailstock, the highest of them
wherever the tool cuts), stored offsets, then every operation with rpm, feed, deepest point and time. The drawing
is the job from above (mill) or from the side (lathe) with the zero and the cuts. Errors from the
checks are printed at the top. The stick-out is geometry only (top of the highest thing minus
the deepest cut, plus 2 mm): the sheet does not know your holder's shape. A mill tool may say how
far it stands out of its holder (Stick-out, tip to the bottom of the nut): the holder checks then
start there instead of at the end of the flutes, the rotary's near-the-jaws warning only comes
when the nut really is below the chuck's top, and a stick-out less than the sheet asks for is the
warning `STICKOUT_SHORT` (and the sheet's line says "you gave N mm").

## Safety

This is a young tool. Simulate, check the G-code, run the first time in the air with the feed
override low and a hand on the E-stop (**First run** on the Machine tab stops before every
operation's first cut and keeps rapids at 25 %). The browser is not a safety device: the machine needs its
own emergency stop, and limit switches or soft limits.

What is checked before a program may run. An error blocks every way G-code leaves swarf:
**Run program** (also from an operation on), **Download .nc** (Job panel and File menu),
`save_gcode` and `get_gcode` (they answer with the errors and no G-code, for one operation too),
and the agent finishing (it is sent back to fix them). All of these take their text from one
function, `runnable` in `packages/cam/src/pipeline.ts`.
The `window.__swarf*` handles the browser scripts drive (the machine among them) exist only in
`npm run dev`; a built app has none.

- every move against the machine's travel (set under Setup → Machine settings), the chuck
  (lathe) and the job's obstacles (mill: clamps, straps, vise jaws from the laser scan or typed
  in), rapids too, and the way to and
  from the tool-change position; with a measured block, travel and obstacles once more on the
  program as written for it (turned, following the top);
- rapids into material; plunges with a cutter that is not centre-cutting; cuts deeper than the
  flutes; boring where there is no hole; threading without spindle sync; a spindle speed above the
  chuck's rated maximum, when it is set (speeds are kept under it);
- as warnings: depth per pass well above what the tool and material take, speeds outside the
  spindle's range, cuts through the block into what it sits on, a lathe job whose chuck size
  is not set (the chuck check then guesses it from the bar);
- then the written G-code itself, read as text by a separate lint (modes before the first move,
  feed and spindle before cutting, only the boring subset, the end, arcs, thread passes, mill
  rapids): a finding is an error, with its line.

What the automatic routines do for themselves: probing moves near the work are guarded (they
stop on contact), probing refuses to start with the spindle on or before the probe circuit has
been seen to close once since connecting (a broken wire would drive the cutter into the plate),
its Stop button holds and resets at once; the laser sweep refuses to start below anything the
job knows to stand on the table and switches the laser off however it ends.

What is not checked: the tool holder and spindle nose, unless their sizes are given (a mill
tool's holder Ø and length, the machine's spindle nose Ø; otherwise only the cutter, as a cylinder
from its tip up); where work zero really is (a wrong zero moves everything); tool
length (each tool's Z is touched off at its tool change); the travel in machine coordinates
(the envelope is the travel set under Setup → Machine settings, in work coordinates, lathe X as
a diameter: keep the controller's soft limits on);
work offsets other than G54, G92 or a tool length offset being active while probing. The
material model is coarse (no nose radius, no drill point angle), so it catches crashes, not
every gouge; an end mill's corner radius (ball, bull nose) it does cut with, but the paths are for
the tool's tip: a floor keeps the radius where it meets a wall (a `CORNER_RADIUS` note says so); with a measured block it works on the block as drawn. The chat's AI can only edit the job; it has no way to move the machine, change the
machine's limits or remove obstacles.

## Origin

The agent loop and the model providers are ported from [4k7](https://github.com/hoihu/4k7)
(`packages/agent`), with the PCB kernel swapped for the CAM job.
