import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  type ArcEntity,
  type DrawingDocument,
  type LineEntity,
  type RectangleEntity,
  type WallEntity,
} from '@ratecad/core';
import { ccwSweep, pointOnCircle } from './arc.js';
import { circularArcLength } from './areaEngine.js';
import { findBoundaryAtPoint } from './boundaryEngine.js';
import { distance } from './math.js';
import {
  computeOffset,
  OFFSET_MITER_LIMIT,
  resolveThroughDistance,
} from './offsetEngine.js';

const props = {
  color: '#ffffff',
  lineweight: 0.25,
  linetype: 'Continuous',
} as LineEntity['properties'];

function emptyDoc(): DrawingDocument {
  return createEmptyDocument('stage6c');
}

describe('Stage 6C — rounded boundary integrity', () => {
  it('10×10 outward round offset area/perimeter oracle', () => {
    const source: RectangleEntity = {
      id: 'rect-round',
      type: 'rectangle',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: { corner1: { x: 0, y: 0 }, corner2: { x: 10, y: 10 } },
      properties: props,
    };
    const result = computeOffset({
      source,
      mode: 'distance',
      distance: 2,
      sideOrThroughPoint: { x: -1, y: 5 },
      gapType: 1,
      newIds: Array.from({ length: 8 }, (_, i) => `out-${i}`),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entities).toHaveLength(8);
    const lines = result.entities.filter((e) => e.type === 'line');
    const arcs = result.entities.filter((e) => e.type === 'arc');
    expect(lines).toHaveLength(4);
    expect(arcs).toHaveLength(4);
    expect(arcs.every((a) => a.type === 'arc' && a.geometry.radius === 2)).toBe(
      true,
    );

    for (const arc of arcs) {
      if (arc.type !== 'arc') continue;
      const start = pointOnCircle(
        arc.geometry.center,
        arc.geometry.radius,
        arc.geometry.startAngle,
      );
      const end = pointOnCircle(
        arc.geometry.center,
        arc.geometry.radius,
        arc.geometry.endAngle,
      );
      const nearStart = lines.some(
        (l) =>
          l.type === 'line' &&
          (distance(l.geometry.start, start) < 1e-6 ||
            distance(l.geometry.end, start) < 1e-6),
      );
      const nearEnd = lines.some(
        (l) =>
          l.type === 'line' &&
          (distance(l.geometry.start, end) < 1e-6 ||
            distance(l.geometry.end, end) < 1e-6),
      );
      expect(nearStart && nearEnd).toBe(true);
      expect(ccwSweep(arc.geometry.startAngle, arc.geometry.endAngle)).toBeCloseTo(
        Math.PI / 2,
        6,
      );
    }

    const doc: DrawingDocument = {
      ...emptyDoc(),
      entities: result.entities,
    };
    const hit = findBoundaryAtPoint(doc, { x: 0, y: 0 });
    expect(hit.ok).toBe(true);
    if (!hit.ok) return;
    expect(hit.area).toBeCloseTo(100 + 40 * 2 + Math.PI * 4, 5);
    expect(hit.perimeter).toBeCloseTo(40 + 4 * Math.PI, 5);

    const nested: DrawingDocument = {
      ...emptyDoc(),
      entities: [source, ...result.entities],
    };
    const nestedHit = findBoundaryAtPoint(nested, { x: -1.5, y: 5 });
    expect(nestedHit.ok).toBe(true);
  });
});

describe('Stage 6C — ARC OFFSET integrity', () => {
  it('preserves sweep/center for outward and inward arcs', () => {
    const cases: Array<{ sa: number; ea: number; label: string }> = [
      { sa: 0, ea: Math.PI / 2, label: '90deg' },
      { sa: 0, ea: Math.PI, label: 'semi' },
      { sa: 0, ea: (3 * Math.PI) / 2, label: 'major' },
      { sa: -0.2, ea: 0.2, label: 'cross0' },
    ];
    for (const c of cases) {
      const source: ArcEntity = {
        id: `arc-${c.label}`,
        type: 'arc',
        layerId: '0',
        visible: true,
        locked: false,
        geometry: {
          center: { x: 0, y: 0 },
          radius: 5,
          startAngle: c.sa,
          endAngle: c.ea,
        },
        properties: props,
        metadata: {
          arcDrawn: {
            from: pointOnCircle({ x: 0, y: 0 }, 5, c.sa),
            to: pointOnCircle({ x: 0, y: 0 }, 5, c.ea),
            drawnCcw: true,
          },
        },
      };
      const out = computeOffset({
        source,
        mode: 'distance',
        distance: 2,
        sideOrThroughPoint: { x: 10, y: 0 },
      });
      expect(out.ok, c.label).toBe(true);
      if (!out.ok) return;
      const a = out.entities[0] as ArcEntity;
      expect(a.geometry.radius).toBeCloseTo(7);
      expect(a.geometry.center).toEqual({ x: 0, y: 0 });
      expect(ccwSweep(a.geometry.startAngle, a.geometry.endAngle)).toBeCloseTo(
        ccwSweep(c.sa, c.ea),
      );
      const meta = a.metadata?.arcDrawn as
        | { from: { x: number; y: number }; to: { x: number; y: number } }
        | undefined;
      expect(meta).toBeTruthy();
      if (meta) {
        expect(distance(a.geometry.center, meta.from)).toBeCloseTo(7);
        expect(distance(a.geometry.center, meta.to)).toBeCloseTo(7);
      }
      expect(circularArcLength(7, ccwSweep(c.sa, c.ea))).toBeCloseTo(
        7 * ccwSweep(c.sa, c.ea),
      );

      const inn = computeOffset({
        source,
        mode: 'distance',
        distance: 2,
        sideOrThroughPoint: { x: 0, y: 0 },
      });
      expect(inn.ok, c.label).toBe(true);
      if (inn.ok) {
        expect((inn.entities[0] as ArcEntity).geometry.radius).toBeCloseTo(3);
      }
    }
  });

  it('rejects inward collapse equal to radius', () => {
    const source: ArcEntity = {
      id: 'arc-collapse',
      type: 'arc',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: {
        center: { x: 0, y: 0 },
        radius: 5,
        startAngle: 0,
        endAngle: Math.PI,
      },
      properties: props,
    };
    const result = computeOffset({
      source,
      mode: 'distance',
      distance: 5,
      sideOrThroughPoint: { x: 0, y: 0 },
    });
    expect(result.ok).toBe(false);
  });

  it('rejects through point outside finite arc domain', () => {
    const source: ArcEntity = {
      id: 'arc-through',
      type: 'arc',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: {
        center: { x: 0, y: 0 },
        radius: 5,
        startAngle: 0,
        endAngle: Math.PI / 2,
      },
      properties: props,
    };
    const outside = resolveThroughDistance(source, { x: -6, y: 0 });
    expect(outside.ok).toBe(false);
    const inside = resolveThroughDistance(source, { x: 4, y: 4 });
    expect(inside.ok).toBe(true);
  });
});

describe('Stage 6C — Through finite LINE domain', () => {
  it('accepts through on finite segment span and rejects outside', () => {
    const line: LineEntity = {
      id: 'line-1',
      type: 'line',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      properties: props,
    };
    expect(resolveThroughDistance(line, { x: 5, y: 4 }).ok).toBe(true);
    expect(resolveThroughDistance(line, { x: 15, y: 4 }).ok).toBe(false);
    const result = computeOffset({
      source: line,
      mode: 'through',
      sideOrThroughPoint: { x: 5, y: 4 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const out = result.entities[0] as LineEntity;
    expect(out.geometry.start.y).toBeCloseTo(4);
    expect(out.geometry.end.y).toBeCloseTo(4);
  });
});

describe('Stage 6C — native wall centerline OFFSET', () => {
  it('creates independent wall with preserved thickness', () => {
    const thickness = 230 / 304.8;
    const wall: WallEntity = {
      id: 'wall-1',
      type: 'wall',
      layerId: 'walls',
      visible: true,
      locked: false,
      geometry: {
        start: { x: 0, y: 0 },
        end: { x: 15, y: 0 },
        thickness,
        height: 10,
        justification: 'center',
      },
      properties: { material: 'Generic', wallType: 'standard' },
    };
    const result = computeOffset({
      source: wall,
      mode: 'distance',
      distance: 5,
      sideOrThroughPoint: { x: 7.5, y: 1 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const created = result.entities[0] as WallEntity;
    expect(created.type).toBe('wall');
    expect(created.id).not.toBe(wall.id);
    expect(created.geometry.thickness).toBeCloseTo(thickness);
    expect(distance(created.geometry.start, created.geometry.end)).toBeCloseTo(15);
    expect(created.geometry.start.y).toBeCloseTo(5);
  });
});

describe('Stage 6C — chamfer numerical verification', () => {
  it('exterior chamfer endpoints match analytic coordinates', () => {
    const poly = {
      id: 'poly-l',
      type: 'polyline' as const,
      layerId: '0',
      visible: true,
      locked: false,
      geometry: {
        vertices: [
          { x: 0, y: 10 },
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        closed: false,
      },
      properties: props,
    };
    const result = computeOffset({
      source: poly,
      mode: 'distance',
      distance: 2,
      sideOrThroughPoint: { x: -1, y: -1 },
      gapType: 2,
      sourcePick: { x: 0, y: 5 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const verts = (
      result.entities[0] as { geometry: { vertices: Array<{ x: number; y: number }> } }
    ).geometry.vertices;
    // Chamfer endpoints: (-2, 2-2√2) and (2-2√2, -2) ≡ (-2,-0.8284), (-0.8284,-2).
    const expectedA = { x: -2, y: 2 - 2 * Math.SQRT2 };
    const expectedB = { x: 2 - 2 * Math.SQRT2, y: -2 };
    const foundA = verts.some((v) => distance(v, expectedA) < 1e-6);
    const foundB = verts.some((v) => distance(v, expectedB) < 1e-6);
    expect(foundA && foundB).toBe(true);
    const chamferDist = Math.abs(0 + 0 + 2 * Math.SQRT2) / Math.SQRT2;
    expect(chamferDist).toBeCloseTo(2, 10);
  });
});

describe('Stage 6C — miter limit documentation', () => {
  it('exports dimensionless RateCAD miter limit 10', () => {
    expect(OFFSET_MITER_LIMIT).toBe(10);
  });
});

describe('Stage 6D — AREA / Boundary Engine regression', () => {
  it('preserves straight closed rectangle AREA Pick Inside', () => {
    const rect: RectangleEntity = {
      id: 'area-rect',
      type: 'rectangle',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: { corner1: { x: 0, y: 0 }, corner2: { x: 20, y: 15 } },
      properties: props,
    };
    const doc = { ...emptyDoc(), entities: [rect] };
    const hit = findBoundaryAtPoint(doc, { x: 5, y: 5 });
    expect(hit.ok).toBe(true);
    if (!hit.ok) return;
    expect(hit.area).toBeCloseTo(300, 6);
  });

  it('preserves semicircle + chord AREA Pick Inside', () => {
    const arc: ArcEntity = {
      id: 'arc-semi',
      type: 'arc',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: {
        center: { x: 5, y: 0 },
        radius: 5,
        startAngle: 0,
        endAngle: Math.PI,
      },
      properties: props,
    };
    const line: LineEntity = {
      id: 'line-dia',
      type: 'line',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      properties: props,
    };
    const doc = { ...emptyDoc(), entities: [arc, line] };
    const hit = findBoundaryAtPoint(doc, { x: 5, y: 2 });
    expect(hit.ok).toBe(true);
    if (!hit.ok) return;
    expect(hit.area).toBeCloseTo(39.2699081699, 6);
  });
});
