import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  type ArcEntity,
  type LineEntity,
} from '@ratecad/core';
import {
  areaFromArcClosedByPath,
  circularArcLength,
  circularSegmentArea,
  findBoundaryAtPoint,
} from './index.js';

describe('arc closed boundary area', () => {
  it('semicircle R=5 closed by diameter matches expected area/perimeter', () => {
    const R = 5;
    const theta = Math.PI;
    expect(circularArcLength(R, theta)).toBeCloseTo(15.7079632679, 9);
    expect(circularSegmentArea(R, theta)).toBeCloseTo(39.2699081699, 9);

    // CCW-stored upper semicircle: (10,0) → (5,5) → (0,0)
    const center = { x: 5, y: 0 };
    const startAngle = 0;
    const endAngle = Math.PI;
    const result = areaFromArcClosedByPath(
      center,
      R,
      startAngle,
      endAngle,
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      ['arc-1', 'line-1'],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.area).toBeCloseTo(39.2699081699, 8);
    expect(result.perimeter).toBeCloseTo(25.7079632679, 8);
  });

  it('AREA Pick Inside finds semicircle + diameter boundary', () => {
    const base = createEmptyDocument('ArcArea');
    const layerId = base.layers[0]!.id;
    const props = {
      color: '#ffffff',
      lineweight: 0.25,
      linetype: 'Continuous',
    };
    const arc: ArcEntity = {
      id: 'arc-semi',
      type: 'arc',
      layerId,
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
      layerId,
      visible: true,
      locked: false,
      geometry: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      properties: props,
    };
    const doc = { ...base, entities: [arc, line] };
    const hit = findBoundaryAtPoint(doc, { x: 5, y: 2 });
    expect(hit.ok).toBe(true);
    if (!hit.ok) return;
    expect(hit.area).toBeCloseTo(39.2699081699, 6);
    expect(hit.perimeter).toBeCloseTo(25.7079632679, 6);
  });
});
