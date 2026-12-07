# Milestones

## Stage 7 — Professional CHAMFER (Stage 7D committed)

Standalone AutoCAD-style 2D `CHAMFER` / `CHA` with shared deterministic
`chamferEngine.computeChamfer` used by Command Engine V2, Home → Modify ribbon,
command-dock Dist 1/Dist 2 controls, pointer preview, and AI Preview/Apply.
Distinct from OFFSETGAPTYPE=2 contour corner join (`chamferJoin` in offsetEngine).
FILLET/CHAMFER share `filletTrim` as the RateCAD TRIMMODE equivalent.
No 3D chamfer. Stage 4–6 behavior preserved.

### Official Autodesk references (verified)

- CHAMFER (Command) AutoCAD 2024/2026 cloudhelp GUID-B1DCF991-90A7-4DB0-96FC-BDA3FB76337C
- CHAMFERA / CHAMFERB / CHAMFERC / CHAMFERD / CHAMMODE system-variable pages
  (Distance vs Angle method; drawing-saved distances; CHAMMODE 0/1)
- TRIMMODE — shared fillet/chamfer trim control (Registry; 0=No Trim, 1=Trim)

Alternate “About Chamfers” / “To Work With 2D Chamfers” GUID pages returned 404
at verification time; primary CHAMFER command + system-variable docs used.

### Verified implementation

- Shared deterministic CHAMFER engine (`packages/geometry/src/chamferEngine.ts`)
- Distance-Distance (CHAMFERA/B) and Distance-Angle (CHAMFERC/D, CHAMMODE)
- Selection-order-sensitive distances; pick-location corner / quadrant resolution
- Trim and No Trim; zero-distance Sharp Corner; Shift/Sharp override (saved
  distances unchanged)
- Polyline adjacent-corner and entire open/closed straight polyline
- Rectangle conversion with explicit Yes/No confirmation; cancel is safe;
  Undo restores rectangle entity type
- Multiple mode; in-command Undo; live preview
- CHA / CHAMFER aliases; autocomplete prioritizes CHAMFER ahead of CHPROP
- Layer / dimension / hosted-wall dependency protection; atomic transactions
- AI Preview/Apply (stale-preview rejection; authorized rectangle conversion)
- Stage 7C UX: `CHA`→`D`→dist1→dist2→select→select; Enter accepts defaults;
  Dist 1/Dist 2 dock fields; remembered distances

### Manual / browser verification

- Stage 7B/7C accepted for verified scope (agent-operated live preview at
  http://localhost:5173/: equal/unequal distances, mm units, angle method,
  Trim/No Trim, Multiple/Undo, rectangle confirm, polyline, AI Preview/Apply,
  ribbon Chamfer + Dist controls). Physical mouse-driven matrix remains a
  user-confirmation gate for Stage 7D save/push authorization.
- Architectural plot demo: 60×40 ft rectangle, NE 5×5 ft corner → 5-vertex
  polyline, area **2387.5 ft²** (automated + Stage 7 browser AI apply evidence).

### Geometry / safety oracles (automated)

- Equal/unequal distances, reverse selection, four quadrants: PASS
- 60°/120° included angles; angle method; invalid angle reject: PASS
- Gapped extend; No Trim; parallel/collinear/same-source reject: PASS
- Short polyline corner skip; locked source/destination; dimension/wall reject: PASS
- Failed/invalid ops leave sources unchanged and create no undo entry: PASS
- Rectangle confirm / cancel / Undo restore type: PASS
- AI stale preview + transaction safety: PASS
- AREA / Boundary Engine + OFFSETGAPTYPE=2 regression: PASS

### Measured engine benchmarks (not browser FPS)

Environment: Windows, Node v24.20.0 (Stage 7C remeasure).

| Case | Compute |
| ---: | ---: |
| LINE pair | ~0.04 ms |
| Open polyline 10 verts | ~0.03 ms |
| Open polyline 100 verts | ~0.23 ms |
| Open polyline 1000 verts | ~2.85 ms |

### RateCAD-specific policies

