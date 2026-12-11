(swarf: Shaft Ø20 with a keyway and a D-flat)
(grblHAL mill with rotary, mill, mm)
(stock: round bar Ø20, 60 out of the rotary's chuck)
(rotary: A along X, chuck on the left, +A turns the top to the back; X0 = jaw face, Y0 Z0 on the axis, A0 as set)
G21 G90 G94 G54
G17

(op1: Flat at Z8.5, X5 to X25, T1 Endmill Ø10 3F carbide)
(Load T1: Endmill Ø10 3F carbide, touch off, then cycle start)
(from wherever it is then, the tool goes straight to Z32 up, or DOWN if it stands higher, then to X30 Y0)
M0
G21 G90 G94 G54
G17
G0 Z32
G0 A0
G0 X30 Y0
S6000 M3
G4 P2
X10 Y-12.268 Z12
Z9.25
G1 Y12.268 F900
X15
Y-12.268
X20
Y12.268
G0 Z8.5
G1 Y-12.268
X15
Y12.268
X10
Y-12.268
G0 Z12
Z32
X30 Y0

(op2: Slot tool wide, X32 Y0 to X52 Y0, to Z6.5, at 180°, T2 Endmill Ø6 3F carbide)
M5
(Change to T2: Endmill Ø6 3F carbide, touch off, then cycle start)
(from wherever it is then, the tool goes straight to Z32 up, or DOWN if it stands higher, then to X30 Y0)
M0
G21 G90 G94 G54
G17
G0 Z32
G0 A-5
G0 A0
G0 X30 Y0
S6000 M3
G4 P2
G0 A180
X32 Z12
Z11
G1 Z10.2 F189
X52 Z9.152 F540
X32 Z8.25
X52
X32
X52 Z7.202
X32 Z6.5
X52
X32
G0 Z12
Z32
X30

M5
M30
