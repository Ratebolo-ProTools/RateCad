import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type ArcEntity, type LineEntity } from '@ratecad/core';
import { rotateEntity, translateEntity } from '@ratecad/geometry';
import { continuationFromEntity } from './arc.js';

describe('continuationFromEntity', () => {
  it('uses line terminal direction', () => {
    const line: LineEntity = {
      id: 'l1',
      type: 'line',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: { start: { x: 0, y: 0 }, end: { x: 5, y: 0 } },
      properties: { color: '#fff', lineweight: 0.25, linetype: 'Continuous' },
    };
    const tip = continuationFromEntity(line);
    expect(tip).toEqual({ origin: { x: 5, y: 0 }, tangent: { x: 1, y: 0 } });
  });

  it('keeps arc continuation after translate when metadata is synced', () => {
    const base = createEmptyDocument('c');
    const arc: ArcEntity = {
      id: 'a1',
      type: 'arc',
      layerId: base.layers[0]!.id,
      visible: true,
      locked: false,
      geometry: {
        center: { x: 0, y: 0 },
        radius: 5,
        startAngle: 0,
        endAngle: Math.PI / 2,
      },
      properties: { color: '#fff', lineweight: 0.25, linetype: 'Continuous' },
      metadata: {
        arcDrawn: {
          from: { x: 5, y: 0 },
          to: { x: 0, y: 5 },
          drawnCcw: true,
        },
      },
    };
    const moved = translateEntity(arc, { x: 10, y: 0 });
    expect(moved).not.toBeNull();
    if (!moved) return;
    const tip = continuationFromEntity(moved);
    expect(tip).not.toBeNull();
    if (!tip) return;
    expect(tip.origin.x).toBeCloseTo(10, 6);
    expect(tip.origin.y).toBeCloseTo(5, 6);
    expect(tip.tangent.x).toBeCloseTo(-1, 5);
    expect(tip.tangent.y).toBeCloseTo(0, 5);
  });

  it('ignores stale arcDrawn and uses geometric endAngle', () => {
    const arc: ArcEntity = {
      id: 'a2',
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
      properties: { color: '#fff', lineweight: 0.25, linetype: 'Continuous' },
      metadata: {
        arcDrawn: {
          from: { x: 1000, y: 1000 },
          to: { x: -1000, y: 0 },
          drawnCcw: false,
        },
      },
    };
    const tip = continuationFromEntity(arc);
    expect(tip).not.toBeNull();
    if (!tip) return;
    expect(tip.origin.x).toBeCloseTo(0, 6);
    expect(tip.origin.y).toBeCloseTo(5, 6);
    // CCW forward tangent at π/2
    expect(tip.tangent.x).toBeCloseTo(-1, 5);
    expect(tip.tangent.y).toBeCloseTo(0, 5);
  });

  it('survives rotate with synced metadata', () => {
    const arc: ArcEntity = {
      id: 'a3',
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
      properties: { color: '#fff', lineweight: 0.25, linetype: 'Continuous' },
      metadata: {
        arcDrawn: {
          from: { x: 5, y: 0 },
          to: { x: 0, y: 5 },
          drawnCcw: true,
        },
      },
    };
    const rotated = rotateEntity(arc, { x: 0, y: 0 }, Math.PI / 2);
    expect(rotated).not.toBeNull();
    if (!rotated) return;
    const tip = continuationFromEntity(rotated);
    expect(tip).not.toBeNull();
  });
});
