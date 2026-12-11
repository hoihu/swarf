(swarf: Pin with holes at 0° and 90°)
(grblHAL mill with rotary, mill, mm)
(stock: round bar Ø12, 50 out of the rotary's chuck)
(rotary: A along X, chuck on the left, +A turns the top to the back; X0 = jaw face, Y0 Z0 on the axis, A0 as set)
G21 G90 G94 G54
G17

(op1: Spot 1 holes Ø5.5, at 0°, T4 Chamfer mill Ø6 90° carbide)
(Load T4: Chamfer mill Ø6 90° carbide, touch off, then cycle start)
(from wherever it is then, the tool goes straight to Z32 up, or DOWN if it stands higher, then to X25 Y0)
M0
G21 G90 G94 G54
G17
G0 Z32
G0 A0
G0 X25 Y0
S6000 M3
G4 P2
X15 Z8
Z7
G1 Z3.25 F63
G0 Z8

(op2: Spot 1 holes Ø5.5, at 90°, T4 Chamfer mill Ø6 90° carbide)
Z32
G0 A90
X35 Z8
Z7
G1 Z3.25
G0 Z8
Z32
X25

(op3: Drill 1 holes to Z-7, at 0°, T3 Drill Ø5 HSS)
M5
(Change to T3: Drill Ø5 HSS, touch off, then cycle start)
(from wherever it is then, the tool goes straight to Z32 up, or DOWN if it stands higher, then to X25 Y0)
M0
G21 G90 G94 G54
G17
G0 Z32
G0 A85
G0 A90
G0 X25 Y0
S2546 M3
G4 P2
G0 A-5
G0 A0
X15 Z8
Z7
G1 Z3 F191
G0 Z7
Z3.3
G1 Z-1
G0 Z7
Z-0.7
G1 Z-5
G0 Z7
Z-4.7
G1 Z-7
G0 Z8

(op4: Drill 1 holes to Z-7, at 90°, T3 Drill Ø5 HSS)
Z32
G0 A90
X35 Z8
Z7
G1 Z3
G0 Z7
Z3.3
G1 Z-1
G0 Z7
Z-0.7
G1 Z-5
G0 Z7
Z-4.7
G1 Z-7
G0 Z8
Z32
X25

M5
M30
