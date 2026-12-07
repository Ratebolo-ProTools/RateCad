import {
  addEntity,
  createEntityId,
  expandDeleteIds,
  findRoomsUsingWalls,
  getEntity,
  removeEntities,
  replaceEntity,
  type DoorEntity,
  type DrawingDocument,
  type Entity,
  type EntityId,
  type RoomEntity,
  type Vec2,
  type WallEntity,
  type WindowEntity,
} from '@ratecad/core';
import {
  applyStretch,
  clampHostedPosition,
  cloneEntityWithNewId,
  doorLayout,
  isZeroDisplacement,
  projectOntoWall,
  recalculateRoomFromDocument,
  translateEntity,
  translatePoint,
  validateEntityGeometry,
  wallLength,
  windowLayout,
  applyGripEdit,
  type GripEditTarget,
  type StretchTarget,
} from '@ratecad/geometry';
import type { Command } from './bus.js';

function assertValid(entity: Entity): Entity {
  if (!validateEntityGeometry(entity)) {
    throw new Error(`Invalid geometry for entity ${entity.id} (${entity.type})`);
  }
  return entity;
}

/**
 * After wall geometry changes, recompute affected rooms.
 * Returns room before/after pairs and broken room ids to delete.
 */
export function planRoomRefresh(
  allEntitiesBefore: Entity[],
  allEntitiesAfterWalls: Entity[],
  wallIds: EntityId[],
): {
  roomsBefore: RoomEntity[];
  roomsAfter: RoomEntity[];
  brokenIds: EntityId[];
} {
  const docBefore = { entities: allEntitiesBefore } as DrawingDocument;
  const docAfter = { entities: allEntitiesAfterWalls } as DrawingDocument;
  const affected = findRoomsUsingWalls(docBefore, wallIds);
  const roomsBefore = affected.map((r) => structuredClone(r));
  const roomsAfter: RoomEntity[] = [];
  const brokenIds: EntityId[] = [];
  for (const room of affected) {
    const next = recalculateRoomFromDocument(docAfter, room);
    if (!next) brokenIds.push(room.id);
    else roomsAfter.push(next);
  }
  return { roomsBefore, roomsAfter, brokenIds };
}

function applyRoomRefreshPlan(
  doc: DrawingDocument,
  roomsAfter: RoomEntity[],
  brokenIds: EntityId[],
): DrawingDocument {
  let next = doc;
  for (const room of roomsAfter) {
    next = replaceEntity(next, structuredClone(room));
  }
  if (brokenIds.length > 0) {
    next = removeEntities(next, brokenIds);
  }
  return next;
}

function restoreRoomsBefore(
  doc: DrawingDocument,
  roomsBefore: RoomEntity[],
  brokenIds: EntityId[],
): DrawingDocument {
  let next = doc;
  for (const room of roomsBefore) {
    if (brokenIds.includes(room.id)) {
      if (!getEntity(next, room.id)) {
        next = addEntity(next, structuredClone(room));
      } else {
        next = replaceEntity(next, structuredClone(room));
      }
    } else {
      next = replaceEntity(next, structuredClone(room));
    }
  }
  return next;
}

export {
  applyRoomRefreshPlan as applyRoomRefresh,
  restoreRoomsBefore as restoreRooms,
};

function entityPrefix(type: Entity['type']): string {
  switch (type) {
    case 'line':
      return 'line';
    case 'rectangle':
      return 'rect';
    case 'circle':
      return 'circle';
    case 'arc':
      return 'arc';
    case 'polyline':
      return 'pline';
    case 'dimension':
      return 'dim';
    case 'text':
      return 'text';
    case 'leader':
      return 'leader';
    case 'wall':
      return 'wall';
    case 'door':
      return 'door';
    case 'window':
      return 'window';
    case 'room':
      return 'room';
    case 'block':
      return 'block';
  }
}

function withHostedPosition(
  entity: DoorEntity | WindowEntity,
  position: number,
): DoorEntity | WindowEntity {
  if (entity.type === 'door') {
    return {
      ...entity,
      geometry: { ...entity.geometry, position },
    };
  }
  return {
    ...entity,
    geometry: { ...entity.geometry, position },
  };
}

function moveHostedAlongWall(
  entity: DoorEntity | WindowEntity,
  wall: WallEntity,
  delta: Vec2,
): DoorEntity | WindowEntity | null {
  const layout =
    entity.type === 'door' ? doorLayout(entity, wall) : windowLayout(entity, wall);
  if (!layout) return null;
  const moved = translatePoint(layout.center, delta);
  const proj = projectOntoWall(wall, moved);
  if (!proj) return null;
  const position = clampHostedPosition(
    wallLength(wall),
    entity.geometry.width,
    proj.t,
  );
  const next = withHostedPosition(entity, position);
  return validateEntityGeometry(next) ? next : null;
}

