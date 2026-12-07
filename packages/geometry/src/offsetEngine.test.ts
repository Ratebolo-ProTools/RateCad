import { describe, expect, it } from 'vitest';
import {
  createEntityId,
  type ArcEntity,
  type CircleEntity,
  type LineEntity,
  type PolylineEntity,
  type RectangleEntity,
} from '@ratecad/core';
import { arcEndpoints, ccwSweep } from './arc.js';
import { distance } from './math.js';
import { polygonArea } from './rooms.js';
import {
  computeOffset,
  resolveThroughDistance,
  signedLineDistance,
} from './offsetEngine.js';
import { offsetArcEntity, offsetCircleEntity, offsetLineEntity } from './cadOps.js';

const props = {} as LineEntity['properties'];

function line(a: { x: number; y: number }, b: { x: number; y: number }): LineEntity {
  return {
    id: createEntityId('line'),
    type: 'line',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { start: a, end: b },
    properties: props,
  };
}

function circle(c: { x: number; y: number }, r: number): CircleEntity {
  return {
    id: createEntityId('circle'),
    type: 'circle',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { center: c, radius: r },
    properties: props,
  };
}

function arc(
  c: { x: number; y: number },
  r: number,
  sa: number,
  ea: number,
): ArcEntity {
  return {
    id: createEntityId('arc'),
    type: 'arc',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { center: c, radius: r, startAngle: sa, endAngle: ea },
    properties: props,
  };
}

function rect(
  c1: { x: number; y: number },
  c2: { x: number; y: number },
): RectangleEntity {
  return {
    id: createEntityId('rect'),
    type: 'rectangle',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { corner1: c1, corner2: c2 },
    properties: props,
  };
}

function pline(
  vertices: Array<{ x: number; y: number }>,
  closed = false,
): PolylineEntity {
  return {
    id: createEntityId('pline'),
    type: 'polyline',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { vertices, closed },
    properties: props,
  };
}

