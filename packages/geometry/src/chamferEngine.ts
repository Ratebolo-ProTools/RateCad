/**
 * ChamferEngine — AutoCAD-style 2D distance/angle chamfers in model coordinates.
 *
 * Distinct from OFFSETGAPTYPE=2 (`chamferJoin` in offsetEngine): distances are
 * measured along each supporting line from the theoretical intersection.
 *
 * Reuses resolveLinearEdge / intersectInfiniteLines from the fillet/trim stack.
 * Does not implement 3D chamfer.
 */
import type { Entity, EntityId, Vec2 } from '@ratecad/core';
import {
  closestPointOnSegment,
  cross,
  dot,
  normalize,
  pointOnSegment,
  projectParam,
} from './intersect.js';
import { add, distance, scale, sub } from './math.js';
import { resolveLinearEdge, type FilletPick } from './filletEngine.js';
import { cuttingSegments, intersectInfiniteLines } from './trimExtendEngine.js';
import { isFiniteVec2, validateEntityGeometry } from './transform.js';

const EPS = 1e-9;
const HIT_EPS = 1e-6;
const ANGLE_EPS = 1e-6;
const MAX_SHARP_EXT_RATIO = 50;
const MIN_DIR_SIN_FOR_FAR_EXT = 1e-3;

export type ChamferMethod = 'distance' | 'angle';

export interface ChamferOptions {
  method: ChamferMethod;
  /** Distance method: first selection distance (CHAMFERA). */
  distance1: number;
  /** Distance method: second selection distance (CHAMFERB). */
  distance2: number;
  /** Angle method: length along first selection (CHAMFERC). */
  angleDistance: number;
  /** Angle method: chamfer angle in radians (CHAMFERD stored as degrees in settings). */
  angle: number;
  /** Trim/extend sources to chamfer endpoints (TRIMMODE). Default true. */
  trim: boolean;
  /**
   * When true, allow converting a native RectangleEntity into a closed
   * PolylineEntity as part of an entire-rectangle chamfer.
   */
  allowRectangleConversion?: boolean;
  /** Current layer id — used when sources are on different layers. */
  currentLayerId?: string;
}

export type ChamferPick = FilletPick;

export interface ChamferGeometry {
  vertex: Vec2;
  p1: Vec2;
  p2: Vec2;
  d1: number;
  d2: number;
  length: number;
  includedAngle: number;
  chamferAngle: number | null;
  sharp: boolean;
}

export type ChamferSkippedCorner = {
  vertexIndex: number;
  reason: string;
};

export type ChamferComputeResult =
  | {
      ok: true;
      geometry: ChamferGeometry | null;
      replacements: Entity[];
      created: Entity[];
      removedIds: EntityId[];
      previewEntities: Entity[];
      hideEntityIds: EntityId[];
      skippedCorners?: ChamferSkippedCorner[];
      requiresRectangleConversion?: boolean;
      message?: string;
    }
  | { ok: false; reason: string };

type LinearEdge = {
  a: Vec2;
  b: Vec2;
  source: Entity;
  segmentIndex: number;
};

function fail(reason: string): ChamferComputeResult {
  return { ok: false, reason };
}

function projectOntoInfinite(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  return pointOnSegment(a, b, projectParam(p, a, b));
}

function tint(entity: Entity): Entity {
  return {
    ...entity,
    properties: { ...entity.properties, color: '#7eb6ff' },
  } as Entity;
}

function extensionBeyondSegment(a: Vec2, b: Vec2, X: Vec2): number {
  const len = distance(a, b);
  if (len < EPS) return distance(a, X);
  const t = projectParam(X, a, b);
  if (t >= -EPS && t <= 1 + EPS) return 0;
  if (t < 0) return distance(X, a);
  return distance(X, b);
}

function sharpCornerExtensionBudget(
  edge1: LinearEdge,
  edge2: LinearEdge,
  X: Vec2,
):
  | { ok: true; maxExt: number; ext1: number; ext2: number }
  | { ok: false; reason: string } {
  const len1 = distance(edge1.a, edge1.b);
  const len2 = distance(edge2.a, edge2.b);
  if (len1 < EPS || len2 < EPS) {
    return { ok: false, reason: 'Degenerate line' };
  }
  const refLen = Math.max(len1, len2);
  let coordMag = refLen;
  for (const p of [edge1.a, edge1.b, edge2.a, edge2.b, X]) {
    coordMag = Math.max(coordMag, Math.abs(p.x), Math.abs(p.y));
  }
  const maxExt = Math.max(refLen * MAX_SHARP_EXT_RATIO, coordMag * 1e-6, EPS);
  const dir1 = normalize(sub(edge1.b, edge1.a));
  const dir2 = normalize(sub(edge2.b, edge2.a));
  if (!dir1 || !dir2) return { ok: false, reason: 'Degenerate line' };
  const sinPhi = Math.abs(cross(dir1, dir2));
  const ext1 = extensionBeyondSegment(edge1.a, edge1.b, X);
  const ext2 = extensionBeyondSegment(edge2.a, edge2.b, X);
  if (sinPhi < MIN_DIR_SIN_FOR_FAR_EXT && Math.max(ext1, ext2) > refLen) {
    return {
      ok: false,
      reason:
        'Lines are nearly parallel — intersection is numerically unstable for CHAMFER',
    };
  }
  if (ext1 > maxExt || ext2 > maxExt) {
    return {
      ok: false,
      reason:
        'Chamfer intersection requires an unreasonable extension — adjust geometry or distances',
    };
  }
  if (!Number.isFinite(X.x) || !Number.isFinite(X.y)) {
    return { ok: false, reason: 'Invalid chamfer intersection' };
  }
  return { ok: true, maxExt, ext1, ext2 };
}

/**
 * Keep the portion of segment [a,b] on the pick side of `cut`,
 * measured from intersection `vertex` along the keep direction.
 */
function trimSegmentToChamfer(
  a: Vec2,
  b: Vec2,
  cut: Vec2,
  vertex: Vec2,
  pickPoint: Vec2,
): { start: Vec2; end: Vec2 } | null {
  const pickOnLine = projectOntoInfinite(pickPoint, a, b);
  let dirKeep = normalize(sub(pickOnLine, vertex));
  if (!dirKeep) {
    const da = distance(cut, a);
    const db = distance(cut, b);
    if (da < HIT_EPS && db < HIT_EPS) return null;
    return da >= db
      ? { start: { ...cut }, end: { ...a } }
      : { start: { ...cut }, end: { ...b } };
  }
  const origin = vertex;
  const axis = add(origin, dirKeep);
  const tCut = projectParam(cut, origin, axis);
  const candidates = [
    { p: a, t: projectParam(a, origin, axis) },
    { p: b, t: projectParam(b, origin, axis) },
  ].filter((c) => c.t >= tCut - EPS);
  if (!candidates.length) {
    const len = Math.max(distance(a, b), HIT_EPS * 10);
    return {
      start: { ...cut },
      end: add(cut, scale(dirKeep, len)),
    };
  }
  const far = candidates.reduce((best, c) => (c.t > best.t ? c : best));
  if (distance(cut, far.p) < HIT_EPS) return null;
  return { start: { ...cut }, end: { ...far.p } };
}