- Extension-budget / near-parallel rejection (not Autodesk-identical)
- Rectangle → polyline requires explicit confirmation (not silent convert)
- AI rectangle conversion requires authorization language / confirm path
- Dimensions are not silently rebound on chamfered sources

### Remaining limitations (honest)

1. No native intelligent WallEntity CHAMFER (hosted openings rejected).
2. No curved polyline / bulge CHAMFER (schema limit).
3. No 3D CHAMFER.
4. Incomplete full browser pointer matrix.
5. Incomplete mobile touch verification.
6. Save/Open UI not verified in Stage 7C.
7. Serialization not rerun in Stage 7C.
8. Browser AREA verification incomplete.
9. Browser dimension verification incomplete.
10. Browser Multiple/Undo matrix incomplete vs full Autodesk coverage.
11. Full layer/property browser matrix incomplete.
12. Remaining architectural demo gaps beyond the 60×40 / 5×5 NE case.
13. No exact AutoCAD parity claim.

Stage 4/5/6 backlog items remain open as previously documented.

## Stage 6 — Professional OFFSET (Stage 6D checkpoint)

Central deterministic `offsetEngine.computeOffset` shared by Command Engine V2
`OFFSET`/`O`, tool preview, and AI Apply. No duplicate command engine or
geometry model. Preview and commit use identical geometry. Feet-based world
units preserved. Stage 4 ARC metadata policy and Stage 5 STRETCH AI execution
preserved.

### Verified implementation

- Shared deterministic OFFSET engine (`packages/geometry/src/offsetEngine.ts`)
- LINE OFFSET
- CIRCLE OFFSET
- ARC OFFSET (sweep/center/metadata regeneration; collapse rejected)
- RECTANGLE OFFSET
- Open/closed straight POLYLINE OFFSET
- Fixed-distance mode
- Two-point distance mode (pointer + typed length)
- Through-point mode (finite LINE/ARC domain enforced)
- Continuous OFFSET
- Multiple OFFSET (single-entity chain; multi-entity round exits safely)
- In-command Undo
- Erase Source (atomic with create; unsafe erase rejected)
- Source/Current Layer
- OFFSETGAPTYPE 0/1/2
- Sharp corners
- Exact rounded corners (4 LINE + 4 ARC entities; no bulge schema)
- Chamfer corners (perpendicular distance = offset)
- Geometry validation before commit
- Arc `arcDrawn` metadata regeneration
- AI OFFSET Preview and Apply (stale preview rejection; batch dry-run)
- Atomic CommandBus transactions
- Rounded LINE+ARC boundary AREA recognition (Boundary Engine)
- Native wall centerline OFFSET (engine scope)
- Erase Source safety: locked target layer, dimension references, hosted
  door/window walls, invalid inward collapse (no partial output / no undo)

### Geometry verification

Rounded rectangle (10 ft × 10 ft, outward 2 ft, OFFSETGAPTYPE=1):

- Result: 4 LINE + 4 ARC, corner radius 2 ft
- Area: 192.5663706144 ft²
- Perimeter: 52.5663706144 ft
- Connectivity, tangency, exact 90° corner sweeps: AUTOMATED PASS
- Boundary Engine recognition + automated AREA: AUTOMATED PASS
- Browser AREA Pick Inside workflow: PARTIAL / incomplete

Architectural demo (20 ft × 15 ft, outward 9 in):

- Outer width 21.5 ft, outer height 16.5 ft
- Inner area 300 ft², outer area 354.75 ft², difference 54.75 ft²
- Verification: automated engine + AI Preview/Apply; browser AI Apply PASS

### Manual / browser verification

Stage 6B/6C accepted for verified implementation scope. Stage 6D safety gates
passed with focused regression tests. Browser automation verified ribbon Offset
controls, AI draw/Apply paths, and demo geometry. Full physical mouse matrix,
mobile touch, Save/Open-dialog roundtrip, and complete ARC browser matrix remain
incomplete (see limitations).

### Measured engine benchmarks (not browser frame rates)

Environment: Windows, Node v24.20.0.

Stage 6B:

