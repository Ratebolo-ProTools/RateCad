import { beforeEach, describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  getEntity,
  resetIdCounter,
  type ArcEntity,
} from '@ratecad/core';
import { CommandBus, CreateLineCommand } from '@ratecad/commands';
import { angleOf, ccwSweep, pointOnCircle } from '@ratecad/geometry';
import { CadCommandEngine, createDefaultEngineRegistry } from '../index.js';
import type { EngineHost } from '../engine.js';
import type { ArcConstructionMode } from './arc.js';

function host(
  bus: CommandBus,
  opts?: {
    mode?: ArcConstructionMode | null;
    continuation?: { origin: { x: number; y: number }; tangent: { x: number; y: number } } | null;
  },
): EngineHost {
  let pending = opts?.mode ?? null;
  let continuation = opts?.continuation ?? null;
  return {
    getUnits: () => bus.getDocument().settings.units,
    getWorldUnit: () => bus.getDocument().settings.worldUnit,
    getSelectedIds: () => bus.getDocument().selection,
    getCursor: () => null,
    getPendingArcMode: () => {
      const m = pending;
      pending = null;
      return m;
    },
    getLastArcContinuation: () => continuation,
    setLastArcContinuation: (next) => {
      continuation = next;
    },
    activateTool: () => {},
    activateSelect: () => {},
  };
}

function engineFor(
  bus = new CommandBus(createEmptyDocument()),
  opts?: Parameters<typeof host>[1],
) {
  return { bus, engine: new CadCommandEngine(createDefaultEngineRegistry(), bus, host(bus, opts)) };
}

function arcs(bus: CommandBus): ArcEntity[] {
  return bus.getDocument().entities.filter((e): e is ArcEntity => e.type === 'arc');
}

