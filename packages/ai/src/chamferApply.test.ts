import { describe, expect, it } from 'vitest';
import {
  CommandBus,
  CreateLineCommand,
  CreateRectangleCommand,
} from '@ratecad/commands';
import {
  createEmptyDocument,
  setSelection,
  type DrawingDocument,
  type LineEntity,
} from '@ratecad/core';
import { applyPreparedDraw, previewDrawPrompt } from './executeDrawPrompt.js';

function modelDoc(): DrawingDocument {
  const doc = createEmptyDocument('AI-CHAMFER');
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

describe('AI CHAMFER apply', () => {
  it('chamfers two selected lines with one distance', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 5 }, { x: 0, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 5, y: 0 }));
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    const selected = selectOnBus(bus, lines.map((l) => l.id));
    const preview = previewDrawPrompt(
      'Chamfer the selected lines by 6 inches',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || preview.prepared.kind !== 'modify') return;
    expect(preview.prepared.canApply).toBe(true);
    expect(preview.prepared.operation).toBe('chamfer');

    const chamferBefore = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line' && e.id.startsWith('chamfer'))
      .length;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const chamferSegs = bus
      .getDocument()
      .entities.filter((e) => e.id.startsWith('chamfer'));
    expect(chamferSegs.length).toBeGreaterThan(chamferBefore);
    bus.undo();
    expect(chamferSegs.every((e) => !bus.getDocument().entities.includes(e))).toBe(
      true,
    );
  });

  it('rejects stale preview after document change', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 5 }, { x: 0, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 5, y: 0 }));
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    const selected = selectOnBus(bus, lines.map((l) => l.id));
    const preview = previewDrawPrompt(
      'Chamfer the selected lines by 3 inches',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    bus.execute(new CreateLineCommand({ x: 0, y: 5 }, { x: 10, y: 5 }));
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(false);
  });

  it('rejects missing distance', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 5 }, { x: 0, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 5, y: 0 }));
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    const selected = selectOnBus(bus, lines.map((l) => l.id));
    const preview = previewDrawPrompt('Chamfer the selected lines', {
      document: selected,
      workspaceMode: 'MODEL_SPACE',
    });
    expect(preview.ok).toBe(false);
  });

  it('rejects rectangle without conversion authorization', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 60, y: 40 }));
    const rect = bus.getDocument().entities.find((e) => e.type === 'rectangle');
    expect(rect).toBeTruthy();
    const selected = selectOnBus(bus, [rect!.id]);
    const preview = previewDrawPrompt(
      'Chamfer all four corners of the selected rectangle by 9 inches',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(false);
    if (!preview.ok) {
      expect(preview.error.toLowerCase()).toMatch(/conversion/);
    }
  });

  it('applies authorized rectangle conversion as one undo', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 60, y: 40 }));
    const rect = bus.getDocument().entities.find((e) => e.type === 'rectangle');
    const selected = selectOnBus(bus, [rect!.id]);
    const preview = previewDrawPrompt(
      'Chamfer all four corners of the selected rectangle by 9 inches and convert the rectangle to a polyline',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(true);
    const after = bus.getDocument().entities.find((e) => e.id === rect!.id);
    expect(after?.type).toBe('polyline');
    bus.undo();
    expect(
      bus.getDocument().entities.find((e) => e.id === rect!.id)?.type,
    ).toBe('rectangle');
  });

  it('rejects stale fingerprint after source geometry edit', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 5 }, { x: 0, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 5, y: 0 }));
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    const selected = selectOnBus(bus, lines.map((l) => l.id));
    const preview = previewDrawPrompt(
      'Chamfer the selected lines by 2 feet',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || !preview.prepared.canApply) return;
    bus.updateWithoutHistory((doc) => ({
      ...doc,
      entities: doc.entities.map((e) =>
        e.id === lines[0]!.id && e.type === 'line'
          ? {
              ...e,
              geometry: {
                start: { x: 0, y: 8 },
                end: { x: 0, y: 0 },
              },
            }
          : e,
      ),
    }));
    const applied = applyPreparedDraw(bus, preview.prepared, 'MODEL_SPACE');
    expect(applied.ok).toBe(false);
  });

  it('honors without trimming prompt', () => {
    const bus = new CommandBus(modelDoc());
    bus.execute(new CreateLineCommand({ x: 0, y: 5 }, { x: 0, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 5, y: 0 }));
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    const selected = selectOnBus(bus, lines.map((l) => l.id));
    const preview = previewDrawPrompt(
      'Chamfer the selected lines by 1 foot without trimming the original geometry',
      { document: selected, workspaceMode: 'MODEL_SPACE' },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok || preview.prepared.kind !== 'modify') return;
    expect(preview.prepared.canApply).toBe(true);
    if (!preview.prepared.canApply || preview.prepared.operation !== 'chamfer') {
      return;
    }
    expect(preview.prepared.chamfer.options.trim).toBe(false);
  });
});