| Case | Median compute |
| ---: | ---: |
| Line offset amid 100–10000 entities | ~0.07 ms |
| Open polyline 10 segments | ~0.12 ms |
| Open polyline 100 segments | ~0.64 ms |
| Open polyline 1000 segments | ~3.1 ms |

Stage 6C remeasure:

| Case | Median compute |
| ---: | ---: |
| Open polyline 10 segments | ~0.13 ms |
| Open polyline 100 segments | ~0.51 ms |
| Open polyline 1000 segments | ~2.0 ms |

### Official Autodesk references (verified cloudhelp)

- OFFSET (Command): https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-C0E4246D-C420-42BD-A6FC-8B1852EFD005.htm
- About Offsetting Objects: https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-704C1ADE-A4AE-4A85-8822-454ACAC1345A.htm
- OFFSETGAPTYPE: https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-EB2A74E1-E6C8-4690-9658-7F731AB7FD84.htm
- To Offset an Object: https://help.autodesk.com/cloudhelp/2026/ENU/AutoCAD-Core/files/GUID-F6B26611-5D88-41DD-9BC2-DFB739528BD8.htm

Differences: RateCAD round corners emit independent LINE+ARC entities (not a
single polyline with bulges). Miter limit 10× segment length is RateCAD policy,
not documented AutoCAD parity. Exact AutoCAD parity is not claimed for
unverified behavior.

### Remaining limitations (Stage 6)

1. Curved PolylineEntity OFFSET is unsupported (no bulge representation).
2. Rounded OFFSET creates independent exact LINE and ARC entities.
3. Rounded multi-entity contours cannot automatically chain in Multiple mode.
4. Complex topology is safely rejected where reliable contour resolution is
   unavailable.
5. Miter limit 10 × segment length is RateCAD-specific policy (not the
   conventional offset-distance-based miter ratio or documented AutoCAD parity).
6. Full ARC OFFSET browser matrix remains incomplete.
7. Continue Arc and radius/diameter dimensions on offset arcs require further
   browser verification.
8. Full pointer-driven command matrix remains incomplete.
9. Native wall browser verification remains incomplete.
10. Hosted door/window cloning is unsupported (Erase Source rejects hosted walls).
11. Full mobile touch workflow remains untested.
12. Actual Save/Open-dialog roundtrip remains untested.
13. OFFSET-specific serialization verification remains partial.
14. Full layer/property browser matrix remains incomplete.
15. Full Ortho/Polar/OSNAP and display-unit browser matrix remains incomplete.
16. Full rounded AREA browser workflow remains incomplete.
17. Exact AutoCAD parity is not claimed for unverified behavior.

## Stage 5 — Professional STRETCH (approved checkpoint)

Central deterministic stretch engine (`stretchEngine`), `STRETCH`/`S`
keyboard command, crossing window and crossing polygon selection, multiple
selection regions, whole-object vs partial defining-point policy, duplicate
point protection, LINE/POLYLINE/rectangle-preserving/ARC/circle/block/text
and wall endpoint stretching, construction dependency validation, room
boundary refresh, associative dimension updates, live transient preview,
numeric displacement with the existing Unit Engine, ribbon and mobile
selection controls, AI STRETCH preview + Apply through `StretchEntitiesCommand`
(stale-preview rejection, one atomic CommandBus undo), Undo/Redo,
serialization regression coverage, and measured engine performance benchmarks.

### Manual verification (Stage 5C)

User mouse-driven STRETCH verification accepted before commit/push.
Browser command-line / engine-stroke demos also verified for LINE, ribbon
STRETCH, polyline area metrics, rectangle side stretch and unsupported
corner rejection, associative linear dimension update, AI Apply, and
Crossing/CPolygon/Done/Cancel status controls.

### Measured engine benchmarks (not browser frame rates)

Environment: Windows, Node v24.20.0.

| Entities | Selected | Classify | Preview | Commit | Undo path |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 50 | 0.8 ms | 1.5 ms | 0.6 ms | 1.0 ms |
| 1000 | 50 | 2.7 ms | 9.5 ms | 8.9 ms | 7.0 ms |
| 10000 | 50 | 20.1 ms | 76.5 ms | 86.8 ms | 88.4 ms |

### Remaining limitations (Stage 5)

