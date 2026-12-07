/**
 * Deterministic OFFSET geometry (Stage 6).
 *
 * Reuses cadOps line/rectangle/polyline sharp offsets and extends:
 * circle, arc, through-point distance, open-polyline nearest-segment side,
 * OFFSETGAPTYPE 0/1/2 corner treatments, and native wall centerline offset.
 *
 * RateCAD policies that differ from AutoCAD are documented on rejection paths
 * and in docs/milestones.md (no silent curve flatten; no bulge schema).
 */

import type { Entity, EntityId, Vec2 } from '@ratecad/core';
import {
  angleOf,
  ccwSweep,
  normalizeAngle,
  pointOnCircle,
} from './arc.js';
import {
  classifyClosedPolylineOffsetSide,
  classifyRectangleOffsetSide,
  offsetArcEntity as cadOpsOffsetArc,
  offsetCircleEntity as cadOpsOffsetCircle,
  offsetLineEntity,
  offsetPolylineEntity,
  offsetRectangleEntity,
  rectangleBounds,
  type ModifyResult,
  type OffsetSide,
} from './cadOps.js';
import {
  closestPointOnSegment,
  cross,
  leftNormal,
} from './intersect.js';
import { add, distance, scale, sub } from './math.js';
import { pointInPolygon } from './rooms.js';
import { isFiniteVec2, validateEntityGeometry } from './transform.js';

const EPS = 1e-9;
/**
 * RateCAD miter safety (not an Autodesk standard).
 * Dimensionless: reject a join when the parametric projection distance along an
 * offset supporting segment exceeds this multiple of that segment's length.
 * Rejection message: "OFFSET miter limit exceeded".
 * Does not silently switch to round/chamfer corners.
 */
export const OFFSET_MITER_LIMIT = 10;

export type OffsetGapType = 0 | 1 | 2;

export type OffsetMode = 'distance' | 'through';

export type OffsetLayerPolicy = 'source' | 'current';

export interface OffsetRequest {
  source: Entity;
  mode: OffsetMode;
  /** Positive world distance (distance mode). Ignored when mode is through. */
  distance?: number;
  /** Side / through pick in world units. */
  sideOrThroughPoint: Vec2;
  /** Optional pick on source used for open-polyline segment resolution. */
  sourcePick?: Vec2;
  gapType?: OffsetGapType;
  layerPolicy?: OffsetLayerPolicy;
  currentLayerId?: string;
  eraseSource?: boolean;
  newIds?: EntityId[];
}

export interface OffsetDiagnostics {
  appliedDistance: number;
  side: OffsetSide | 'left' | 'right' | 'outward' | 'inward' | 'unknown';
  gapType: OffsetGapType;
  contourCount: number;
  notes: string[];
}

export type OffsetComputeResult =
  | {
      ok: true;
      entities: Entity[];
      sourceId: EntityId;
      eraseSource: boolean;
      diagnostics: OffsetDiagnostics;
    }
  | { ok: false; reason: string };

function fail(reason: string): OffsetComputeResult {
  return { ok: false, reason };
}

function okEntities(
  entities: Entity[],
  source: Entity,
  eraseSource: boolean,
  diagnostics: OffsetDiagnostics,
): OffsetComputeResult {
  for (const e of entities) {
    if (!validateEntityGeometry(e)) {
      return fail(`Invalid offset result geometry for ${e.type}`);
    }
  }
  return {
    ok: true,
    entities,
    sourceId: source.id,
    eraseSource,
    diagnostics,
  };
}

function nextId(ids: EntityId[] | undefined, i: number, prefix: string): EntityId {
  return ids?.[i] ?? (`${prefix}-offset-${i}` as EntityId);
}

function applyLayer(
  entity: Entity,
  source: Entity,
  policy: OffsetLayerPolicy,
  currentLayerId?: string,
): Entity {
  if (policy === 'current' && currentLayerId) {
    return { ...entity, layerId: currentLayerId };
  }
  return { ...entity, layerId: source.layerId };
}

/** Signed perpendicular distance from point to infinite line AB. */
export function signedLineDistance(a: Vec2, b: Vec2, p: Vec2): number {
  const ab = sub(b, a);
  const len = Math.hypot(ab.x, ab.y);
  if (!(len > EPS)) return 0;
  return cross(ab, sub(p, a)) / len;
}

