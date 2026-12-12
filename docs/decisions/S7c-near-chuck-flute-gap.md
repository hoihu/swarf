# S7c: may the flute length stand in for the gap between the tip and the collet nut?

**Decision: no. `ROTARY_NEAR_CHUCK` stays as it is (S7b); no code change.** The proposal was to
skip the warning when tip Z + `fluteLength` reaches the chuck's top, taking the nut to sit above
the flutes.

Why: the flute length is how much of the tool can cut, not how far it stands out of the collet,
and swarf has no field for the stick-out. A drill is routinely clamped on its flutes to keep it
short, and swarf's own setup sheet asks for far less than the flutes: for the cross-drilled pin it
says "at least 9 mm out of the holder" for a drill with 40 mm of flutes. Set that way (anything
under 37 mm out), an ER32 nut is below the top of the Ø60 chuck and 2.5 mm past its jaw face in X
while the hole at X25 is drilled, which is the crash the warning is for, and the proposed rule
would have silenced it. The skip would also only ever help drills: an end mill's 15 to 22 mm of
flutes do not reach a chuck's top from a cut on the bar, and a chamfer mill has no flute length, so
the unsafe case is the only one that gets quieter. With a holder given, `fluteLength` is used as
its start, but there the user has typed the holder's sizes "from the end of the flutes" and so
said how the tool is held; with nothing given, nothing has been said.

What is still caught, and how to quiet it: every cut within 25 mm of the jaws below the chuck's
top warns once per operation, as before; giving the tool's holder (Ø and length) or the spindle
nose replaces the guess by the exact check (`HOLDER_OBSTACLE`, an error only when it really
meets the chuck), and the warning goes. If the noise proves too much, the sure fix is a typed
stick-out on the tool (how far the tip is from the nut), which the warning could then use.