1. RectangleEntity remains AABB-based. Arbitrary single-corner or unsupported
   diagonal deformation is safely rejected. No silent polyline conversion.
2. ARC partial stretching uses RateCAD’s deterministic three-point policy.
   Exact AutoCAD internal parity is not established.
3. Curved polyline stretching remains unsupported where geometry cannot be
   preserved safely.
4. Independent door/window/room stretching remains unsupported.
5. Native wall/door/room browser verification remains incomplete.
6. Full crossing polygon, multiple selection and removal browser matrix
   remains incomplete.
7. Full mobile touch and pan/pinch verification remains incomplete.
8. Full Open-dialog reopen workflow remains untested (automated serialization
   passed).
9. ARC radius/diameter and angular dimension stretch browser matrix remains
   incomplete.
10. TRIM/EXTEND dimension associativity remains an existing backlog item.
11. Block/TEXT/MTEXT browser verification remains incomplete.
12. Full explicit-unit, Ortho, Polar and OSNAP browser matrix remains incomplete.
13. Non-STRETCH/OFFSET AI modify operations remain preview-only.
14. Large-drawing preview optimization remains future work.
15. ARC OFFSET delivered in Stage 6 (see Stage 6 limitations).

## Stage 4 — Professional ARC (approved checkpoint)

Eleven AutoCAD-style ARC construction methods, shared deterministic
`arcSolver`, ribbon dropdown, `ARC`/`A` keyboard entry, CW/CCW (including
mobile direction control), tangent continuation, `arcDrawn` metadata sync,
properties, radial dimensions, curved AREA/boundary, and AI ARC prompts.

### Remaining backlog (not resolved in Stage 4)

1. ARC OFFSET delivered in Stage 6.
2. Full ARC snap and zoom-dependent selection browser matrix remains incomplete.
3. Open POLYLINE Continue Arc has not been browser-tested.
4. Full ROTATE/SCALE/MIRROR and Continue Arc browser verification remains incomplete.
5. Exhaustive ARC TRIM/EXTEND/FILLET geometry browser verification remains incomplete.
6. TRIM/EXTEND dimension associativity has not been browser-tested.
7. Full Open-dialog UI reopen has not been tested (serialization roundtrip passed).
8. ARC geometry properties remain read-only.
9. Full dimension unit and arc-direction combination matrix remains incomplete.
10. STRETCH was unimplemented at Stage 4 close-out; delivered in Stage 5
    (see Stage 5 limitations for remaining gaps).

## Milestone 7 (current) — Rooms & Spaces Foundation

Semantic RoomEntity bounded by WallEntity loops.

### Behavior notes

- **RoomEntity**: wallIds + wallDirs are authoritative; polygon/area are
  derived caches recalculated when boundary walls move/rotate/grip-edit.
- **Detection**: deterministic left-hand face walk on wall endpoint graph.
  Click inside a closed loop creates a room (smallest containing loop).
  Open networks and clicks outside loops are rejected with a clear message.
- **Delete wall**: Cascades hosted doors/windows **and** rooms that used
  that wall (invalid rooms are not left behind).
- **Queries**: `findRooms`, `findWallsForRoom`, `findDoorsForRoom`,
  `findWindowsForRoom`, `findRoomsContainingPoint`, `findAffectedRoomsForWall`.
- **Scale / Copy / Mirror of rooms**: restricted — rooms follow walls.
- **Schema**: `.ratecad` schema **v4** with Rooms layer. v1–v3 migrate on open.

## Milestone 6 — Construction Objects Foundation

Walls, doors, windows with host relationships; schema v3.

## Milestone 5 — Annotations & layers

Dimensions, text, leaders, unit handling, schema v2.

## Milestone 4 — CAD modify

Trim, Extend, Offset, Mirror, Rotate, Scale.

## Milestone 3 — Selection & grips

Editable grips, Move/Copy, multi-select, window selection.

## Milestone 2 — Canvas hardening

Polyline, SnapEngine, New/Open/Save, keyboard workflow.

## Milestone 1 — Foundation

DrawingDocument, CommandBus, Canvas2D viewport, core packages.
