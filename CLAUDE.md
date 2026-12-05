# CLAUDE.md

swarf is AI-assisted CAM for a hobby CNC lathe or mill running grblHAL. Start with README.md and
docs/ARCHITECTURE.md.

Run `npm run verify` before calling a change done.

## Invariants

These are what makes the tool safe to point at a machine.

- **The model never writes G-code.** It fills in tested operations; each operation is a pure
  function from parameters to moves.
- **Rapids only where the air is known to be free**: above the bar, in front of the face, above
  the safe plane, or inside material the same operation just removed.
- **Check errors block** the agent from finishing, the G-code download, `save_gcode` and
  **Run program**; G-code text leaves swarf only through `runnable` (packages/cam/src/pipeline.ts).
  Never weaken, skip or bypass a check to make a test pass; fix the cause.

## House style

- Commit subjects in plain language, saying what the user gets ("Chips only where metal comes
  off"); no conventional-commit prefixes.
- Small, focused diffs.
- A bug fix starts with a test that reproduces it, then the fix.
- Update the doc that names the behaviour you changed; do not add a change log.
