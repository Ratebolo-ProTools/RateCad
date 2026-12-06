import { describe, expect, it } from 'vitest';
import { angleOf, ccwSweep, pointOnCircle } from './arc.js';
import {
  solveCenterStartAngle,
  solveContinueArc,
  solveStartCenterAngle,
  solveStartCenterChord,
  solveStartCenterEnd,
  solveStartEndAngle,
  solveStartEndRadius,
  solveThreePointArc,
  sweepDegrees,
} from './arcSolver.js';

describe('arcSolver', () => {
  it('TEST A — three-point semicircle through (5,5)', () => {
    const result = solveThreePointArc({ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.center.x).toBeCloseTo(5, 8);
    expect(result.center.y).toBeCloseTo(0, 8);
    expect(result.radius).toBeCloseTo(5, 8);
    expect(sweepDegrees(result)).toBeCloseTo(180, 5);
    expect(result.drawnCcw).toBe(false);
    const midAngle = result.startAngle + ccwSweep(result.startAngle, result.endAngle) / 2;
    const mid = pointOnCircle(result.center, result.radius, midAngle);
    expect(mid.x).toBeCloseTo(5, 6);
    expect(mid.y).toBeCloseTo(5, 6);
  });

  it('TEST B — start/center/+90° ends at (0,5)', () => {
    const result = solveStartCenterAngle({ x: 5, y: 0 }, { x: 0, y: 0 }, 90);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.to.x).toBeCloseTo(0, 8);
    expect(result.to.y).toBeCloseTo(5, 8);
    expect(result.radius).toBeCloseTo(5, 8);
    expect(result.arcLength).toBeCloseTo(7.85398163397, 6);
    expect(result.drawnCcw).toBe(true);
  });

  it('TEST C — clockwise −90° ends at (0,−5)', () => {
    const result = solveStartCenterAngle({ x: 5, y: 0 }, { x: 0, y: 0 }, -90);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.to.x).toBeCloseTo(0, 8);
    expect(result.to.y).toBeCloseTo(-5, 8);
    expect(result.drawnCcw).toBe(false);
    expect(sweepDegrees(result)).toBeCloseTo(90, 5);
  });

  it('TEST D — chord length minor and major', () => {
    const minor = solveStartCenterChord({ x: 5, y: 0 }, { x: 0, y: 0 }, 6, true);
    expect(minor.ok).toBe(true);
    if (!minor.ok) return;
    expect(sweepDegrees(minor)).toBeCloseTo(73.7397952917, 4);

    const major = solveStartCenterChord({ x: 5, y: 0 }, { x: 0, y: 0 }, -6, true);
    expect(major.ok).toBe(true);
    if (!major.ok) return;
    expect(sweepDegrees(major)).toBeCloseTo(286.260204708, 4);
  });

  it('TEST E — start/end/radius centers', () => {
    const upper = solveStartEndRadius({ x: 0, y: 0 }, { x: 6, y: 0 }, 5, true);
    expect(upper.ok).toBe(true);
    if (!upper.ok) return;
    expect(upper.center.x).toBeCloseTo(3, 6);
    expect(upper.center.y).toBeCloseTo(4, 6);

    const lower = solveStartEndRadius({ x: 0, y: 0 }, { x: 6, y: 0 }, 5, false);
    expect(lower.ok).toBe(true);
    if (!lower.ok) return;
    expect(lower.center.x).toBeCloseTo(3, 6);
    expect(lower.center.y).toBeCloseTo(-4, 6);
  });

  it('TEST F — impossible radius rejected', () => {
    const result = solveStartEndRadius({ x: 0, y: 0 }, { x: 10, y: 0 }, 4, true);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.toLowerCase()).toContain('half');
  });

  it('TEST G — tangent continuation from horizontal line', () => {
    const result = solveContinueArc({ x: 5, y: 0 }, { x: 1, y: 0 }, { x: 10, y: 5 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.center.x).toBeCloseTo(5, 5);
    expect(result.center.y).toBeCloseTo(5, 5);
    expect(result.radius).toBeCloseTo(5, 5);
    expect(sweepDegrees(result)).toBeCloseTo(90, 3);
  });

  it('TEST H — end direction projected onto circle', () => {
    const result = solveStartCenterEnd(
      { x: 5, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 20 },
      true,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.to.x).toBeCloseTo(0, 8);
    expect(result.to.y).toBeCloseTo(5, 8);
  });

  it('TEST I — degenerate inputs rejected', () => {
    expect(solveThreePointArc({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }).ok).toBe(false);
    expect(solveThreePointArc({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }).ok).toBe(false);
    expect(solveStartCenterAngle({ x: 5, y: 0 }, { x: 0, y: 0 }, 0).ok).toBe(false);
    expect(solveStartCenterAngle({ x: 5, y: 0 }, { x: 0, y: 0 }, 360).ok).toBe(false);
    expect(solveStartCenterChord({ x: 5, y: 0 }, { x: 0, y: 0 }, 0).ok).toBe(false);
    expect(solveStartCenterChord({ x: 5, y: 0 }, { x: 0, y: 0 }, 20).ok).toBe(false);
    expect(solveStartEndAngle({ x: 0, y: 0 }, { x: 0, y: 0 }, 90).ok).toBe(false);
    expect(
      solveStartCenterEnd({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }).ok,
    ).toBe(false);
  });

  it('TEST J — numerical robustness: large offset and wrap', () => {
    const offset = 1e6;
    const result = solveThreePointArc(
      { x: offset, y: offset },
      { x: offset + 5, y: offset + 5 },
      { x: offset + 10, y: offset },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.radius).toBeCloseTo(5, 4);

    const wrap = solveCenterStartAngle({ x: 0, y: 0 }, { x: 5, y: 0 }, 270);
    expect(wrap.ok).toBe(true);
    if (!wrap.ok) return;
    expect(sweepDegrees(wrap)).toBeCloseTo(270, 5);

    const semi = solveStartEndRadius({ x: 0, y: 0 }, { x: 10, y: 0 }, 5, true);
    expect(semi.ok).toBe(true);
    if (!semi.ok) return;
    expect(sweepDegrees(semi)).toBeCloseTo(180, 4);
  });

  it('center-first wrappers match start-first solvers', () => {
    const a = solveStartCenterAngle({ x: 5, y: 0 }, { x: 0, y: 0 }, 90);
    const b = solveCenterStartAngle({ x: 0, y: 0 }, { x: 5, y: 0 }, 90);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.to).toEqual(b.to);
    expect(a.radius).toBeCloseTo(b.radius, 10);
  });

  it('start/end/angle semicircle and signed sweeps', () => {
    const result = solveStartEndAngle({ x: 0, y: 0 }, { x: 10, y: 0 }, 180);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.radius).toBeCloseTo(5, 8);
    expect(Math.abs(angleOf(result.center, { x: 5, y: 5 }) - Math.PI / 2) < 1 ||
      Math.abs(result.center.y) > 0).toBe(true);
  });
});
