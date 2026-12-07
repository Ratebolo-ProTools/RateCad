import { describe, expect, it } from 'vitest';
import {
  CommandBus,
  CreateLineCommand,
  CreateRectangleCommand,
  assertChamferCommitAllowed,
  ChamferEntitiesCommand,
} from './index.js';
import {
  addLayer,
  createEmptyDocument,
  createEntityId,
  type DrawingDocument,
  type Entity,
  type EntityId,
  type LayerId,
} from '@ratecad/core';
import {
  computeChamfer,
  type ChamferOptions,
} from '@ratecad/geometry';

function distOpts(d1: number, d2: number, currentLayerId = '0'): ChamferOptions {
  return {
    method: 'distance',
    distance1: d1,
    distance2: d2,
    angleDistance: 0,
    angle: 0,
    trim: true,
    currentLayerId: currentLayerId as LayerId,
  };
}

describe('CHAMFER transaction safety', () => {
  it('rejects commit when source is dimension-bound', () => {
    const bus = new CommandBus(createEmptyDocument('CHAMFER-DIM'));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 }));
    const lines = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line') as Extract<
      Entity,
      { type: 'line' }
    >[];
    expect(lines).toHaveLength(2);

    const dim: Entity = {
      id: createEntityId('dim'),
      type: 'dimension',
      layerId: bus.getDocument().currentLayerId,
      visible: true,
      locked: false,
      geometry: {
        kind: 'aligned',
        start: { x: 0, y: -1 },
        end: { x: 10, y: -1 },
        offset: 1,
      },
      properties: {},
      metadata: {
        modelDimension: {
          entityId: lines[0]!.id,
          kind: 'aligned',
        },
      },
    };
    bus.updateWithoutHistory((doc) => ({
      ...doc,
      entities: [...doc.entities, dim],
    }));

    const result = computeChamfer(
      { entity: lines[0]!, worldPoint: { x: 2, y: 0 } },
      { entity: lines[1]!, worldPoint: { x: 0, y: 2 } },
      distOpts(2, 2),
      'chamfer-test' as EntityId,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const boundDoc = bus.getDocument();
    expect(() =>
      assertChamferCommitAllowed(
        boundDoc,
        result.replacements,
        result.removedIds,
      ),
    ).toThrow(/dimension/i);

    const depth = bus.getUndoDepth();
    const before = structuredClone(boundDoc.entities);
    expect(() =>
      bus.execute(new ChamferEntitiesCommand(result, boundDoc.entities)),
    ).toThrow(/dimension/i);
    expect(bus.getUndoDepth()).toBe(depth);
    expect(bus.getDocument().entities).toEqual(before);
  });

  it('rejects wall with hosted openings without mutation', () => {
    const wallId = createEntityId('wall');
    const wall: Entity = {
      id: wallId,
      type: 'wall',
      layerId: '0' as LayerId,
      visible: true,
      locked: false,
      geometry: {
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        thickness: 0.5,
        height: 8,
        justification: 'center',
      },
      properties: {},
    };
    const door: Entity = {
      id: createEntityId('door'),
      type: 'door',
      layerId: '0' as LayerId,
      visible: true,
      locked: false,
      geometry: {
        hostWallId: wallId,
        position: 0.4,
        width: 3,
        height: 7,
        swing: 'left',
        swingAngle: Math.PI / 2,
      },
      properties: {},
    };
    const doc: DrawingDocument = {
      ...createEmptyDocument('CHAMFER-WALL'),
      entities: [wall, door],
    };
    expect(() => assertChamferCommitAllowed(doc, [wall], [])).toThrow(/host/i);
  });

  it('single-corner rectangle conversion is one undo unit', () => {
    const bus = new CommandBus(createEmptyDocument('CHAMFER-RECT'));
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 60, y: 40 }));
    const rect = bus
      .getDocument()
      .entities.find((e) => e.type === 'rectangle');
    expect(rect?.type).toBe('rectangle');
    if (!rect || rect.type !== 'rectangle') return;

    const result = computeChamfer(
      { entity: rect, worldPoint: { x: 60, y: 20 } },
      { entity: rect, worldPoint: { x: 30, y: 40 } },
      {
        ...distOpts(5, 5),
        allowRectangleConversion: true,
      },
      'chamfer-rect' as EntityId,
    );
    expect(result.ok, !result.ok ? result.reason : '').toBe(true);
    if (!result.ok) return;
    expect(result.requiresRectangleConversion).toBeFalsy();

    bus.execute(new ChamferEntitiesCommand(result, bus.getDocument().entities));
    const after = bus.getDocument().entities.find((e) => e.id === rect.id);
    expect(after?.type).toBe('polyline');
    if (after?.type !== 'polyline') return;
    expect(after.geometry.vertices).toHaveLength(5);
    expect(after.geometry.closed).toBe(true);

    bus.undo();
    const undone = bus.getDocument().entities.find((e) => e.id === rect.id);
    expect(undone?.type).toBe('rectangle');

    bus.redo();
    const redone = bus.getDocument().entities.find((e) => e.id === rect.id);
    expect(redone?.type).toBe('polyline');
    if (redone?.type !== 'polyline') return;
    expect(redone.geometry.vertices).toHaveLength(5);
  });

  it('locked destination layer rejects without undo entry', () => {
    let doc = createEmptyDocument('CHAMFER-LOCK');
    doc = addLayer(doc, {
      id: 'locked-dst' as LayerId,
      name: 'LOCKED',
      color: '#ff0000',
      visible: true,
      locked: true,
      frozen: false,
    });
    const bus = new CommandBus(doc);
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 }));
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    // Different source layers → new chamfer uses current (locked) layer
    bus.updateWithoutHistory((d) => ({
      ...d,
      entities: d.entities.map((e, i) =>
        i === 0 ? { ...e, layerId: '0' as LayerId } : { ...e, layerId: 'locked-dst' as LayerId },
      ),
      currentLayerId: 'locked-dst' as LayerId,
    }));
    const refreshed = bus.getDocument().entities.filter((e) => e.type === 'line');
    const result = computeChamfer(
      { entity: refreshed[0]!, worldPoint: { x: 2, y: 0 } },
      { entity: refreshed[1]!, worldPoint: { x: 0, y: 2 } },
      distOpts(2, 2, 'locked-dst'),
      'chamfer-lock' as EntityId,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Replacement lines stay on their layers; created chamfer is on locked current
    expect(result.created.some((e) => e.layerId === 'locked-dst')).toBe(true);

    // assertChamferCommitAllowed checks replacements' layers; also poison replacements
    const poisoned = {
      ...result,
      replacements: result.replacements.map((e) => ({
        ...e,
        layerId: 'locked-dst' as LayerId,
      })),
    };
    const depth = bus.getUndoDepth();
    expect(() =>
      bus.execute(
        new ChamferEntitiesCommand(poisoned, bus.getDocument().entities),
      ),
    ).toThrow(/locked/i);
    expect(bus.getUndoDepth()).toBe(depth);
    void lines;
  });
});
