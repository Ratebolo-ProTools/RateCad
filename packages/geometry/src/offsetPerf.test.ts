import { describe, expect, it } from 'vitest';
import {
  createEntityId,
  type LineEntity,
  type PolylineEntity,
} from '@ratecad/core';
import { computeOffset } from './offsetEngine.js';

const props = {} as LineEntity['properties'];

function makeLine(i: number): LineEntity {
  return {
    id: createEntityId('line'),
    type: 'line',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { start: { x: 0, y: i }, end: { x: 10, y: i } },
    properties: props,
  };
}

function makePline(segments: number): PolylineEntity {
  const vertices = Array.from({ length: segments + 1 }, (_, i) => ({
    x: i,
    y: i % 2 === 0 ? 0 : 1,
  }));
  return {
    id: createEntityId('pline'),
    type: 'polyline',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { vertices, closed: false },
    properties: props,
  };
}

function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function timeMs(fn: () => void, runs = 5): number {
  const samples: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return median(samples);
}

describe('OFFSET performance (deterministic)', () => {
  for (const entityCount of [100, 1000, 10000]) {
    it(`measures offset geometry at ${entityCount} entities`, () => {
      const entities = Array.from({ length: entityCount }, (_, i) => makeLine(i));
      const source = entities[0]!;
      const computeMs = timeMs(() => {
        const r = computeOffset({
          source,
          mode: 'distance',
          distance: 3,
          sideOrThroughPoint: { x: 5, y: 1 },
        });
        expect(r.ok).toBe(true);
      });
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          entityCount,
          computeMs,
          environment: { platform: process.platform, node: process.version },
        }),
      );
      expect(computeMs).toBeGreaterThanOrEqual(0);
    });
  }

  for (const segments of [10, 100, 1000]) {
    it(`measures polyline offset at ${segments} segments`, () => {
      const source = makePline(segments);
      const computeMs = timeMs(() => {
        const r = computeOffset({
          source,
          mode: 'distance',
          distance: 0.25,
          sideOrThroughPoint: { x: 0, y: 2 },
          sourcePick: { x: 0, y: 0 },
          gapType: 0,
        });
        // Zigzag may reject or succeed; only measure runtime.
        void r;
      });
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          segmentCount: segments,
          computeMs,
          environment: { platform: process.platform, node: process.version },
        }),
      );
      expect(computeMs).toBeGreaterThanOrEqual(0);
    });
  }
});
