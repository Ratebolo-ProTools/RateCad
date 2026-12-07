import { describe, expect, it } from 'vitest';
import {
  CommandBus,
  CreateArcCommand,
  CreateCircleCommand,
  CreateLineCommand,
  CreateRectangleCommand,
} from '@ratecad/commands';
import { createEmptyDocument, type LineEntity } from '@ratecad/core';
import { CadCommandEngine, createDefaultEngineRegistry } from '../../index.js';

function host(bus: CommandBus) {
  return {
    activateTool: () => undefined,
    activateSelect: () => undefined,
    getCursor: () => ({ x: 0, y: 0 }),
    getUnits: () => 'ft' as const,
    getWorldUnit: () => 'ft' as const,
    getSelectedIds: () => bus.getDocument().selection,
    getPickToleranceWorld: () => 0.5,
  };
}

function makeEngine() {
  const bus = new CommandBus(createEmptyDocument('offset'));
  const engine = new CadCommandEngine(createDefaultEngineRegistry(), bus, host(bus));
  return { bus, engine };
}

describe('OFFSET command', () => {
  it('registers OFFSET and O alias without conflicting with other commands', () => {
    const registry = createDefaultEngineRegistry();
    expect(registry.resolve('OFFSET').ok).toBe(true);
    expect(registry.resolve('O').ok).toBe(true);
    if (registry.resolve('O').ok) {
      expect(registry.resolve('O').command.id).toBe('offset');
    }
    expect(registry.resolve('OFFSET').ok).toBe(true);
    if (registry.resolve('OFFSET').ok) {
      expect(registry.resolve('OFFSET').command.handoffToTool).not.toBe(true);
    }
  });

  it('fixed-distance line offset continuous workflow', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.setBuffer('3');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 5, y: 1 });
    expect(bus.getDocument().entities.length).toBe(2);
    const created = bus.getDocument().entities.find((e) => e.type === 'line' &&
      (e as LineEntity).geometry.start.y !== 0) as LineEntity;
    expect(created.geometry.start.y).toBeCloseTo(3);
    // Continuous: still in select
    expect(engine.isRunning()).toBe(true);
    engine.cancel();
    expect(bus.getDocument().entities.length).toBe(2);
  });

  it('through-point circle offset', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateCircleCommand({ x: 0, y: 0 }, 5));
    engine.start('OFFSET');
    engine.setBuffer('T');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 6, y: 8 });
    const circles = bus.getDocument().entities.filter((e) => e.type === 'circle');
    expect(circles).toHaveLength(2);
    const radii = circles.map((c) => c.type === 'circle' ? c.geometry.radius : 0).sort((a, b) => a - b);
    expect(radii[0]).toBeCloseTo(5);
    expect(radii[1]).toBeCloseTo(10);
  });

  it('arc offset preserves sweep', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateArcCommand({ x: 0, y: 0 }, 5, 0, Math.PI));
    engine.start('O');
    engine.setBuffer('2');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 10, y: 0 });
    const arcs = bus.getDocument().entities.filter((e) => e.type === 'arc');
    expect(arcs).toHaveLength(2);
    const offset = arcs.find((a) => a.type === 'arc' && a.geometry.radius > 5);
    expect(offset?.type).toBe('arc');
    if (offset?.type === 'arc') {
      expect(offset.geometry.radius).toBeCloseTo(7);
      expect(offset.geometry.startAngle).toBeCloseTo(0);
      expect(offset.geometry.endAngle).toBeCloseTo(Math.PI);
    }
  });

  it('rectangle sharp outward', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 20, y: 15 }));
    engine.start('O');
    engine.setBuffer('0.75');
    engine.confirm('enter');
    engine.submitPoint({ x: 10, y: 7.5 });
    engine.submitPoint({ x: -1, y: 7.5 });
    const rects = bus.getDocument().entities.filter((e) => e.type === 'rectangle');
    expect(rects).toHaveLength(2);
    const outer = rects.find((r) => {
      if (r.type !== 'rectangle') return false;
      const w = Math.abs(r.geometry.corner2.x - r.geometry.corner1.x);
      return Math.abs(w - 21.5) < 0.01;
    });
    expect(outer).toBeTruthy();
  });

  it('Multiple mode chains sources', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.setBuffer('3');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    // Enable Multiple before side
    engine.setBuffer('M');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 1 });
    expect(bus.getDocument().entities.length).toBe(2);
    engine.submitPoint({ x: 5, y: 4 });
    expect(bus.getDocument().entities.length).toBe(3);
    const ys = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line')
      .map((e) => (e as LineEntity).geometry.start.y)
      .sort((a, b) => a - b);
    expect(ys[0]).toBeCloseTo(0);
    expect(ys[1]).toBeCloseTo(3);
    expect(ys[2]).toBeCloseTo(6);
  });

  it('in-command Undo restores prior state', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.setBuffer('3');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 5, y: 1 });
    expect(bus.getDocument().entities.length).toBe(2);
    engine.setBuffer('U');
    engine.confirm('enter');
    expect(bus.getDocument().entities.length).toBe(1);
  });

  it('Erase Source Yes deletes source in same transaction', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.setBuffer('E');
    engine.confirm('enter');
    engine.setBuffer('Y');
    engine.confirm('enter');
    engine.setBuffer('3');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 5, y: 1 });
    expect(bus.getDocument().entities).toHaveLength(1);
    const line = bus.getDocument().entities[0] as LineEntity;
    expect(line.geometry.start.y).toBeCloseTo(3);
    bus.undo();
    expect(bus.getDocument().entities).toHaveLength(1);
    const restored = bus.getDocument().entities[0] as LineEntity;
    expect(restored.geometry.start.y).toBeCloseTo(0);
  });

  it('rejects invalid gap type', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.setBuffer('G');
    engine.confirm('enter');
    engine.setBuffer('9');
    engine.confirm('enter');
    expect(engine.isRunning()).toBe(true);
    expect(engine.getActivePrompt()?.id).toBe('gap-prompt');
  });

  it('rejects zero distance', () => {
    const { engine } = makeEngine();
    engine.start('O');
    engine.setBuffer('0');
    engine.confirm('enter');
    expect(engine.getActivePrompt()?.id).toBe('distance');
  });

  it('ESC cancels without committing preview', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.setBuffer('3');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    engine.onPointerMove({ x: 5, y: 2 });
    engine.cancel();
    expect(bus.getDocument().entities).toHaveLength(1);
  });

  it('Stage 6C — two-point distance sets remembered distance', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.submitPoint({ x: 0, y: 0 });
    engine.submitPoint({ x: 0, y: 3 });
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 5, y: 1 });
    const created = bus
      .getDocument()
      .entities.find(
        (e) => e.type === 'line' && (e as LineEntity).geometry.start.y !== 0,
      ) as LineEntity;
    expect(created.geometry.start.y).toBeCloseTo(3);
  });

  it('Stage 6C — Through rejects point outside finite LINE domain', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.setBuffer('T');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 15, y: 4 });
    expect(bus.getDocument().entities).toHaveLength(1);
    expect(engine.isRunning()).toBe(true);
  });

  it('Stage 6C — round rectangle Multiple exits for multi-entity result', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 10, y: 10 }));
    engine.start('O');
    engine.setBuffer('G');
    engine.confirm('enter');
    engine.setBuffer('1');
    engine.confirm('enter');
    engine.setBuffer('2');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 5 });
    engine.setBuffer('M');
    engine.confirm('enter');
    engine.submitPoint({ x: -1, y: 5 });
    expect(bus.getDocument().entities.length).toBe(9);
    // Multiple ended — next pick selects a new source, does not chain first LINE/ARC.
    expect(engine.getActivePrompt()?.id).toBe('select');
  });

  it('Stage 6C — Multiple in-command Undo restores prior source side flow', () => {
    const { bus, engine } = makeEngine();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('O');
    engine.setBuffer('3');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 0 });
    engine.setBuffer('M');
    engine.confirm('enter');
    engine.submitPoint({ x: 5, y: 1 });
    expect(bus.getDocument().entities.length).toBe(2);
    engine.submitPoint({ x: 5, y: 4 });
    expect(bus.getDocument().entities.length).toBe(3);
    engine.setBuffer('U');
    engine.confirm('enter');
    expect(bus.getDocument().entities.length).toBe(2);
    engine.submitPoint({ x: 5, y: 4 });
    expect(bus.getDocument().entities.length).toBe(3);
    const ys = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line')
      .map((e) => (e as LineEntity).geometry.start.y)
      .sort((a, b) => a - b);
    expect(ys[0]).toBeCloseTo(0);
    expect(ys[1]).toBeCloseTo(3);
    expect(ys[2]).toBeCloseTo(6);
  });
});