/** Generic replace — used by grip edits and other single-entity mutations. */
export class ReplaceEntityCommand implements Command {
  readonly name = 'ReplaceEntity';

  constructor(
    private readonly before: Entity,
    private readonly after: Entity,
  ) {
    if (before.id !== after.id) {
      throw new Error('ReplaceEntityCommand requires same entity id');
    }
    assertValid(after);
  }

  execute(doc: DrawingDocument): DrawingDocument {
    return replaceEntity(doc, structuredClone(this.after));
  }

  undo(doc: DrawingDocument): DrawingDocument {
    return replaceEntity(doc, structuredClone(this.before));
  }
}

export class MoveEntityGripCommand implements Command {
  readonly name = 'MoveEntityGrip';
  private readonly replace: ReplaceEntityCommand;
  private roomsBefore: RoomEntity[] = [];
  private roomsAfter: RoomEntity[] = [];
  private brokenRoomIds: EntityId[] = [];
  private contextEntities: Entity[] | null = null;

  constructor(
    before: Entity,
    target: GripEditTarget,
    point: Vec2,
    hostWall?: WallEntity,
    contextEntities?: Entity[],
  ) {
    let after: Entity | null = null;
    if (
      (before.type === 'door' || before.type === 'window') &&
      (target.kind === 'door-position' || target.kind === 'window-position') &&
      hostWall
    ) {
      const proj = projectOntoWall(hostWall, point);
      if (proj) {
        const position = clampHostedPosition(
          wallLength(hostWall),
          before.geometry.width,
          proj.t,
        );
        after = withHostedPosition(before, position);
      }
    } else {
      after = applyGripEdit(before, target, point);
    }
    if (!after) {
      throw new Error('Grip edit produced invalid geometry');
    }
    this.replace = new ReplaceEntityCommand(before, after);

    if (before.type === 'wall' && contextEntities) {
      this.contextEntities = contextEntities;
      const entitiesAfter = contextEntities.map((e) =>
        e.id === after!.id ? after! : e,
      );
      const plan = planRoomRefresh(contextEntities, entitiesAfter, [before.id]);
      this.roomsBefore = plan.roomsBefore;
      this.roomsAfter = plan.roomsAfter;
      this.brokenRoomIds = plan.brokenIds;
    }
  }

  execute(doc: DrawingDocument): DrawingDocument {
    let next = this.replace.execute(doc);
    return applyRoomRefreshPlan(next, this.roomsAfter, this.brokenRoomIds);
  }

  undo(doc: DrawingDocument): DrawingDocument {
    let next = this.replace.undo(doc);
    return restoreRoomsBefore(next, this.roomsBefore, this.brokenRoomIds);
  }
}

export class MoveEntitiesCommand implements Command {
  readonly name = 'MoveEntities';
  private readonly before: Entity[] = [];
  private readonly after: Entity[] = [];
  private roomsBefore: RoomEntity[] = [];
  private roomsAfter: RoomEntity[] = [];
  private brokenRoomIds: EntityId[] = [];

  /**
   * @param entities Entities to move
   * @param delta World translation
   * @param contextEntities Document entities used to resolve host walls for doors/windows
   */
  constructor(
    entities: Entity[],
    private readonly delta: Vec2,
    contextEntities: Entity[] = entities,
  ) {
    if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
      throw new Error('Invalid move delta');
    }
    const selectedIds = new Set(entities.map((e) => e.id));
    const walls = new Map(
      contextEntities
        .filter((e): e is WallEntity => e.type === 'wall')
        .map((w) => [w.id, w]),
    );

    for (const entity of entities) {
      if (entity.type === 'door' || entity.type === 'window') {
        // Host wall also moving → parametric attachment is enough
        if (selectedIds.has(entity.geometry.hostWallId)) {
          continue;
        }
        const wall = walls.get(entity.geometry.hostWallId);
        if (!wall) {
          throw new Error(`Cannot move ${entity.type}: missing host wall`);
        }
        const moved = moveHostedAlongWall(entity, wall, delta);
        if (!moved) throw new Error(`Cannot move ${entity.type} along wall`);
        this.before.push(structuredClone(entity));
        this.after.push(moved);
        continue;
      }

      if (entity.type === 'room') {
        // Moving a room alone moves its label only
        const moved = translateEntity(entity, delta);
        if (!moved || !validateEntityGeometry(moved)) {
          throw new Error(`Cannot move room ${entity.id}`);
        }
        this.before.push(structuredClone(entity));
        this.after.push(moved);
        continue;
      }

      const moved = translateEntity(entity, delta);
      if (!moved || !validateEntityGeometry(moved)) {
        throw new Error(`Cannot move entity ${entity.id}`);
      }
      this.before.push(structuredClone(entity));
      this.after.push(moved);
    }

