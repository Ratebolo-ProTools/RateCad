/**
 * Deterministic ARC construction solvers (model/world coordinates).
 * All methods produce ArcEntity-compatible CCW-stored angles.
 * Clockwise constructions store the complementary CCW pair so the
 * point set matches; `from`/`to` retain the user's drawn endpoints.
 */

import type { Vec2 } from '@ratecad/core';
import {
  TAU,
  angleOf,
  ccwSweep,
  normalizeAngle,
  pointOnCircle,
} from './arc.js';
import { distance } from './math.js';

/** Geometry / construction epsilon — separate from pointer pick aperture. */
export const ARC_MATH_TOL = 1e-9;
export const ARC_COLLINEAR_TOL = 1e-8;

export type ArcConstructionMode =
  | '3point'
  | 'sce'
  | 'sca'
  | 'scl'
  | 'sea'
  | 'sed'
  | 'ser'
  | 'cse'
  | 'csa'
  | 'csl'
  | 'continue';

export interface ArcSolveOk {
  ok: true;
  center: Vec2;
  radius: number;
  /** Stored ArcEntity start angle (CCW sweep begins here). */
  startAngle: number;
  /** Stored ArcEntity end angle (CCW sweep ends here). */
  endAngle: number;
  /** User construction start point. */
  from: Vec2;
  /** User construction end point. */
  to: Vec2;
  /** True when the drawn direction from `from` to `to` is CCW. */
  drawnCcw: boolean;
  /** Unsigned included sweep of the drawn arc, in (0, 2π). */
  sweep: number;
  arcLength: number;
  chordLength: number;
}

export interface ArcSolveErr {
  ok: false;
  error: string;
}

export type ArcSolveResult = ArcSolveOk | ArcSolveErr;

function fail(error: string): ArcSolveErr {
  return { ok: false, error };
}

function finitePoint(p: Vec2): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function nearlySame(a: Vec2, b: Vec2, tol = ARC_MATH_TOL): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= tol;
}

