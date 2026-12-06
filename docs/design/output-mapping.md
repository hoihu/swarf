# Coolant and other outputs, per tool (design)

Status: all in (M8a–f, #58–#64; the "PR 1–6" that source comments cite are M8a–f in order).
The code and `output-mapping.test.ts`, `outputs.test.ts` and `switches.test.ts` are the spec;
this file keeps why it is shaped so, Martin's decisions and what is still to verify on hardware.

Premise (Martin, 2026-11-23): no machine yet, so **maximum flexibility**. Nothing assumes a
particular machine, wiring or controller build; see [Decisions](#decisions-2026-11-23).

## How others do it

- **Fusion 360**: coolant is a property of the tool, copied into each operation, where it can be
  changed. The post-processor maps each mode to M-codes; wiring lives in the post, edited as
  JavaScript, exactly what swarf must not ask of anyone.
- **Estlcam** (from memory, not checked): a coolant choice per tool; the controller settings give
  the M-codes / pins. Two outputs, no named functions.
- **LinuxCNC**: M7/M8/M9 drive HAL pins, M62/M63 P n (in step with motion) and M64/M65 P n
  (immediately) digital outputs; what they switch is wiring in the HAL file.
- **grblHAL**: M7 mist, M8 flood, M9 both off; aux outputs M62/M63 and M64/M65 P n, P from 0, as
  many as the board has. From memory, **to verify on hardware**: whether M7 is compiled in,
  whether M30 or a reset switch aux outputs off, and what it answers to a P beyond its outputs.

## Options

- **A. Coolant on the tool, outputs on the machine.** One place per tool, as in Fusion; but a
  drill that wants flood in steel and air in aluminium needs two tools.
- **B. As A, with an override per operation (chosen).** The tool's choice works with zero
  clicks; the rare exception (a dry finishing pass, air for engraving) is one dropdown on that
  operation, which shows what "as the tool" means.
- **C. Per operation only, M8 fixed.** Smallest, but no mist, air or vacuum, no laser conflict
  handling, and every new operation needs a box ticked. Rules out what Martin asked for.

Rejected: the tool naming an output (`T3 → aux 1`). Wiring belongs to the machine; a library tool
must mean the same on the lathe and the mill. So a **function** (flood, mist, air, vacuum, line
laser, or one the user adds) is what tools and operations name, and only the machine maps it to
an **output** (M8, M7, aux P n). Before M8e the line laser was hard-wired to M8: a program's
flood would light it, and a pump on M8 would run during a scan; that is why no function, the
laser included, is hard-wired to an M-code.

M64/M65 (at once) is the default because every switch already follows something that waits for
the moves (`M5`, `M9`, `G4`), and M62's "at the next motion" differs between controllers.

## UI

Outputs appear only in Machine settings → Outputs; tools and operations name functions.

## Stop and reset

Stop resets, then sends `M9` and `M65 P n` for every mapped aux output, whatever the build does
on reset. Not yet through ncSender.

## Decisions (2026-11-23)

Martin: "At the moment I have no machine and need maximum flexibility."

1. Any function (flood, mist, air, vacuum, line laser, user-defined) maps to any output: M8, M7,
   aux M64/M65 P n or M62/M63 P n, per machine profile. Nothing is hard-wired.
2. Users add their own functions; through-spindle coolant is just one they might define.
3. Flood→M8 and mist→M7 are only the presets of a new machine, fully editable; the line laser
   has no fixed output.
4. Controller-build differences are machine settings with safe defaults: M7 available (on),
   aux count (unknown, unchecked), and outputs are always switched off explicitly before M30,
   at tool changes and after Stop, so whether M30 or reset clears them does not matter.
5. A used function without an output is a warning (download still possible, the G-code says
   so); a per-machine switch makes it an error.
6. Outputs switch on at the first move of the operation; "near the work" is a possible later
   option.

To verify on hardware later (not blocking): what grblHAL answers to a P beyond its outputs and
to M7 when not compiled in (the sim's error codes), and whether M62 or M64 is the better default.