    const movedWallIds = this.after
      .filter((e): e is WallEntity => e.type === 'wall')
      .map((w) => w.id);
    if (movedWallIds.length > 0) {
      const afterById = new Map(this.after.map((e) => [e.id, e]));
      const entitiesAfter = contextEntities.map((e) => afterById.get(e.id) ?? e);
      const plan = planRoomRefresh(contextEntities, entitiesAfter, movedWallIds);
      this.roomsBefore = plan.roomsBefore;
      this.roomsAfter = plan.roomsAfter;
      this.brokenRoomIds = plan.brokenIds;
    }
  }

  execute(doc: DrawingDocument): DrawingDocument {
    let next = doc;
    for (const entity of this.after) {
      next = replaceEntity(next, structuredClone(entity));
    }
    return applyRoomRefreshPlan(next, this.roomsAfter, this.brokenRoomIds);
  }

  undo(doc: DrawingDocument): DrawingDocument {
    let next = doc;
    for (const entity of this.before) {
      next = replaceEntity(next, structuredClone(entity));
    }
    return restoreRoomsBefore(next, this.roomsBefore, this.brokenRoomIds);
  }
}

export class CopyEntitiesCommand implements Command {
  readonly name = 'CopyEntities';
  private readonly created: Entity[] = [];

  constructor(
    entities: Entity[],
    delta: Vec2,
    contextEntities: Entity[] = entities,
  ) {
    if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
      throw new Error('Invalid copy delta');
    }
    const selectedIds = new Set(entities.map((e) => e.id));
    const walls = new Map(
      contextEntities
        .filter((e): e is WallEntity => e.type === 'wall')
        .map((w) => [w.id, w]),
    );
    const wallIdMap = new Map<EntityId, EntityId>();

    // First pass: copy walls (and non-hosted)
    for (const entity of entities) {
      if (entity.type === 'door' || entity.type === 'window') continue;
      if (entity.type === 'room') {
        throw new Error(
          'Cannot copy rooms directly — copy boundary walls and recreate the room',
        );
      }

      const moved = translateEntity(entity, delta);
      if (!moved || !validateEntityGeometry(moved)) {
        throw new Error(`Cannot copy entity ${entity.id}`);
      }
      const newId = createEntityId(entityPrefix(entity.type));
      if (entity.type === 'wall') {
        wallIdMap.set(entity.id, newId);
      }
      this.created.push(cloneEntityWithNewId(moved, newId));
    }

    // Second pass: hosted objects
    for (const entity of entities) {
      if (entity.type !== 'door' && entity.type !== 'window') continue;

      const hostMoved = selectedIds.has(entity.geometry.hostWallId);
      const newHostId = wallIdMap.get(entity.geometry.hostWallId);

      if (hostMoved && newHostId) {
        // Copy onto the new mirrored/copied wall, keep parametric position
        const remapped =
          entity.type === 'door'
            ? ({
                ...entity,
                geometry: { ...entity.geometry, hostWallId: newHostId },
              } satisfies DoorEntity)
            : ({
                ...entity,
                geometry: { ...entity.geometry, hostWallId: newHostId },
              } satisfies WindowEntity);
        const copy = cloneEntityWithNewId(
          remapped,
          createEntityId(entityPrefix(entity.type)),
        );
        if (!validateEntityGeometry(copy)) {
          throw new Error(`Cannot copy ${entity.type}`);
        }
        this.created.push(copy);
        continue;
      }

      // Copy onto same host wall at offset position
      const wall = walls.get(entity.geometry.hostWallId);
      if (!wall) {
        throw new Error(`Cannot copy ${entity.type}: missing host wall`);
      }
      const moved = moveHostedAlongWall(entity, wall, delta);
      if (!moved) throw new Error(`Cannot copy ${entity.type} along wall`);
      this.created.push(
        cloneEntityWithNewId(moved, createEntityId(entityPrefix(entity.type))),
      );
    }
  }

  getCreatedIds(): EntityId[] {
    return this.created.map((e) => e.id);
  }

  execute(doc: DrawingDocument): DrawingDocument {
    let next = doc;
    for (const entity of this.created) {
      if (getEntity(next, entity.id)) continue;
      next = addEntity(next, structuredClone(entity));
    }
    return next;
  }

  undo(doc: DrawingDocument): DrawingDocument {
    const ids = this.created.map((e) => e.id);
    return {
      ...doc,
      entities: doc.entities.filter((e) => !ids.includes(e.id)),
      selection: doc.selection.filter((id) => !ids.includes(id)),
      meta: {
        ...doc.meta,
        updatedAt: new Date().toISOString(),
      },
    };
  }
}