function applyLineTrim(
  source: Extract<Entity, { type: 'line' | 'wall' }>,
  edge: LinearEdge,
  cut: Vec2,
  vertex: Vec2,
  pick: Vec2,
): Entity | null {
  const trimmed = trimSegmentToChamfer(edge.a, edge.b, cut, vertex, pick);
  if (!trimmed || distance(trimmed.start, trimmed.end) < HIT_EPS) return null;
  if (source.type === 'wall') {
    return {
      ...source,
      geometry: {
        ...source.geometry,
        start: trimmed.start,
        end: trimmed.end,
      },
    };
  }
  return {
    ...source,
    geometry: { start: trimmed.start, end: trimmed.end },
  };
}

function makeChamferLineEntity(
  template: Entity,
  p1: Vec2,
  p2: Vec2,
  id: EntityId,
  layerId: string,
): Entity {
  return {
    id,
    type: 'line',
    layerId,
    visible: template.visible,
    locked: false,
    geometry: { start: { ...p1 }, end: { ...p2 } },
    properties: structuredClone(
      (template as { properties?: Entity['properties'] }).properties ?? {},
    ),
  };
}

function resolveChamferLayer(
  e1: Entity,
  e2: Entity,
  currentLayerId?: string,
): string {
  if (e1.layerId === e2.layerId) return e1.layerId;
  return currentLayerId ?? e1.layerId;
}

function resolveDirections(
  edge1: LinearEdge,
  edge2: LinearEdge,
  X: Vec2,
  pick1: Vec2,
  pick2: Vec2,
): { u1: Vec2; u2: Vec2 } | { ok: false; reason: string } {
  const p1 = projectOntoInfinite(pick1, edge1.a, edge1.b);
  const p2 = projectOntoInfinite(pick2, edge2.a, edge2.b);
  let u1 = normalize(sub(p1, X));
  let u2 = normalize(sub(p2, X));
  if (!u1) {
    u1 = normalize(
      sub(distance(X, edge1.a) >= distance(X, edge1.b) ? edge1.a : edge1.b, X),
    );
  }
  if (!u2) {
    u2 = normalize(
      sub(distance(X, edge2.a) >= distance(X, edge2.b) ? edge2.a : edge2.b, X),
    );
  }
  if (!u1 || !u2) {
    return {
      ok: false,
      reason: 'Unable to determine chamfer corner from pick locations',
    };
  }
  if (distance(p1, X) < HIT_EPS && distance(p2, X) < HIT_EPS) {
    return {
      ok: false,
      reason: 'Pick is at the intersection — select away from the corner',
    };
  }
  return { u1, u2 };
}

function includedAngle(u1: Vec2, u2: Vec2): number {
  const cos = Math.max(-1, Math.min(1, dot(u1, u2)));
  return Math.acos(cos);
}

function resolveDistances(
  options: ChamferOptions,
  theta: number,
):
  | { ok: true; d1: number; d2: number; alpha: number | null; sharp: boolean }
  | { ok: false; reason: string } {
  if (options.method === 'distance') {
    const d1 = options.distance1;
    const d2 = options.distance2;
    if (!Number.isFinite(d1) || !Number.isFinite(d2) || d1 < 0 || d2 < 0) {
      return { ok: false, reason: 'Chamfer distances must be finite and ≥ 0' };
    }
    return { ok: true, d1, d2, alpha: null, sharp: d1 <= EPS && d2 <= EPS };
  }

  const d1 = options.angleDistance;
  const alpha = options.angle;
  if (!Number.isFinite(d1) || d1 < 0) {
    return { ok: false, reason: 'Chamfer distance must be finite and ≥ 0' };
  }
  if (!Number.isFinite(alpha) || alpha < 0) {
    return { ok: false, reason: 'Chamfer angle must be finite and ≥ 0' };
  }
  if (d1 <= EPS && alpha <= EPS) {
    return { ok: true, d1: 0, d2: 0, alpha: 0, sharp: true };
  }
  if (!(theta > ANGLE_EPS && theta < Math.PI - ANGLE_EPS)) {
    return { ok: false, reason: 'Included angle is degenerate for Angle method' };
  }
  if (!(alpha > ANGLE_EPS && alpha < Math.PI - theta - ANGLE_EPS)) {
    return {
      ok: false,
      reason:
        'Invalid chamfer angle for included corner (requires 0 < α < π−θ)',
    };
  }
  const denom = Math.sin(theta + alpha);
  if (!(Math.abs(denom) > ANGLE_EPS)) {
    return { ok: false, reason: 'Degenerate angle-method denominator' };
  }
  const d2 = (d1 * Math.sin(alpha)) / denom;
  if (!(d2 >= 0) || !Number.isFinite(d2)) {
    return { ok: false, reason: 'Angle method produced invalid second distance' };
  }
  return { ok: true, d1, d2, alpha, sharp: false };
}

function measureChamferAngle(u1: Vec2, p1: Vec2, p2: Vec2): number {
  // At P1 = V + d1*u1, the direction toward the theoretical corner is -u1.
  const bevel = normalize(sub(p2, p1));
  if (!bevel) return 0;
  const towardCorner = normalize(scale(u1, -1));
  if (!towardCorner) return 0;
  const cos = Math.max(-1, Math.min(1, dot(towardCorner, bevel)));
  return Math.acos(cos);
}

function buildGeometry(
  X: Vec2,
  u1: Vec2,
  u2: Vec2,
  d1: number,
  d2: number,
  alpha: number | null,
  sharp: boolean,
): ChamferGeometry {
  const p1 = add(X, scale(u1, d1));
  const p2 = add(X, scale(u2, d2));
  const theta = includedAngle(u1, u2);
  return {
    vertex: { ...X },
    p1,
    p2,
    d1,
    d2,
    length: sharp ? 0 : distance(p1, p2),
    includedAngle: theta,
    chamferAngle: sharp || alpha == null ? alpha : measureChamferAngle(u1, p1, p2),
    sharp,
  };
}

function segmentCount(pline: Extract<Entity, { type: 'polyline' }>): number {
  const n = pline.geometry.vertices.length;
  return pline.geometry.closed ? n : Math.max(n - 1, 0);
}

function segmentsAdjacent(
  closed: boolean,
  nSeg: number,
  a: number,
  b: number,
): boolean {
  if (closed) return (a + 1) % nSeg === b || (b + 1) % nSeg === a;
  return a + 1 === b || b + 1 === a;
}