function cross2(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * Pack a constructed arc into CCW-stored angles.
 * Drawn CCW: startAngle at `from`, endAngle at `to`.
 * Drawn CW: startAngle at `to`, endAngle at `from` (same point set).
 */
export function packArcGeometry(
  center: Vec2,
  radius: number,
  from: Vec2,
  to: Vec2,
  drawnCcw: boolean,
): ArcSolveResult {
  if (!(radius > ARC_MATH_TOL) || !Number.isFinite(radius)) {
    return fail('Radius must be greater than zero');
  }
  if (!finitePoint(center) || !finitePoint(from) || !finitePoint(to)) {
    return fail('Invalid coordinates');
  }
  if (nearlySame(from, to, Math.max(ARC_MATH_TOL, radius * 1e-12))) {
    return fail('Start and end points are coincident');
  }
  const aFrom = angleOf(center, from);
  const aTo = angleOf(center, to);
  if (!Number.isFinite(aFrom) || !Number.isFinite(aTo)) {
    return fail('Invalid arc angles');
  }
  const startAngle = drawnCcw ? aFrom : aTo;
  const endAngle = drawnCcw ? aTo : aFrom;
  const sweep = ccwSweep(startAngle, endAngle);
  if (!(sweep > ARC_MATH_TOL) || sweep >= TAU - 1e-6) {
    return fail('Arc sweep must be greater than zero and less than a full circle');
  }
  const chordLength = distance(from, to);
  return {
    ok: true,
    center: { x: center.x, y: center.y },
    radius,
    startAngle,
    endAngle,
    from: { x: from.x, y: from.y },
    to: { x: to.x, y: to.y },
    drawnCcw,
    sweep,
    arcLength: radius * sweep,
    chordLength,
  };
}

/** True when `mid` lies on the CCW sweep from `from` to `to` on the circle. */
export function midOnCcwSweep(
  center: Vec2,
  from: Vec2,
  mid: Vec2,
  to: Vec2,
): boolean {
  const a0 = normalizeAngle(angleOf(center, from));
  const a1 = normalizeAngle(angleOf(center, mid));
  const a2 = normalizeAngle(angleOf(center, to));
  const sweep = normalizeAngle(a2 - a0);
  if (!(sweep > 0)) return false;
  const t = normalizeAngle(a1 - a0);
  return t > ARC_MATH_TOL && t < sweep - ARC_MATH_TOL;
}

/**
 * Three-point arc. Intermediate point selects the sweep (minor/major/CW/CCW).
 */
export function solveThreePointArc(
  start: Vec2,
  mid: Vec2,
  end: Vec2,
): ArcSolveResult {
  if (!finitePoint(start) || !finitePoint(mid) || !finitePoint(end)) {
    return fail('Invalid coordinates');
  }
  if (nearlySame(start, mid) || nearlySame(mid, end) || nearlySame(start, end)) {
    return fail('Points must be distinct');
  }
  const area2 = Math.abs(cross2(start, mid, end));
  const scale =
    distance(start, mid) + distance(mid, end) + distance(start, end);
  if (area2 <= ARC_COLLINEAR_TOL * Math.max(scale, 1)) {
    return fail('Points are collinear — cannot create an arc');
  }

  const d = 2 * (
    start.x * (mid.y - end.y) +
    mid.x * (end.y - start.y) +
    end.x * (start.y - mid.y)
  );
  if (!(Math.abs(d) > ARC_MATH_TOL)) {
    return fail('Points are collinear — cannot create an arc');
  }
  const startSq = start.x * start.x + start.y * start.y;
  const midSq = mid.x * mid.x + mid.y * mid.y;
  const endSq = end.x * end.x + end.y * end.y;
  const ux =
    (startSq * (mid.y - end.y) + midSq * (end.y - start.y) + endSq * (start.y - mid.y)) / d;
  const uy =
    (startSq * (end.x - mid.x) + midSq * (start.x - end.x) + endSq * (mid.x - start.x)) / d;
  const center = { x: ux, y: uy };
  const radius = distance(center, start);
  if (!(radius > ARC_MATH_TOL)) return fail('Degenerate radius');
  if (Math.abs(distance(center, mid) - radius) > Math.max(1e-6, radius * 1e-9)) {
    return fail('Unable to fit a stable circle through the three points');
  }
  if (Math.abs(distance(center, end) - radius) > Math.max(1e-6, radius * 1e-9)) {
    return fail('Unable to fit a stable circle through the three points');
  }
  const drawnCcw = midOnCcwSweep(center, start, mid, end);
  return packArcGeometry(center, radius, start, end, drawnCcw);
}

/**
 * Start + center + end direction. End pick is projected onto the circle.
 * `ccw` selects drawing direction (default true).
 */
export function solveStartCenterEnd(
  start: Vec2,
  center: Vec2,
  endDir: Vec2,
  ccw = true,
): ArcSolveResult {
  if (!finitePoint(start) || !finitePoint(center) || !finitePoint(endDir)) {
    return fail('Invalid coordinates');
  }
  if (nearlySame(start, center)) return fail('Start point coincides with center');
  if (nearlySame(endDir, center)) return fail('End direction coincides with center');
  const radius = distance(center, start);
  if (!(radius > ARC_MATH_TOL)) return fail('Invalid radius');
  const end = pointOnCircle(center, radius, angleOf(center, endDir));
  if (nearlySame(start, end, Math.max(ARC_MATH_TOL, radius * 1e-12))) {
    return fail('Zero sweep — start and end are the same');
  }
  return packArcGeometry(center, radius, start, end, ccw);
}

/** Start + center + signed included angle (degrees). Positive = CCW. */
export function solveStartCenterAngle(
  start: Vec2,
  center: Vec2,
  includedAngleDeg: number,
): ArcSolveResult {
  if (!finitePoint(start) || !finitePoint(center)) return fail('Invalid coordinates');
  if (!Number.isFinite(includedAngleDeg) || includedAngleDeg === 0) {
    return fail('Included angle must be non-zero');
  }
  const absDeg = Math.abs(includedAngleDeg);
  if (absDeg >= 360 - 1e-9) {
    return fail('Use CIRCLE for a full circle');
  }
  if (nearlySame(start, center)) return fail('Start point coincides with center');
  const radius = distance(center, start);
  if (!(radius > ARC_MATH_TOL)) return fail('Invalid radius');
  const a0 = angleOf(center, start);
  const sweep = (includedAngleDeg * Math.PI) / 180;
  const a1 = a0 + sweep;
  const end = pointOnCircle(center, radius, a1);
  const ccw = includedAngleDeg > 0;
  return packArcGeometry(center, radius, start, end, ccw);
}

/**
 * Start + center + chord length.
 * Positive chord → minor arc; negative → major arc.
 * `ccw` is drawing direction (default true).
 */
export function solveStartCenterChord(
  start: Vec2,
  center: Vec2,
  chordLength: number,
  ccw = true,
): ArcSolveResult {
  if (!finitePoint(start) || !finitePoint(center)) return fail('Invalid coordinates');
  if (!Number.isFinite(chordLength) || chordLength === 0) {
    return fail('Chord length must be non-zero');
  }
  if (nearlySame(start, center)) return fail('Start point coincides with center');
  const radius = distance(center, start);
  if (!(radius > ARC_MATH_TOL)) return fail('Invalid radius');
  const c = Math.abs(chordLength);
  const diameter = 2 * radius;
  if (c > diameter + Math.max(1e-9, radius * 1e-12)) {
    return fail('Chord length cannot exceed the diameter');
  }
  const clamped = Math.min(c, diameter);
  const ratio = Math.min(1, Math.max(0, clamped / (2 * radius)));
  let theta = 2 * Math.asin(ratio);
  if (!(theta > ARC_MATH_TOL)) return fail('Chord length produces a zero sweep');
  if (chordLength < 0) {
    theta = TAU - theta;
  }
  if (theta >= TAU - 1e-6) return fail('Use CIRCLE for a full circle');
  const signed = ccw ? theta : -theta;
  const a0 = angleOf(center, start);
  const end = pointOnCircle(center, radius, a0 + signed);
  return packArcGeometry(center, radius, start, end, ccw);
}

/** Start + end + signed included angle (degrees). */
export function solveStartEndAngle(
  start: Vec2,
  end: Vec2,
  includedAngleDeg: number,
): ArcSolveResult {
  if (!finitePoint(start) || !finitePoint(end)) return fail('Invalid coordinates');
  if (!Number.isFinite(includedAngleDeg) || includedAngleDeg === 0) {
    return fail('Included angle must be non-zero');
  }
  const absDeg = Math.abs(includedAngleDeg);
  if (absDeg >= 360 - 1e-9) return fail('Use CIRCLE for a full circle');
  const chord = distance(start, end);
  if (!(chord > ARC_MATH_TOL)) return fail('Start and end points are coincident');
  const theta = (absDeg * Math.PI) / 180;
  const sinHalf = Math.sin(theta / 2);
  if (!(Math.abs(sinHalf) > 1e-12)) return fail('Invalid included angle');
  const radius = chord / (2 * sinHalf);
  if (!(radius > ARC_MATH_TOL) || !Number.isFinite(radius)) {
    return fail('Invalid radius for the given angle');
  }
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  const nx = -dy / len;
  const ny = dx / len;
  const h = Math.sqrt(Math.max(0, radius * radius - (chord / 2) * (chord / 2)));
  // Positive angle (CCW from start to end): center is to the left of start→end.
  const sign = includedAngleDeg > 0 ? 1 : -1;
  const center = { x: mid.x + sign * nx * h, y: mid.y + sign * ny * h };
  const ccw = includedAngleDeg > 0;
  const result = packArcGeometry(center, radius, start, end, ccw);
  if (!result.ok) return result;
  // Verify endpoints land on the circle.
  if (Math.abs(distance(center, start) - radius) > Math.max(1e-6, radius * 1e-8)) {
    return fail('Computed arc does not match the start point');
  }
  if (Math.abs(distance(center, end) - radius) > Math.max(1e-6, radius * 1e-8)) {
    return fail('Computed arc does not match the end point');
  }
  return result;
}

/**
 * Start + end + start tangent direction (unit-ish direction vector or angle via point).
 * `tangent` is a direction from the start (not necessarily unit length).
 */
export function solveStartEndDirection(
  start: Vec2,
  end: Vec2,
  tangent: Vec2,
): ArcSolveResult {
  if (!finitePoint(start) || !finitePoint(end) || !finitePoint(tangent)) {
    return fail('Invalid coordinates');
  }
  const chord = distance(start, end);
  if (!(chord > ARC_MATH_TOL)) return fail('Start and end points are coincident');
  const tx = tangent.x;
  const ty = tangent.y;
  const tLen = Math.hypot(tx, ty);
  if (!(tLen > ARC_MATH_TOL)) return fail('Invalid tangent direction');
  const ux = tx / tLen;
  const uy = ty / tLen;
  // Perpendicular to tangent through start.
  const px = -uy;
  const py = ux;
  // Perpendicular bisector of chord.
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const cx = end.x - start.x;
  const cy = end.y - start.y;
  const bx = -cy;
  const by = cx;
  // Intersection of line start+s*perpT and mid+t*perpChord
  // start + s*(px,py) = mid + t*(bx,by)
  const det = px * by - py * bx;
  if (!(Math.abs(det) > 1e-12)) {
    return fail('No finite circle for the given tangent direction');
  }
  const rx = mid.x - start.x;
  const ry = mid.y - start.y;
  const s = (rx * by - ry * bx) / det;
  const center = { x: start.x + s * px, y: start.y + s * py };
  const radius = distance(center, start);
  if (!(radius > ARC_MATH_TOL)) return fail('Degenerate radius');
  if (Math.abs(distance(center, end) - radius) > Math.max(1e-6, radius * 1e-8)) {
    return fail('Tangent arc does not reach the end point');
  }
  // Forward tangent at start should match (ux,uy): velocity of CCW param is (-sin, cos)
  // or CW is (sin, -cos). Choose drawnCcw so tangent at `from` matches.
  const a0 = angleOf(center, start);
  const ccwTangent = { x: -Math.sin(a0), y: Math.cos(a0) };
  const cwTangent = { x: Math.sin(a0), y: -Math.cos(a0) };
  const dotCcw = ccwTangent.x * ux + ccwTangent.y * uy;
  const dotCw = cwTangent.x * ux + cwTangent.y * uy;
  const drawnCcw = dotCcw >= dotCw;
  return packArcGeometry(center, radius, start, end, drawnCcw);
}

/**
 * Start + end + radius. Positive → minor; negative → major.
 * `ccw` selects which side / direction (default true = CCW, center to the left of chord).
 */
export function solveStartEndRadius(
  start: Vec2,
  end: Vec2,
  radiusInput: number,
  ccw = true,
): ArcSolveResult {
  if (!finitePoint(start) || !finitePoint(end)) return fail('Invalid coordinates');
  if (!Number.isFinite(radiusInput) || radiusInput === 0) {
    return fail('Radius must be non-zero');
  }
  const chord = distance(start, end);
  if (!(chord > ARC_MATH_TOL)) return fail('Start and end points are coincident');
  const radius = Math.abs(radiusInput);
  const half = chord / 2;
  if (radius + Math.max(1e-9, radius * 1e-12) < half) {
    return fail('Radius is less than half the chord length');
  }
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  const nx = -dy / len;
  const ny = dx / len;
  const h2 = radius * radius - half * half;
  const h = Math.sqrt(Math.max(0, h2));
  // ccw=true → center left of start→end; false → right.
  const side = ccw ? 1 : -1;
  const center = { x: mid.x + side * nx * h, y: mid.y + side * ny * h };
  // Positive radius → minor; negative → major (flip direction sense of packing).
  let drawnCcw = ccw;
  if (radiusInput < 0) {
    // Major arc: go the long way. Flip which CCW packing we use.
    drawnCcw = !ccw;
  }
  // For semicircle (h≈0), either side is fine; packing uses drawnCcw.
  const result = packArcGeometry(center, radius, start, end, drawnCcw);
  if (!result.ok) return result;
  // Ensure major/minor matches request.
  const wantMajor = radiusInput < 0;
  const isMajor = result.sweep > Math.PI + 1e-9;
  if (wantMajor !== isMajor && Math.abs(result.sweep - Math.PI) > 1e-6) {
    // Flip packing.
    return packArcGeometry(center, radius, start, end, !drawnCcw);
  }
  return result;
}

/** Center-first wrappers — same solvers, argument order only. */
export function solveCenterStartEnd(
  center: Vec2,
  start: Vec2,
  endDir: Vec2,
  ccw = true,
): ArcSolveResult {
  return solveStartCenterEnd(start, center, endDir, ccw);
}

export function solveCenterStartAngle(
  center: Vec2,
  start: Vec2,
  includedAngleDeg: number,
): ArcSolveResult {
  return solveStartCenterAngle(start, center, includedAngleDeg);
}

export function solveCenterStartChord(
  center: Vec2,
  start: Vec2,
  chordLength: number,
  ccw = true,
): ArcSolveResult {
  return solveStartCenterChord(start, center, chordLength, ccw);
}

/**
 * Tangent continuation from a previous terminal.
 * `origin` = shared endpoint, `tangent` = forward unit direction, `end` = new endpoint.
 */
export function solveContinueArc(
  origin: Vec2,
  tangent: Vec2,
  end: Vec2,
): ArcSolveResult {
  return solveStartEndDirection(origin, end, tangent);
}

/** Degrees helpers for tests / UI. */
export function sweepDegrees(result: ArcSolveOk): number {
  return (result.sweep * 180) / Math.PI;
}
