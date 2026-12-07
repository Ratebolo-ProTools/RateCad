import { describe, expect, it } from 'vitest';
import type { Entity, EntityId } from '@ratecad/core';
import { chamferPolylineAll, computeChamfer } from './chamferEngine.js';

function linePair(): [Entity, Entity] {
  return [
    {
      id: 'l1' as EntityId,
      type: 'line',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      properties: {},
    },
    {
      id: 'l2' as EntityId,
      type: 'line',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: { start: { x: 0, y: 0 }, end: { x: 0, y: 10 } },
      properties: {},
    },
  ];
}

function openPoly(n: number): Extract<Entity, { type: 'polyline' }> {
  const verts = Array.from({ length: n }, (_, i) => ({
    x: i % 2 === 0 ? 0 : 10,
    y: i * 2,
  }));
  return {
    id: 'p' as EntityId,
    type: 'polyline',
    layerId: '0',
    visible: true,
    locked: false,
    geometry: { vertices: verts, closed: false },
    properties: {},
  };
}

describe('chamferEngine performance (engine compute only)', () => {
  it('records LINE pair and polyline timings', () => {
    const [a, b] = linePair();
    const opts = {
      method: 'distance' as const,
      distance1: 1,
      distance2: 1,
      angleDistance: 0,
      angle: 0,
      trim: true,
      currentLayerId: '0',
    };

    const warm = () =>
      computeChamfer(
        { entity: a, worldPoint: { x: 5, y: 0 } },
        { entity: b, worldPoint: { x: 0, y: 5 } },
        opts,
        'c' as EntityId,
      );
    warm();

    const N = 200;
    const t0 = performance.now();
    for (let i = 0; i < N; i += 1) warm();
    const lineMs = (performance.now() - t0) / N;

    const sizes = [10, 100, 1000];
    const polyMs: Record<number, number> = {};
    for (const n of sizes) {
      const p = openPoly(n);
      const run = () => chamferPolylineAll(p, opts);
      run();
      const M = n >= 1000 ? 20 : 100;
      const t1 = performance.now();
      for (let i = 0; i < M; i += 1) run();
      polyMs[n] = (performance.now() - t1) / M;
    }

    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        env: 'Windows Node performance.now()',
        linePairMs: Number(lineMs.toFixed(4)),
        polylineMs: {
          10: Number(polyMs[10]!.toFixed(4)),
          100: Number(polyMs[100]!.toFixed(4)),
          1000: Number(polyMs[1000]!.toFixed(4)),
        },
      }),
    );

    expect(lineMs).toBeLessThan(5);
    expect(polyMs[10]!).toBeLessThan(5);
    expect(polyMs[100]!).toBeLessThan(20);
    expect(polyMs[1000]!).toBeLessThan(100);
  });
});