function segmentsIntermediate(
  closed: boolean,
  nSeg: number,
  a: number,
  b: number,
): boolean {
  if (closed) return (a + 2) % nSeg === b || (b + 2) % nSeg === a;
  return a + 2 === b || b + 2 === a;
}

function chamferPolylineVertex(
  pline: Extract<Entity, { type: 'polyline' }>,
  segA: number,
  segB: number,
  P1: Vec2,
  P2: Vec2,
): { ok: true; entity: Entity } | { ok: false; reason: string } {
  const v = pline.geometry.vertices;
  const closed = pline.geometry.closed;
  const nSeg = segmentCount(pline);
  let s0 = segA;
  let tNear = P1;
  let tFar = P2;
  if (!segmentsAdjacent(closed, nSeg, segA, segB)) {
    return { ok: false, reason: 'Polyline segments must meet at a vertex' };
  }
  if (closed) {
    if ((segA + 1) % nSeg !== segB) {
      s0 = segB;
      tNear = P2;
      tFar = P1;
    }
  } else if (segA + 1 !== segB) {
    s0 = segB;
    tNear = P2;
    tFar = P1;
  }
  const vertexIndex = (s0 + 1) % v.length;
  const rebuilt: Vec2[] = [];
  if (!closed) {
    // Keep through start of first segment, replace corner vertex with P1/P2.
    for (let j = 0; j <= s0; j += 1) rebuilt.push({ ...v[j]! });
    rebuilt.push({ ...tNear });
    rebuilt.push({ ...tFar });
    for (let i = s0 + 2; i < v.length; i += 1) rebuilt.push({ ...v[i]! });
  } else {
    for (let i = 0; i < v.length; i += 1) {
      if (i === vertexIndex) {
        rebuilt.push({ ...tNear });
        rebuilt.push({ ...tFar });
      } else {
        rebuilt.push({ ...v[i]! });
      }
    }
  }
  const cleaned: Vec2[] = [];
  for (const p of rebuilt) {
    if (
      cleaned.length === 0 ||
      distance(cleaned[cleaned.length - 1]!, p) > HIT_EPS
    ) {
      cleaned.push(p);
    }
  }
  if (cleaned.length < (closed ? 3 : 2)) {
    return { ok: false, reason: 'Polyline chamfer collapsed' };
  }
  const entity: Entity = {
    ...pline,
    geometry: { vertices: cleaned, closed },
    metadata: {
      ...(pline.metadata ?? {}),
      lastChamfer: { vertexIndex, p1: tNear, p2: tFar },
    },
  };
  if (!validateEntityGeometry(entity)) {
    return { ok: false, reason: 'Invalid chamfered polyline' };
  }
  return { ok: true, entity };
}

/**
 * Replace one intermediate segment between two selected straight polyline
 * segments (AutoCAD: segments separated by one segment).
 */
function chamferPolylineIntermediate(
  pline: Extract<Entity, { type: 'polyline' }>,
  segA: number,
  segB: number,
  P1: Vec2,
  P2: Vec2,
  X: Vec2,
  sharp: boolean,
): { ok: true; entity: Entity } | { ok: false; reason: string } {
  const v = pline.geometry.vertices;
  const closed = pline.geometry.closed;
  const nSeg = segmentCount(pline);
  if (nSeg < 3) {
    return { ok: false, reason: 'Polyline needs at least three segments' };
  }
  if (!segmentsIntermediate(closed, nSeg, segA, segB)) {
    return {
      ok: false,
      reason: 'Polyline segments must be adjacent or separated by one segment',
    };
  }
  const forward = closed
    ? (segA + 2) % nSeg === segB
    : segA + 2 === segB;
  // Orient so distances map: P1 belongs to segA, P2 to segB.
  const firstSeg = segA;
  const secondSeg = segB;
  const pOnFirst = P1;
  const pOnSecond = P2;

  // Open: … → start(first) → pOnFirst → [pOnSecond] → end(second) → …
  // Closed: replace the two vertices that form the intermediate segment.
  const rebuilt: Vec2[] = [];
  if (!closed) {
    const lo = Math.min(firstSeg, secondSeg);
    const hi = Math.max(firstSeg, secondSeg);
    if (hi !== lo + 2) {
      return { ok: false, reason: 'Open intermediate span must be sequential' };
    }
    for (let i = 0; i < v.length; i += 1) {
      if (i < lo) {
        rebuilt.push({ ...v[i]! });
        continue;
      }
      if (i === lo) {
        rebuilt.push({ ...v[i]! });
        rebuilt.push({ ...(firstSeg === lo ? pOnFirst : pOnSecond) });
        if (!sharp) {
          rebuilt.push({ ...(firstSeg === lo ? pOnSecond : pOnFirst) });
        } else {
          // sharp already collapsed to X via callers passing X,X
          if (distance(pOnFirst, pOnSecond) > HIT_EPS) {
            rebuilt.push({ ...X });
          }
        }
        // skip lo+1 (intermediate start/end interior) and lo+2 start; resume at hi+1
        i = hi;
        continue;
      }
      if (i === hi + 1 || i > hi) {
        rebuilt.push({ ...v[i]! });
      }
    }
  } else {
    // Drop the shared intermediate vertex pair: end of first (=start of mid) and
    // start of second (=end of mid). Insert chamfer points instead.
    const endFirst = (firstSeg + 1) % v.length;
    const startSecond = secondSeg % v.length;
    for (let i = 0; i < v.length; i += 1) {
      if (i === endFirst) {
        rebuilt.push({ ...pOnFirst });
        if (!sharp) rebuilt.push({ ...pOnSecond });
        else if (distance(pOnFirst, X) > HIT_EPS) rebuilt.push({ ...X });
        continue;
      }
      if (i === startSecond) continue;
      rebuilt.push({ ...v[i]! });
    }
  }

  const cleaned: Vec2[] = [];
  for (const p of rebuilt) {
    if (
      cleaned.length === 0 ||
      distance(cleaned[cleaned.length - 1]!, p) > HIT_EPS
    ) {
      cleaned.push(p);
    }
  }
  if (
    closed &&
    cleaned.length >= 2 &&
    distance(cleaned[0]!, cleaned[cleaned.length - 1]!) < HIT_EPS
  ) {
    cleaned.pop();
  }
  if (cleaned.length < (closed ? 3 : 2)) {
    return { ok: false, reason: 'Intermediate chamfer collapsed polyline' };
  }
  const entity: Entity = {
    ...pline,
    geometry: { vertices: cleaned, closed },
  };
  if (!validateEntityGeometry(entity)) {
    return { ok: false, reason: 'Invalid intermediate chamfer polyline' };
  }
  return { ok: true, entity };
}

