/**
 * Deterministic selection-aware STRETCH engine.
 *
 * RateCAD policy (documented):
 * - Explicit whole-object selection (click / left→right window / preselect)
 *   takes precedence over partial vertex selection until the entity is removed.
 * - Crossing (right→left) / crossing polygon move only defining points inside
 *   the region; fully enclosed objects translate as a whole.
 * - Circles / blocks / text: center or insertion-point based translation only
 *   (no radius or definition stretch).
 * - Partial arcs: reconstruct via three-point solver using start / on-arc mid /
 *   end, moving only selected references (RateCAD policy — not claimed AutoCAD
 *   internal parity).
 */

import type { Entity, EntityId, Vec2 } from '@ratecad/core';
import {
  angleOf,
  arcEndpoints,
  ccwSweep,
  pointOnCircle,
} from './arc.js';
import {
  nativeArcDrawnConsistent,
  readNativeArcDrawn,
  syncNativeArcDrawnMetadata,
  stripNativeArcDrawn,
} from './arcMetadata.js';
import { solveThreePointArc } from './arcSolver.js';
import { distance } from './math.js';
import { pointInPolygon } from './rooms.js';
import {
  isFiniteVec2,
  translateEntity,
  translatePoint,
  validateEntityGeometry,
} from './transform.js';

/** Logical STRETCH references for an arc (drawn start / mid / end). */
function arcStretchReferences(entity: Extract<Entity, { type: 'arc' }>): {
  start: Vec2;
  mid: Vec2;
  end: Vec2;
  center: Vec2;
} {
  const { center, radius, startAngle, endAngle } = entity.geometry;
  const drawn = readNativeArcDrawn(entity);
  if (drawn && nativeArcDrawnConsistent(entity)) {
    const aFrom = angleOf(center, drawn.from);
    const aTo = angleOf(center, drawn.to);
    const sweep = drawn.drawnCcw
      ? ccwSweep(aFrom, aTo)
      : ccwSweep(aTo, aFrom);
    const midAngle = drawn.drawnCcw
      ? aFrom + sweep / 2
      : aFrom - sweep / 2;
    return {
      start: { ...drawn.from },
      mid: pointOnCircle(center, radius, midAngle),
      end: { ...drawn.to },
      center: { ...center },
    };
  }
  const ends = arcEndpoints(center, radius, startAngle, endAngle);
  return {
    start: ends.start,
    mid: ends.mid,
    end: ends.end,
    center: { ...center },
  };
}

export const STRETCH_POINT_TOL = 1e-9;

export type StretchRegion =
  | { kind: 'rect'; min: Vec2; max: Vec2 }
  | { kind: 'polygon'; vertices: Vec2[] };

/** Stable defining-point keys per entity type. */
export type StretchPointKey =
  | 'start'
  | 'end'
  | 'corner1'
  | 'corner2'
  | 'c00'
  | 'c10'
  | 'c11'
  | 'c01'
  | 'center'
  | 'insertion'
  | 'position'
  | 'arcStart'
  | 'arcMid'
  | 'arcEnd'
  | `v${number}`;

export type StretchTargetMode = 'whole' | 'partial';

export interface StretchTarget {
  entityId: EntityId;
  mode: StretchTargetMode;
  /** Empty when mode === 'whole'. */
  points: StretchPointKey[];
}

export interface StretchClassification {
  mode: 'none' | 'whole' | 'partial' | 'translate-anchor';
  points: StretchPointKey[];
  reason?: string;
}

export interface StretchApplyOk {
  ok: true;
  entities: Entity[];
  affectedIds: EntityId[];
  skipped: Array<{ entityId: EntityId; reason: string }>;
}

export interface StretchApplyErr {
  ok: false;
  error: string;
}

export type StretchApplyResult = StretchApplyOk | StretchApplyErr;

export function normalizeRect(a: Vec2, b: Vec2): { min: Vec2; max: Vec2 } {
  return {
    min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
    max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
  };
}

export function pointInStretchRegion(
  point: Vec2,
  region: StretchRegion,
  tol = STRETCH_POINT_TOL,
): boolean {
  if (!isFiniteVec2(point)) return false;
  if (region.kind === 'rect') {
    return (
      point.x >= region.min.x - tol &&
      point.x <= region.max.x + tol &&
      point.y >= region.min.y - tol &&
      point.y <= region.max.y + tol
    );
  }
  if (region.vertices.length < 3) return false;
  return pointInPolygon(point, region.vertices);
}

