# C11b: which cutter shape the material checks use for a ball or bull nose end mill

**Decision: keep the real profile for material engagement; no code change.** `RAPID_IN_MATERIAL`,
`PLUNGE`, `THREAD_NO_HOLE`, `TOO_DEEP` and `DOC_HIGH` judge a cutter with a corner radius by the
same quarter-circle profile (`lifter()` in packages/cam/src/sim.ts) that `cutPath` removes material
with, as the chamfer cone already does.

Why: the check and the cut have to agree on the shape. A flat cylinder for the check against a
height map cut with the round profile reports the fillet the tool itself just left as a hit, which
is a false blocking error on ordinary pockets, and a margin would do the same in a smaller way.
The only engagement the real profile no longer reports is the ring under the rounded corner, where
the declared cutter has no metal, so no contact of the cutter with material goes unreported that
was reported before: the profile is never smaller than the tool the user described, and the centre
flat (a ball's tip) still sees the full depth.

What still catches a real crash: a rapid or a plunge whose tip or rounded corner actually enters
stock still gives `RAPID_IN_MATERIAL` / `PLUNGE` (probed on solid stock: tip 0.1 mm in reports 0.1
mm for flat, bull nose and ball alike; a Ø10 R2 corner 1 mm over the stock's edge and 0.5 mm down
reports 0.17 mm); what a round corner leaves standing (fillets, the cusps between a ball's passes)
stays in the height map, so a later flat tool rapiding into it is reported; `HOLDER_CLEARANCE`
forces radius 0, and the obstacle, chuck, tailstock and indexing checks keep the full cylinder.
The one thing this relies on is the corner radius in the tool table being no larger than the real
cutter's, the same trust the diameter already has.