function closeOpenPolylineWithChamfer(
  pline: Extract<Entity, { type: 'polyline' }>,
  firstSeg: number,
  lastSeg: number,
  P1: Vec2,
  P2: Vec2,
  d1OnFirst: boolean,
): { ok: true; entity: Entity } | { ok: false; reason: string } {
  if (pline.geometry.closed) {
    return { ok: false, reason: 'Polyline is already closed' };
  }
  const v = pline.geometry.vertices;
  const last = v.length - 2; // last segment index for open pline
  if (last < 1) return { ok: false, reason: 'Open polyline too short to close' };
  const isTerminal =
    (firstSeg === 0 && lastSeg === last) ||
    (firstSeg === last && lastSeg === 0);
  if (!isTerminal) {
    return { ok: false, reason: 'Closing requires first and last segments' };
  }

  // Endpoints of open pline: v[0] and v[n-1]. Chamfer cuts those terminals.
  // If first selection is segment 0: P_on_first near start side = cut of first segment from start.
  // Terminal segments: seg0 = v0→v1, lastSeg = v[n-2]→v[n-1].
  // After chamfer: new start = cut on first segment toward interior, new end = cut on last,
  // then close with chamfer connecting the two cuts, closed=true.
  let cutStart: Vec2;
  let cutEnd: Vec2;
  if (firstSeg === 0) {
    cutStart = d1OnFirst ? P1 : P2;
    cutEnd = d1OnFirst ? P2 : P1;
  } else {
    cutEnd = d1OnFirst ? P1 : P2;
    cutStart = d1OnFirst ? P2 : P1;
  }

  const rebuilt: Vec2[] = [{ ...cutStart }];
  for (let i = 1; i < v.length - 1; i += 1) rebuilt.push({ ...v[i]! });
  rebuilt.push({ ...cutEnd });
  // Closed polyline should not duplicate the closing vertex in RateCAD schema.
  const entity: Entity = {
    ...pline,
    geometry: { vertices: rebuilt, closed: true },
  };
  if (!validateEntityGeometry(entity)) {
    return { ok: false, reason: 'Invalid closed chamfered polyline' };
  }
  // Ensure at least 3 verts
  if (rebuilt.length < 3) {
    return { ok: false, reason: 'Closed chamfer needs at least three vertices' };
  }
  return { ok: true, entity };
}

function sharpCorner(
  edge1: LinearEdge,
  edge2: LinearEdge,
  X: Vec2,
  pick1: Vec2,
  pick2: Vec2,
  trim: boolean,
): ChamferComputeResult {
  if (!trim) {
    return fail('Zero-distance chamfer with No Trim is a no-op');
  }
  const safety = sharpCornerExtensionBudget(edge1, edge2, X);
  if (!safety.ok) return fail(safety.reason);

  if (edge1.source.id === edge2.source.id && edge1.source.type === 'polyline') {
    const pl = edge1.source;
    const v = pl.geometry.vertices.map((p) => ({ ...p }));
    const nSeg = segmentCount(pl);
    const adjacent = segmentsAdjacent(
      pl.geometry.closed,
      nSeg,
      edge1.segmentIndex,
      edge2.segmentIndex,
    );
    const intermediate = segmentsIntermediate(
      pl.geometry.closed,
      nSeg,
      edge1.segmentIndex,
      edge2.segmentIndex,
    );

    if (adjacent) {
      let vertexIndex = (edge1.segmentIndex + 1) % v.length;
      if (
        pl.geometry.closed
          ? (edge1.segmentIndex + 1) % nSeg !== edge2.segmentIndex
          : edge1.segmentIndex + 1 !== edge2.segmentIndex
      ) {
        vertexIndex = (edge2.segmentIndex + 1) % v.length;
      }
      v[vertexIndex] = { ...X };
      const entity: Entity = {
        ...pl,
        geometry: { ...pl.geometry, vertices: v },
      };
      if (!validateEntityGeometry(entity)) {
        return fail('Sharp corner produced invalid polyline');
      }
      return {
        ok: true,
        geometry: {
          vertex: X,
          p1: X,
          p2: X,
          d1: 0,
          d2: 0,
          length: 0,
          includedAngle: 0,
          chamferAngle: 0,
          sharp: true,
        },
        replacements: [entity],
        created: [],
        removedIds: [],
        previewEntities: [tint(entity)],
        hideEntityIds: [pl.id],
      };
    }

    if (intermediate) {
      const result = chamferPolylineIntermediate(
        pl,
        edge1.segmentIndex,
        edge2.segmentIndex,
        X,
        X,
        X,
        true,
      );
      if (!result.ok) return fail(result.reason);
      return {
        ok: true,
        geometry: {
          vertex: X,
          p1: X,
          p2: X,
          d1: 0,
          d2: 0,
          length: 0,
          includedAngle: 0,
          chamferAngle: 0,
          sharp: true,
        },
        replacements: [result.entity],
        created: [],
        removedIds: [],
        previewEntities: [tint(result.entity)],
        hideEntityIds: [pl.id],
      };
    }

    // First+last of open polyline → close at X
    if (!pl.geometry.closed) {
      const last = pl.geometry.vertices.length - 2;
      const terminal =
        (edge1.segmentIndex === 0 && edge2.segmentIndex === last) ||
        (edge2.segmentIndex === 0 && edge1.segmentIndex === last);
      if (terminal) {
        const closed = closeOpenPolylineWithChamfer(
          pl,
          edge1.segmentIndex,
          edge2.segmentIndex,
          X,
          X,
          edge1.segmentIndex === 0,
        );
        if (!closed.ok) return fail(closed.reason);
        return {
          ok: true,
          geometry: {
            vertex: X,
            p1: X,
            p2: X,
            d1: 0,
            d2: 0,
            length: 0,
            includedAngle: 0,
            chamferAngle: 0,
            sharp: true,
          },
          replacements: [closed.entity],
          created: [],
          removedIds: [],
          previewEntities: [tint(closed.entity)],
          hideEntityIds: [pl.id],
        };
      }
    }

    return fail('Polyline segments must be adjacent or separated by one segment');
  }

  const replacements: Entity[] = [];
  const hide: EntityId[] = [];
  const preview: Entity[] = [];
  for (const [edge, pick] of [
    [edge1, pick1] as const,
    [edge2, pick2] as const,
  ]) {
    if (edge.source.type !== 'line' && edge.source.type !== 'wall') {
      return fail('Zero-distance supports lines/walls and same-polyline vertices');
    }
    const next = applyLineTrim(edge.source, edge, X, X, pick);
    if (!next) return fail('Cannot form sharp corner');
    const g =
      next.type === 'line' || next.type === 'wall' ? next.geometry : null;
    if (!g) return fail('Cannot form sharp corner');
    const startCloser = distance(g.start, X) <= distance(g.end, X);
    let fixed: Entity;
    if (next.type === 'wall') {
      fixed = {
        ...next,
        geometry: {
          ...next.geometry,
          start: startCloser ? { ...X } : { ...g.start },
          end: startCloser ? { ...g.end } : { ...X },
        },
      };
    } else if (next.type === 'line') {
      fixed = {
        ...next,
        geometry: {
          start: startCloser ? { ...X } : { ...g.start },
          end: startCloser ? { ...g.end } : { ...X },
        },
      };
    } else {
      return fail('Cannot form sharp corner');
    }
    if (!validateEntityGeometry(fixed)) return fail('Invalid sharp-corner geometry');
    replacements.push(fixed);
    hide.push(edge.source.id);
    preview.push(tint(fixed));
  }
  return {
    ok: true,
    geometry: {
      vertex: X,
      p1: X,
      p2: X,
      d1: 0,
      d2: 0,
      length: 0,
      includedAngle: 0,
      chamferAngle: 0,
      sharp: true,
    },
    replacements,
    created: [],
    removedIds: [],
    previewEntities: preview,
    hideEntityIds: hide,
  };
}

