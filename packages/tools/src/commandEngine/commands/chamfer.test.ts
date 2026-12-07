import { describe, expect, it, beforeEach } from 'vitest';
import {
  createEmptyDocument,
  getEntity,
  resetIdCounter,
  type LayerId,
} from '@ratecad/core';
import {
  CommandBus,
  CreateLineCommand,
  CreatePolylineCommand,
  CreateRectangleCommand,
  UpdateLayerCommand,
} from '@ratecad/commands';
import {
  CadCommandEngine,
  createDefaultEngineRegistry,
} from '../index.js';
import type { EngineHost } from '../engine.js';

function host(bus: CommandBus): EngineHost {
  return {
    getUnits: () => bus.getDocument().settings.units,
    getWorldUnit: () => bus.getDocument().settings.worldUnit,
    getSelectedIds: () => bus.getDocument().selection,
    getCursor: () => null,
    activateTool: () => {},
    activateSelect: () => {},
  };
}

describe('CHAMFER command engine', () => {
  beforeEach(() => resetIdCounter());

  it('resolves CHA alias and starts CHAMFER', () => {
    const bus = new CommandBus(createEmptyDocument());
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    expect(engine.start('CHA').ok).toBe(true);
    expect(engine.getRunningCommand()?.name).toBe('CHAMFER');
  });

  it('resolves CHAMFER without alias conflicts with C/F/O', () => {
    const registry = createDefaultEngineRegistry();
    const cha = registry.resolve('CHA');
    const full = registry.resolve('CHAMFER');
    expect(cha.ok && cha.command.id).toBe('chamfer');
    expect(full.ok && full.command.id).toBe('chamfer');
    const c = registry.resolve('C');
    const f = registry.resolve('F');
    const o = registry.resolve('O');
    expect(c.ok && c.command.id).toBe('circle');
    expect(f.ok && f.command.id).toBe('fillet');
    expect(o.ok && o.command.id).toBe('offset');
  });

  it('Distance method unequal selection order', () => {
    const bus = new CommandBus(createEmptyDocument());
    const a = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    const b = new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 });
    bus.execute(a);
    bus.execute(b);
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('3');
    engine.submitText('2');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 0, y: 5 });
    expect(engine.isRunning()).toBe(false);
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    expect(lines.length).toBe(3); // 2 trimmed + 1 chamfer
    const chamfer = lines.find(
      (e) => e.id !== a.getEntityId() && e.id !== b.getEntityId(),
    );
    expect(chamfer?.type).toBe('line');
    if (chamfer?.type === 'line') {
      const xs = [chamfer.geometry.start.x, chamfer.geometry.end.x].sort(
        (p, q) => p - q,
      );
      const ys = [chamfer.geometry.start.y, chamfer.geometry.end.y].sort(
        (p, q) => p - q,
      );
      expect(xs[0]).toBeCloseTo(0, 5);
      expect(xs[1]).toBeCloseTo(3, 5);
      expect(ys[0]).toBeCloseTo(0, 5);
      expect(ys[1]).toBeCloseTo(2, 5);
    }
  });

  it('No Trim creates chamfer without modifying sources', () => {
    const bus = new CommandBus(createEmptyDocument());
    const a = new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 });
    const b = new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 });
    bus.execute(a);
    bus.execute(b);
    const beforeA = structuredClone(getEntity(bus.getDocument(), a.getEntityId())!);
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('2');
    engine.submitText('2');
    engine.submitText('trim');
    engine.submitText('No Trim');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 0, y: 5 });
    const afterA = getEntity(bus.getDocument(), a.getEntityId());
    expect(afterA).toEqual(beforeA);
    expect(bus.getDocument().entities.filter((e) => e.type === 'line')).toHaveLength(
      3,
    );
  });

  it('Zero distance sharp corner with Trim', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 4, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 4 }, { x: 0, y: 10 }));
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('0');
    engine.submitText('0');
    engine.submitPoint({ x: 7, y: 0 });
    engine.submitPoint({ x: 0, y: 7 });
    expect(engine.isRunning()).toBe(false);
    expect(bus.getDocument().entities.filter((e) => e.type === 'line')).toHaveLength(
      2,
    );
  });

  it('Angle method persists independently of Distance', () => {
    const bus = new CommandBus(createEmptyDocument());
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('3');
    engine.submitText('2');
    engine.submitText('angle');
    engine.submitText('4');
    engine.submitText('30');
    expect(bus.getDocument().settings.chamferA).toBeCloseTo(3);
    expect(bus.getDocument().settings.chamferB).toBeCloseTo(2);
    expect(bus.getDocument().settings.chamferC).toBeCloseTo(4);
    expect(bus.getDocument().settings.chamferD).toBeCloseTo(30);
    expect(bus.getDocument().settings.chamMode).toBe(1);
    engine.cancel();
  });

  it('Polyline option chamfers closed polyline', () => {
    const bus = new CommandBus(createEmptyDocument());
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
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('2');
    engine.submitText('2');
    engine.submitText('polyline');
    engine.submitPoint({ x: 10, y: 0 });
    expect(engine.isRunning()).toBe(false);
    const pl = bus.getDocument().entities.find((e) => e.type === 'polyline');
    expect(pl?.type).toBe('polyline');
    if (pl?.type === 'polyline') {
      expect(pl.geometry.vertices.length).toBe(8);
      expect(pl.geometry.closed).toBe(true);
    }
  });

  it('Multiple mode + in-command Undo', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 }));
    bus.execute(new CreateLineCommand({ x: 20, y: 0 }, { x: 30, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 20, y: 0 }, { x: 20, y: 10 }));
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('1');
    engine.submitText('1');
    engine.submitText('multiple');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 0, y: 5 });
    expect(engine.isRunning()).toBe(true);
    const afterFirst = bus.getDocument().entities.length;
    engine.submitText('undo');
    expect(bus.getDocument().entities.length).toBeLessThan(afterFirst);
    engine.submitText('');
    expect(engine.isRunning()).toBe(false);
  });

  it('ESC cancels without mutation', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 }));
    const n0 = bus.getDocument().entities.length;
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('2');
    engine.submitText('2');
    engine.submitPoint({ x: 5, y: 0 });
    engine.cancel();
    expect(engine.isRunning()).toBe(false);
    expect(bus.getDocument().entities.length).toBe(n0);
  });

  it('rejects same line selected twice', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const n0 = bus.getDocument().entities.length;
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('1');
    engine.submitText('1');
    engine.submitPoint({ x: 2, y: 0 });
    engine.submitPoint({ x: 8, y: 0 });
    // Must not commit a chamfer against a single line.
    expect(bus.getDocument().entities.length).toBe(n0);
    expect(engine.isRunning()).toBe(true);
  });

  it('D then value then Enter yields equal distances (D2 defaults to D1)', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 }));
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHA');
    engine.setBuffer('D');
    engine.confirm('enter');
    engine.submitText('2');
    // Empty Enter on D2 accepts equal-to-D1 default.
    engine.submitText('');
    expect(bus.getDocument().settings.chamferA).toBeCloseTo(2);
    expect(bus.getDocument().settings.chamferB).toBeCloseTo(2);
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 0, y: 5 });
    expect(engine.isRunning()).toBe(false);
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    expect(lines.length).toBe(3);
    const horiz = lines.find(
      (e) =>
        e.type === 'line' &&
        Math.abs(e.geometry.start.y - e.geometry.end.y) < 1e-9 &&
        Math.abs(e.geometry.start.y) < 1e-9,
    );
    if (horiz?.type === 'line') {
      const len = Math.hypot(
        horiz.geometry.end.x - horiz.geometry.start.x,
        horiz.geometry.end.y - horiz.geometry.start.y,
      );
      expect(len).toBeCloseTo(8, 5);
    }
  });

  it('remembers distances across CHAMFER sessions', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 20, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 20 }));
    bus.execute(new CreateLineCommand({ x: 20, y: 0 }, { x: 20, y: 20 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 20 }, { x: 20, y: 20 }));
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('2');
    engine.submitText('');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 0, y: 5 });
    expect(engine.isRunning()).toBe(false);
    // Restart — apply without retyping distances.
    engine.start('CHA');
    engine.submitPoint({ x: 15, y: 0 });
    engine.submitPoint({ x: 20, y: 5 });
    expect(engine.isRunning()).toBe(false);
    expect(bus.getDocument().settings.chamferA).toBeCloseTo(2);
    expect(bus.getDocument().settings.chamferB).toBeCloseTo(2);
    const chamfers = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line');
    expect(chamfers.length).toBeGreaterThanOrEqual(5);
  });

  it('typed length on select prompt starts Distance 1→2 flow', () => {
    const bus = new CommandBus(createEmptyDocument());
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('2.5');
    expect(engine.getActivePrompt()?.id).toBe('distance2');
    expect(bus.getDocument().settings.chamferA).toBeCloseTo(2.5);
    engine.submitText('');
    expect(bus.getDocument().settings.chamferB).toBeCloseTo(2.5);
    expect(engine.getActivePrompt()?.id).toBe('first');
  });

  it('CHA autocomplete ranks CHAMFER ahead of CHPROP', () => {
    const reg = createDefaultEngineRegistry();
    const rows = reg.suggestRanked('CHA');
    expect(rows[0]?.name).toBe('CHAMFER');
    expect(rows.some((r) => r.name === 'CHPROP')).toBe(true);
  });

  it('accepts explicit construction units for Distance 1 and 2', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 }));
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHA');
    engine.submitText('D');
    engine.submitText('230mm');
    engine.submitText('115mm');
    const d1 = 230 / 304.8;
    const d2 = 115 / 304.8;
    expect(bus.getDocument().settings.chamferA).toBeCloseTo(d1, 10);
    expect(bus.getDocument().settings.chamferB).toBeCloseTo(d2, 10);
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 0, y: 5 });
    expect(engine.isRunning()).toBe(false);
    const horiz = bus
      .getDocument()
      .entities.filter((e) => e.type === 'line')
      .find(
        (e) =>
          e.type === 'line' &&
          Math.abs(e.geometry.start.y - e.geometry.end.y) < 1e-9 &&
          Math.abs(e.geometry.start.y) < 1e-9,
      );
    if (horiz?.type === 'line') {
      const len = Math.hypot(
        horiz.geometry.end.x - horiz.geometry.start.x,
        horiz.geometry.end.y - horiz.geometry.start.y,
      );
      expect(len).toBeCloseTo(10 - d1, 8);
    }
  });

  it('Escape cancels distance entry without changing geometry', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const n0 = bus.getDocument().entities.length;
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('D');
    expect(engine.getActivePrompt()?.id).toBe('distance1');
    engine.handleEscape();
    expect(engine.isRunning()).toBe(false);
    expect(bus.getDocument().entities.length).toBe(n0);
  });

  it('locked source layer rejection leaves sources unchanged', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 }));
    const layer0 = bus.getDocument().layers.find((l) => l.id === 'layer-0');
    expect(layer0).toBeTruthy();
    if (!layer0) return;
    bus.execute(
      new UpdateLayerCommand(layer0.id as LayerId, layer0, { locked: true }),
    );
    const before = structuredClone(bus.getDocument().entities);
    const undoDepth = bus.getUndoDepth();
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('2');
    engine.submitText('2');
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 0, y: 5 });
    expect(bus.getDocument().entities).toEqual(before);
    expect(bus.getUndoDepth()).toBe(undoDepth);
    expect(engine.isRunning()).toBe(true);
  });

  it('rectangle conversion No cancels safely without mutation', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateRectangleCommand({ x: 0, y: 0 }, { x: 10, y: 8 }));
    const n0 = bus.getDocument().entities.length;
    const undoDepth = bus.getUndoDepth();
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('1');
    engine.submitText('1');
    engine.submitPoint({ x: 3, y: 0 });
    engine.submitPoint({ x: 0, y: 3 });
    expect(engine.getActivePrompt()?.id).toBe('rectangleConfirm');
    engine.submitText('N');
    expect(bus.getDocument().entities.length).toBe(n0);
    expect(bus.getDocument().entities[0]?.type).toBe('rectangle');
    expect(bus.getUndoDepth()).toBe(undoDepth);
    expect(engine.isRunning()).toBe(true);
  });

  it('Shift sharp override does not overwrite saved chamfer distances', () => {
    const bus = new CommandBus(createEmptyDocument());
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 0, y: 10 }));
    const engine = new CadCommandEngine(
      createDefaultEngineRegistry(),
      bus,
      host(bus),
    );
    engine.start('CHAMFER');
    engine.submitText('distance');
    engine.submitText('2');
    engine.submitText('2');
    expect(bus.getDocument().settings.chamferA).toBeCloseTo(2);
    expect(bus.getDocument().settings.chamferB).toBeCloseTo(2);
    engine.submitPoint({ x: 5, y: 0 });
    engine.submitPoint({ x: 0, y: 5 }, undefined, { shiftKey: true });
    expect(bus.getDocument().settings.chamferA).toBeCloseTo(2);
    expect(bus.getDocument().settings.chamferB).toBeCloseTo(2);
    // Zero-distance sharp corner: no new chamfer segment length, sources meet.
    const lines = bus.getDocument().entities.filter((e) => e.type === 'line');
    expect(lines.length).toBeGreaterThanOrEqual(2);
  });
});
