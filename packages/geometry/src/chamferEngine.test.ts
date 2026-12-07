import { describe, expect, it } from 'vitest';
import type { Entity, EntityId } from '@ratecad/core';
import {
  chamferPolylineAll,
  chamferRectangleAll,
  computeChamfer,
  defaultChamferSettings,
  validateChamferResult,
  type ChamferOptions,
} from './chamferEngine.js';
import { areaFromPolyline } from './areaEngine.js';

function polyArea(entity: Extract<Entity, { type: 'polyline' }>): {
  area: number;
  perimeter: number;
} {
  const comp = areaFromPolyline(
    entity.geometry.vertices,
    entity.geometry.closed,
    entity.id,
    true,
  );
  if (!comp.ok) return { area: Number.NaN, perimeter: Number.NaN };
  return { area: Math.abs(comp.area), perimeter: comp.perimeter };
}

const CID = 'chamfer-test' as EntityId;

function line(
  id: string,
  a: { x: number; y: number },
  b: { x: number; y: number },
  layerId = '0',
): Entity {
  return {
    id: id as EntityId,
    type: 'line',
    layerId,
    visible: true,
    locked: false,
    geometry: { start: { ...a }, end: { ...b } },
    properties: {},
  };
}

function pline(
  id: string,
  verts: Array<{ x: number; y: number }>,
  closed = false,
): Extract<Entity, { type: 'polyline' }> {
  return {
    id: id as EntityId,
    type: 'polyline',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { vertices: verts.map((v) => ({ ...v })), closed },
    properties: {},
  };
}

function rect(
  id: string,
  min: { x: number; y: number },
  max: { x: number; y: number },
): Extract<Entity, { type: 'rectangle' }> {
  return {
    id: id as EntityId,
    type: 'rectangle',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { corner1: { ...min }, corner2: { ...max } },
    properties: {},
  };
}

function distOpts(d1: number, d2: number, trim = true): ChamferOptions {
  return {
    method: 'distance',
    distance1: d1,
    distance2: d2,
    angleDistance: 0,
    angle: 0,
    trim,
    currentLayerId: '0',
  };
}

function angleOpts(d1: number, deg: number, trim = true): ChamferOptions {
  return {
    method: 'angle',
    distance1: 0,
    distance2: 0,
    angleDistance: d1,
    angle: (deg * Math.PI) / 180,
    trim,
    currentLayerId: '0',
  };
}

function approx(a: number, b: number, eps = 1e-6) {
  expect(Math.abs(a - b)).toBeLessThan(eps);
}

function ptEq(
  p: { x: number; y: number },
  q: { x: number; y: number },
  eps = 1e-6,
) {
  approx(p.x, q.x, eps);
  approx(p.y, q.y, eps);
}

describe('chamferEngine — Distance-Distance', () => {
  it('TEST A — equal-distance right angle', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 5 } },
      distOpts(2, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    ptEq(r.geometry.p1, { x: 2, y: 0 });
    ptEq(r.geometry.p2, { x: 0, y: 2 });
    approx(r.geometry.length, Math.sqrt(8));
    expect(r.created).toHaveLength(1);
    expect(r.replacements).toHaveLength(2);
    const t1 = r.replacements.find((e) => e.id === 'l1')!;
    const t2 = r.replacements.find((e) => e.id === 'l2')!;
    expect(t1.type).toBe('line');
    expect(t2.type).toBe('line');
    if (t1.type === 'line') approx(Math.hypot(t1.geometry.end.x - t1.geometry.start.x, t1.geometry.end.y - t1.geometry.start.y), 8);
    if (t2.type === 'line') approx(Math.hypot(t2.geometry.end.x - t2.geometry.start.x, t2.geometry.end.y - t2.geometry.start.y), 8);
  });

  it('TEST B — unequal distances', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 5 } },
      distOpts(3, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    ptEq(r.geometry.p1, { x: 3, y: 0 });
    ptEq(r.geometry.p2, { x: 0, y: 2 });
    approx(r.geometry.length, Math.sqrt(13));
    approx((3 * 2) / 2, 3); // corner triangle area
  });

  it('TEST C — reverse selection order', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l2, worldPoint: { x: 0, y: 5 } },
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      distOpts(3, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    ptEq(r.geometry.p1, { x: 0, y: 3 });
    ptEq(r.geometry.p2, { x: 2, y: 0 });
  });

  it('TEST D — reversed endpoint ordering', () => {
    const l1 = line('l1', { x: 10, y: 0 }, { x: 0, y: 0 });
    const l2 = line('l2', { x: 0, y: 10 }, { x: 0, y: 0 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 5 } },
      distOpts(2, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    ptEq(r.geometry.p1, { x: 2, y: 0 });
    ptEq(r.geometry.p2, { x: 0, y: 2 });
  });

  it('TEST E — four corner combinations', () => {
    const h = line('h', { x: -10, y: 0 }, { x: 10, y: 0 });
    const v = line('v', { x: 0, y: -10 }, { x: 0, y: 10 });
    const cases: Array<{
      p1: { x: number; y: number };
      p2: { x: number; y: number };
      e1: { x: number; y: number };
      e2: { x: number; y: number };
    }> = [
      { p1: { x: 5, y: 0 }, p2: { x: 0, y: 5 }, e1: { x: 2, y: 0 }, e2: { x: 0, y: 2 } },
      { p1: { x: -5, y: 0 }, p2: { x: 0, y: 5 }, e1: { x: -2, y: 0 }, e2: { x: 0, y: 2 } },
      { p1: { x: 5, y: 0 }, p2: { x: 0, y: -5 }, e1: { x: 2, y: 0 }, e2: { x: 0, y: -2 } },
      { p1: { x: -5, y: 0 }, p2: { x: 0, y: -5 }, e1: { x: -2, y: 0 }, e2: { x: 0, y: -2 } },
    ];
    for (const c of cases) {
      const r = computeChamfer(
        { entity: h, worldPoint: c.p1 },
        { entity: v, worldPoint: c.p2 },
        distOpts(2, 2),
        CID,
      );
      expect(r.ok).toBe(true);
      if (!r.ok || !r.geometry) return;
      ptEq(r.geometry.p1, c.e1);
      ptEq(r.geometry.p2, c.e2);
    }
  });
});