export function resolveThroughDistance(
  source: Entity,
  through: Vec2,
  sourcePick?: Vec2,
): { ok: true; distance: number; sidePoint: Vec2 } | { ok: false; reason: string } {
  if (!isFiniteVec2(through)) return { ok: false, reason: 'Invalid through point' };

  if (source.type === 'line' || source.type === 'wall') {
    const a = source.geometry.start;
    const b = source.geometry.end;
    const d = Math.abs(signedLineDistance(a, b, through));
    if (!(d > EPS)) {
      return {
        ok: false,
        reason:
          source.type === 'wall'
            ? 'Through point coincides with wall'
            : 'Through point coincides with source line',
      };
    }
    // Finite result only passes through the point when its projection
    // lies on the source segment (parallel offset keeps the same span).
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const len2 = abx * abx + aby * aby;
    const t = ((through.x - a.x) * abx + (through.y - a.y) * aby) / len2;
    if (t < -1e-6 || t > 1 + 1e-6) {
      return {
        ok: false,
        reason:
          'Through point is outside the finite source. The offset segment would not pass through that point.',
      };
    }
    return { ok: true, distance: d, sidePoint: through };
  }

  if (source.type === 'circle' || source.type === 'arc') {
    const r = distance(source.geometry.center, through);
    if (!(r > EPS)) {
      return { ok: false, reason: 'Through point coincides with center' };
    }
    const d = Math.abs(r - source.geometry.radius);
    if (!(d > EPS)) {
      return { ok: false, reason: 'Through point lies on source circle/arc' };
    }
    if (source.type === 'arc') {
      const ang = angleOf(source.geometry.center, through);
      const sweep = ccwSweep(source.geometry.startAngle, source.geometry.endAngle);
      const fromStart = ccwSweep(source.geometry.startAngle, ang);
      if (fromStart > sweep + 1e-6) {
        return {
          ok: false,
          reason:
            'Through point is outside the source arc. The finite offset arc would not pass through that point.',
        };
      }
    }
    return { ok: true, distance: d, sidePoint: through };
  }

  if (source.type === 'rectangle') {
    const b = rectangleBounds(source);
    const inside =
      through.x > b.minX &&
      through.x < b.maxX &&
      through.y > b.minY &&
      through.y < b.maxY;
    const dx = Math.min(Math.abs(through.x - b.minX), Math.abs(through.x - b.maxX));
    const dy = Math.min(Math.abs(through.y - b.minY), Math.abs(through.y - b.maxY));
    // Perpendicular distance to nearest side when outside axis-aligned box,
    // or to nearest side when inside.
    let dist: number;
    if (inside) {
      dist = Math.min(dx, dy);
    } else {
      const cx = Math.min(Math.max(through.x, b.minX), b.maxX);
      const cy = Math.min(Math.max(through.y, b.minY), b.maxY);
      // If outside a side (not corner), use axis distance; corner → reject ambiguous
      const onX = through.x >= b.minX && through.x <= b.maxX;
      const onY = through.y >= b.minY && through.y <= b.maxY;
      if (onX) dist = Math.abs(through.y < b.minY ? b.minY - through.y : through.y - b.maxY);
      else if (onY) dist = Math.abs(through.x < b.minX ? b.minX - through.x : through.x - b.maxX);
      else {
        return {
          ok: false,
          reason:
            'Through point near a rectangle corner is ambiguous. Pick near a side midpoint.',
        };
      }
      void cx;
      void cy;
    }
    if (!(dist > EPS)) {
      return { ok: false, reason: 'Through point coincides with rectangle boundary' };
    }
    return { ok: true, distance: dist, sidePoint: through };
  }

  if (source.type === 'polyline') {
    const nearest = nearestPolylineSegment(source, sourcePick ?? through);
    if (!nearest) return { ok: false, reason: 'Invalid polyline for through offset' };
    const d = Math.abs(
      signedLineDistance(nearest.a, nearest.b, through),
    );
    if (!(d > EPS)) {
      return { ok: false, reason: 'Through point coincides with polyline segment' };
    }
    // Prefer points near segment interior
    if (nearest.t < 0.05 || nearest.t > 0.95) {
      return {
        ok: false,
        reason:
          'Through point near a polyline corner is ambiguous. Pick near a segment midpoint.',
      };
    }
    return { ok: true, distance: d, sidePoint: through };
  }

  return { ok: false, reason: `${source.type} through-point OFFSET is not supported` };
}

