import { describe, expect, it } from 'vitest';
import {
  CommandBus,
  CreateArcCommand,
  CreateCircleCommand,
  CreateLineCommand,
  CreateRectangleCommand,
} from '@ratecad/commands';
import {
  createEmptyDocument,
  setSelection,
  type ArcEntity,
  type CircleEntity,
  type DrawingDocument,
  type LineEntity,
  type RectangleEntity,
} from '@ratecad/core';
import { applyPreparedDraw, previewDrawPrompt } from './executeDrawPrompt.js';
import { classifyCadPrompt } from './modifyPreview.js';

function modelDoc(): DrawingDocument {
  const doc = createEmptyDocument('AI-OFFSET');
  return {
    ...doc,
    settings: { ...doc.settings, worldUnit: 'ft', units: 'ft-in' },
  };
}

function selectOnBus(bus: CommandBus, ids: string[]): DrawingDocument {
  const doc = setSelection(bus.getDocument(), ids);
  bus.getDocument().selection = [...ids];
  return doc;
}

describe('AI OFFSET apply', () => {
  it('classifies Create N parallel offsets as OFFSET', () => {
    expect(
      classifyCadPrompt('Create five parallel offsets above this line at 3 feet spacing')
        .kind,
    ).toBe('modify');
  });

  it('offsets selected line upward by 9 inches', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Offset the selected line upward by 9 inches',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || preview.prepared.kind !== 'modify') return;
    expect(preview.prepared.canApply).toBe(true);
    expect(preview.prepared.operation).toBe('offset');

    const beforeCount = bus.getDocument().entities.length;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    expect(bus.getDocument().entities.length).toBe(beforeCount + 1);
    const created = bus.getDocument().entities.find((e) => e.id !== line.id) as LineEntity;
    expect(created.geometry.start.y).toBeCloseTo(0.75);
    expect(created.geometry.end.y).toBeCloseTo(0.75);

    bus.undo();
    expect(bus.getDocument().entities.length).toBe(beforeCount);
  });

  it('offsets circle outward by 500 mm', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateCircleCommand({ x: 0, y: 0 }, 5));
    const circle = bus.getDocument().entities.find((e) => e.type === 'circle')!;
    const selected = selectOnBus(bus, [circle.id]);
    const preview = previewDrawPrompt(
      'Offset this circle outward by 500 mm',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const created = bus
      .getDocument()
      .entities.find((e) => e.id !== circle.id) as CircleEntity;
    expect(created.geometry.radius).toBeCloseTo(5 + 500 / 304.8, 5);
  });

  it('offsets arc inward by 2 feet', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateArcCommand({ x: 0, y: 0 }, 5, 0, Math.PI));
    const arc = bus.getDocument().entities.find((e) => e.type === 'arc')!;
    const selected = selectOnBus(bus, [arc.id]);
    const preview = previewDrawPrompt(
      'Offset the selected arc inward by 2 feet',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const created = bus
      .getDocument()
      .entities.find((e) => e.id !== arc.id) as ArcEntity;
    expect(created.geometry.radius).toBeCloseTo(3);
    expect(created.geometry.startAngle).toBeCloseTo(0);
    expect(created.geometry.endAngle).toBeCloseTo(Math.PI);
  });

  it('offsets rectangle outward by 230 mm', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 20, y: 15 }));
    const rect = bus.getDocument().entities.find((e) => e.type === 'rectangle')!;
    const selected = selectOnBus(bus, [rect.id]);
    const preview = previewDrawPrompt(
      'Offset this rectangle outward by 230 mm',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const created = bus
      .getDocument()
      .entities.find((e) => e.id !== rect.id) as RectangleEntity;
    const w = Math.abs(created.geometry.corner2.x - created.geometry.corner1.x);
    const h = Math.abs(created.geometry.corner2.y - created.geometry.corner1.y);
    const d = 230 / 304.8;
    expect(w).toBeCloseTo(20 + 2 * d, 5);
    expect(h).toBeCloseTo(15 + 2 * d, 5);
  });

  it('creates five parallel offsets as one batch undo', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Create five parallel offsets above this line at 3 feet spacing',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const before = bus.getDocument().entities.length;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    expect(bus.getDocument().entities.length).toBe(before + 5);
    const ys = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line' && e.id !== line.id)
      .map((e) => (e as LineEntity).geometry.start.y)
      .sort((a, b) => a - b);
    expect(ys).toEqual([3, 6, 9, 12, 15]);
    bus.undo();
    expect(bus.getDocument().entities.length).toBe(before);
  });

  it('offsets centerline both sides by 115 mm', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Offset this centerline by 115 mm on both sides',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const lines = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line' && e.id !== line.id) as LineEntity[];
    expect(lines).toHaveLength(2);
    const ys = lines.map((l) => l.geometry.start.y).sort((a, b) => a - b);
    const half = 115 / 304.8;
    expect(ys[0]).toBeCloseTo(-half, 5);
    expect(ys[1]).toBeCloseTo(half, 5);
    expect(ys[1]! - ys[0]!).toBeCloseTo(230 / 304.8, 5);
  });

  it('rejects missing distance', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt('Offset the selected line upward', {
      document: selected,
      workspaceMode: 'MODEL_SPACE',
    });
    expect(preview.ok).toBe(false);
  });

  it('rejects missing side', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt('Offset the selected line by 3 feet', {
      document: selected,
      workspaceMode: 'MODEL_SPACE',
    });
    expect(preview.ok).toBe(false);
  });

  it('rejects inward circle collapse', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateCircleCommand({ x: 0, y: 0 }, 1));
    const circle = bus.getDocument().entities.find((e) => e.type === 'circle')!;
    const selected = selectOnBus(bus, [circle.id]);
    const preview = previewDrawPrompt(
      'Offset this circle inward by 5 feet',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(false);
  });

  it('rejects batch that would collapse on a later inward step', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateCircleCommand({ x: 0, y: 0 }, 4));
    const circle = bus.getDocument().entities.find((e) => e.type === 'circle')!;
    const selected = selectOnBus(bus, [circle.id]);
    const preview = previewDrawPrompt(
      'Create five parallel offsets inward for this circle at 1 feet spacing',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    // Radius 4 with five inward steps of 1 collapses at step 4 → entire batch rejected.
    expect(preview.ok).toBe(false);
    expect(bus.getDocument().entities).toHaveLength(1);
  });

  it('rejects stale preview after document change', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Offset the selected line upward by 3 feet',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    bus.execute(new CreateLineCommand({ x: 0, y: 5 }, { x: 10, y: 5 }));
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(false);
  });

  it('preserves AI STRETCH apply', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const line = bus.getDocument().entities.find((e) => e.type === 'line')!;
    const selected = selectOnBus(bus, [line.id]);
    const preview = previewDrawPrompt(
      'Stretch the selected line 5 feet to the right',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const after = bus.getDocument().entities[0] as LineEntity;
    expect(after.geometry.end.x).toBeCloseTo(15);
  });
});