describe('chamferEngine — non-right angles', () => {
  it('TEST F — 60-degree included angle', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 5, y: 5 * Math.sqrt(3) });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 2.5, y: 2.5 * Math.sqrt(3) } },
      distOpts(2, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    ptEq(r.geometry.p1, { x: 2, y: 0 });
    ptEq(r.geometry.p2, { x: 1, y: Math.sqrt(3) });
    approx(r.geometry.length, 2);
  });

  it('TEST G — 120-degree included angle', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const ang = (120 * Math.PI) / 180;
    const l2 = line('l2', { x: 0, y: 0 }, { x: 10 * Math.cos(ang), y: 10 * Math.sin(ang) });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 5 * Math.cos(ang), y: 5 * Math.sin(ang) } },
      distOpts(2, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    approx(r.geometry.length, Math.sqrt(12));
  });

  it('TEST J — near-parallel rejection', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 1 }, { x: 10, y: 1.0000001 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 5, y: 1 } },
      distOpts(1, 1),
      CID,
    );
    // Either parallel reject or unstable extension reject
    expect(r.ok).toBe(false);
  });
});

describe('chamferEngine — Distance-Angle', () => {
  it('TEST K — right-angle 3ft / 30deg', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 5 } },
      angleOpts(3, 30),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    approx(r.geometry.d2, Math.sqrt(3));
    approx(r.geometry.length, 2 * Math.sqrt(3));
    approx(r.geometry.chamferAngle ?? -1, Math.PI / 6, 1e-3);
  });

  it('TEST L — right-angle 2ft / 45deg', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 5 } },
      angleOpts(2, 45),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    approx(r.geometry.d2, 2);
  });

  it('TEST M — 60deg corner, 3ft / 30deg', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 5, y: 5 * Math.sqrt(3) });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 2.5, y: 2.5 * Math.sqrt(3) } },
      angleOpts(3, 30),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    approx(r.geometry.d2, 1.5);
    approx(r.geometry.length, (3 * Math.sqrt(3)) / 2);
  });

  it('TEST N — invalid 120deg + 60deg', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const ang = (120 * Math.PI) / 180;
    const l2 = line('l2', { x: 0, y: 0 }, { x: 10 * Math.cos(ang), y: 10 * Math.sin(ang) });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 5 * Math.cos(ang), y: 5 * Math.sin(ang) } },
      angleOpts(2, 60),
      CID,
    );
    expect(r.ok).toBe(false);
  });

  it('TEST O — negative angle rejected via NaN path', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 5 } },
      { ...angleOpts(2, 30), angle: -0.1 },
      CID,
    );
    expect(r.ok).toBe(false);
  });

  it('TEST P — angle method zero/zero sharp', () => {
    const l1 = line('l1', { x: 4, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 4 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 7, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 7 } },
      angleOpts(0, 0),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.geometry?.sharp).toBe(true);
    expect(r.created).toHaveLength(0);
    expect(r.replacements).toHaveLength(2);
  });
});