export function chamferLineLine(
  edge1: LinearEdge,
  edge2: LinearEdge,
  pick1: Vec2,
  pick2: Vec2,
  options: ChamferOptions,
  chamferId: EntityId,
): ChamferComputeResult {
  const X = intersectInfiniteLines(edge1.a, edge1.b, edge2.a, edge2.b);
  if (!X || !isFiniteVec2(X)) {
    return fail('Supporting lines are parallel or do not intersect');
  }

  const dirs = resolveDirections(edge1, edge2, X, pick1, pick2);
  if ('ok' in dirs && dirs.ok === false) return fail(dirs.reason);
  const { u1, u2 } = dirs as { u1: Vec2; u2: Vec2 };

  const theta = includedAngle(u1, u2);
  if (theta < ANGLE_EPS || theta > Math.PI - ANGLE_EPS) {
    // Collinear / overlapping
    if (Math.abs(cross(u1, u2)) < ANGLE_EPS) {
      return fail('Lines are collinear — cannot chamfer');
    }
    return fail('Lines are nearly collinear — cannot chamfer');
  }

  const dist = resolveDistances(options, theta);
  if (!dist.ok) return fail(dist.reason);

  if (dist.sharp) {
    return sharpCorner(edge1, edge2, X, pick1, pick2, options.trim);
  }

  const geom = buildGeometry(X, u1, u2, dist.d1, dist.d2, dist.alpha, false);
  if (!(geom.length > HIT_EPS) || !isFiniteVec2(geom.p1) || !isFiniteVec2(geom.p2)) {
    return fail('Degenerate chamfer geometry');
  }

  // Validate angle method measured angle when applicable
  if (options.method === 'angle' && dist.alpha != null) {
    const measured = geom.chamferAngle ?? 0;
    if (Math.abs(measured - dist.alpha) > 1e-3) {
      // Recompute length formula check — still accept if within tolerance of trig
      const expectedL =
        (dist.d1 * Math.sin(theta)) / Math.sin(theta + dist.alpha);
      if (Math.abs(geom.length - expectedL) > 1e-4) {
        return fail('Angle-method geometry failed verification');
      }
    }
  }

  const samePolyline =
    edge1.source.id === edge2.source.id && edge1.source.type === 'polyline';

  if (samePolyline && edge1.source.type === 'polyline') {
    const pl = edge1.source;
    const nSeg = segmentCount(pl);
    const adjacent = segmentsAdjacent(
      pl.geometry.closed,
      nSeg,
      edge1.segmentIndex,
      edge2.segmentIndex,
    );
    const intermediate = segmentsIntermediate(
      pl.geometry.closed,
      nSeg,
      edge1.segmentIndex,
      edge2.segmentIndex,
    );
    const last = pl.geometry.vertices.length - 2;
    const terminal =
      !pl.geometry.closed &&
      ((edge1.segmentIndex === 0 && edge2.segmentIndex === last) ||
        (edge2.segmentIndex === 0 && edge1.segmentIndex === last));

    if (!options.trim) {
      const layerId = resolveChamferLayer(
        edge1.source,
        edge2.source,
        options.currentLayerId,
      );
      const line = makeChamferLineEntity(
        edge1.source,
        geom.p1,
        geom.p2,
        chamferId,
        layerId,
      );
      if (!validateEntityGeometry(line)) {
        return fail('Invalid chamfer line');
      }
      return {
        ok: true,
        geometry: geom,
        replacements: [],
        created: [line],
        removedIds: [],
        previewEntities: [tint(line)],
        hideEntityIds: [],
        message: 'No Trim: independent chamfer line',
      };
    }

    if (adjacent) {
      const plined = chamferPolylineVertex(
        pl,
        edge1.segmentIndex,
        edge2.segmentIndex,
        geom.p1,
        geom.p2,
      );
      if (!plined.ok) return fail(plined.reason);
      return {
        ok: true,
        geometry: geom,
        replacements: [plined.entity],
        created: [],
        removedIds: [],
        previewEntities: [tint(plined.entity)],
        hideEntityIds: [pl.id],
      };
    }

    if (intermediate) {
      const mid = chamferPolylineIntermediate(
        pl,
        edge1.segmentIndex,
        edge2.segmentIndex,
        geom.p1,
        geom.p2,
        X,
        false,
      );
      if (!mid.ok) return fail(mid.reason);
      return {
        ok: true,
        geometry: geom,
        replacements: [mid.entity],
        created: [],
        removedIds: [],
        previewEntities: [tint(mid.entity)],
        hideEntityIds: [pl.id],
      };
    }

    if (terminal) {
      const closed2 = closeOpenPolylineWithChamfer(
        pl,
        edge1.segmentIndex,
        edge2.segmentIndex,
        geom.p1,
        geom.p2,
        edge1.segmentIndex === 0,
      );
      if (!closed2.ok) return fail(closed2.reason);
      return {
        ok: true,
        geometry: geom,
        replacements: [closed2.entity],
        created: [],
        removedIds: [],
        previewEntities: [tint(closed2.entity)],
        hideEntityIds: [pl.id],
        message: 'Open polyline closed with chamfer',
      };
    }

    return fail(
      'Polyline segments must be adjacent, separated by one segment, or terminal segments',
    );
  }

  // Same rectangle, adjacent edges → single-corner conversion to polyline.
  const sameRectangle =
    edge1.source.id === edge2.source.id && edge1.source.type === 'rectangle';
  if (sameRectangle && edge1.source.type === 'rectangle') {
    const rect = edge1.source;
    const adjacent = segmentsAdjacent(
      true,
      4,
      edge1.segmentIndex,
      edge2.segmentIndex,
    );
    if (!adjacent) {
      return fail('Rectangle edges must meet at a corner');
    }

    if (!options.trim) {
      const layerId = resolveChamferLayer(
        edge1.source,
        edge2.source,
        options.currentLayerId,
      );
      const line = makeChamferLineEntity(
        edge1.source,
        geom.p1,
        geom.p2,
        chamferId,
        layerId,
      );
      if (!validateEntityGeometry(line)) {
        return fail('Invalid chamfer line');
      }
      return {
        ok: true,
        geometry: geom,
        replacements: [],
        created: [line],
        removedIds: [],
        previewEntities: [tint(line)],
        hideEntityIds: [],
        message: 'No Trim: independent chamfer line (rectangle unchanged)',
      };
    }

    const pline = rectangleToClosedPolyline(rect);
    const plined = chamferPolylineVertex(
      pline,
      edge1.segmentIndex,
      edge2.segmentIndex,
      geom.p1,
      geom.p2,
    );
    if (!plined.ok) return fail(plined.reason);

    if (!options.allowRectangleConversion) {
      return {
        ok: true,
        geometry: geom,
        replacements: [],
        created: [],
        removedIds: [],
        previewEntities: [tint(plined.entity)],
        hideEntityIds: [rect.id],
        requiresRectangleConversion: true,
        message:
          'This operation converts the rectangle to a closed polyline. Confirm conversion to proceed.',
      };
    }

    return {
      ok: true,
      geometry: geom,
      replacements: [plined.entity],
      created: [],
      removedIds: [],
      previewEntities: [tint(plined.entity)],
      hideEntityIds: [rect.id],
      message: 'Rectangle converted to chamfered polyline (single corner)',
    };
  }

  if (
    edge1.source.type === 'rectangle' ||
    edge2.source.type === 'rectangle'
  ) {
    return fail(
      'Chamfer a rectangle corner by selecting two adjacent sides, or use Polyline (P) for all corners',
    );
  }

  const layerId = resolveChamferLayer(
    edge1.source,
    edge2.source,
    options.currentLayerId,
  );
  const chamferLine = makeChamferLineEntity(
    edge1.source,
    geom.p1,
    geom.p2,
    chamferId,
    layerId,
  );
  if (!validateEntityGeometry(chamferLine)) {
    return fail('Invalid chamfer line');
  }

  if (!options.trim) {
    return {
      ok: true,
      geometry: geom,
      replacements: [],
      created: [chamferLine],
      removedIds: [],
      previewEntities: [tint(chamferLine)],
      hideEntityIds: [],
    };
  }

  const replacements: Entity[] = [];
  const hideEntityIds: EntityId[] = [];
  const previewModified: Entity[] = [];

  for (const [edge, P, pick] of [
    [edge1, geom.p1, pick1] as const,
    [edge2, geom.p2, pick2] as const,
  ]) {
    if (edge.source.type === 'line' || edge.source.type === 'wall') {
      const next = applyLineTrim(edge.source, edge, P, X, pick);
      if (!next) {
        return fail(
          'Unable to create chamfer. Specified distance is too large for retained length.',
        );
      }
      if (!validateEntityGeometry(next)) {
        return fail('Chamfer produced invalid line geometry');
      }
      replacements.push(next);
      hideEntityIds.push(edge.source.id);
      previewModified.push(tint(next));
    } else if (edge.source.type === 'polyline') {
      return fail(
        'Select two segments of the same polyline to chamfer a corner',
      );
    } else {
      return fail('Unsupported source for chamfer');
    }
  }

  return {
    ok: true,
    geometry: geom,
    replacements,
    created: [chamferLine],
    removedIds: [],
    previewEntities: [...previewModified, tint(chamferLine)],
    hideEntityIds,
  };
}

