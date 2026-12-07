import { describe, expect, it } from 'vitest';
import { CommandBus, CreateLineCommand, CreateRectangleCommand } from '@ratecad/commands';
import { createEmptyDocument, setSelection } from '@ratecad/core';
import { CadCommandEngine, createDefaultEngineRegistry } from '../index.js';

function host(bus: CommandBus) {
  return {
    activateTool: () => undefined,
    activateSelect: () => undefined,
    getCursor: () => ({ x: 0, y: 0 }),
    getUnits: () => 'ft' as const,
    getWorldUnit: () => 'ft' as const,
    getSelectedIds: () => bus.getDocument().selection,
    getPickToleranceWorld: () => 0.25,
  };
}

function makeEngine() {
  const bus = new CommandBus(createEmptyDocument('stretch'));
  const engine = new CadCommandEngine(createDefaultEngineRegistry(), bus, host(bus));
  return { bus, engine };
}

describe('STRETCH command', () => {
  it('registers STRETCH and S alias; SCALE/SC unaffected', () => {
    const registry = createDefaultEngineRegistry();
    expect(registry.resolve('STRETCH').ok).toBe(true);
    expect(registry.resolve('S').ok).toBe(true);
    if (registry.resolve('S').ok) {
      expect(registry.resolve('S').command.id).toBe('stretch');
    }
    expect(registry.resolve('SCALE').ok).toBe(true);
    expect(registry.resolve('SC').ok).toBe(true);
    if (registry.resolve('SC').ok) {
      expect(registry.resolve('SC').command.id).toBe('scale');
    }
  });

  it('preselected objects stretch as whole via displacement option', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    bus.updateWithoutHistory((d) => setSelection(d, [line.getEntityId()]));
    engine.start('S');
    expect(engine.isRunning()).toBe(true);
    // Finish selection (preselected whole)
    engine.setBuffer('');
    engine.confirm('enter');
    // Displacement option
    engine.setBuffer('D');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 }, undefined, { fromText: true });
    const e = bus.getDocument().entities[0]!;
    expect(e.type).toBe('line');
    if (e.type === 'line') {
      expect(e.geometry.start.x).toBeCloseTo(5);
      expect(e.geometry.end.x).toBeCloseTo(15);
    }
  });

  it('crossing stroke selects endpoint and stretches', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    engine.start('STRETCH');
    const prompt = engine.getActivePrompt();
    expect(prompt?.id).toBe('select');
    // Right-to-left crossing over end
    engine.beginStroke({ x: 12, y: 1 });
    engine.updateStroke({ x: 8, y: -1 });
    engine.endStroke({ x: 8, y: -1 }, true);
    engine.setBuffer('');
    engine.confirm('enter');
    engine.submitPoint({ x: 0, y: 0 });
    engine.submitPoint({ x: 5, y: 0 });
    const e = bus.getDocument().entities[0]!;
    expect(e.type).toBe('line');
    if (e.type === 'line') {
      expect(e.geometry.start).toEqual({ x: 0, y: 0 });
      expect(e.geometry.end.x).toBeCloseTo(15);
    }
  });

  it('window stroke selects whole enclosed line', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    engine.start('S');
    engine.beginStroke({ x: -1, y: -1 });
    engine.updateStroke({ x: 11, y: 1 });
    engine.endStroke({ x: 11, y: 1 }, true);
    engine.setBuffer('');
    engine.confirm('enter');
    engine.submitPoint({ x: 0, y: 0 });
    engine.submitPoint({ x: 0, y: 3 });
    const e = bus.getDocument().entities[0]!;
    expect(e.type).toBe('line');
    if (e.type === 'line') {
      expect(e.geometry.start).toEqual({ x: 0, y: 3 });
      expect(e.geometry.end).toEqual({ x: 10, y: 3 });
    }
  });

  it('Enter at second point uses first point as displacement', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    bus.updateWithoutHistory((d) => setSelection(d, [line.getEntityId()]));
    engine.start('S');
    engine.setBuffer('');
    engine.confirm('enter');
    engine.submitPoint({ x: 4, y: 0 });
    engine.setBuffer('');
    engine.confirm('enter');
    const e = bus.getDocument().entities[0]!;
    expect(e.type).toBe('line');
    if (e.type === 'line') {
      expect(e.geometry.start.x).toBeCloseTo(4);
      expect(e.geometry.end.x).toBeCloseTo(14);
    }
  });

  it('zero displacement completes without mutation', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    const before = structuredClone(bus.getDocument().entities[0]);
    bus.updateWithoutHistory((d) => setSelection(d, [line.getEntityId()]));
    engine.start('S');
    engine.setBuffer('');
    engine.confirm('enter');
    engine.setBuffer('D');
    engine.confirm('enter');
    engine.submitPoint({ x: 0, y: 0 }, undefined, { fromText: true });
    expect(bus.getDocument().entities[0]).toEqual(before);
    // No stretch undo entry beyond CreateLine
    bus.undo();
    expect(bus.getDocument().entities).toHaveLength(0);
  });

  it('ESC during displacement leaves geometry unchanged', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    bus.updateWithoutHistory((d) => setSelection(d, [line.getEntityId()]));
    engine.start('S');
    engine.setBuffer('');
    engine.confirm('enter');
    engine.submitPoint({ x: 0, y: 0 });
    engine.onPointerMove({ x: 5, y: 0 });
    engine.cancel(true);
    const e = bus.getDocument().entities[0]!;
    expect(e.type).toBe('line');
    if (e.type === 'line') {
      expect(e.geometry.start).toEqual({ x: 0, y: 0 });
      expect(e.geometry.end).toEqual({ x: 10, y: 0 });
    }
  });

  it('empty selection rejects finish', () => {
    const { engine } = makeEngine();
    engine.start('S');
    engine.setBuffer('');
    engine.confirm('enter');
    expect(engine.isRunning()).toBe(true);
    expect(engine.getUiState().message ?? '').toMatch(/No stretch targets/i);
  });

  it('crossing polygon via CP option', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    engine.start('S');
    engine.setBuffer('CP');
    engine.confirm('enter');
    engine.submitPoint({ x: 8, y: -1 });
    engine.submitPoint({ x: 12, y: -1 });
    engine.submitPoint({ x: 12, y: 1 });
    engine.submitPoint({ x: 8, y: 1 });
    engine.setBuffer('');
    engine.confirm('enter');
    engine.setBuffer('');
    engine.confirm('enter');
    engine.setBuffer('D');
    engine.confirm('enter');
    engine.submitPoint({ x: 3, y: 0 }, undefined, { fromText: true });
    const e = bus.getDocument().entities[0]!;
    expect(e.type).toBe('line');
    if (e.type === 'line') {
      expect(e.geometry.start).toEqual({ x: 0, y: 0 });
      expect(e.geometry.end.x).toBeCloseTo(13);
    }
  });

  it('undo/redo stretch rectangle right side', () => {
    const { bus, engine } = makeEngine();
    const rect = new CreateRectangleCommand({ x: 0, y: 0 }, { x: 15, y: 12 });
    bus.execute(rect);
    engine.start('S');
    // Crossing over right side
    engine.beginStroke({ x: 16, y: 13 });
    engine.updateStroke({ x: 14, y: -1 });
    engine.endStroke({ x: 14, y: -1 }, true);
    engine.setBuffer('');
    engine.confirm('enter');
    engine.setBuffer('D');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 }, undefined, { fromText: true });
    const after = bus.getDocument().entities[0]!;
    expect(after.type).toBe('rectangle');
    if (after.type === 'rectangle') {
      expect(after.geometry.corner2.x).toBeCloseTo(20);
    }
    bus.undo();
    const undone = bus.getDocument().entities[0]!;
    expect(undone.type).toBe('rectangle');
    if (undone.type === 'rectangle') {
      expect(undone.geometry.corner2.x).toBeCloseTo(15);
    }
    bus.redo();
    const redone = bus.getDocument().entities[0]!;
    expect(redone.type).toBe('rectangle');
    if (redone.type === 'rectangle') {
      expect(redone.geometry.corner2.x).toBeCloseTo(20);
    }
  });

  it('relative coordinate input for second point', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    bus.updateWithoutHistory((d) => setSelection(d, [line.getEntityId()]));
    engine.start('S');
    engine.setBuffer('');
    engine.confirm('enter');
    engine.submitPoint({ x: 0, y: 0 });
    engine.setBuffer('@5,0');
    engine.confirm('enter');
    const e = bus.getDocument().entities[0]!;
    expect(e.type).toBe('line');
    if (e.type === 'line') {
      expect(e.geometry.end.x).toBeCloseTo(15);
    }
  });

  it('remove mode drops stretch targets', () => {
    const { bus, engine } = makeEngine();
    const line = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    bus.execute(line);
    bus.updateWithoutHistory((d) => setSelection(d, [line.getEntityId()]));
    engine.start('S');
    engine.setBuffer('R');
    engine.confirm('enter');
    // Click-select remove via non-drag stroke end
    engine.beginStroke({ x: 5, y: 0 });
    engine.endStroke({ x: 5, y: 0 }, false);
    engine.setBuffer('');
    engine.confirm('enter');
    expect(engine.isRunning()).toBe(true);
    expect(engine.getUiState().message ?? '').toMatch(/No stretch targets/i);
  });
});