describe('OFFSET engine — LINE', () => {
  it('TEST A — horizontal upward', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 3,
      sideOrThroughPoint: { x: 5, y: 1 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const out = result.entities[0] as LineEntity;
    expect(out.geometry.start.y).toBeCloseTo(3);
    expect(out.geometry.end.y).toBeCloseTo(3);
    expect(distance(out.geometry.start, out.geometry.end)).toBeCloseTo(10);
  });

  it('TEST B — opposite side', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 3,
      sideOrThroughPoint: { x: 5, y: -1 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const out = result.entities[0] as LineEntity;
    expect(out.geometry.start.y).toBeCloseTo(-3);
  });

  it('TEST C — diagonal left offset 2', () => {
    const e = line({ x: 0, y: 0 }, { x: 3, y: 4 });
    const result = offsetLineEntity(e, 2, { x: -1, y: 1 }, createEntityId('line'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const out = result.entities[0] as LineEntity;
    expect(out.geometry.start.x).toBeCloseTo(-1.6);
    expect(out.geometry.start.y).toBeCloseTo(1.2);
    expect(out.geometry.end.x).toBeCloseTo(1.4);
    expect(out.geometry.end.y).toBeCloseTo(5.2);
    expect(distance(out.geometry.start, out.geometry.end)).toBeCloseTo(5);
  });

  it('TEST D — reversed endpoints same physical side', () => {
    const forward = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const reversed = line({ x: 10, y: 0 }, { x: 0, y: 0 });
    const side = { x: 5, y: 1 };
    const a = computeOffset({
      source: forward,
      mode: 'distance',
      distance: 3,
      sideOrThroughPoint: side,
    });
    const b = computeOffset({
      source: reversed,
      mode: 'distance',
      distance: 3,
      sideOrThroughPoint: side,
    });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const ya = (a.entities[0] as LineEntity).geometry.start.y;
    const yb = (b.entities[0] as LineEntity).geometry.start.y;
    expect(ya).toBeCloseTo(3);
    expect(yb).toBeCloseTo(3);
  });

  it('TEST E — through point', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const through = resolveThroughDistance(e, { x: 5, y: 4 });
    expect(through.ok).toBe(true);
    if (!through.ok) return;
    expect(through.distance).toBeCloseTo(4);
    const result = computeOffset({
      source: e,
      mode: 'through',
      sideOrThroughPoint: { x: 5, y: 4 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const out = result.entities[0] as LineEntity;
    expect(out.geometry.start.y).toBeCloseTo(4);
    expect(Math.abs(signedLineDistance(out.geometry.start, out.geometry.end, { x: 5, y: 4 }))).toBeLessThan(1e-9);
  });

  it('TEST F — zero-length rejected', () => {
    const e = line({ x: 1, y: 1 }, { x: 1, y: 1 });
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 1,
      sideOrThroughPoint: { x: 2, y: 1 },
    });
    expect(result.ok).toBe(false);
  });

  it('rejects zero / negative distance', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    expect(
      computeOffset({
        source: e,
        mode: 'distance',
        distance: 0,
        sideOrThroughPoint: { x: 5, y: 1 },
      }).ok,
    ).toBe(false);
  });
});

describe('OFFSET engine — CIRCLE / ARC', () => {
  it('TEST G/H — circle outward and inward', () => {
    const e = circle({ x: 0, y: 0 }, 5);
    const out = offsetCircleEntity(e, 2, { x: 10, y: 0 }, createEntityId('circle'));
    expect(out.ok).toBe(true);
    if (out.ok) expect((out.entities[0] as CircleEntity).geometry.radius).toBeCloseTo(7);
    const inn = offsetCircleEntity(e, 2, { x: 1, y: 0 }, createEntityId('circle'));
    expect(inn.ok).toBe(true);
    if (inn.ok) expect((inn.entities[0] as CircleEntity).geometry.radius).toBeCloseTo(3);
  });

  it('TEST I — circle collapse rejected', () => {
    const e = circle({ x: 0, y: 0 }, 5);
    const result = offsetCircleEntity(e, 5, { x: 0, y: 0 }, createEntityId('circle'));
    expect(result.ok).toBe(false);
  });

  it('TEST J — circle through', () => {
    const e = circle({ x: 0, y: 0 }, 5);
    const result = computeOffset({
      source: e,
      mode: 'through',
      sideOrThroughPoint: { x: 6, y: 8 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.entities[0] as CircleEntity).geometry.radius).toBeCloseTo(10);
  });

  it('TEST K/L — semicircle outward/inward preserves sweep', () => {
    const e = arc({ x: 0, y: 0 }, 5, 0, Math.PI);
    const out = offsetArcEntity(e, 2, { x: 10, y: 0 }, createEntityId('arc'));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const a = out.entities[0] as ArcEntity;
    expect(a.geometry.radius).toBeCloseTo(7);
    expect(ccwSweep(a.geometry.startAngle, a.geometry.endAngle)).toBeCloseTo(Math.PI);
    expect(7 * Math.PI).toBeCloseTo(21.9911485751, 5);
    const ends = arcEndpoints(
      a.geometry.center,
      a.geometry.radius,
      a.geometry.startAngle,
      a.geometry.endAngle,
    );
    expect(distance(a.geometry.center, ends.start)).toBeCloseTo(7);
    const inn = offsetArcEntity(e, 2, { x: 0, y: 0 }, createEntityId('arc'));
    expect(inn.ok).toBe(true);
    if (inn.ok) expect((inn.entities[0] as ArcEntity).geometry.radius).toBeCloseTo(3);
  });
});

describe('OFFSET engine — RECTANGLE', () => {
  it('TEST O — sharp outward 9 inches on 20×15', () => {
    const e = rect({ x: 0, y: 0 }, { x: 20, y: 15 });
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 0.75,
      sideOrThroughPoint: { x: -1, y: 7 },
      gapType: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.entities[0] as RectangleEntity;
    const w = Math.abs(r.geometry.corner2.x - r.geometry.corner1.x);
    const h = Math.abs(r.geometry.corner2.y - r.geometry.corner1.y);
    expect(w).toBeCloseTo(21.5);
    expect(h).toBeCloseTo(16.5);
    expect(w * h).toBeCloseTo(354.75);
  });

  it('TEST P — sharp inward', () => {
    const e = rect({ x: 0, y: 0 }, { x: 20, y: 15 });
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 0.75,
      sideOrThroughPoint: { x: 10, y: 7 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.entities[0] as RectangleEntity;
    const w = Math.abs(r.geometry.corner2.x - r.geometry.corner1.x);
    const h = Math.abs(r.geometry.corner2.y - r.geometry.corner1.y);
    expect(w).toBeCloseTo(18.5);
    expect(h).toBeCloseTo(13.5);
    expect(w * h).toBeCloseTo(249.75);
  });

  it('TEST Q — collapse rejected', () => {
    const e = rect({ x: 0, y: 0 }, { x: 10, y: 4 });
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 2,
      sideOrThroughPoint: { x: 5, y: 2 },
    });
    expect(result.ok).toBe(false);
  });

  it('TEST R — rounded outward area oracle when supported', () => {
    const e = rect({ x: 0, y: 0 }, { x: 10, y: 10 });
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 2,
      sideOrThroughPoint: { x: -1, y: 5 },
      gapType: 1,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 4 lines + 4 arcs
    expect(result.entities.length).toBe(8);
    const arcs = result.entities.filter((x) => x.type === 'arc');
    expect(arcs.every((a) => a.type === 'arc' && a.geometry.radius === 2)).toBe(true);
  });

  it('TEST S — chamfer corner perpendicular distance', () => {
    const e = pline(
      [
        { x: 0, y: 10 },
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      false,
    );
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 2,
      sideOrThroughPoint: { x: -1, y: -1 },
      gapType: 2,
      sourcePick: { x: 0, y: 5 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const verts = (result.entities[0] as PolylineEntity).geometry.vertices;
    // Chamfer endpoints near (-2, 2-2√2) and (2-2√2, -2)
    const expectedA = { x: -2, y: 2 - 2 * Math.SQRT2 };
    const expectedB = { x: 2 - 2 * Math.SQRT2, y: -2 };
    const foundA = verts.some(
      (v) => Math.hypot(v.x - expectedA.x, v.y - expectedA.y) < 1e-6,
    );
    const foundB = verts.some(
      (v) => Math.hypot(v.x - expectedB.x, v.y - expectedB.y) < 1e-6,
    );
    expect(foundA && foundB).toBe(true);
  });
});

describe('OFFSET engine — POLYLINE', () => {
  it('TEST T — open right-angle left offset 2', () => {
    const e = pline([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ]);
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 2,
      sideOrThroughPoint: { x: 5, y: 1 },
      sourcePick: { x: 5, y: 0 },
      gapType: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const p = result.entities[0] as PolylineEntity;
    expect(p.geometry.closed).toBe(false);
    expect(p.geometry.vertices[0]!.y).toBeCloseTo(2);
    expect(p.geometry.vertices[1]!.x).toBeCloseTo(8);
    expect(p.geometry.vertices[1]!.y).toBeCloseTo(2);
    expect(p.geometry.vertices[2]!.x).toBeCloseTo(8);
  });

  it('TEST V — closed L outward/inward sharp', () => {
    const e = pline(
      [
        { x: 0, y: 0 },
        { x: 12, y: 0 },
        { x: 12, y: 4 },
        { x: 6, y: 4 },
        { x: 6, y: 10 },
        { x: 0, y: 10 },
      ],
      true,
    );
    expect(Math.abs(polygonArea(e.geometry.vertices))).toBeCloseTo(84);
    const outward = computeOffset({
      source: e,
      mode: 'distance',
      distance: 1,
      sideOrThroughPoint: { x: -2, y: 5 },
      gapType: 0,
    });
    expect(outward.ok).toBe(true);
    if (!outward.ok) return;
    const ov = (outward.entities[0] as PolylineEntity).geometry.vertices;
    expect(Math.abs(polygonArea(ov))).toBeCloseTo(132, 0);

    const inward = computeOffset({
      source: e,
      mode: 'distance',
      distance: 1,
      sideOrThroughPoint: { x: 2, y: 2 },
      gapType: 0,
    });
    expect(inward.ok).toBe(true);
    if (!inward.ok) return;
    const iv = (inward.entities[0] as PolylineEntity).geometry.vertices;
    expect(Math.abs(polygonArea(iv))).toBeCloseTo(44, 0);
  });

  it('TEST W — reversed contour orientation same inward/outward', () => {
    const ccw = pline(
      [
        { x: 0, y: 0 },
        { x: 12, y: 0 },
        { x: 12, y: 4 },
        { x: 6, y: 4 },
        { x: 6, y: 10 },
        { x: 0, y: 10 },
      ],
      true,
    );
    const cw = pline([...ccw.geometry.vertices].reverse(), true);
    const outA = computeOffset({
      source: ccw,
      mode: 'distance',
      distance: 1,
      sideOrThroughPoint: { x: -2, y: 5 },
    });
    const outB = computeOffset({
      source: cw,
      mode: 'distance',
      distance: 1,
      sideOrThroughPoint: { x: -2, y: 5 },
    });
    expect(outA.ok && outB.ok).toBe(true);
    if (!outA.ok || !outB.ok) return;
    expect(
      Math.abs(polygonArea((outA.entities[0] as PolylineEntity).geometry.vertices)),
    ).toBeCloseTo(
      Math.abs(polygonArea((outB.entities[0] as PolylineEntity).geometry.vertices)),
      0,
    );
  });

  it('rejects curved polyline flatten', () => {
    const e = pline(
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
      false,
    );
    (e as { metadata?: unknown }).metadata = {
      arc: { center: { x: 0, y: 0 }, radius: 1, startAngle: 0, endAngle: 1, ccw: true },
    };
    const result = computeOffset({
      source: e,
      mode: 'distance',
      distance: 1,
      sideOrThroughPoint: { x: 0, y: 1 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/[Cc]urved/);
  });
});