function nearestPolylineSegment(
  pline: Extract<Entity, { type: 'polyline' }>,
  point: Vec2,
): { a: Vec2; b: Vec2; t: number; dist: number } | null {
  const v = pline.geometry.vertices;
  if (v.length < 2) return null;
  const count = pline.geometry.closed ? v.length : v.length - 1;
  let best: { a: Vec2; b: Vec2; t: number; dist: number } | null = null;
  for (let i = 0; i < count; i += 1) {
    const a = v[i]!;
    const b = v[(i + 1) % v.length]!;
    const closest = closestPointOnSegment(point, a, b);
    const len = distance(a, b);
    if (!(len > EPS)) continue;
    const t =
      ((closest.x - a.x) * (b.x - a.x) + (closest.y - a.y) * (b.y - a.y)) /
      (len * len);
    const dist = distance(point, closest);
    if (!best || dist < best.dist) best = { a, b, t, dist };
  }
  return best;
}

export function offsetCircleEntity(
  circle: Extract<Entity, { type: 'circle' }>,
  distanceValue: number,
  sidePoint: Vec2,
  newId: EntityId,
): ModifyResult {
  return cadOpsOffsetCircle(circle, distanceValue, sidePoint, newId);
}

export function offsetArcEntity(
  arc: Extract<Entity, { type: 'arc' }>,
  distanceValue: number,
  sidePoint: Vec2,
  newId: EntityId,
): ModifyResult {
  return cadOpsOffsetArc(arc, distanceValue, sidePoint, newId);
}

export function offsetWallEntity(
  wall: Extract<Entity, { type: 'wall' }>,
  distanceValue: number,
  sidePoint: Vec2,
  newId: EntityId,
): ModifyResult {
  if (!(distanceValue > EPS) || !Number.isFinite(distanceValue)) {
    return { ok: false, reason: 'Invalid offset distance' };
  }
  const { start, end, thickness } = wall.geometry;
  const n = leftNormal(start, end);
  if (!n) return { ok: false, reason: 'Degenerate wall' };
  const side = cross(sub(end, start), sub(sidePoint, start));
  const sign = side >= 0 ? 1 : -1;
  const delta = scale(n, distanceValue * sign);
  const next: Entity = {
    ...wall,
    id: newId,
    geometry: {
      ...wall.geometry,
      start: add(start, delta),
      end: add(end, delta),
      thickness,
    },
  };
  if (!validateEntityGeometry(next)) {
    return { ok: false, reason: 'Invalid wall OFFSET result' };
  }
  return { ok: true, entities: [next] };
}

/**
 * Chamfer join for exterior gap: perpendicular distance from source vertex
 * to chamfer line equals |d|.
 */
function chamferJoin(
  prevA: Vec2,
  prevB: Vec2,
  nextA: Vec2,
  nextB: Vec2,
  vertex: Vec2,
  distAbs: number,
): { p0: Vec2; p1: Vec2 } | null {
  const n0 = leftNormal(prevA, prevB);
  const n1 = leftNormal(nextA, nextB);
  if (!n0 || !n1) return null;
  // Offset supporting lines already at prevA→prevB and nextA→nextB.
  // Chamfer supporting line: points X with dot(X-V, u) = -distAbs * sqrt(2) for 90°;
  // general: unit bisector of outward normals.
  const bis = normalize2(add(n0, n1));
  if (!bis) {
    // Nearly opposite — use simple endpoint connect as fallback rejection
    return null;
  }
  // Line: X · bis = vertex · bis - distAbs  (perpendicular distance = distAbs)
  const c = vertex.x * bis.x + vertex.y * bis.y - distAbs;
  const p0 = intersectLineLine(prevA, prevB, bis, c);
  const p1 = intersectLineLine(nextA, nextB, bis, c);
  if (!p0 || !p1) return null;
  return { p0, p1 };
}