describe('ARC command', () => {
  beforeEach(() => resetIdCounter());

  it('resolves ARC and A without taking AREA', () => {
    const registry = createDefaultEngineRegistry();
    const arc = registry.resolve('ARC');
    const a = registry.resolve('A');
    const area = registry.resolve('AA');
    expect(arc.ok && arc.command.id).toBe('arc');
    expect(a.ok && a.command.id).toBe('arc');
    expect(area.ok && area.command.id).toBe('area');
  });

  it('draws a three-point semicircle', () => {
    const { bus, engine } = engineFor();
    engine.start('ARC');
    engine.submitPoint({ x: 0, y: 0 });
    engine.notifyPointerUp();
    engine.submitPoint({ x: 5, y: 5 });
    engine.notifyPointerUp();
    engine.submitPoint({ x: 10, y: 0 });
    engine.notifyPointerUp();
    const arc = arcs(bus)[0];
    expect(arc).toBeDefined();
    expect(arc!.geometry.radius).toBeCloseTo(5, 6);
    const mid = pointOnCircle(
      arc!.geometry.center,
      arc!.geometry.radius,
      arc!.geometry.startAngle +
        ccwSweep(arc!.geometry.startAngle, arc!.geometry.endAngle) / 2,
    );
    expect(mid.x).toBeCloseTo(5, 5);
    expect(mid.y).toBeCloseTo(5, 5);
  });

  it('draws start-center-angle +90°', () => {
    const { bus, engine } = engineFor(undefined, { mode: 'sca' });
    engine.start('ARC');
    engine.submitPoint({ x: 5, y: 0 });
    engine.notifyPointerUp();
    engine.submitPoint({ x: 0, y: 0 });
    engine.notifyPointerUp();
    engine.submitText('90');
    engine.notifyPointerUp();
    const arc = arcs(bus)[0]!;
    const end = pointOnCircle(
      arc.geometry.center,
      arc.geometry.radius,
      arc.geometry.endAngle,
    );
    // CCW +90 from (5,0) → end at (0,5); depending on packing endAngle is at user end.
    const tip =
      Math.hypot(end.x - 0, end.y - 5) < 0.1
        ? end
        : pointOnCircle(arc.geometry.center, arc.geometry.radius, arc.geometry.startAngle);
    expect(Math.min(
      Math.hypot(end.x, end.y - 5),
      Math.hypot(tip.x, tip.y - 5),
    )).toBeLessThan(0.15);
    expect(arc.geometry.radius).toBeCloseTo(5, 6);
  });

  it('rejects impossible start-end-radius without mutating the document', () => {
    const { bus, engine } = engineFor(undefined, { mode: 'ser' });
    const before = bus.getDocument().entities.length;
    engine.start('ARC');
    engine.submitPoint({ x: 0, y: 0 });
    engine.notifyPointerUp();
    engine.submitPoint({ x: 10, y: 0 });
    engine.notifyPointerUp();
    engine.submitText('4');
    expect(bus.getDocument().entities.length).toBe(before);
    expect(engine.isRunning()).toBe(true);
  });

  it('continues from a previous line with Enter then endpoint', () => {
    const { bus, engine } = engineFor();
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 5, y: 0 }));
    engine.start('ARC');
    engine.submitText(''); // Enter → continue
    engine.notifyPointerUp();
    engine.submitPoint({ x: 10, y: 5 });
    engine.notifyPointerUp();
    const arc = arcs(bus)[0];
    expect(arc).toBeDefined();
    expect(arc!.geometry.radius).toBeCloseTo(5, 4);
    expect(getEntity(bus.getDocument(), arc!.id)?.type).toBe('arc');
  });

  it('center-start-end projects the end direction onto the circle', () => {
    const { bus, engine } = engineFor(undefined, { mode: 'cse' });
    engine.start('ARC');
    engine.submitPoint({ x: 0, y: 0 }); // center
    engine.notifyPointerUp();
    engine.submitPoint({ x: 5, y: 0 }); // start
    engine.notifyPointerUp();
    engine.submitPoint({ x: 0, y: 20 }); // end dir
    engine.notifyPointerUp();
    const arc = arcs(bus)[0]!;
    expect(arc.geometry.radius).toBeCloseTo(5, 6);
    const a0 = angleOf(arc.geometry.center, { x: 5, y: 0 });
    const a1 = angleOf(arc.geometry.center, { x: 0, y: 5 });
    const sweep = ccwSweep(arc.geometry.startAngle, arc.geometry.endAngle);
    expect(sweep).toBeCloseTo(Math.abs(a1 - a0) % (Math.PI * 2) || Math.PI / 2, 1);
  });

  it('accepts typed coordinates after a committed arc without pointer-up', () => {
    const { bus, engine } = engineFor();
    engine.start('ARC');
    engine.submitText('0,0');
    engine.submitText('5,5');
    engine.submitText('10,0');
    expect(arcs(bus)).toHaveLength(1);
    // Continuous ARC leaves suppress set; typed entry must still advance.
    engine.submitText('20,0');
    engine.submitText('25,5');
    engine.submitText('30,0');
    expect(arcs(bus)).toHaveLength(2);
    expect(engine.isRunning()).toBe(true);
    expect(engine.getUiState().prompt).toMatch(/start point|center point/i);
  });

  it('ribbon Continue mode continues from the last LINE in the document', () => {
    const { bus, engine } = engineFor(undefined, { mode: 'continue' });
    bus.execute(new CreateLineCommand({ x: 0, y: 0 }, { x: 10, y: 0 }));
    engine.start('ARC');
    expect(engine.getUiState().prompt).toMatch(/end point/i);
    engine.submitText('20,10');
    const arc = arcs(bus)[0];
    expect(arc).toBeDefined();
    expect(arc!.geometry.radius).toBeGreaterThan(0);
  });

  it('sticky CW flips positive included angle to clockwise', () => {
    const { bus, engine } = engineFor(undefined, { mode: 'sca' });
    engine.start('ARC');
    engine.setArcPreferCw(true);
    engine.submitText('5,0');
    engine.submitText('0,0');
    engine.submitText('90');
    const arc = arcs(bus)[0]!;
    expect(arc.metadata?.arcDrawn).toMatchObject({ drawnCcw: false });
    const to = (arc.metadata?.arcDrawn as { to: { x: number; y: number } }).to;
    expect(to.y).toBeLessThan(-4);
  });
});
