import { describe, expect, it, beforeEach } from 'vitest';
import {
  createEmptyDocument,
  getEntity,
  resetIdCounter,
  type DimensionEntity,
  type LineEntity,
} from '@ratecad/core';
import {
  CommandBus,
  CreateCircleCommand,
  CreateDoorCommand,
  CreateLineCommand,
  CreateRectangleCommand,
  CreateWallCommand,
  OffsetEntityCommand,
} from '../src/index.js';

describe('Stage 6D — OFFSET Erase Source / layer safety', () => {
  beforeEach(() => resetIdCounter());

  it('invalid inward circle with Erase Source preserves source and adds no undo', () => {
    const bus = new CommandBus(createEmptyDocument('offset-safety'));
    bus.execute(new CreateCircleCommand({ x: 0, y: 0 }, 1));
    const circle = bus.getDocument().entities[0]!;
    const depth = bus.getUndoDepth();
    expect(() =>
      new OffsetEntityCommand(circle, 5, { x: 0, y: 0 }, undefined, {
        eraseSource: true,
      }),
    ).toThrow();
    expect(bus.getDocument().entities).toHaveLength(1);
    expect(bus.getDocument().entities[0]!.id).toBe(circle.id);
    expect(bus.getUndoDepth()).toBe(depth);
  });

  it('rejects OFFSET onto a locked target layer with no undo entry', () => {
    const bus = new CommandBus(createEmptyDocument('offset-safety'));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities[0]!;
    const targetLayerId = bus.getDocument().currentLayerId;
    const cmd = new OffsetEntityCommand(line, 3, { x: 5, y: 1 }, undefined, {
      layerPolicy: 'current',
      currentLayerId: targetLayerId,
      eraseSource: true,
    });
    bus.updateWithoutHistory((doc) => ({
      ...doc,
      layers: doc.layers.map((l) =>
        l.id === targetLayerId ? { ...l, locked: true } : l,
      ),
    }));
    const depth = bus.getUndoDepth();
    expect(() => bus.execute(cmd)).toThrow(/locked layer/i);
    expect(getEntity(bus.getDocument(), line.id)).toBeTruthy();
    expect(bus.getDocument().entities).toHaveLength(1);
    expect(bus.getUndoDepth()).toBe(depth);
  });

  it('rejects Erase Source when source is referenced by a dimension', () => {
    const bus = new CommandBus(createEmptyDocument('offset-safety'));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities[0]! as LineEntity;
    const dim: DimensionEntity = {
      id: 'dim-1',
      type: 'dimension',
      layerId: line.layerId,
      visible: true,
      locked: false,
      geometry: {
        kind: 'aligned',
        start: { ...line.geometry.start },
        end: { ...line.geometry.end },
        offset: 1,
      },
      properties: {},
      metadata: {
        modelDimension: {
          entityId: line.id,
          role: 'linear',
          valid: true,
        },
      },
    };
    bus.updateWithoutHistory((doc) => ({
      ...doc,
      entities: [...doc.entities, dim],
    }));
    const depth = bus.getUndoDepth();
    const cmd = new OffsetEntityCommand(line, 3, { x: 5, y: 1 }, undefined, {
      eraseSource: true,
    });
    expect(() => bus.execute(cmd)).toThrow(/dimension/i);
    expect(getEntity(bus.getDocument(), line.id)).toBeTruthy();
    expect(getEntity(bus.getDocument(), dim.id)).toBeTruthy();
    expect(bus.getUndoDepth()).toBe(depth);
  });

  it('rejects Erase Source for wall with hosted door', () => {
    const bus = new CommandBus(createEmptyDocument('offset-safety'));
    bus.execute(
      new CreateWallCommand({ x: 0, y: 0 }, { x: 15, y: 0 }, 230 / 304.8, 10),
    );
    const wall = bus.getDocument().entities.find((e) => e.type === 'wall')!;
    bus.execute(new CreateDoorCommand(wall.id, 0.5, 3, 7));
    expect(bus.getDocument().entities.some((e) => e.type === 'door')).toBe(true);
    const depth = bus.getUndoDepth();
    const count = bus.getDocument().entities.length;
    const cmd = new OffsetEntityCommand(wall, 5, { x: 7.5, y: 1 }, undefined, {
      eraseSource: true,
    });
    expect(() => bus.execute(cmd)).toThrow(/hosts door\/window/i);
    expect(bus.getDocument().entities.length).toBe(count);
    expect(getEntity(bus.getDocument(), wall.id)?.type).toBe('wall');
    expect(bus.getUndoDepth()).toBe(depth);
  });

  it('Source layer policy keeps result on source layer; Current uses current', () => {
    const bus = new CommandBus(createEmptyDocument('offset-safety'));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities[0]!;
    const wallsLayer = bus.getDocument().layers.find((l) => l.name === 'Walls');
    expect(wallsLayer).toBeTruthy();

    bus.execute(
      new OffsetEntityCommand(line, 3, { x: 5, y: 1 }, undefined, {
        layerPolicy: 'source',
        eraseSource: false,
      }),
    );
    const onSource = bus.getDocument().entities.find((e) => e.id !== line.id)!;
    expect(onSource.layerId).toBe(line.layerId);

    bus.execute(
      new OffsetEntityCommand(line, 6, { x: 5, y: -1 }, undefined, {
        layerPolicy: 'current',
        currentLayerId: wallsLayer!.id,
        eraseSource: false,
      }),
    );
    const onCurrent = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line' && e.id !== line.id)
      .find((e) => e.layerId === wallsLayer!.id);
    expect(onCurrent).toBeTruthy();
  });

  it('failed OFFSET leaves no undo entry (atomic rollback)', () => {
    const bus = new CommandBus(createEmptyDocument('offset-safety'));
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 2, y: 2 }));
    const rect = bus.getDocument().entities[0]!;
    const depth = bus.getUndoDepth();
    expect(() =>
      new OffsetEntityCommand(rect, 5, { x: 1, y: 1 }, undefined, {
        eraseSource: true,
      }),
    ).toThrow();
    expect(bus.getUndoDepth()).toBe(depth);
    expect(bus.getDocument().entities).toHaveLength(1);
  });

  it('rounded multi-entity Undo/Redo restores identical created IDs', () => {
    const bus = new CommandBus(createEmptyDocument('offset-safety'));
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 10, y: 10 }));
    const rect = bus.getDocument().entities[0]!;
    const cmd = new OffsetEntityCommand(rect, 2, { x: -1, y: 5 }, undefined, {
      gapType: 1,
      eraseSource: false,
    });
    bus.execute(cmd);
    const ids = cmd.getCreatedIds();
    expect(ids).toHaveLength(8);
    bus.undo();
    expect(bus.getDocument().entities).toHaveLength(1);
    bus.redo();
    for (const id of ids) {
      expect(getEntity(bus.getDocument(), id)).toBeTruthy();
    }
  });
});
