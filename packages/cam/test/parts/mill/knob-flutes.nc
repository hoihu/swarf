(swarf: Knob Ø30 with 8 flutes)
(grblHAL mill with rotary, mill, mm)
(stock: round bar Ø30, 35 out of the rotary's chuck)
(rotary: A along X, chuck on the left, +A turns the top to the back; X0 = jaw face, Y0 Z0 on the axis, A0 as set)
G21 G90 G94 G54
G17

(op1: Slot tool wide, X12 Y0 to X40 Y0, to Z13, at 22.5°, 67.5°, 112.5°, 157.5°, 202.5°, 247.5°, 292.5°, 337.5°, T2 Endmill Ø6 3F carbide)
(Load T2: Endmill Ø6 3F carbide, touch off, then cycle start)
(from wherever it is then, the tool goes straight to Z32 up, or DOWN if it stands higher, then to X17.5 Y0)
M0
G21 G90 G94 G54
G17
G0 Z32
G0 A0
G0 X17.5 Y0
S6000 M3
G4 P2
G0 A22.5
X12 Z17
Z16
G1 Z15.2 F189
X40 Z13.733 F540
X12 Z13
X40
X12
G0 Z17
Z32
G0 A67.5
Z17
Z16
G1 Z15.2 F189
X40 Z13.733 F540
X12 Z13
X40
X12
G0 Z17
Z32
G0 A112.5
Z17
Z16
G1 Z15.2 F189
X40 Z13.733 F540
X12 Z13
X40
X12
G0 Z17
Z32
G0 A157.5
Z17
Z16
G1 Z15.2 F189
X40 Z13.733 F540
X12 Z13
X40
X12
G0 Z17
Z32
G0 A202.5
Z17
Z16
G1 Z15.2 F189
X40 Z13.733 F540
X12 Z13
X40
X12
G0 Z17
Z32
G0 A247.5
Z17
Z16
G1 Z15.2 F189
X40 Z13.733 F540
X12 Z13
X40
X12
G0 Z17
Z32
G0 A292.5
Z17
Z16
G1 Z15.2 F189
X40 Z13.733 F540
X12 Z13
X40
X12
G0 Z17
Z32
G0 A337.5
Z17
Z16
G1 Z15.2 F189
X40 Z13.733 F540
X12 Z13
X40
X12
G0 Z17
Z32
X17.5

(op2: Engrave "MAX", at 0°, T4 Chamfer mill Ø6 90° carbide)
M5
(Change to T4: Chamfer mill Ø6 90° carbide, touch off, then cycle start)
(from wherever it is then, the tool goes straight to Z32 up, or DOWN if it stands higher, then to X17.5 Y0)
M0
G21 G90 G94 G54
G17
G0 Z32
G0 A332.5
G0 A337.5
G0 X17.5 Y0
S6000 M3
G4 P2
G0 A-5
G0 A0
X15 Y-1.5 Z17
Z16
G1 Z14.7 F63
Y1.5 F180
X16 Y-0.25
X17 Y1.5
Y-1.5
G0 Z16
X17.8
G1 Z14.7 F63
X18.8 Y1.5 F180
X19.8 Y-1.5
G0 Z16
X18.15 Y-0.5
G1 Z14.7 F63
X19.45 F180
G0 Z16
X20.6 Y-1.5
G1 Z14.7 F63
X22.6 Y1.5 F180
G0 Z16
X20.6
G1 Z14.7 F63
X22.6 Y-1.5 F180
G0 Z16
Z17
Z32
X17.5 Y0

M5
M30
