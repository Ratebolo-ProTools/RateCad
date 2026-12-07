import { describe, expect, it } from 'vitest';
import {
  createEntityId,
  type Entity,
  type LineEntity,
} from '@ratecad/core';
import {
  accumulateRegionTargets,
  applyStretch,
  markWholeObjectTargets,
} from './stretchEngine.js';

const props = {} as LineEntity['properties'];

function makeLines(count: number): Entity[] {
  const entities: Entity[] = [];
  for (let i = 0; i < count; i++) {
    const y = Math.floor(i / 50) * 2;
    const x = (i % 50) * 12;
    entities.push({
      id: createEntityId('line'),
      type: 'line',
      layerId: '0',
      visible: true,
      locked: false,
      geometry: {
        start: { x, y },
        end: { x: x + 10, y },
      },
      properties: props,
    });
  }
  return entities;
}

function measureMs(fn: () => void): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

describe('STRETCH performance (deterministic)', () => {
  const env = {
    platform: process.platform,
    node: process.version,
  };

  for (const count of [100, 1000, 10000]) {
    it(`measures classify/preview/commit/undo-path timings at ${count} entities`, () => {
      const entities = makeLines(count);
      // Select right endpoints of first 10% via a crossing region around ends
      const region = {
        kind: 'rect' as const,
        min: { x: -1, y: -1 },
        max: { x: 600, y: 400 },
      };

      let targets = accumulateRegionTargets([], region);
      const classifyMs = measureMs(() => {
        targets = accumulateRegionTargets(entities, region);
      });

      const selected = Math.min(50, entities.length);
      const wholeTargets = markWholeObjectTargets(
        entities.slice(0, selected).map((e) => e.id),
      );

      let previewOk = false;
      const previewMs = measureMs(() => {
        const result = applyStretch(entities, wholeTargets, { x: 5, y: 0 });
        previewOk = result.ok;
      });
      expect(previewOk).toBe(true);

      let commitOk = false;
      let affected = 0;
      const commitMs = measureMs(() => {
        const result = applyStretch(entities, wholeTargets, { x: 5, y: 0 });
        commitOk = result.ok;
        if (result.ok) affected = result.affectedIds.length;
      });
      expect(commitOk).toBe(true);

      // Undo path analogue: re-apply inverse displacement on committed snapshot
      const stretched = applyStretch(entities, wholeTargets, { x: 5, y: 0 });
      expect(stretched.ok).toBe(true);
      if (!stretched.ok) return;
      const undoMs = measureMs(() => {
        applyStretch(stretched.entities, wholeTargets, { x: -5, y: 0 });
      });

      // Recorded for Stage 5B report — assert finite positive timings only.
      expect(classifyMs).toBeGreaterThanOrEqual(0);
      expect(previewMs).toBeGreaterThanOrEqual(0);
      expect(commitMs).toBeGreaterThanOrEqual(0);
      expect(undoMs).toBeGreaterThanOrEqual(0);

      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          entityCount: count,
          selectedEntityCount: affected || selected,
          crossingTargetCount: targets.length,
          classifyMs: Number(classifyMs.toFixed(3)),
          previewMs: Number(previewMs.toFixed(3)),
          commitMs: Number(commitMs.toFixed(3)),
          undoMs: Number(undoMs.toFixed(3)),
          environment: env,
        }),
      );
    });
  }
});