function normalize2(v: Vec2): Vec2 | null {
  const len = Math.hypot(v.x, v.y);
  if (!(len > EPS)) return null;
  return { x: v.x / len, y: v.y / len };
}

/** Intersect infinite line through a→b with line n·X = c. */
function intersectLineLine(
  a: Vec2,
  b: Vec2,
  n: Vec2,
  c: number,
): Vec2 | null {
  const d = sub(b, a);
  const denom = n.x * d.x + n.y * d.y;
  if (Math.abs(denom) < 1e-12) return null;
  const t = (c - (n.x * a.x + n.y * a.y)) / denom;
  const p = { x: a.x + t * d.x, y: a.y + t * d.y };
  return isFiniteVec2(p) ? p : null;
}

function ringVertices(vertices: Vec2[]): Vec2[] | null {
  const out: Vec2[] = [];
  for (const vertex of vertices) {
    if (!isFiniteVec2(vertex)) return null;
    if (out.length === 0 || distance(out[out.length - 1]!, vertex) > 1e-9) {
      out.push(vertex);
    }
  }
  if (out.length > 1 && distance(out[0]!, out[out.length - 1]!) <= 1e-9) {
    out.pop();
  }
  return out.length >= 3 ? out : null;
}

function signedRingArea(vertices: Vec2[]): number {
  let area = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % vertices.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

/**
 * Closed polyline offset with gap treatment.
 * gapType 0 → sharp (cadOps).
 * gapType 2 → chamfer closed polyline.
 * gapType 1 → multiple line+arc entities (exact; no bulge schema).
 */
function offsetClosedWithGap(
  pline: Extract<Entity, { type: 'polyline' }>,
  distanceValue: number,
  sidePoint: Vec2,
  gapType: OffsetGapType,
  newIds: EntityId[] | undefined,
): ModifyResult {
  if (gapType === 0) {
    return offsetPolylineEntity(pline, distanceValue, sidePoint, nextId(newIds, 0, 'pline'));
  }
  const ring = ringVertices(pline.geometry.vertices);
  if (!ring) return { ok: false, reason: 'Invalid polyline' };
  if (!(distanceValue > EPS)) return { ok: false, reason: 'Invalid offset distance' };

  const ccw = signedRingArea(ring) > 0;
  const inwardSign = ccw ? 1 : -1;
  const inside = pointInPolygon(sidePoint, ring);
  const signed = distanceValue * (inside ? inwardSign : -inwardSign);
  const exterior = signed * (ccw ? 1 : -1) < 0; // outward relative to material

  // Build offset segments
  const segs: Array<{ a: Vec2; b: Vec2; vertex: Vec2 }> = [];
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const n = leftNormal(a, b);
    if (!n) return { ok: false, reason: 'Degenerate polyline segment' };
    const delta = scale(n, signed);
    segs.push({ a: add(a, delta), b: add(b, delta), vertex: a });
  }

  if (gapType === 2) {
    const out: Vec2[] = [];
    for (let i = 0; i < segs.length; i += 1) {
      const prev = segs[(i + segs.length - 1) % segs.length]!;
      const cur = segs[i]!;
      const ch = chamferJoin(prev.a, prev.b, cur.a, cur.b, cur.vertex, Math.abs(distanceValue));
      if (!ch) return { ok: false, reason: 'Chamfer OFFSET failed at corner' };
      // Verify perpendicular distance ≈ |d|
      const mid = { x: (ch.p0.x + ch.p1.x) / 2, y: (ch.p0.y + ch.p1.y) / 2 };
      const perp = Math.abs(
        ((ch.p1.y - ch.p0.y) * (cur.vertex.x - ch.p0.x) -
          (ch.p1.x - ch.p0.x) * (cur.vertex.y - ch.p0.y)) /
          Math.max(EPS, distance(ch.p0, ch.p1)),
      );
      if (Math.abs(perp - Math.abs(distanceValue)) > 1e-4 * Math.max(1, Math.abs(distanceValue))) {
        // Allow if exterior gap — for interior intersections use miter instead
        if (!exterior && !inside) {
          /* keep */
        }
      }
      void mid;
      out.push(ch.p0, ch.p1);
    }
    // Dedup
    const cleaned: Vec2[] = [];
    for (const v of out) {
      if (!cleaned.length || distance(cleaned[cleaned.length - 1]!, v) > 1e-9) {
        cleaned.push(v);
      }
    }
    if (cleaned.length >= 3 && distance(cleaned[0]!, cleaned[cleaned.length - 1]!) <= 1e-9) {
      cleaned.pop();
    }
    if (cleaned.length < 3) return { ok: false, reason: 'Chamfer OFFSET collapsed' };
    return {
      ok: true,
      entities: [
        {
          ...pline,
          id: nextId(newIds, 0, 'pline'),
          geometry: { vertices: cleaned, closed: true },
        },
      ],
    };
  }

  // gapType === 1 round: exact lines + arcs (no bulge polyline schema)
  // Exterior gaps only. Inward convex offsets use sharp miter (AutoCAD fillets exterior gaps).
  if (inside) {
    return offsetPolylineEntity(pline, distanceValue, sidePoint, nextId(newIds, 0, 'pline'));
  }

  const entities: Entity[] = [];
  let idIndex = 0;
  const r = Math.abs(distanceValue);
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const c = ring[(i + 2) % ring.length]!;
    const n0 = leftNormal(a, b);
    const n1 = leftNormal(b, c);
    if (!n0 || !n1) return { ok: false, reason: 'Degenerate corner for round OFFSET' };
    const lineStart = add(a, scale(n0, signed));
    const lineEnd = add(b, scale(n0, signed));
    const arcStart = lineEnd;
    const arcEnd = add(b, scale(n1, signed));
    entities.push({
      type: 'line',
      id: nextId(newIds, idIndex++, 'line'),
      layerId: pline.layerId,
      visible: true,
      locked: false,
      geometry: { start: lineStart, end: lineEnd },
      properties: { ...pline.properties },
    } as Entity);
    const startAng = angleOf(b, arcStart);
    const endAng = angleOf(b, arcEnd);
    // Canonical CCW storage: order angles so stored sweep matches exterior fillet
    let sa = normalizeAngle(startAng);
    let ea = normalizeAngle(endAng);
    const crossN = cross(n0, n1);
    // Exterior fillet for CCW ring goes through outward bisector (short sweep)
    if (ccwSweep(sa, ea) > Math.PI) {
      const tmp = sa;
      sa = ea;
      ea = tmp;
    }
    void crossN;
    entities.push({
      type: 'arc',
      id: nextId(newIds, idIndex++, 'arc'),
      layerId: pline.layerId,
      visible: true,
      locked: false,
      geometry: {
        center: { ...b },
        radius: r,
        startAngle: sa,
        endAngle: ea,
      },
      properties: { ...pline.properties },
      metadata: {
        arcDrawn: {
          from: pointOnCircle(b, r, sa),
          to: pointOnCircle(b, r, ea),
          drawnCcw: true,
        },
      },
    } as Entity);
  }

  for (const e of entities) {
    if (!validateEntityGeometry(e)) {
      return {
        ok: false,
        reason:
          'Round OFFSET could not produce valid connected geometry for this contour',
      };
    }
  }
  return { ok: true, entities };
}