function orient(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a: Vec2, b: Vec2, p: Vec2, tol: number): boolean {
  return (
    Math.min(a.x, b.x) - tol <= p.x &&
    p.x <= Math.max(a.x, b.x) + tol &&
    Math.min(a.y, b.y) - tol <= p.y &&
    p.y <= Math.max(a.y, b.y) + tol
  );
}

function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2, tol = 1e-9): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  if (Math.abs(o1) <= tol && onSegment(a, b, c, tol)) return true;
  if (Math.abs(o2) <= tol && onSegment(a, b, d, tol)) return true;
  if (Math.abs(o3) <= tol && onSegment(c, d, a, tol)) return true;
  if (Math.abs(o4) <= tol && onSegment(c, d, b, tol)) return true;
  return false;
}

function segmentIntersectsRect(a: Vec2, b: Vec2, min: Vec2, max: Vec2): boolean {
  if (pointInStretchRegion(a, { kind: 'rect', min, max })) return true;
  if (pointInStretchRegion(b, { kind: 'rect', min, max })) return true;
  const corners = [
    { x: min.x, y: min.y },
    { x: max.x, y: min.y },
    { x: max.x, y: max.y },
    { x: min.x, y: max.y },
  ];
  for (let i = 0; i < 4; i += 1) {
    if (segmentsIntersect(a, b, corners[i]!, corners[(i + 1) % 4]!)) return true;
  }
  return false;
}

function polygonSelfIntersects(vertices: Vec2[]): boolean {
  const n = vertices.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i += 1) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % n]!;
    for (let j = i + 1; j < n; j += 1) {
      if (Math.abs(i - j) <= 1 || (i === 0 && j === n - 1)) continue;
      const c = vertices[j]!;
      const d = vertices[(j + 1) % n]!;
      if (segmentsIntersect(a, b, c, d)) return true;
    }
  }
  return false;
}

export function validateCrossingPolygon(
  vertices: Vec2[],
): { ok: true } | { ok: false; error: string } {
  if (vertices.length < 3) {
    return { ok: false, error: 'Crossing polygon needs at least 3 points' };
  }
  for (const v of vertices) {
    if (!isFiniteVec2(v)) {
      return { ok: false, error: 'Crossing polygon has non-finite coordinates' };
    }
  }
  // Distinct enough points
  let unique = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const p = vertices[i]!;
    if (
      !vertices.slice(0, i).some((q) => distance(p, q) <= STRETCH_POINT_TOL)
    ) {
      unique += 1;
    }
  }
  if (unique < 3) {
    return { ok: false, error: 'Crossing polygon needs 3 distinct vertices' };
  }
  // Area
  let area2 = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % vertices.length]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  if (Math.abs(area2) < 1e-12) {
    return { ok: false, error: 'Crossing polygon has zero area' };
  }
  if (polygonSelfIntersects(vertices)) {
    return { ok: false, error: 'Crossing polygon must not self-intersect' };
  }
  return { ok: true };
}

export interface DefiningPoint {
  key: StretchPointKey;
  point: Vec2;
}

/** Rectangle corners from diagonal corner1/corner2 (axis-aligned). */
export function rectangleCorners(c1: Vec2, c2: Vec2): {
  c00: Vec2;
  c10: Vec2;
  c11: Vec2;
  c01: Vec2;
} {
  const minX = Math.min(c1.x, c2.x);
  const maxX = Math.max(c1.x, c2.x);
  const minY = Math.min(c1.y, c2.y);
  const maxY = Math.max(c1.y, c2.y);
  return {
    c00: { x: minX, y: minY },
    c10: { x: maxX, y: minY },
    c11: { x: maxX, y: maxY },
    c01: { x: minX, y: maxY },
  };
}