function rectangleToClosedPolyline(
  rect: Extract<Entity, { type: 'rectangle' }>,
): Extract<Entity, { type: 'polyline' }> {
  const segs = cuttingSegments(rect);
  const verts = segs.map((s) => ({ ...s.a }));
  return {
    id: rect.id,
    type: 'polyline',
    layerId: rect.layerId,
    visible: rect.visible,
    locked: rect.locked,
    geometry: { vertices: verts, closed: true },
    properties: structuredClone(rect.properties ?? {}),
    metadata: {
      ...(rect.metadata ?? {}),
      convertedFromRectangle: true,
    },
  };
}

function cornerCutsFromOriginal(
  verts: Vec2[],
  closed: boolean,
  d1: number,
  d2: number,
): {
  applied: Array<{ vertexIndex: number; p1: Vec2; p2: Vec2 }>;
  skipped: ChamferSkippedCorner[];
} {
  const n = verts.length;
  const cornerCount = closed ? n : Math.max(0, n - 2);
  const applied: Array<{ vertexIndex: number; p1: Vec2; p2: Vec2 }> = [];
  const skipped: ChamferSkippedCorner[] = [];
  const proposed = new Map<
    number,
    { cutPrev: number; cutNext: number; p1: Vec2; p2: Vec2 }
  >();

  for (let ci = 0; ci < cornerCount; ci += 1) {
    const vertexIndex = closed ? ci : ci + 1;
    const i0 = closed ? (vertexIndex - 1 + n) % n : vertexIndex - 1;
    const i1 = vertexIndex;
    const i2 = closed ? (vertexIndex + 1) % n : vertexIndex + 1;
    const A = verts[i0]!;
    const B = verts[i1]!;
    const C = verts[i2]!;
    const lenPrev = distance(A, B);
    const lenNext = distance(B, C);
    const uPrev = normalize(sub(A, B));
    const uNext = normalize(sub(C, B));
    if (!uPrev || !uNext) {
      skipped.push({ vertexIndex, reason: 'Degenerate corner' });
      continue;
    }
    const theta = includedAngle(uPrev, uNext);
    if (theta < ANGLE_EPS || theta > Math.PI - ANGLE_EPS) {
      skipped.push({ vertexIndex, reason: 'Collinear corner' });
      continue;
    }
    // Deterministic unequal-distance policy: d1 on incoming (prev), d2 on outgoing (next)
    if (d1 > lenPrev - HIT_EPS || d2 > lenNext - HIT_EPS) {
      skipped.push({
        vertexIndex,
        reason: 'Segment too short for chamfer distances',
      });
      continue;
    }
    const p1 = add(B, scale(uPrev, d1));
    const p2 = add(B, scale(uNext, d2));
    proposed.set(vertexIndex, {
      cutPrev: d1,
      cutNext: d2,
      p1,
      p2,
    });
  }

  // Conflict: neighboring corners consuming the same segment beyond capacity
  const ordered = [...proposed.keys()].sort((a, b) => a - b);
  const conflicted = new Set<number>();
  for (let i = 0; i < ordered.length; i += 1) {
    const a = ordered[i]!;
    const b = ordered[(i + 1) % ordered.length]!;
    if (!closed && i === ordered.length - 1) break;
    const pa = proposed.get(a)!;
    const pb = proposed.get(b)!;
    // Shared segment between vertex a and b
    const segStart = a;
    const segEnd = closed ? (a + 1) % n : a + 1;
    if (segEnd !== b && !(closed && a === ordered[ordered.length - 1]! && b === ordered[0]!)) {
      // only check true neighbors along the polyline
      const expectedNext = closed ? (a + 1) % n : a + 1;
      if (b !== expectedNext) continue;
    }
    const segLen = distance(verts[segStart]!, verts[closed ? (segStart + 1) % n : segStart + 1]!);
    if (pa.cutNext + pb.cutPrev > segLen - HIT_EPS) {
      conflicted.add(a);
      conflicted.add(b);
    }
  }

  for (const [vertexIndex, cut] of proposed) {
    if (conflicted.has(vertexIndex)) {
      skipped.push({
        vertexIndex,
        reason: 'Neighboring chamfers conflict on shared segment',
      });
      continue;
    }
    applied.push({ vertexIndex, p1: cut.p1, p2: cut.p2 });
  }

  return { applied, skipped };
}