describe('chamferEngine — trim / extend / no-trim', () => {
  it('TEST Q — gapped lines extend', () => {
    const l1 = line('l1', { x: 4, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 4 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 7, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 7 } },
      distOpts(2, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok || !r.geometry) return;
    ptEq(r.geometry.p1, { x: 2, y: 0 });
    ptEq(r.geometry.p2, { x: 0, y: 2 });
  });

  it('TEST R — zero distance gapped', () => {
    const l1 = line('l1', { x: 4, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 4 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 7, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 7 } },
      distOpts(0, 0),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.created).toHaveLength(0);
    expect(r.geometry?.sharp).toBe(true);
  });

  it('TEST S — No Trim leaves sources unchanged', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 0 }, { x: 0, y: 10 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 0, y: 5 } },
      distOpts(2, 2, false),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.replacements).toHaveLength(0);
    expect(r.created).toHaveLength(1);
    expect(r.hideEntityIds).toHaveLength(0);
  });

  it('TEST U — parallel rejection', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const l2 = line('l2', { x: 0, y: 2 }, { x: 10, y: 2 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 5, y: 0 } },
      { entity: l2, worldPoint: { x: 5, y: 2 } },
      distOpts(1, 1),
      CID,
    );
    expect(r.ok).toBe(false);
  });

  it('TEST V — collinear rejection', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 5, y: 0 });
    const l2 = line('l2', { x: 6, y: 0 }, { x: 10, y: 0 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 2, y: 0 } },
      { entity: l2, worldPoint: { x: 8, y: 0 } },
      distOpts(1, 1),
      CID,
    );
    expect(r.ok).toBe(false);
  });

  it('TEST W — same source twice rejected', () => {
    const l1 = line('l1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const r = computeChamfer(
      { entity: l1, worldPoint: { x: 2, y: 0 } },
      { entity: l1, worldPoint: { x: 8, y: 0 } },
      distOpts(1, 1),
      CID,
    );
    expect(r.ok).toBe(false);
  });
});

describe('chamferEngine — polyline', () => {
  it('TEST X — single corner', () => {
    const p = pline('p', [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ]);
    const r = computeChamfer(
      { entity: p, worldPoint: { x: 5, y: 0 }, segmentIndex: 0 },
      { entity: p, worldPoint: { x: 10, y: 5 }, segmentIndex: 1 },
      distOpts(2, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = r.replacements[0];
    expect(out?.type).toBe('polyline');
    if (out?.type !== 'polyline') return;
    expect(out.geometry.closed).toBe(false);
    expect(out.geometry.vertices).toHaveLength(4);
    ptEq(out.geometry.vertices[0]!, { x: 0, y: 0 });
    ptEq(out.geometry.vertices[1]!, { x: 8, y: 0 });
    ptEq(out.geometry.vertices[2]!, { x: 10, y: 2 });
    ptEq(out.geometry.vertices[3]!, { x: 10, y: 10 });
  });

  it('TEST Y — entire closed rectangle polyline', () => {
    const p = pline(
      'p',
      [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 15 },
        { x: 0, y: 15 },
      ],
      true,
    );
    const r = chamferPolylineAll(p, distOpts(2, 2));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = r.replacements[0];
    expect(out?.type).toBe('polyline');
    if (out?.type !== 'polyline') return;
    expect(out.geometry.closed).toBe(true);
    expect(out.geometry.vertices).toHaveLength(8);
    const area = polyArea(out);
    approx(area.area, 292);
    approx(area.perimeter, 70 - 16 + 8 * Math.SQRT2, 1e-6);
  });

  it('TEST Z — entire open polyline preserves terminals', () => {
    const p = pline('p', [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]);
    const r = chamferPolylineAll(p, distOpts(1, 1));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = r.replacements[0];
    if (out?.type !== 'polyline') return;
    expect(out.geometry.closed).toBe(false);
    ptEq(out.geometry.vertices[0]!, { x: 0, y: 0 });
    ptEq(out.geometry.vertices[out.geometry.vertices.length - 1]!, {
      x: 0,
      y: 10,
    });
  });

  it('TEST AB — short segment skipped', () => {
    // Mix of long and short edges: only corners with enough length apply.
    const p = pline(
      'p',
      [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 10 },
        { x: 19, y: 10 },
        { x: 19, y: 0.5 },
        { x: 0, y: 0.5 },
      ],
      true,
    );
    const r = chamferPolylineAll(p, distOpts(2, 2));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((r.skippedCorners?.length ?? 0) > 0).toBe(true);
  });

  it('TEST AE — No Trim entire polyline', () => {
    const p = pline(
      'p',
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
      ],
      true,
    );
    const r = chamferPolylineAll(p, distOpts(1, 1, false));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.replacements).toHaveLength(0);
    expect(r.created.length).toBeGreaterThan(0);
  });

  it('TEST AG — close open polyline', () => {
    const p = pline('p', [
      { x: 0, y: 2 },
      { x: 0, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 0 },
      { x: 2, y: 0 },
    ]);
    const r = computeChamfer(
      { entity: p, worldPoint: { x: 0, y: 6 }, segmentIndex: 0 },
      { entity: p, worldPoint: { x: 6, y: 0 }, segmentIndex: 3 },
      distOpts(2, 2),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = r.replacements[0];
    expect(out?.type).toBe('polyline');
    if (out?.type !== 'polyline') return;
    expect(out.geometry.closed).toBe(true);
    const area = polyArea(out);
    approx(area.area, 98);
    approx(area.perimeter, 36 + Math.sqrt(8), 1e-6);
  });
});

