# Lean review, November 2026

A review of the whole app at `e68ccea` (2026-11), looking for what to delete, unify and fix before
new features: 31 findings (R1–R31), three architecture options and a sequence of 14 PRs. All 14
PRs have landed, and this file now keeps only what is still open and the decisions. The full
review (findings with evidence, measurements, options) is in git history:
`git show e6a2a7f:docs/review/2026-11-lean-review.md`.

The sequence's PR numbers, which the decisions below use, and where each landed:

| Review PR | Landed as | Review PR | Landed as |
|---|---|---|---|
| 1 dead code | #11 | 8 web persistence | #19 |
| 2 docs in step | #12 | 9 one gate, lint wired | #20, #21, #22 |
| 3 `save_gcode` with drawings | #13 | 10 one Diagnostic, knip in CI | #23, #24 |
| 4 review card sees material | #15 | 11 split cam tests | #25 |
| 5 parser to test support | #16 | 12 `analyze` cache, faster height map | #26, #27 |
| 6 cam dedupe | #17 | 13 lazy API provider | #28 |
| 7 small helpers | #18 | 14 checks on the measured block, travel in the form | #29, #30 |

## Still open

- **R22 (tests):** `parts.test.ts` and `mill-parts.test.ts` are still the same read-back harness
  twice (`same`, `near`, the read-back loop). One table-driven file or a shared
  `test/support/readback.ts`. Low priority.
- **R26 (cam):** `Machine` is one flat object, so a mill carries `xMode` and `spindleSync`, and
  `generate` checks `STOCK_KIND` and `OP_MACHINE` at run time. A discriminated union would be
  cleaner but changes the job file; not worth it now, listed so nobody rediscovers it.
- **R27 (cam, grbl):** rename `cam/src/sim.ts` → `material.ts` and `grbl/src/sim.ts` →
  `simgrbl.ts` when next touched; `sheet.ts` still numbers operations by `o.id ?? ''` instead of
  `withIds`. The field names (`doc` / `stepDown`) stay (see Decisions).
- **Architecture options not taken:** B, one staged `build(job)` result, is the right direction if
  a third output format or a second aligned check appears. C, checking the G-code parsed back
  rather than the Program, was "not now"; worth a second look now that the height map is cheaper
  (#27), as long as diagnostics keep their operation and move.

## Decisions (2026-11-24)

Martin handed the seven questions over on 2026-11-24 with these ground rules: the tool is not
released, maintainability comes first, and nothing is kept for backward compatibility if it can be
dropped. The answers below are final; the PR table above already includes them.

- **Q1: `get_gcode` refuses while the job has errors.** It answers `isError: true` with the errors
  (check and lint) and no G-code, for the whole program and for a single `opId` alike. Reason: a
  warning line on top is not a gate, since a client with a file system can still save the text;
  with the refusal every way to get text goes through `runnable`, and the diagnostics already
  carry the operation and the move the agent needs to fix the job. Changes PR 9 (contents and
  acceptance); the tool description, the agent prompt and README "Safety" say so in the same PR.
- **Q2: The `window.__swarf*` hooks are built only in dev (`import.meta.env.DEV`), and the scripts
  run against `npm run dev`.** Reason: a production build should carry no back door to
  `machine.run`, and one target for the scripts is less to keep than a gated production variant.
  `machine.run` takes only the `runnable` result regardless, so the gate does not depend on the
  hooks being absent. Changes PR 9.
- **Q3: With a measured block, the travel and clamp checks also run on the turned program, and
  what they find are errors.** They run in addition to the checks on the block as drawn, so no
  check is dropped and a job can only gain errors; jobs that pass today and fail afterwards were
  never safe to run. The `TURNED` warning stays only to say that the preview shows the block as
  drawn, without "keep that much to spare". This is the one new step: PR 14, after PR 9.
- **Q4: Previewing G-code from elsewhere is not planned; `parse.ts` moves to the tests.** Reason:
  145 lines of production code for a feature that does not exist, and reading foreign G-code is at
  odds with "every consumer reads the one Program IR". If the feature is ever wanted it gets
  designed then. PR 5 goes ahead as written.
- **Q5: Delete the 14 scripts nothing refers to and make the 8 others run.** Kept: `check-jog`,
  `-laser`, `-listen`, `-measured`, `-probe`, `-round`, `-run` and `tour.cjs`, with `playwright`
  and `ws` as root devDependencies and one `npm run check:ui` that starts the dev server and runs
  them. Reason: a script that cannot run from a clean checkout is dead code, and the 8 are the only
  end-to-end walk through the simulated workshop, which PR 9 needs. They stay out of CI (browser
  download). Changes PR 1 (deletions, with the hooks only those 14 used) and PR 9 (the rest).
- **Q6: knip runs in CI.** `npm run knip` becomes the fourth check after typecheck, test and build.
  Reason: PRs 1, 5 and 10 remove the unused code once; without a check it comes back, and the
  review found knip's output accurate here. Changes PR 10, where the barrel becomes a named list
  and the tree is clean for the first time; that PR also updates `ci.yml`, README and CLAUDE.md
  "Commands".
- **Q7: The travel envelope goes into the Machine settings form now.** Reason: `OUT_OF_RANGE` is a
  blocking safety check, and it is worth little while it compares against a preset that is nobody's
  machine and can only be changed by editing the job file; correcting the README would document the
  hole instead of closing it. Lathe X limits are typed as diameters and stored as radii. Changes
  PR 2 (the README sentence is no longer touched there) and PR 14, where it sits beside Q3.

The same ground rules settle two "keep for now" notes in the findings:

- **R13:** the two localStorage migrations (`'claude-code'` → `'local'`, `swarf.ccModel`) are
  deleted with the rest in PR 7, not kept for one more release. Nobody has stored state to migrate.
- **R27:** "they are in saved job files" is no longer a reason to keep a name. The field renames
  are still not in the sequence, because they buy too little for a change to the agent's schema;
  the file renames happen when those files are next touched, as written.