function applyCornerCuts(
  verts: Vec2[],
  closed: boolean,
  cuts: Array<{ vertexIndex: number; p1: Vec2; p2: Vec2 }>,
): Vec2[] {
  const byIndex = new Map(cuts.map((c) => [c.vertexIndex, c]));
  const out: Vec2[] = [];
  for (let i = 0; i < verts.length; i += 1) {
    const cut = byIndex.get(i);
    if (cut) {
      out.push({ ...cut.p1 });
      out.push({ ...cut.p2 });
    } else {
      out.push({ ...verts[i]! });
    }
  }
  const cleaned: Vec2[] = [];
  for (const p of out) {
    if (
      cleaned.length === 0 ||
      distance(cleaned[cleaned.length - 1]!, p) > HIT_EPS
    ) {
      cleaned.push(p);
    }
  }
  if (
    closed &&
    cleaned.length >= 2 &&
    distance(cleaned[0]!, cleaned[cleaned.length - 1]!) < HIT_EPS
  ) {
    cleaned.pop();
  }
  return cleaned;
}

export function chamferPolylineAll(
  pline: Extract<Entity, { type: 'polyline' }>,
  options: ChamferOptions,
): ChamferComputeResult {
  const d1 =
    options.method === 'distance' ? options.distance1 : options.angleDistance;
  const d2 =
    options.method === 'distance'
      ? options.distance2
      : // Angle method on whole polyline: compute per-corner — use distance method equal only when angle implies
        options.distance2;

  if (options.method === 'angle') {
    // Whole-polyline Angle method: apply same angle at each corner via per-corner d2.
    // For simplicity and determinism, require distance method for Polyline option unless
    // angle is zero (sharp) — otherwise compute d2 per corner.
    if (options.angleDistance <= EPS && options.angle <= EPS) {
      return fail('Polyline sharp-corner (0,0) is not applied in Polyline mode');
    }
  }

  if (!(d1 >= 0) || !(d2 >= 0) || !Number.isFinite(d1) || !Number.isFinite(d2)) {
    return fail('Invalid chamfer distances');
  }
  if (d1 <= EPS && d2 <= EPS) {
    return fail('Polyline option requires positive distances (use pair pick for sharp)');
  }

  // Angle method: convert each corner individually
  if (options.method === 'angle') {
    const verts = pline.geometry.vertices.map((p) => ({ ...p }));
    const closed = pline.geometry.closed;
    const n = verts.length;
    const cornerCount = closed ? n : Math.max(0, n - 2);
    const applied: Array<{ vertexIndex: number; p1: Vec2; p2: Vec2 }> = [];
    const skipped: ChamferSkippedCorner[] = [];
    for (let ci = 0; ci < cornerCount; ci += 1) {
      const vertexIndex = closed ? ci : ci + 1;
      const i0 = closed ? (vertexIndex - 1 + n) % n : vertexIndex - 1;
      const i1 = vertexIndex;
      const i2 = closed ? (vertexIndex + 1) % n : vertexIndex + 1;
      const A = verts[i0]!;
      const B = verts[i1]!;
      const C = verts[i2]!;
      const uPrev = normalize(sub(A, B));
      const uNext = normalize(sub(C, B));
      if (!uPrev || !uNext) {
        skipped.push({ vertexIndex, reason: 'Degenerate corner' });
        continue;
      }
      const theta = includedAngle(uPrev, uNext);
      const dist = resolveDistances(options, theta);
      if (!dist.ok || dist.sharp) {
        skipped.push({
          vertexIndex,
          reason: dist.ok ? 'Sharp skipped in polyline mode' : dist.reason,
        });
        continue;
      }
      if (
        dist.d1 > distance(A, B) - HIT_EPS ||
        dist.d2 > distance(B, C) - HIT_EPS
      ) {
        skipped.push({
          vertexIndex,
          reason: 'Segment too short for chamfer distances',
        });
        continue;
      }
      applied.push({
        vertexIndex,
        p1: add(B, scale(uPrev, dist.d1)),
        p2: add(B, scale(uNext, dist.d2)),
      });
    }
    // Conflict check
    const { applied: okCuts, skipped: moreSkip } = cornerCutsFromOriginal(
      verts,
      closed,
      // Use max of applied to conflict-check via distance path: rebuild proposed from applied
      0,
      0,
    );
    void okCuts;
    // Manual conflict on applied
    const conflicted = new Set<number>();
    const ordered = applied.map((a) => a.vertexIndex).sort((a, b) => a - b);
    for (let i = 0; i < ordered.length; i += 1) {
      const a = ordered[i]!;
      const b = ordered[(i + 1) % ordered.length]!;
      if (!closed && i === ordered.length - 1) break;
      const expectedNext = closed ? (a + 1) % n : a + 1;
      if (b !== expectedNext) continue;
      const ca = applied.find((x) => x.vertexIndex === a)!;
      const cb = applied.find((x) => x.vertexIndex === b)!;
      const segLen = distance(verts[a]!, verts[expectedNext]!);
      const cutA = distance(ca.p2, verts[a]!);
      const cutB = distance(cb.p1, verts[b]!);
      if (cutA + cutB > segLen - HIT_EPS) {
        conflicted.add(a);
        conflicted.add(b);
      }
    }
    const finalCuts = applied.filter((c) => {
      if (conflicted.has(c.vertexIndex)) {
        skipped.push({
          vertexIndex: c.vertexIndex,
          reason: 'Neighboring chamfers conflict on shared segment',
        });
        return false;
      }
      return true;
    });
    skipped.push(...moreSkip.filter(() => false));
    if (!finalCuts.length) {
      return fail(
        skipped[0]
          ? `No vertices chamfered. ${skipped[0].reason}`
          : 'No eligible vertices',
      );
    }
    if (!options.trim) {
      const created: Entity[] = [];
      for (let i = 0; i < finalCuts.length; i += 1) {
        const c = finalCuts[i]!;
        created.push(
          makeChamferLineEntity(
            pline,
            c.p1,
            c.p2,
            `${pline.id}#chamfer-${i}` as EntityId,
            pline.layerId,
          ),
        );
      }
      return {
        ok: true,
        geometry: null,
        replacements: [],
        created,
        removedIds: [],
        previewEntities: created.map(tint),
        hideEntityIds: [],
        skippedCorners: skipped,
        message: `Chamfered ${finalCuts.length} corner(s) (No Trim)` +
          (skipped.length ? `; skipped ${skipped.length}` : ''),
      };
    }
    const nextVerts = applyCornerCuts(verts, closed, finalCuts);
    const entity: Entity = {
      ...pline,
      geometry: { vertices: nextVerts, closed },
    };
    if (!validateEntityGeometry(entity)) {
      return fail('Chamfered polyline failed validation');
    }
    return {
      ok: true,
      geometry: null,
      replacements: [entity],
      created: [],
      removedIds: [],
      previewEntities: [tint(entity)],
      hideEntityIds: [pline.id],
      skippedCorners: skipped,
      message:
        `Chamfered ${finalCuts.length} vertex(ices)` +
        (skipped.length ? `; skipped ${skipped.length}` : ''),
    };
  }

  const { applied, skipped } = cornerCutsFromOriginal(
    pline.geometry.vertices,
    pline.geometry.closed,
    d1,
    d2,
  );
  if (!applied.length) {
    return fail(
      skipped[0]
        ? `No vertices chamfered. ${skipped[0].reason}`
        : 'No eligible vertices',
    );
  }

  if (!options.trim) {
    const created: Entity[] = [];
    for (let i = 0; i < applied.length; i += 1) {
      const c = applied[i]!;
      const line = makeChamferLineEntity(
        pline,
        c.p1,
        c.p2,
        `${pline.id}#chamfer-${i}` as EntityId,
        pline.layerId,
      );
      if (!validateEntityGeometry(line)) {
        return fail('Invalid No-Trim chamfer line');
      }
      created.push(line);
    }
    return {
      ok: true,
      geometry: null,
      replacements: [],
      created,
      removedIds: [],
      previewEntities: created.map(tint),
      hideEntityIds: [],
      skippedCorners: skipped,
      message:
        `Chamfered ${applied.length} corner(s) (No Trim)` +
        (skipped.length ? `; skipped ${skipped.length}` : ''),
    };
  }

  const nextVerts = applyCornerCuts(
    pline.geometry.vertices,
    pline.geometry.closed,
    applied,
  );
  const entity: Entity = {
    ...pline,
    geometry: {
      vertices: nextVerts,
      closed: pline.geometry.closed,
    },
  };
  if (!validateEntityGeometry(entity)) {
    return fail('Chamfered polyline failed validation');
  }
  return {
    ok: true,
    geometry: null,
    replacements: [entity],
    created: [],
    removedIds: [],
    previewEntities: [tint(entity)],
    hideEntityIds: [pline.id],
    skippedCorners: skipped,
    message:
      `Chamfered ${applied.length} vertex(ices)` +
      (skipped.length ? `; skipped ${skipped.length}` : ''),
  };
}