describe('chamferEngine — rectangle conversion', () => {
  it('TEST AI — requires confirmation then converts', () => {
    const r0 = rect('r', { x: 0, y: 0 }, { x: 20, y: 15 });
    const preview = chamferRectangleAll(r0, distOpts(2, 2));
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.requiresRectangleConversion).toBe(true);
    expect(preview.replacements).toHaveLength(0);

    const commit = chamferRectangleAll(r0, {
      ...distOpts(2, 2),
      allowRectangleConversion: true,
    });
    expect(commit.ok).toBe(true);
    if (!commit.ok) return;
    expect(commit.requiresRectangleConversion).toBeFalsy();
    const out = commit.replacements[0];
    expect(out?.type).toBe('polyline');
    if (out?.type !== 'polyline') return;
    expect(out.geometry.vertices).toHaveLength(8);
    const area = polyArea(out);
    approx(area.area, 292);
  });

  it('TEST 7C — single corner 60×40 plot at 5×5 requires confirm then 5 verts', () => {
    const r0 = rect('plot', { x: 0, y: 0 }, { x: 60, y: 40 });
    const preview = computeChamfer(
      { entity: r0, worldPoint: { x: 60, y: 20 }, segmentIndex: 1 },
      { entity: r0, worldPoint: { x: 30, y: 40 }, segmentIndex: 2 },
      distOpts(5, 5),
      CID,
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.requiresRectangleConversion).toBe(true);
    expect(preview.replacements).toHaveLength(0);
    expect(preview.previewEntities.length).toBeGreaterThan(0);

    const commit = computeChamfer(
      { entity: r0, worldPoint: { x: 60, y: 20 }, segmentIndex: 1 },
      { entity: r0, worldPoint: { x: 30, y: 40 }, segmentIndex: 2 },
      { ...distOpts(5, 5), allowRectangleConversion: true },
      CID,
    );
    expect(commit.ok).toBe(true);
    if (!commit.ok) return;
    expect(commit.requiresRectangleConversion).toBeFalsy();
    const out = commit.replacements[0];
    expect(out?.type).toBe('polyline');
    if (out?.type !== 'polyline') return;
    expect(out.id).toBe(r0.id);
    expect(out.geometry.closed).toBe(true);
    expect(out.geometry.vertices).toHaveLength(5);
    const area = polyArea(out);
    approx(area.area, 2387.5);
    approx(area.perimeter, 200 - 10 + Math.sqrt(50), 1e-6);
    approx(commit.geometry?.length ?? 0, Math.sqrt(50), 1e-6);
  });

  it('TEST 7C — No Trim rectangle corner leaves rectangle unchanged', () => {
    const r0 = rect('r', { x: 0, y: 0 }, { x: 60, y: 40 });
    const r = computeChamfer(
      { entity: r0, worldPoint: { x: 60, y: 20 } },
      { entity: r0, worldPoint: { x: 30, y: 40 } },
      distOpts(5, 5, false),
      CID,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.requiresRectangleConversion).toBeFalsy();
    expect(r.replacements).toHaveLength(0);
    expect(r.created).toHaveLength(1);
    expect(r.created[0]?.type).toBe('line');
  });
});

describe('chamferEngine — validation helpers', () => {
  it('default settings match Autodesk initials', () => {
    expect(defaultChamferSettings()).toEqual({
      chamferA: 0,
      chamferB: 0,
      chamferC: 0,
      chamferD: 0,
      chamMode: 0,
      filletTrim: true,
    });
  });

  it('validateChamferResult rejects failed payloads', () => {
    expect(validateChamferResult({ ok: false, reason: 'x' })).toBe(false);
  });

  it('rejects circle sources', () => {
    const c: Entity = {
      id: 'c' as EntityId,
      type: 'circle',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: { center: { x: 0, y: 0 }, radius: 5 },
      properties: {},
    };
    const l = line('l', { x: 0, y: 0 }, { x: 10, y: 0 });
    const r = computeChamfer(
      { entity: c, worldPoint: { x: 5, y: 0 } },
      { entity: l, worldPoint: { x: 5, y: 0 } },
      distOpts(1, 1),
      CID,
    );
    expect(r.ok).toBe(false);
  });
});
