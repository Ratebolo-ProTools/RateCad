# Milestones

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
10. STRETCH remains disabled and unimplemented.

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
