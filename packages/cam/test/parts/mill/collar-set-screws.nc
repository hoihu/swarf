(swarf: Collar with 3 set-screw holes)
(grblHAL mill with rotary, mill, mm)
(stock: round bar Ø20, 25 out of the rotary's chuck)
(rotary: A along X, chuck on the left, +A turns the top to the back; X0 = jaw face, Y0 Z0 on the axis, A0 as set)
G21 G90 G94 G54
G17

(op1: Spot 1 holes Ø4, at 0°, 120°, 240°, T4 Chamfer mill Ø6 90° carbide)
(Load T4: Chamfer mill Ø6 90° carbide, touch off, then cycle start)
(from wherever it is then, the tool goes straight to Z32 up, or DOWN if it stands higher, then to X12.5 Y0)
M0
G21 G90 G94 G54
G17
G0 Z32
G0 A0
G0 X12.5 Y0
S6000 M3
G4 P2
X15 Z12
Z11
G1 Z8 F63
G0 Z12
Z32
G0 A120
Z12
Z11
G1 Z8
G0 Z12
Z32
G0 A240
Z12
Z11
G1 Z8
G0 Z12
Z32
X12.5

(op2: Drill 1 holes to Z3.5, at 0°, 120°, 240°, T3 Drill Ø3.3 HSS)
M5
(Change to T3: Drill Ø3.3 HSS, touch off, then cycle start)
(from wherever it is then, the tool goes straight to Z32 up, or DOWN if it stands higher, then to X12.5 Y0)
M0
G21 G90 G94 G54
G17
G0 Z32
G0 A235
G0 A240
G0 X12.5 Y0
S3858 M3
G4 P2
G0 A-5
G0 A0
X15 Z12
Z11
G1 Z8 F189
G0 Z11
Z8.3
G1 Z5
G0 Z11
Z5.3
G1 Z3.5
G0 Z12
Z32
G0 A120
Z12
Z11
G1 Z8
G0 Z11
Z8.3
G1 Z5
G0 Z11
Z5.3
G1 Z3.5
G0 Z12
Z32
G0 A240
Z12
Z11
G1 Z8
G0 Z11
Z8.3
G1 Z5
G0 Z11
Z5.3
G1 Z3.5
G0 Z12
Z32
X12.5

M5
M30
