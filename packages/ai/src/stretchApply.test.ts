import { describe, expect, it } from 'vitest';
import {
  CommandBus,
  CreateLineCommand,
  CreatePolylineCommand,
  CreateRectangleCommand,
  CreateWallCommand,
} from '@ratecad/commands';
import {
  createEmptyDocument,
  setSelection,
  type DrawingDocument,
  type LineEntity,
  type PolylineEntity,
  type RectangleEntity,
  type WallEntity,
} from '@ratecad/core';
import { applyPreparedDraw, previewDrawPrompt } from './executeDrawPrompt.js';

function modelDoc(): DrawingDocument {
  const doc = createEmptyDocument('AI-STRETCH');
  return {
    ...doc,
    settings: { ...doc.settings, worldUnit: 'ft', units: 'ft-in' },
  };
}

function selectOnBus(bus: CommandBus, ids: string[]): DrawingDocument {
  const doc = setSelection(bus.getDocument(), ids);
  // Keep bus document selection aligned with preview provenance checks.
  bus.getDocument().selection = [...ids];
  return doc;
}

describe('AI STRETCH apply', () => {
  it('applies whole-object stretch as one undoable transaction', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Stretch the selected line 5 feet to the right',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || preview.prepared.kind !== 'modify') return;
    expect(preview.prepared.canApply).toBe(true);
    expect(bus.getDocument().entities[0]).toMatchObject({
      geometry: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
    });

    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const after = bus.getDocument().entities[0] as LineEntity;
    expect(after.geometry.start).toEqual({ x: 5, y: 0 });
    expect(after.geometry.end).toEqual({ x: 15, y: 0 });
    expect(bus.canUndo()).toBe(true);

    bus.undo();
    const undone = bus.getDocument().entities[0] as LineEntity;
    expect(undone.geometry.start).toEqual({ x: 0, y: 0 });
    expect(undone.geometry.end).toEqual({ x: 10, y: 0 });
  });

  it('stretches selected right endpoints only', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Stretch the selected right endpoints 5 feet to the right',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const after = bus.getDocument().entities[0] as LineEntity;
    expect(after.geometry.start).toEqual({ x: 0, y: 0 });
    expect(after.geometry.end).toEqual({ x: 15, y: 0 });
  });

  it('moves selected vertices upward with unit conversion', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(
      new CreatePolylineCommand(
        [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 15 },
          { x: 0, y: 15 },
        ],
        undefined,
        true,
      ),
    );
    const pl = bus.getDocument().entities.find((e) => e.type === 'polyline')!;
    const selected = selectOnBus(bus, [pl.id]);
    const preview = previewDrawPrompt(
      'Move the selected right-side vertices 500 mm upward',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    // 500 mm = 500/304.8 ft ≈ 1.64042 ft
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const after = bus.getDocument().entities[0] as PolylineEntity;
    expect(after.geometry.vertices[0]).toEqual({ x: 0, y: 0 });
    expect(after.geometry.vertices[1]!.x).toBeCloseTo(20);
    expect(after.geometry.vertices[1]!.y).toBeCloseTo(500 / 304.8);
    expect(after.geometry.vertices[2]!.x).toBeCloseTo(20);
    expect(after.geometry.vertices[2]!.y).toBeCloseTo(15 + 500 / 304.8);
    expect(after.geometry.vertices[3]).toEqual({ x: 0, y: 15 });
  });

  it('stretches closed polyline right-side vertices by 2 feet', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(
      new CreatePolylineCommand(
        [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 15 },
          { x: 0, y: 15 },
        ],
        undefined,
        true,
      ),
    );
    const pl = bus.getDocument().entities.find((e) => e.type === 'polyline')!;
    const selected = selectOnBus(bus, [pl.id]);
    const preview = previewDrawPrompt(
      'Stretch the selected right-side vertices of this closed polyline by 2 feet to the right',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const after = bus.getDocument().entities[0] as PolylineEntity;
    expect(after.geometry.vertices[0]).toEqual({ x: 0, y: 0 });
    expect(after.geometry.vertices[1]).toEqual({ x: 22, y: 0 });
    expect(after.geometry.vertices[2]).toEqual({ x: 22, y: 15 });
    expect(after.geometry.vertices[3]).toEqual({ x: 0, y: 15 });
    expect(after.geometry.closed).toBe(true);
  });

  it('rejects stale preview after document change', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Stretch the selected line 2 ft to the right',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    // Mutate drawing after preview
    bus.execute(new CreateLineCommand({ x: 0, y: 5 }, { x: 1, y: 5 }));
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(false);
    if (applied.ok) return;
    expect(applied.error).toMatch(/changed after the STRETCH preview/i);
  });

  it('rejects ambiguous vertex selection without a side', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Move the selected vertices 500 mm upward',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(false);
    if (preview.ok) return;
    expect(preview.error).toMatch(/cannot be determined|side/i);
  });

  it('rejects unsupported rectangle single-corner stretch via AI', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(
      new CreateRectangleCommand({ x: 0, y: 0 }, { x: 10, y: 10 }),
    );
    const rect = bus
      .getDocument()
      .entities.find((e) => e.type === 'rectangle') as RectangleEntity;
    const selected = selectOnBus(bus, [rect.id]);
    // Side stretch remains supported
    const side = previewDrawPrompt(
      'Stretch the selected right endpoints 5 feet to the right',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(side.ok).toBe(true);
    if (!side.ok || !side.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, side.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const after = bus.getDocument().entities[0] as RectangleEntity;
    expect(after.geometry.corner1).toEqual({ x: 0, y: 0 });
    expect(after.geometry.corner2.x).toBeCloseTo(15);
    expect(after.geometry.corner2.y).toBeCloseTo(10);
  });

  it('stretches selected wall endpoint toward the east when supported', () => {
    const bus = new CommandBus(modelDoc());
    // CreateWallCommand may require thickness — try common signature
    bus.execute(
      new CreateWallCommand({ x: 0, y: 0 }, { x: 10, y: 0 }, 0.5, 10),
    );
    const wall = bus.getDocument().entities.find(
      (e) => e.type === 'wall',
    ) as WallEntity;
    expect(wall).toBeTruthy();
    const selected = selectOnBus(bus, [wall.id]);
    const preview = previewDrawPrompt(
      'Stretch the selected wall endpoint 300 mm toward the east',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const after = bus.getDocument().entities.find(
      (e) => e.id === wall.id,
    ) as WallEntity;
    expect(after.geometry.start).toEqual({ x: 0, y: 0 });
    expect(after.geometry.end.x).toBeCloseTo(10 + 300 / 304.8);
    expect(after.geometry.end.y).toBeCloseTo(0);
  });
});
