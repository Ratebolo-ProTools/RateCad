import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type ArcEntity } from '@ratecad/core';
import {
  mirrorEntity,
  nativeArcDrawnConsistent,
  rotateEntity,
  scaleEntity,
  syncNativeArcDrawnMetadata,
  translateEntity,
} from './index.js';

function sampleArc(): ArcEntity {
  const base = createEmptyDocument('ArcDrawn');
  return {
    id: 'arc-1',
    type: 'arc',
    layerId: base.layers[0]!.id,
    visible: true,
    locked: false,
    geometry: {
      center: { x: 5, y: 0 },
      radius: 5,
      startAngle: 0,
      endAngle: Math.PI / 2,
    },
    properties: {
      color: '#ffffff',
      lineweight: 0.25,
      linetype: 'Continuous',
    },
    metadata: {
      arcDrawn: {
        from: { x: 10, y: 0 },
        to: { x: 5, y: 5 },
        drawnCcw: true,
      },
    },
  };
}

describe('native arcDrawn metadata', () => {
  it('stays consistent after translate / rotate / scale', () => {
    const arc = sampleArc();
    expect(nativeArcDrawnConsistent(arc)).toBe(true);

    const moved = translateEntity(arc, { x: 100, y: -50 });
    expect(moved?.type).toBe('arc');
    if (moved?.type !== 'arc') return;
    expect(nativeArcDrawnConsistent(moved)).toBe(true);
    expect(moved.metadata?.arcDrawn).toMatchObject({
      from: { x: 110, y: -50 },
      to: { x: 105, y: -45 },
      drawnCcw: true,
    });

    const rotated = rotateEntity(arc, { x: 0, y: 0 }, Math.PI / 2);
    expect(rotated?.type).toBe('arc');
    if (rotated?.type !== 'arc') return;
    expect(nativeArcDrawnConsistent(rotated)).toBe(true);

    const scaled = scaleEntity(arc, { x: 0, y: 0 }, 2);
    expect(scaled?.type).toBe('arc');
    if (scaled?.type !== 'arc') return;
    expect(nativeArcDrawnConsistent(scaled)).toBe(true);
    expect(scaled.geometry.radius).toBeCloseTo(10, 8);
  });

  it('flips drawnCcw on mirror and keeps endpoints on the circle', () => {
    const arc = sampleArc();
    const mirrored = mirrorEntity(arc, { x: 0, y: 0 }, { x: 0, y: 1 }, 'arc-m');
    expect(mirrored?.type).toBe('arc');
    if (mirrored?.type !== 'arc') return;
    expect(nativeArcDrawnConsistent(mirrored)).toBe(true);
    const drawn = mirrored.metadata?.arcDrawn as
      | { drawnCcw: boolean }
      | undefined;
    expect(drawn?.drawnCcw).toBe(false);
  });

  it('strips stale arcDrawn that no longer lies on the circle', () => {
    const arc = sampleArc();
    const stale = {
      ...arc,
      metadata: {
        arcDrawn: {
          from: { x: 999, y: 999 },
          to: { x: -999, y: 0 },
          drawnCcw: true,
        },
      },
    };
    expect(nativeArcDrawnConsistent(stale)).toBe(false);
    const synced = syncNativeArcDrawnMetadata(stale, {
      mapPoint: (p) => p,
    });
    expect(synced.metadata?.arcDrawn).toBeUndefined();
  });
});