export function getDefiningPoints(entity: Entity): DefiningPoint[] {
  switch (entity.type) {
    case 'line':
    case 'wall':
      return [
        { key: 'start', point: { ...entity.geometry.start } },
        { key: 'end', point: { ...entity.geometry.end } },
      ];
    case 'rectangle': {
      const c = rectangleCorners(entity.geometry.corner1, entity.geometry.corner2);
      return [
        { key: 'c00', point: c.c00 },
        { key: 'c10', point: c.c10 },
        { key: 'c11', point: c.c11 },
        { key: 'c01', point: c.c01 },
      ];
    }
    case 'polyline':
      return entity.geometry.vertices.map((v, i) => ({
        key: `v${i}` as StretchPointKey,
        point: { ...v },
      }));
    case 'circle':
      return [{ key: 'center', point: { ...entity.geometry.center } }];
    case 'arc': {
      const refs = arcStretchReferences(entity);
      return [
        { key: 'arcStart', point: refs.start },
        { key: 'arcMid', point: refs.mid },
        { key: 'arcEnd', point: refs.end },
        { key: 'center', point: refs.center },
      ];
    }
    case 'block':
      return [{ key: 'insertion', point: { ...entity.geometry.position } }];
    case 'text':
      return [{ key: 'position', point: { ...entity.geometry.position } }];
    case 'dimension':
      return [
        { key: 'start', point: { ...entity.geometry.start } },
        { key: 'end', point: { ...entity.geometry.end } },
      ];
    case 'leader':
      return [
        { key: 'start', point: { ...entity.geometry.arrow } },
        ...entity.geometry.vertices.map((v, i) => ({
          key: `v${i}` as StretchPointKey,
          point: { ...v },
        })),
      ];
    case 'door':
    case 'window':
    case 'room':
      return [];
    default:
      return [];
  }
}

function allPointsInside(
  points: DefiningPoint[],
  region: StretchRegion,
): boolean {
  return points.length > 0 && points.every((p) => pointInStretchRegion(p.point, region));
}

