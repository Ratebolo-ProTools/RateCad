import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  createEntityId,
  type ArcEntity,
  type BlockReferenceEntity,
  type CircleEntity,
  type Entity,
  type LineEntity,
  type PolylineEntity,
  type RectangleEntity,
  type TextEntity,
  type WallEntity,
} from '@ratecad/core';
import { parseLength } from './unitEngine.js';
import { polygonArea } from './rooms.js';
import { distance } from './math.js';
import {
  accumulateRegionTargets,
  accumulateWindowTargets,
  applyStretch,
  classifyEntityForStretch,
  isZeroDisplacement,
  markWholeObjectTargets,
  pointInStretchRegion,
  validateCrossingPolygon,
} from './stretchEngine.js';
import { solveThreePointArc } from './arcSolver.js';

const props = {} as LineEntity['properties'];

function line(start: { x: number; y: number }, end: { x: number; y: number }): LineEntity {
  return {
    id: createEntityId('line'),
    type: 'line',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { start, end },
    properties: props,
  };
}

function rect(
  corner1: { x: number; y: number },
  corner2: { x: number; y: number },
): RectangleEntity {
  return {
    id: createEntityId('rect'),
    type: 'rectangle',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { corner1, corner2 },
    properties: props,
  };
}

function pline(
  vertices: Array<{ x: number; y: number }>,
  closed = true,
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

function circle(center: { x: number; y: number }, radius: number): CircleEntity {
  return {
    id: createEntityId('circle'),
    type: 'circle',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { center, radius },
    properties: props,
  };
}

function arcEntity(
  center: { x: number; y: number },
  radius: number,
  startAngle: number,
  endAngle: number,
): ArcEntity {
  return {
    id: createEntityId('arc'),
    type: 'arc',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { center, radius, startAngle, endAngle },
    properties: props,
  };
}

describe('stretchEngine', () => {
  it('TEST A — line end only', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const result = applyStretch([e], [{ entityId: e.id, mode: 'partial', points: ['end'] }], {
      x: 5,
      y: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as LineEntity;
    expect(next.geometry.start).toEqual({ x: 0, y: 0 });
    expect(next.geometry.end.x).toBeCloseTo(15);
    expect(distance(next.geometry.start, next.geometry.end)).toBeCloseTo(15);
  });

  it('TEST B — diagonal line end', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const result = applyStretch([e], [{ entityId: e.id, mode: 'partial', points: ['end'] }], {
      x: 2,
      y: 5,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as LineEntity;
    expect(next.geometry.start).toEqual({ x: 0, y: 0 });
    expect(next.geometry.end).toEqual({ x: 12, y: 5 });
    expect(distance(next.geometry.start, next.geometry.end)).toBeCloseTo(13);
  });

  it('TEST C — both endpoints (translate)', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'partial', points: ['start', 'end'] }],
      { x: 5, y: 4 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as LineEntity;
    expect(next.geometry.start).toEqual({ x: 5, y: 4 });
    expect(next.geometry.end).toEqual({ x: 15, y: 4 });
    expect(distance(next.geometry.start, next.geometry.end)).toBeCloseTo(10);
  });

  it('TEST D — crossing without endpoints leaves line unchanged', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const region = {
      kind: 'rect' as const,
      min: { x: 4, y: -1 },
      max: { x: 6, y: 1 },
    };
    const cls = classifyEntityForStretch(e, region);
    expect(cls.mode).toBe('none');
    const targets = accumulateRegionTargets([e], region);
    expect(targets).toHaveLength(0);
  });

  it('TEST E — rectangle right side', () => {
    const e = rect({ x: 0, y: 0 }, { x: 15, y: 12 });
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'partial', points: ['c10', 'c11'] }],
      { x: 5, y: 0 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as RectangleEntity;
    expect(next.geometry.corner1).toEqual({ x: 0, y: 0 });
    expect(next.geometry.corner2.x).toBeCloseTo(20);
    expect(next.geometry.corner2.y).toBeCloseTo(12);
    const w = next.geometry.corner2.x - next.geometry.corner1.x;
    const h = next.geometry.corner2.y - next.geometry.corner1.y;
    expect(w * h).toBeCloseTo(240);
    expect(2 * (w + h)).toBeCloseTo(64);
  });

  describe('rectangle fixed-vertex integrity', () => {
    const base = () => rect({ x: 0, y: 0 }, { x: 10, y: 10 });

    it('1 — right side horizontally', () => {
      const e = base();
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c10', 'c11'] }],
        { x: 5, y: 0 },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const next = result.entities[0] as RectangleEntity;
      expect(next.geometry.corner1).toEqual({ x: 0, y: 0 });
      expect(next.geometry.corner2).toEqual({ x: 15, y: 10 });
    });

    it('2 — left side horizontally', () => {
      const e = base();
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c00', 'c01'] }],
        { x: -3, y: 0 },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const next = result.entities[0] as RectangleEntity;
      expect(next.geometry.corner1).toEqual({ x: -3, y: 0 });
      expect(next.geometry.corner2).toEqual({ x: 10, y: 10 });
    });

    it('3 — top side vertically', () => {
      const e = base();
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c01', 'c11'] }],
        { x: 0, y: 4 },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const next = result.entities[0] as RectangleEntity;
      expect(next.geometry.corner1).toEqual({ x: 0, y: 0 });
      expect(next.geometry.corner2).toEqual({ x: 10, y: 14 });
    });

    it('4 — bottom side vertically', () => {
      const e = base();
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c00', 'c10'] }],
        { x: 0, y: -2 },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const next = result.entities[0] as RectangleEntity;
      expect(next.geometry.corner1).toEqual({ x: 0, y: -2 });
      expect(next.geometry.corner2).toEqual({ x: 10, y: 10 });
    });

    it('5 — all corners translated together', () => {
      const e = base();
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'whole', points: [] }],
        { x: 5, y: -3 },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const next = result.entities[0] as RectangleEntity;
      expect(next.geometry.corner1).toEqual({ x: 5, y: -3 });
      expect(next.geometry.corner2).toEqual({ x: 15, y: 7 });
    });

    it('6 — negative displacement on right side', () => {
      const e = base();
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c10', 'c11'] }],
        { x: -2, y: 0 },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const next = result.entities[0] as RectangleEntity;
      expect(next.geometry.corner1).toEqual({ x: 0, y: 0 });
      expect(next.geometry.corner2).toEqual({ x: 8, y: 10 });
    });

    it('7 — invalid collapse rejected', () => {
      const e = base();
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c10', 'c11'] }],
        { x: -10, y: 0 },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toMatch(/collapse/i);
    });

    it('8 — unsupported single-corner displacement rejected; unselected corners stay fixed', () => {
      const e = base();
      const original = structuredClone(e);
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c11'] }],
        { x: 5, y: 0 },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toMatch(/Rectangle STRETCH rejected/i);
      expect(result.error).toMatch(/unselected|Single-corner|axis-aligned/i);
      // Snapshot entity unchanged (engine does not mutate inputs)
      expect(e).toEqual(original);
      expect(e.geometry.corner1).toEqual({ x: 0, y: 0 });
      expect(e.geometry.corner2).toEqual({ x: 10, y: 10 });
    });

    it('8b — unsupported diagonal / non-horizontal side move rejected', () => {
      const e = base();
      const diagonal = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c00', 'c11'] }],
        { x: 5, y: 5 },
      );
      expect(diagonal.ok).toBe(false);
      const skewed = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['c10', 'c11'] }],
        { x: 5, y: 2 },
      );
      expect(skewed.ok).toBe(false);
      if (!skewed.ok) expect(skewed.error).toMatch(/horizontal/i);
    });

    it('closed polyline still allows single-corner stretch', () => {
      const e = pline([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
      ]);
      const result = applyStretch(
        [e],
        [{ entityId: e.id, mode: 'partial', points: ['v2'] }],
        { x: 5, y: 0 },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const next = result.entities[0] as PolylineEntity;
      expect(next.geometry.vertices[0]).toEqual({ x: 0, y: 0 });
      expect(next.geometry.vertices[1]).toEqual({ x: 10, y: 0 });
      expect(next.geometry.vertices[2]).toEqual({ x: 15, y: 10 });
      expect(next.geometry.vertices[3]).toEqual({ x: 0, y: 10 });
    });
  });

  it('TEST F — single corner polyline', () => {
    const e = pline([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]);
    const result = applyStretch([e], [{ entityId: e.id, mode: 'partial', points: ['v2'] }], {
      x: 5,
      y: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as PolylineEntity;
    expect(next.geometry.vertices[0]).toEqual({ x: 0, y: 0 });
    expect(next.geometry.vertices[1]).toEqual({ x: 10, y: 0 });
    expect(next.geometry.vertices[2]).toEqual({ x: 15, y: 10 });
    expect(next.geometry.vertices[3]).toEqual({ x: 0, y: 10 });
    expect(next.geometry.closed).toBe(true);
    expect(polygonArea(next.geometry.vertices)).toBeCloseTo(125);
  });

  it('TEST G — circle center inside', () => {
    const e = circle({ x: 5, y: 5 }, 2);
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'partial', points: ['center'] }],
      { x: 3, y: 4 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as CircleEntity;
    expect(next.geometry.center).toEqual({ x: 8, y: 9 });
    expect(next.geometry.radius).toBe(2);
  });

  it('TEST H — circle circumference only', () => {
    const e = circle({ x: 5, y: 5 }, 2);
    const region = {
      kind: 'rect' as const,
      min: { x: 6.5, y: 4.5 },
      max: { x: 7.5, y: 5.5 },
    };
    const cls = classifyEntityForStretch(e, region);
    expect(cls.mode).toBe('none');
  });

  it('TEST I — block insertion', () => {
    const e: BlockReferenceEntity = {
      id: createEntityId('block'),
      type: 'block',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: {
        definitionId: 'def-1',
        position: { x: 10, y: 10 },
        scaleX: 1,
        scaleY: 1,
        rotation: Math.PI / 4,
      },
      properties: props,
    };
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'partial', points: ['insertion'] }],
      { x: 2, y: -3 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as BlockReferenceEntity;
    expect(next.geometry.position).toEqual({ x: 12, y: 7 });
    expect(next.geometry.rotation).toBeCloseTo(Math.PI / 4);
    expect(next.geometry.scaleX).toBe(1);
    expect(next.geometry.definitionId).toBe('def-1');
  });

  it('TEST J — arc whole translation', () => {
    const e = arcEntity({ x: 0, y: 0 }, 5, 0, Math.PI / 2);
    const result = applyStretch([e], [{ entityId: e.id, mode: 'whole', points: [] }], {
      x: 3,
      y: 4,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as ArcEntity;
    expect(next.geometry.center).toEqual({ x: 3, y: 4 });
    expect(next.geometry.radius).toBe(5);
    expect(next.geometry.startAngle).toBeCloseTo(0);
    expect(next.geometry.endAngle).toBeCloseTo(Math.PI / 2);
  });

  it('TEST K — arc partial three-point reconstruction', () => {
    const start = { x: 0, y: 0 };
    const mid = { x: 5, y: 5 };
    const end = { x: 10, y: 0 };
    const solved = solveThreePointArc(start, mid, end);
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;
    const e: ArcEntity = {
      ...arcEntity(
        solved.center,
        solved.radius,
        solved.startAngle,
        solved.endAngle,
      ),
      metadata: {
        arcDrawn: {
          from: solved.from,
          to: solved.to,
          drawnCcw: solved.drawnCcw,
        },
      },
    };
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'partial', points: ['arcEnd'] }],
      { x: 5, y: 0 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as ArcEntity;
    expect(next.geometry.center.x).toBeCloseTo(7.5);
    expect(next.geometry.center.y).toBeCloseTo(-2.5);
    expect(next.geometry.radius).toBeCloseTo(Math.sqrt(62.5), 6);
  });

  it('TEST L — duplicate selection moves once', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const r1 = {
      kind: 'rect' as const,
      min: { x: 8, y: -1 },
      max: { x: 12, y: 1 },
    };
    const r2 = {
      kind: 'rect' as const,
      min: { x: 9, y: -2 },
      max: { x: 11, y: 2 },
    };
    let targets = accumulateRegionTargets([e], r1);
    targets = accumulateRegionTargets([e], r2, targets);
    expect(targets).toHaveLength(1);
    expect(targets[0]!.points).toEqual(['end']);
    const result = applyStretch([e], targets, { x: 5, y: 0 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as LineEntity;
    expect(next.geometry.end.x).toBeCloseTo(15);
  });

  it('TEST M — concave crossing polygon', () => {
    // C-shaped polygon; point in bbox but outside polygon
    const poly = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 6, y: 10 },
      { x: 6, y: 4 },
      { x: 4, y: 4 },
      { x: 4, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(validateCrossingPolygon(poly).ok).toBe(true);
    const insideCorner = { x: 1, y: 1 };
    const bboxOnly = { x: 5, y: 7 }; // inside bbox of poly, in the C notch
    expect(
      pointInStretchRegion(insideCorner, { kind: 'polygon', vertices: poly }),
    ).toBe(true);
    expect(
      pointInStretchRegion(bboxOnly, { kind: 'polygon', vertices: poly }),
    ).toBe(false);
  });

  it('TEST N — invalid collapsed line rejected', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'partial', points: ['end'] }],
      { x: -10, y: 0 },
    );
    expect(result.ok).toBe(false);
  });

  it('TEST O — zero displacement', () => {
    expect(isZeroDisplacement({ x: 0, y: 0 })).toBe(true);
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'whole', points: [] }],
      { x: 0, y: 0 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.affectedIds).toHaveLength(0);
  });

  it('TEST P — locked entity skipped', () => {
    const e = { ...line({ x: 0, y: 0 }, { x: 10, y: 0 }), locked: true };
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'whole', points: [] }],
      { x: 5, y: 0 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.affectedIds).toHaveLength(0);
    expect(result.skipped[0]?.reason).toMatch(/Locked/i);
  });

  it('TEST Q — unit conversion 500 mm → feet', () => {
    const parsed = parseLength('500mm', 'ft', 'ft');
    expect(parsed).not.toBeNull();
    expect(parsed!.worldValue).toBeCloseTo(1.6404199475, 9);
  });

  it('window vs crossing classification', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    const region = {
      kind: 'rect' as const,
      min: { x: -1, y: -1 },
      max: { x: 11, y: 1 },
    };
    const windowTargets = accumulateWindowTargets([e], region);
    expect(windowTargets[0]?.mode).toBe('whole');
    const partialRegion = {
      kind: 'rect' as const,
      min: { x: 8, y: -1 },
      max: { x: 12, y: 1 },
    };
    expect(accumulateWindowTargets([e], partialRegion)).toHaveLength(0);
    expect(accumulateRegionTargets([e], partialRegion)[0]?.points).toEqual([
      'end',
    ]);
  });

  it('whole-object precedence over partial', () => {
    const e = line({ x: 0, y: 0 }, { x: 10, y: 0 });
    let targets = accumulateRegionTargets([e], {
      kind: 'rect',
      min: { x: 8, y: -1 },
      max: { x: 12, y: 1 },
    });
    targets = markWholeObjectTargets([e.id], targets);
    expect(targets[0]?.mode).toBe('whole');
  });

  it('text anchor translation', () => {
    const e: TextEntity = {
      id: createEntityId('text'),
      type: 'text',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: {
        position: { x: 1, y: 2 },
        height: 0.25,
        rotation: 0,
        content: 'Room',
      },
      properties: props,
    };
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'partial', points: ['position'] }],
      { x: 3, y: 4 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as TextEntity;
    expect(next.geometry.position).toEqual({ x: 4, y: 6 });
    expect(next.geometry.content).toBe('Room');
    expect(next.geometry.height).toBe(0.25);
  });

  it('wall endpoint stretch preserves thickness', () => {
    const e: WallEntity = {
      id: createEntityId('wall'),
      type: 'wall',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: {
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        thickness: 0.5,
        height: 8,
        justification: 'center',
      },
      properties: props,
    };
    const result = applyStretch(
      [e],
      [{ entityId: e.id, mode: 'partial', points: ['end'] }],
      { x: 2, y: 0 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.entities[0] as WallEntity;
    expect(next.geometry.end.x).toBeCloseTo(12);
    expect(next.geometry.thickness).toBe(0.5);
  });
});

describe('stretchEngine document helpers', () => {
  it('does not store stretch targets on the document', () => {
    const doc = createEmptyDocument('stretch-test');
    expect(doc.selection).toEqual([]);
    const e = line({ x: 0, y: 0 }, { x: 1, y: 0 });
    const entities: Entity[] = [e];
    void entities;
    expect('stretchTargets' in doc).toBe(false);
  });
});