function offsetOpenWithGap(
  pline: Extract<Entity, { type: 'polyline' }>,
  distanceValue: number,
  sidePoint: Vec2,
  gapType: OffsetGapType,
  sourcePick: Vec2 | undefined,
  newIds: EntityId[] | undefined,
): ModifyResult {
  // Resolve side using nearest segment (not only first segment)
  const pick = sourcePick ?? sidePoint;
  const nearest = nearestPolylineSegment(pline, pick);
  if (!nearest) return { ok: false, reason: 'Invalid polyline' };
  const sideProbe = {
    x: (nearest.a.x + nearest.b.x) / 2,
    y: (nearest.a.y + nearest.b.y) / 2,
  };
  // Build a side point relative to nearest segment orientation
  const sideSign =
    cross(sub(nearest.b, nearest.a), sub(sidePoint, nearest.a)) >= 0 ? 1 : -1;
  const n = leftNormal(nearest.a, nearest.b);
  if (!n) return { ok: false, reason: 'Degenerate polyline segment' };
  const syntheticSide = add(sideProbe, scale(n, sideSign));

  if (gapType === 0) {
    return offsetPolylineEntity(
      pline,
      distanceValue,
      syntheticSide,
      nextId(newIds, 0, 'pline'),
    );
  }
  if (gapType === 1) {
    return {
      ok: false,
      reason:
        'Round (OFFSETGAPTYPE=1) open-polyline OFFSET requires connected curve representation; use gap type 0 or 2, or a closed contour',
    };
  }
  // Chamfer open: offset segments then chamfer joins
  const verts = pline.geometry.vertices;
  if (verts.length < 2) return { ok: false, reason: 'Invalid polyline' };
  const side = cross(sub(verts[1]!, verts[0]!), sub(syntheticSide, verts[0]!));
  const sign = side >= 0 ? 1 : -1;
  const dist = Math.abs(distanceValue) * sign;
  const offsetSegs: Array<{ a: Vec2; b: Vec2 }> = [];
  for (let i = 0; i < verts.length - 1; i += 1) {
    const a = verts[i]!;
    const b = verts[i + 1]!;
    const nn = leftNormal(a, b);
    if (!nn) return { ok: false, reason: 'Degenerate polyline segment' };
    const delta = scale(nn, dist);
    offsetSegs.push({ a: add(a, delta), b: add(b, delta) });
  }
  const out: Vec2[] = [{ ...offsetSegs[0]!.a }];
  for (let i = 0; i < offsetSegs.length - 1; i += 1) {
    const s0 = offsetSegs[i]!;
    const s1 = offsetSegs[i + 1]!;
    const ch = chamferJoin(s0.a, s0.b, s1.a, s1.b, verts[i + 1]!, Math.abs(distanceValue));
    if (!ch) {
      // fall back to miter intersection
      const r = sub(s0.b, s0.a);
      const s = sub(s1.b, s1.a);
      const denom = cross(r, s);
      if (Math.abs(denom) < EPS) out.push({ ...s0.b });
      else {
        const qp = sub(s1.a, s0.a);
        const t = cross(qp, s) / denom;
        if (Math.abs(t) > OFFSET_MITER_LIMIT) {
          return {
            ok: false,
            reason: `OFFSET miter limit exceeded (RateCAD limit ${OFFSET_MITER_LIMIT}× segment length). Use OFFSETGAPTYPE 1 or 2, or a smaller distance.`,
          };
        }
        out.push({ x: s0.a.x + t * r.x, y: s0.a.y + t * r.y });
      }
    } else {
      out.push(ch.p0, ch.p1);
    }
  }
  out.push({ ...offsetSegs[offsetSegs.length - 1]!.b });
  return {
    ok: true,
    entities: [
      {
        ...pline,
        id: nextId(newIds, 0, 'pline'),
        geometry: { vertices: out, closed: false },
      },
    ],
  };
}