export function chamferRectangleAll(
  rect: Extract<Entity, { type: 'rectangle' }>,
  options: ChamferOptions,
): ChamferComputeResult {
  if (!options.allowRectangleConversion) {
    const preview = chamferPolylineAll(rectangleToClosedPolyline(rect), {
      ...options,
      trim: true,
    });
    if (!preview.ok) return preview;
    return {
      ...preview,
      replacements: [],
      created: [],
      removedIds: [],
      requiresRectangleConversion: true,
      message:
        'Rectangle will become a closed polyline. Confirm conversion to proceed.',
      previewEntities: preview.previewEntities,
      hideEntityIds: [rect.id],
    };
  }
  const pline = rectangleToClosedPolyline(rect);
  const result = chamferPolylineAll(pline, options);
  if (!result.ok) return result;
  return {
    ...result,
    message:
      (result.message ?? 'Rectangle converted to chamfered polyline') +
      ' (converted from rectangle)',
  };
}

export function computeChamfer(
  first: ChamferPick,
  second: ChamferPick,
  options: ChamferOptions,
  chamferId: EntityId,
): ChamferComputeResult {
  const unsupported = new Set([
    'circle',
    'arc',
    'text',
    'dimension',
    'leader',
    'block',
    'door',
    'window',
    'room',
  ]);
  if (
    unsupported.has(first.entity.type) ||
    unsupported.has(second.entity.type)
  ) {
    return fail(
      `Unsupported CHAMFER source: ${first.entity.type}/${second.entity.type}`,
    );
  }
  if (first.entity.type === 'block' || second.entity.type === 'block') {
    return fail('Block references cannot be chamfered');
  }

  const e1 = resolveLinearEdge(first);
  const e2 = resolveLinearEdge(second);
  if (!e1 || !e2) {
    return fail('Chamfer requires linear edges (line, wall, polyline segment)');
  }
  if (
    e1.source.id === e2.source.id &&
    e1.segmentIndex === e2.segmentIndex &&
    e1.source.type !== 'polyline'
  ) {
    return fail('Select two distinct objects or polyline segments');
  }
  if (
    e1.source.id === e2.source.id &&
    e1.segmentIndex === e2.segmentIndex
  ) {
    return fail('Select two distinct polyline segments');
  }

  return chamferLineLine(
    e1,
    e2,
    first.worldPoint,
    second.worldPoint,
    options,
    chamferId,
  );
}

export function validateChamferResult(result: ChamferComputeResult): boolean {
  if (!result.ok) return false;
  if (result.requiresRectangleConversion) {
    // Preview-only conversion gate — not yet a commit payload.
    for (const e of result.previewEntities) {
      if (!validateEntityGeometry(e)) return false;
    }
    return true;
  }
  for (const e of [...result.replacements, ...result.created]) {
    if (!validateEntityGeometry(e)) return false;
  }
  if (
    result.replacements.length === 0 &&
    result.created.length === 0 &&
    !result.geometry?.sharp
  ) {
    return false;
  }
  return true;
}

export function defaultChamferSettings(): {
  chamferA: number;
  chamferB: number;
  chamferC: number;
  chamferD: number;
  chamMode: 0 | 1;
  /** Shared with FILLET as RateCAD TRIMMODE equivalent (`filletTrim`). */
  filletTrim: boolean;
} {
  return {
    chamferA: 0,
    chamferB: 0,
    chamferC: 0,
    chamferD: 0,
    chamMode: 0,
    filletTrim: true,
  };
}
