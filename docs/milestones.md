# Milestones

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
13. Non-STRETCH AI modify operations remain preview-only.
14. Large-drawing preview optimization remains future work.
15. ARC OFFSET remains unsupported.

## Stage 4 — Professional ARC (approved checkpoint)

Eleven AutoCAD-style ARC construction methods, shared deterministic
`arcSolver`, ribbon dropdown, `ARC`/`A` keyboard entry, CW/CCW (including
mobile direction control), tangent continuation, `arcDrawn` metadata sync,
properties, radial dimensions, curved AREA/boundary, and AI ARC prompts.

### Remaining backlog (not resolved in Stage 4)

1. ARC OFFSET is not supported.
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