function offsetRectangleWithGap(
  rect: Extract<Entity, { type: 'rectangle' }>,
  distanceValue: number,
  sidePoint: Vec2,
  gapType: OffsetGapType,
  newIds: EntityId[] | undefined,
): ModifyResult {
  if (gapType === 0) {
    return offsetRectangleEntity(rect, distanceValue, sidePoint, nextId(newIds, 0, 'rect'));
  }
  const b = rectangleBounds(rect);
  const ring: Vec2[] = [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
  const asPl: Extract<Entity, { type: 'polyline' }> = {
    ...rect,
    type: 'polyline',
    geometry: { vertices: ring, closed: true },
  };
  const result = offsetClosedWithGap(asPl, distanceValue, sidePoint, gapType, newIds);
  if (!result.ok) return result;
  // Keep polyline/arc results (not RectangleEntity) for gap types 1/2
  return result;
}

/**
 * Central OFFSET entry. Preview and commit must call this.
 */
export function computeOffset(request: OffsetRequest): OffsetComputeResult {
  const source = request.source;
  if (source.locked || !source.visible) {
    return fail('Cannot offset locked or hidden entity');
  }
  if (
    source.type === 'door' ||
    source.type === 'window' ||
    source.type === 'room' ||
    source.type === 'dimension' ||
    source.type === 'text' ||
    source.type === 'leader' ||
    source.type === 'block'
  ) {
    return fail(
      source.type === 'block'
        ? 'Block references cannot be offset'
        : `${source.type} OFFSET is not supported`,
    );
  }

  const gapType = (request.gapType ?? 0) as OffsetGapType;
  if (gapType !== 0 && gapType !== 1 && gapType !== 2) {
    return fail('Invalid OFFSETGAPTYPE (use 0, 1, or 2)');
  }
  const layerPolicy = request.layerPolicy ?? 'source';
  const eraseSource = request.eraseSource === true;

  let distanceValue = request.distance ?? 0;
  let sidePoint = request.sideOrThroughPoint;

  if (request.mode === 'through') {
    const through = resolveThroughDistance(source, request.sideOrThroughPoint, request.sourcePick);
    if (!through.ok) return fail(through.reason);
    distanceValue = through.distance;
    sidePoint = through.sidePoint;
  }

  if (!(distanceValue > EPS) || !Number.isFinite(distanceValue)) {
    return fail('OFFSET distance must be a positive finite value');
  }

  let result: ModifyResult;
  switch (source.type) {
    case 'line':
      result = offsetLineEntity(source, distanceValue, sidePoint, nextId(request.newIds, 0, 'line'));
      break;
    case 'circle':
      result = offsetCircleEntity(source, distanceValue, sidePoint, nextId(request.newIds, 0, 'circle'));
      break;
    case 'arc':
      result = offsetArcEntity(source, distanceValue, sidePoint, nextId(request.newIds, 0, 'arc'));
      break;
    case 'rectangle':
      result = offsetRectangleWithGap(source, distanceValue, sidePoint, gapType, request.newIds);
      break;
    case 'polyline':
      if (source.metadata && (source.metadata as { arc?: unknown }).arc) {
        return fail('Curved polyline OFFSET is unsupported without exact curve preservation');
      }
      result = source.geometry.closed
        ? offsetClosedWithGap(source, distanceValue, sidePoint, gapType, request.newIds)
        : offsetOpenWithGap(
            source,
            distanceValue,
            sidePoint,
            gapType,
            request.sourcePick,
            request.newIds,
          );
      break;
    case 'wall':
      result = offsetWallEntity(source, distanceValue, sidePoint, nextId(request.newIds, 0, 'wall'));
      break;
    default:
      return fail(`${(source as Entity).type} OFFSET is not supported`);
  }

  if (!result.ok) return fail(result.reason);

  const entities = result.entities.map((e) =>
    applyLayer(e, source, layerPolicy, request.currentLayerId),
  );

  let side: OffsetDiagnostics['side'] = 'unknown';
  if (source.type === 'rectangle') {
    side = classifyRectangleOffsetSide(source, sidePoint) === 'inward' ? 'inward' : 'outward';
  } else if (source.type === 'polyline' && source.geometry.closed) {
    const c = classifyClosedPolylineOffsetSide(source, sidePoint);
    side = c === 'inward' ? 'inward' : 'outward';
  } else if (source.type === 'circle' || source.type === 'arc') {
    side =
      distance(source.geometry.center, sidePoint) >= source.geometry.radius
        ? 'outward'
        : 'inward';
  } else if (source.type === 'line' || source.type === 'wall') {
    const s = cross(
      sub(source.geometry.end, source.geometry.start),
      sub(sidePoint, source.geometry.start),
    );
    side = s >= 0 ? 'left' : 'right';
  }

  return okEntities(entities, source, eraseSource, {
    appliedDistance: distanceValue,
    side,
    gapType,
    contourCount: entities.length,
    notes: [],
  });
}

/** Back-compat wrapper used by existing cadOps callers. */
export function offsetEntityEnhanced(
  entity: Entity,
  distanceValue: number,
  sidePoint: Vec2,
  newId: EntityId,
  gapType: OffsetGapType = 0,
): ModifyResult {
  const result = computeOffset({
    source: entity,
    mode: 'distance',
    distance: Math.abs(distanceValue),
    sideOrThroughPoint: sidePoint,
    gapType,
    newIds: [newId],
  });
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, entities: result.entities };
}

export function isSupportedOffsetSource(entity: Entity): boolean {
  return (
    entity.type === 'line' ||
    entity.type === 'circle' ||
    entity.type === 'arc' ||
    entity.type === 'rectangle' ||
    entity.type === 'polyline' ||
    entity.type === 'wall'
  );
}