function entityGeometryIntersectsRegion(
  entity: Entity,
  region: StretchRegion,
): boolean {
  const pts = getDefiningPoints(entity);
  if (pts.some((p) => pointInStretchRegion(p.point, region))) return true;
  if (region.kind === 'rect') {
    if (entity.type === 'line' || entity.type === 'wall') {
      return segmentIntersectsRect(
        entity.geometry.start,
        entity.geometry.end,
        region.min,
        region.max,
      );
    }
    if (entity.type === 'polyline') {
      const verts = entity.geometry.vertices;
      for (let i = 0; i < verts.length - 1; i += 1) {
        if (segmentIntersectsRect(verts[i]!, verts[i + 1]!, region.min, region.max)) {
          return true;
        }
      }
      if (
        entity.geometry.closed &&
        verts.length >= 2 &&
        segmentIntersectsRect(
          verts[verts.length - 1]!,
          verts[0]!,
          region.min,
          region.max,
        )
      ) {
        return true;
      }
    }
    if (entity.type === 'circle' || entity.type === 'arc') {
      // Approximate: any defining point already checked; also bbox overlap of radius.
      const c = entity.geometry.center;
      const r = entity.geometry.radius;
      const closest = {
        x: Math.max(region.min.x, Math.min(c.x, region.max.x)),
        y: Math.max(region.min.y, Math.min(c.y, region.max.y)),
      };
      return distance(c, closest) <= r + STRETCH_POINT_TOL;
    }
  }
  if (region.kind === 'polygon') {
    // Segment vs polygon edges
    const ring = region.vertices;
    const segs: Array<[Vec2, Vec2]> = [];
    if (entity.type === 'line' || entity.type === 'wall') {
      segs.push([entity.geometry.start, entity.geometry.end]);
    } else if (entity.type === 'polyline') {
      const verts = entity.geometry.vertices;
      for (let i = 0; i < verts.length - 1; i += 1) segs.push([verts[i]!, verts[i + 1]!]);
      if (entity.geometry.closed && verts.length >= 2) {
        segs.push([verts[verts.length - 1]!, verts[0]!]);
      }
    }
    for (const [a, b] of segs) {
      for (let i = 0; i < ring.length; i += 1) {
        if (segmentsIntersect(a, b, ring[i]!, ring[(i + 1) % ring.length]!)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Classify an entity against a crossing region for STRETCH.
 * Circles/blocks/text use anchor translation only (never deform).
 */
export function classifyEntityForStretch(
  entity: Entity,
  region: StretchRegion,
): StretchClassification {
  if (entity.locked) {
    return { mode: 'none', points: [], reason: 'locked' };
  }
  if (entity.type === 'door' || entity.type === 'window' || entity.type === 'room') {
    return {
      mode: 'none',
      points: [],
      reason: `${entity.type} partial stretch is not supported`,
    };
  }

  const points = getDefiningPoints(entity);
  if (entity.type === 'circle' || entity.type === 'block' || entity.type === 'text') {
    const anchor = points[0];
    if (!anchor) return { mode: 'none', points: [] };
    if (pointInStretchRegion(anchor.point, region)) {
      return { mode: 'translate-anchor', points: [anchor.key] };
    }
    // Circumference/extents crossed but anchor outside → unchanged
    return { mode: 'none', points: [] };
  }

  if (entity.type === 'arc') {
    const start = points.find((p) => p.key === 'arcStart')!;
    const mid = points.find((p) => p.key === 'arcMid')!;
    const end = points.find((p) => p.key === 'arcEnd')!;
    const center = points.find((p) => p.key === 'center')!;
    const selected: StretchPointKey[] = [];
    for (const p of [start, mid, end]) {
      if (pointInStretchRegion(p.point, region)) selected.push(p.key);
    }
    const centerIn = pointInStretchRegion(center.point, region);
    if (selected.length === 3 || (centerIn && selected.length === 0)) {
      // Fully enclosed arc references → whole translate
      return { mode: 'whole', points: [] };
    }
    if (selected.length === 0) {
      return { mode: 'none', points: [] };
    }
    return { mode: 'partial', points: selected };
  }

  const inside = points.filter((p) => pointInStretchRegion(p.point, region));
  if (inside.length === 0) {
    // Crossing geometry without defining points inside → leave unchanged
    return { mode: 'none', points: [] };
  }
  if (allPointsInside(points, region)) {
    return { mode: 'whole', points: [] };
  }
  return { mode: 'partial', points: inside.map((p) => p.key) };
}

/** Merge targets; whole-object selection wins over partial. */
export function mergeStretchTarget(
  existing: StretchTarget | undefined,
  next: StretchTarget,
): StretchTarget {
  if (!existing) return { ...next, points: [...next.points] };
  if (existing.mode === 'whole' || next.mode === 'whole') {
    return { entityId: next.entityId, mode: 'whole', points: [] };
  }
  const set = new Set<StretchPointKey>([...existing.points, ...next.points]);
  return { entityId: next.entityId, mode: 'partial', points: [...set] };
}

export function accumulateRegionTargets(
  entities: Entity[],
  region: StretchRegion,
  previous: StretchTarget[] = [],
): StretchTarget[] {
  const map = new Map<EntityId, StretchTarget>();
  for (const t of previous) {
    map.set(t.entityId, { ...t, points: [...t.points] });
  }
  for (const entity of entities) {
    if (!entity.visible) continue;
    const cls = classifyEntityForStretch(entity, region);
    if (cls.mode === 'none') continue;
    const next: StretchTarget =
      cls.mode === 'whole'
        ? { entityId: entity.id, mode: 'whole', points: [] }
        : {
            entityId: entity.id,
            mode: 'partial',
            points: cls.points,
          };
    // translate-anchor stored as partial with single anchor key
    map.set(entity.id, mergeStretchTarget(map.get(entity.id), next));
  }
  return [...map.values()];
}

/**
 * Left-to-right window: only fully enclosed (or center-enclosed anchor) objects.
 * Partial vertex hits are ignored.
 */
export function accumulateWindowTargets(
  entities: Entity[],
  region: StretchRegion,
  previous: StretchTarget[] = [],
): StretchTarget[] {
  const map = new Map<EntityId, StretchTarget>();
  for (const t of previous) {
    map.set(t.entityId, { ...t, points: [...t.points] });
  }
  for (const entity of entities) {
    if (!entity.visible) continue;
    const cls = classifyEntityForStretch(entity, region);
    if (cls.mode === 'whole' || cls.mode === 'translate-anchor') {
      map.set(
        entity.id,
        mergeStretchTarget(map.get(entity.id), {
          entityId: entity.id,
          mode: 'whole',
          points: [],
        }),
      );
    }
  }
  return [...map.values()];
}

/** Mark entities as whole-object stretch targets (click / window / preselect). */
export function markWholeObjectTargets(
  entityIds: EntityId[],
  previous: StretchTarget[] = [],
): StretchTarget[] {
  const map = new Map<EntityId, StretchTarget>();
  for (const t of previous) {
    map.set(t.entityId, { ...t, points: [...t.points] });
  }
  for (const id of entityIds) {
    map.set(id, { entityId: id, mode: 'whole', points: [] });
  }
  return [...map.values()];
}

export function removeStretchTargets(
  previous: StretchTarget[],
  entityIds: EntityId[],
): StretchTarget[] {
  const drop = new Set(entityIds);
  return previous.filter((t) => !drop.has(t.entityId));
}

const RECT_AXIS_TOL = 1e-9;

type RectangleStretchResult =
  | { ok: true; geometry: { corner1: Vec2; corner2: Vec2 } }
  | { ok: false; reason: string };

/**
 * Axis-aligned RectangleEntity can only represent AABB corner1/corner2.
 * Preserve fixed unselected corners: allow side-parallel or whole-rectangle
 * stretch only. Reject single-corner / diagonal / non-axis side moves that
 * would require silently moving unselected corners via AABB rebuild.
 */
function stretchRectanglePreserving(
  corner1: Vec2,
  corner2: Vec2,
  keys: Set<StretchPointKey>,
  delta: Vec2,
): RectangleStretchResult {
  const has = {
    c00: keys.has('c00'),
    c10: keys.has('c10'),
    c11: keys.has('c11'),
    c01: keys.has('c01'),
  };
  const selectedCount = [has.c00, has.c10, has.c11, has.c01].filter(Boolean).length;
  if (selectedCount === 0) {
    return {
      ok: true,
      geometry: { corner1: { ...corner1 }, corner2: { ...corner2 } },
    };
  }

  const minX = Math.min(corner1.x, corner2.x);
  const maxX = Math.max(corner1.x, corner2.x);
  const minY = Math.min(corner1.y, corner2.y);
  const maxY = Math.max(corner1.y, corner2.y);

  if (selectedCount === 4) {
    return {
      ok: true,
      geometry: {
        corner1: translatePoint({ x: minX, y: minY }, delta),
        corner2: translatePoint({ x: maxX, y: maxY }, delta),
      },
    };
  }

  const collapse = (a: number, b: number) => Math.abs(a - b) <= 1e-12;
  const unsupported =
    'Rectangle STRETCH rejected: selected corners cannot keep an axis-aligned rectangle without moving unselected corners. Select a full side (or the whole rectangle). Single-corner and diagonal stretches are not supported for RectangleEntity.';

  // Right side: c10 + c11 — horizontal only
  if (has.c10 && has.c11 && !has.c00 && !has.c01) {
    if (Math.abs(delta.y) > RECT_AXIS_TOL) {
      return {
        ok: false,
        reason:
          'Rectangle STRETCH rejected: right-side stretch must be horizontal. Non-horizontal displacement would move unselected corners.',
      };
    }
    const newMaxX = maxX + delta.x;
    if (collapse(newMaxX, minX)) {
      return {
        ok: false,
        reason: 'Rectangle STRETCH rejected: displacement would collapse the rectangle.',
      };
    }
    return {
      ok: true,
      geometry: {
        corner1: { x: minX, y: minY },
        corner2: { x: newMaxX, y: maxY },
      },
    };
  }

  // Left side: c00 + c01 — horizontal only
  if (has.c00 && has.c01 && !has.c10 && !has.c11) {
    if (Math.abs(delta.y) > RECT_AXIS_TOL) {
      return {
        ok: false,
        reason:
          'Rectangle STRETCH rejected: left-side stretch must be horizontal. Non-horizontal displacement would move unselected corners.',
      };
    }
    const newMinX = minX + delta.x;
    if (collapse(newMinX, maxX)) {
      return {
        ok: false,
        reason: 'Rectangle STRETCH rejected: displacement would collapse the rectangle.',
      };
    }
    return {
      ok: true,
      geometry: {
        corner1: { x: newMinX, y: minY },
        corner2: { x: maxX, y: maxY },
      },
    };
  }

  // Top side: c01 + c11 — vertical only
  if (has.c01 && has.c11 && !has.c00 && !has.c10) {
    if (Math.abs(delta.x) > RECT_AXIS_TOL) {
      return {
        ok: false,
        reason:
          'Rectangle STRETCH rejected: top-side stretch must be vertical. Non-vertical displacement would move unselected corners.',
      };
    }
    const newMaxY = maxY + delta.y;
    if (collapse(newMaxY, minY)) {
      return {
        ok: false,
        reason: 'Rectangle STRETCH rejected: displacement would collapse the rectangle.',
      };
    }
    return {
      ok: true,
      geometry: {
        corner1: { x: minX, y: minY },
        corner2: { x: maxX, y: newMaxY },
      },
    };
  }

  // Bottom side: c00 + c10 — vertical only
  if (has.c00 && has.c10 && !has.c01 && !has.c11) {
    if (Math.abs(delta.x) > RECT_AXIS_TOL) {
      return {
        ok: false,
        reason:
          'Rectangle STRETCH rejected: bottom-side stretch must be vertical. Non-vertical displacement would move unselected corners.',
      };
    }
    const newMinY = minY + delta.y;
    if (collapse(newMinY, maxY)) {
      return {
        ok: false,
        reason: 'Rectangle STRETCH rejected: displacement would collapse the rectangle.',
      };
    }
    return {
      ok: true,
      geometry: {
        corner1: { x: minX, y: newMinY },
        corner2: { x: maxX, y: maxY },
      },
    };
  }

  return { ok: false, reason: unsupported };
}

function stretchLineLike(
  start: Vec2,
  end: Vec2,
  keys: Set<StretchPointKey>,
  delta: Vec2,
): { start: Vec2; end: Vec2 } | null {
  const nextStart = keys.has('start') ? translatePoint(start, delta) : { ...start };
  const nextEnd = keys.has('end') ? translatePoint(end, delta) : { ...end };
  if (distance(nextStart, nextEnd) <= 1e-12) return null;
  return { start: nextStart, end: nextEnd };
}

function stretchPartialEntity(
  entity: Entity,
  keys: Set<StretchPointKey>,
  delta: Vec2,
): Entity | null {
  switch (entity.type) {
    case 'line': {
      const next = stretchLineLike(
        entity.geometry.start,
        entity.geometry.end,
        keys,
        delta,
      );
      if (!next) return null;
      return { ...entity, geometry: next };
    }
    case 'wall': {
      const next = stretchLineLike(
        entity.geometry.start,
        entity.geometry.end,
        keys,
        delta,
      );
      if (!next) return null;
      return { ...entity, geometry: { ...entity.geometry, ...next } };
    }
    case 'rectangle': {
      const rebuilt = stretchRectanglePreserving(
        entity.geometry.corner1,
        entity.geometry.corner2,
        keys,
        delta,
      );
      if (!rebuilt.ok) return null;
      return { ...entity, geometry: rebuilt.geometry };
    }
    case 'polyline': {
      if (entity.metadata && (entity.metadata as { arc?: unknown }).arc) {
        // Curved polyline meta: refuse silent flatten
        return null;
      }
      const verts = entity.geometry.vertices.map((v, i) => {
        const key = `v${i}` as StretchPointKey;
        return keys.has(key) ? translatePoint(v, delta) : { ...v };
      });
      if (verts.length < 2) return null;
      const next = {
        ...entity,
        geometry: { ...entity.geometry, vertices: verts },
      };
      return validateEntityGeometry(next) ? next : null;
    }
    case 'circle': {
      if (!keys.has('center')) return entity;
      return translateEntity(entity, delta);
    }
    case 'block': {
      if (!keys.has('insertion')) return entity;
      return translateEntity(entity, delta);
    }
    case 'text': {
      if (!keys.has('position')) return entity;
      return translateEntity(entity, delta);
    }
    case 'arc': {
      if (keys.has('center') && keys.size === 1) {
        return translateEntity(entity, delta);
      }
      const refs = arcStretchReferences(entity);
      let start = refs.start;
      let mid = refs.mid;
      let end = refs.end;
      if (keys.has('arcStart')) start = translatePoint(start, delta);
      if (keys.has('arcMid')) mid = translatePoint(mid, delta);
      if (keys.has('arcEnd')) end = translatePoint(end, delta);
      const solved = solveThreePointArc(start, mid, end);
      if (!solved.ok) return null;
      const next: Entity = {
        ...entity,
        geometry: {
          center: solved.center,
          radius: solved.radius,
          startAngle: solved.startAngle,
          endAngle: solved.endAngle,
        },
        metadata: {
          ...(entity.metadata ?? {}),
          arcDrawn: {
            from: solved.from,
            to: solved.to,
            drawnCcw: solved.drawnCcw,
          },
        },
      };
      return validateEntityGeometry(next) ? next : null;
    }
    case 'dimension': {
      const start = keys.has('start')
        ? translatePoint(entity.geometry.start, delta)
        : { ...entity.geometry.start };
      const end = keys.has('end')
        ? translatePoint(entity.geometry.end, delta)
        : { ...entity.geometry.end };
      if (distance(start, end) <= 1e-12) return null;
      return {
        ...entity,
        geometry: { ...entity.geometry, start, end },
      };
    }
    case 'leader': {
      const arrow = keys.has('start')
        ? translatePoint(entity.geometry.arrow, delta)
        : { ...entity.geometry.arrow };
      const vertices = entity.geometry.vertices.map((v, i) => {
        const key = `v${i}` as StretchPointKey;
        return keys.has(key) ? translatePoint(v, delta) : { ...v };
      });
      return {
        ...entity,
        geometry: { ...entity.geometry, arrow, vertices },
      };
    }
    default:
      return null;
  }
}

/**
 * Apply stretch to a snapshot of entities.
 * `targets` must reference original (pre-stretch) defining points.
 */
export function applyStretch(
  snapshot: Entity[],
  targets: StretchTarget[],
  delta: Vec2,
): StretchApplyResult {
  if (!isFiniteVec2(delta)) {
    return { ok: false, error: 'Non-finite displacement' };
  }
  const zero = Math.hypot(delta.x, delta.y) < 1e-15;
  if (zero) {
    return { ok: true, entities: snapshot.map((e) => structuredClone(e)), affectedIds: [], skipped: [] };
  }
  if (!targets.length) {
    return { ok: false, error: 'No stretch targets' };
  }

  const byId = new Map(snapshot.map((e) => [e.id, e]));
  const nextById = new Map(byId);
  const affectedIds: EntityId[] = [];
  const skipped: Array<{ entityId: EntityId; reason: string }> = [];

  for (const target of targets) {
    const entity = byId.get(target.entityId);
    if (!entity) {
      skipped.push({ entityId: target.entityId, reason: 'Entity not found' });
      continue;
    }
    if (entity.locked || !entity.visible) {
      skipped.push({ entityId: entity.id, reason: 'Locked or hidden' });
      continue;
    }
    if (entity.type === 'door' || entity.type === 'window' || entity.type === 'room') {
      skipped.push({
        entityId: entity.id,
        reason: `${entity.type} stretch is not supported`,
      });
      continue;
    }

    let next: Entity | null = null;
    if (target.mode === 'whole') {
      next = translateEntity(entity, delta);
    } else if (entity.type === 'rectangle') {
      const rebuilt = stretchRectanglePreserving(
        entity.geometry.corner1,
        entity.geometry.corner2,
        new Set(target.points),
        delta,
      );
      if (!rebuilt.ok) {
        return { ok: false, error: rebuilt.reason };
      }
      next = { ...entity, geometry: rebuilt.geometry };
    } else {
      next = stretchPartialEntity(entity, new Set(target.points), delta);
      if (
        next == null &&
        entity.type === 'polyline' &&
        entity.metadata &&
        (entity.metadata as { arc?: unknown }).arc
      ) {
        skipped.push({
          entityId: entity.id,
          reason: 'Curved polyline stretch is not supported without flattening',
        });
        continue;
      }
    }

    if (!next || !validateEntityGeometry(next)) {
      return {
        ok: false,
        error: `Invalid stretch result for ${entity.type} ${entity.id}`,
      };
    }
    // Strip stale arcDrawn if sync left inconsistent (partial arc already wrote new meta)
    if (next.type === 'arc' && target.mode === 'whole') {
      next = syncNativeArcDrawnMetadata(next, {
        mapPoint: (p) => translatePoint(p, delta),
        angleDelta: 0,
        radiusScale: 1,
      });
    }
    nextById.set(entity.id, next);
    affectedIds.push(entity.id);
  }

  return {
    ok: true,
    entities: snapshot.map((e) => structuredClone(nextById.get(e.id) ?? e)),
    affectedIds,
    skipped,
  };
}

/** Convenience: stretch entities from a document entity list, return only changed entities. */
export function stretchChangedEntities(
  snapshot: Entity[],
  targets: StretchTarget[],
  delta: Vec2,
): StretchApplyResult {
  const result = applyStretch(snapshot, targets, delta);
  if (!result.ok) return result;
  const changed = result.entities.filter((e) =>
    result.affectedIds.includes(e.id),
  );
  return { ...result, entities: changed };
}

export function isZeroDisplacement(delta: Vec2): boolean {
  return Math.hypot(delta.x, delta.y) < 1e-15;
}

/** Export for tests — region intersection helper. */
export function entityIntersectsStretchRegion(
  entity: Entity,
  region: StretchRegion,
): boolean {
  return entityGeometryIntersectsRegion(entity, region);
}

export { stripNativeArcDrawn };