/**
 * Atomic STRETCH: replace stretched entities and refresh rooms when walls move.
 * Zero displacement is a no-op constructor that executes/undoes without changes.
 */
export class StretchEntitiesCommand implements Command {
  readonly name = 'StretchEntities';
  private readonly before: Entity[] = [];
  private readonly after: Entity[] = [];
  private roomsBefore: RoomEntity[] = [];
  private roomsAfter: RoomEntity[] = [];
  private brokenRoomIds: EntityId[] = [];
  readonly skipped: Array<{ entityId: EntityId; reason: string }> = [];
  readonly isNoOp: boolean;

  constructor(
    snapshot: Entity[],
    targets: StretchTarget[],
    delta: Vec2,
    contextEntities: Entity[] = snapshot,
  ) {
    if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
      throw new Error('Invalid stretch displacement');
    }
    this.isNoOp = isZeroDisplacement(delta) || targets.length === 0;
    if (this.isNoOp) return;

    const result = applyStretch(snapshot, targets, delta);
    if (!result.ok) {
      throw new Error(result.error);
    }
    this.skipped.push(...result.skipped);
    const afterById = new Map(result.entities.map((e) => [e.id, e]));
    for (const id of result.affectedIds) {
      const before = snapshot.find((e) => e.id === id);
      const after = afterById.get(id);
      if (!before || !after) continue;
      this.before.push(structuredClone(before));
      this.after.push(structuredClone(after));
    }

    const movedWallIds = this.after
      .filter((e): e is WallEntity => e.type === 'wall')
      .map((w) => w.id);
    if (movedWallIds.length > 0) {
      const entitiesAfter = contextEntities.map((e) => afterById.get(e.id) ?? e);
      const wallsAfter = new Map(
        entitiesAfter
          .filter((e): e is WallEntity => e.type === 'wall')
          .map((w) => [w.id, w]),
      );
      for (const entity of entitiesAfter) {
        if (entity.type !== 'door' && entity.type !== 'window') continue;
        const host = wallsAfter.get(entity.geometry.hostWallId);
        if (!host) continue;
        if (!movedWallIds.includes(host.id)) continue;
        const len = wallLength(host);
        if (entity.geometry.width > len + 1e-9) {
          throw new Error(
            `Cannot stretch: ${entity.type} opening (${entity.geometry.width}) does not fit shortened wall (${len})`,
          );
        }
        // Keep opening on host; clamp parametric position after length change
        const clamped = clampHostedPosition(
          len,
          entity.geometry.width,
          entity.geometry.position,
        );
        if (Math.abs(clamped - entity.geometry.position) > 1e-12) {
          const adjusted =
            entity.type === 'door'
              ? {
                  ...entity,
                  geometry: { ...entity.geometry, position: clamped },
                }
              : {
                  ...entity,
                  geometry: { ...entity.geometry, position: clamped },
                };
          this.before.push(structuredClone(entity));
          this.after.push(structuredClone(adjusted));
          afterById.set(entity.id, adjusted);
        }
      }
      const plan = planRoomRefresh(
        contextEntities,
        entitiesAfter.map((e) => afterById.get(e.id) ?? e),
        movedWallIds,
      );
      this.roomsBefore = plan.roomsBefore;
      this.roomsAfter = plan.roomsAfter;
      this.brokenRoomIds = plan.brokenIds;
    }
  }

  execute(doc: DrawingDocument): DrawingDocument {
    if (this.isNoOp || this.after.length === 0) return doc;
    let next = doc;
    for (const entity of this.after) {
      next = replaceEntity(next, structuredClone(entity));
    }
    return applyRoomRefreshPlan(next, this.roomsAfter, this.brokenRoomIds);
  }

  undo(doc: DrawingDocument): DrawingDocument {
    if (this.isNoOp || this.before.length === 0) return doc;
    let next = doc;
    for (const entity of this.before) {
      next = replaceEntity(next, structuredClone(entity));
    }
    return restoreRoomsBefore(next, this.roomsBefore, this.brokenRoomIds);
  }
}
