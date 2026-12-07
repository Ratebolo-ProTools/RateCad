import type {
  DrawingDocument,
  Entity,
  EntityId,
  LengthUnit,
  Vec2,
  WorkspaceMode,
} from '@ratecad/core';
import {
  BatchCommand,
  ChamferEntitiesCommand,
  OffsetEntityCommand,
  StretchEntitiesCommand,
} from '@ratecad/commands';
import type { CommandBus } from '@ratecad/commands';
import {
  LENGTH_UNIT_LABELS,
  applyStretch,
  chamferPolylineAll,
  chamferRectangleAll,
  computeChamfer,
  computeOffset,
  formatWorldLength,
  getDefiningPoints,
  intersectInfiniteLines,
  isSupportedOffsetSource,
  parseLength,
  validateChamferResult,
  type ChamferMethod,
  type ChamferOptions,
  type StretchPointKey,
  type StretchTarget,
} from '@ratecad/geometry';
import { describeEntity, type EntityDescription } from './entitySummary.js';
import { normalizeDrawPrompt } from './parseDrawPrompt.js';

export const MODIFY_OPERATIONS = [
  'offset',
  'move',
  'copy',
  'stretch',
  'trim',
  'extend',
  'fillet',
  'chamfer',
  'mirror',
  'rotate',
  'scale',
] as const;

export type ModifyOperation = (typeof MODIFY_OPERATIONS)[number];

const UNSUPPORTED_VERBS = new Set([
  'erase',
  'delete',
  'explode',
  'join',
  'break',
  'lengthen',
  'array',
]);

const DRAW_TYPES = ['line', 'circle', 'rectangle', 'polyline', 'arc', 'wall'] as const;
type DrawType = (typeof DRAW_TYPES)[number];

export type PromptClass =
  | { kind: 'draw' }
  | { kind: 'modify'; operation: ModifyOperation }
  | { kind: 'unsupported'; verb: string };

export function classifyCadPrompt(prompt: string): PromptClass {
  const text = normalizeDrawPrompt(prompt).replace(/^(?:please\s+)?/, '');
  // "Create five parallel offsets …" is OFFSET, not DRAW.
  if (
    /^(?:draw|create|add)\b/.test(text) &&
    /\boffsets?\b/.test(text) &&
    /\b(parallel|above|below|left|right|both\s+sides?)\b/.test(text)
  ) {
    return { kind: 'modify', operation: 'offset' };
  }
  if (/^(?:draw|create|add)\b/.test(text)) return { kind: 'draw' };
  // "Move the selected vertices …" is STRETCH intent, not whole-object MOVE.
  if (
    /^(?:move)\b/.test(text) &&
    /\b(vertices|endpoints?|wall\s+endpoint)\b/.test(text)
  ) {
    return { kind: 'modify', operation: 'stretch' };
  }
  if (
    /\b(chamfer|bevel)\b/.test(text) ||
    /\bsharp\s+corner\b/.test(text) && /\bchamfer\b/.test(text)
  ) {
    return { kind: 'modify', operation: 'chamfer' };
  }
  const verb = text.match(/^([a-z]+)\b/)?.[1];
  if (!verb) return { kind: 'draw' };
  if ((MODIFY_OPERATIONS as readonly string[]).includes(verb)) {
    return { kind: 'modify', operation: verb as ModifyOperation };
  }
  if (UNSUPPORTED_VERBS.has(verb)) return { kind: 'unsupported', verb };
  return { kind: 'draw' };
}

export interface PreparedStretchPayload {
  targets: StretchTarget[];
  delta: Vec2;
  documentUpdatedAt: string;
  /** Stable roster fingerprint so same-ms updates cannot slip past stale checks. */
  entityRoster: string;
  entityFingerprints: Record<string, string>;
  selectionIds: string[];
}

export interface PreparedChamferPayload {
  mode: 'pair' | 'polyline' | 'rectangle-all' | 'rectangle-corner';
  firstEntityId: string;
  secondEntityId?: string;
  firstPick?: Vec2;
  secondPick?: Vec2;
  options: {
    method: ChamferMethod;
    distance1: number;
    distance2: number;
    angleDistance: number;
    angleDeg: number;
    trim: boolean;
    allowRectangleConversion?: boolean;
  };
  documentUpdatedAt: string;
  entityRoster: string;
  entityFingerprints: Record<string, string>;
  selectionIds: string[];
}

export interface PreparedOffsetPayload {
  sourceId: string;
  distance: number;
  sidePoints: Vec2[];
  /** Direction/side token used to re-resolve probes for Multiple chaining. */
  side: string;
  /** Optional repeated Multiple count (same side), capped. */
  multipleCount: number;
  eraseSource: false;
  layerPolicy: 'source' | 'current';
  documentUpdatedAt: string;
  entityRoster: string;
  entityFingerprints: Record<string, string>;
  selectionIds: string[];
}

/** Documented AI OFFSET Multiple / both-side safety limit. */
export const AI_OFFSET_MAX_COUNT = 20;

export type PreparedModify =
  | {
      kind: 'modify';
      canApply: false;
      prompt: string;
      operation: ModifyOperation;
      summary: string;
      assumptions: string[];
      unitsLabel: string;
      executionNote: string;
      entities: EntityDescription[];
    }
  | {
      kind: 'modify';
      canApply: true;
      prompt: string;
      operation: 'stretch';
      summary: string;
      assumptions: string[];
      unitsLabel: string;
      executionNote: string;
      entities: EntityDescription[];
      stretch: PreparedStretchPayload;
    }
  | {
      kind: 'modify';
      canApply: true;
      prompt: string;
      operation: 'offset';
      summary: string;
      assumptions: string[];
      unitsLabel: string;
      executionNote: string;
      entities: EntityDescription[];
      offset: PreparedOffsetPayload;
    }
  | {
      kind: 'modify';
      canApply: true;
      prompt: string;
      operation: 'chamfer';
      summary: string;
      assumptions: string[];
      unitsLabel: string;
      executionNote: string;
      entities: EntityDescription[];
      chamfer: PreparedChamferPayload;
    };

export type ModifyPreviewResult =
  | { ok: true; prepared: PreparedModify }
  | { ok: false; error: string };

export type ApplyModifyResult = { ok: true } | { ok: false; error: string };

const NOT_CREATED = 'No geometry was created.';

export function previewModifyPrompt(
  prompt: string,
  document: DrawingDocument,
): ModifyPreviewResult {
  const classified = classifyCadPrompt(prompt);
  if (classified.kind === 'unsupported') {
    return {
      ok: false,
      error: `${classified.verb.toUpperCase()} is not available from the AI Engineer yet. ${NOT_CREATED}`,
    };
  }
  if (classified.kind !== 'modify') {
    return { ok: false, error: `That request is not a modification. ${NOT_CREATED}` };
  }
  const operation = classified.operation;
  if (operation === 'stretch') {
    return previewStretchPrompt(prompt, document);
  }
  if (operation === 'offset') {
    return previewOffsetPrompt(prompt, document);
  }
  if (operation === 'chamfer') {
    return previewChamferPrompt(prompt, document);
  }
  return previewIdentifyOnly(prompt, document, operation);
}

function previewIdentifyOnly(
  prompt: string,
  document: DrawingDocument,
  operation: ModifyOperation,
): ModifyPreviewResult {
  const normalized = normalizeDrawPrompt(prompt);
  const reference = readReference(prompt, normalized);
  if (!reference.ok) return reference;
  const resolved = resolveReference(reference.reference, document, operation);
  if (!resolved.ok) return resolved;
  const operand = readOperand(operation, prompt, document);
  if (!operand.ok) return operand;
  const names = resolved.entities
    .map((entity) => `${entity.type} ${entity.id} on layer ${entity.layerName}`)
    .join('; ');
  const summary = `${operation.toUpperCase()} — ${names}. Requested: ${operand.detail}. Not applied.`;
  const worldUnit = document.settings.worldUnit ?? 'ft';
  const displayUnit = document.settings.units;
  return {
    ok: true,
    prepared: {
      kind: 'modify',
      canApply: false,
      prompt: prompt.trim(),
      operation,
      summary,
      assumptions: [],
      unitsLabel: `${LENGTH_UNIT_LABELS[displayUnit]} · stored in ${LENGTH_UNIT_LABELS[worldUnit]}`,
      executionNote:
        'Preview only. This phase identifies the object and the operation. The drawing was not changed.',
      entities: resolved.entities,
    },
  };
}

function previewStretchPrompt(
  prompt: string,
  document: DrawingDocument,
): ModifyPreviewResult {
  const normalized = normalizeDrawPrompt(prompt);
  const worldUnit = document.settings.worldUnit ?? 'ft';
  const displayUnit = document.settings.units;
  const unitsLabel = `${LENGTH_UNIT_LABELS[displayUnit]} · stored in ${LENGTH_UNIT_LABELS[worldUnit]}`;

  const length = readLength(prompt, worldUnit, displayUnit);
  const direction = readDirection(normalized);
  if (length == null) {
    return {
      ok: false,
      error: `STRETCH needs a distance (for example 5 feet or 500 mm). ${NOT_CREATED}`,
    };
  }
  if (!direction) {
    return {
      ok: false,
      error: `STRETCH needs a direction (right, left, up, down, east, west, north, or south). ${NOT_CREATED}`,
    };
  }

  const pointIntent = readStretchPointIntent(normalized);
  const reference = readStretchReference(prompt, normalized, pointIntent);
  if (!reference.ok) return reference;
  const resolved = resolveReference(reference.reference, document, 'stretch');
  if (!resolved.ok) return resolved;

  const entities = resolved.entities
    .map((desc) => document.entities.find((e) => e.id === desc.id))
    .filter((e): e is Entity => Boolean(e));
  if (entities.length === 0) {
    return {
      ok: false,
      error: `No valid targets are selected. ${NOT_CREATED}`,
    };
  }

  for (const entity of entities) {
    const layer = document.layers.find((l) => l.id === entity.layerId);
    if (!layer) {
      return {
        ok: false,
        error: `Target ${entity.id} references a missing layer. ${NOT_CREATED}`,
      };
    }
    if (layer.locked || !layer.visible) {
      return {
        ok: false,
        error: `Layer "${layer.name}" is locked or hidden. Unlock or show it before stretching. ${NOT_CREATED}`,
      };
    }
    if (entity.locked || !entity.visible) {
      return {
        ok: false,
        error: `${entity.type} ${entity.id} is locked or hidden. ${NOT_CREATED}`,
      };
    }
    if (
      entity.type === 'door' ||
      entity.type === 'window' ||
      entity.type === 'room'
    ) {
      return {
        ok: false,
        error: `${entity.type} stretch is not supported. ${NOT_CREATED}`,
      };
    }
  }

  const delta = directionToDelta(direction, length);
  const targetsResult = buildStretchTargets(entities, pointIntent, direction);
  if (!targetsResult.ok) return targetsResult;

  const dryRun = applyStretch(entities, targetsResult.targets, delta);
  if (!dryRun.ok) {
    return {
      ok: false,
      error: `${dryRun.error} ${NOT_CREATED}`,
    };
  }
  if (dryRun.skipped.length > 0 && dryRun.affectedIds.length === 0) {
    return {
      ok: false,
      error: `${dryRun.skipped[0]!.reason}. ${NOT_CREATED}`,
    };
  }

  const formatted = formatWorldLength(length, worldUnit, displayUnit, {
    precision: 4,
  });
  const names = resolved.entities
    .map((entity) => `${entity.type} ${entity.id} on layer ${entity.layerName}`)
    .join('; ');
  const modeNote =
    pointIntent.kind === 'whole'
      ? 'whole-object'
      : `${pointIntent.kind} defining points`;
  const summary = `STRETCH — ${names}. ${formatted} ${direction} (${modeNote}). Ready to apply.`;

  const entityFingerprints: Record<string, string> = {};
  for (const entity of entities) {
    entityFingerprints[entity.id] = fingerprintEntity(entity);
  }

  return {
    ok: true,
    prepared: {
      kind: 'modify',
      canApply: true,
      prompt: prompt.trim(),
      operation: 'stretch',
      summary,
      assumptions: targetsResult.assumptions,
      unitsLabel,
      executionNote:
        'Preview validated. Apply runs one StretchEntitiesCommand through the CommandBus (one undo).',
      entities: resolved.entities,
      stretch: {
        targets: targetsResult.targets,
        delta,
        documentUpdatedAt: document.meta.updatedAt,
        entityRoster: rosterFingerprint(document),
        entityFingerprints,
        selectionIds: [...document.selection],
      },
    },
  };
}

/**
 * Revalidate and commit a prepared STRETCH through StretchEntitiesCommand.
 */
export function applyPreparedStretch(
  bus: CommandBus,
  prepared: Extract<PreparedModify, { canApply: true; operation: 'stretch' }>,
  workspaceMode: WorkspaceMode,
): ApplyModifyResult {
  if (workspaceMode !== 'MODEL_SPACE') {
    return {
      ok: false,
      error: 'AI STRETCH works in model space. Switch to the Model tab and try again.',
    };
  }
  const doc = bus.getDocument();
  if (
    doc.meta.updatedAt !== prepared.stretch.documentUpdatedAt ||
    rosterFingerprint(doc) !== prepared.stretch.entityRoster
  ) {
    return {
      ok: false,
      error:
        'The drawing changed after the STRETCH preview. Generate the preview again.',
    };
  }

  const snapshot: Entity[] = [];
  for (const desc of prepared.entities) {
    const entity = doc.entities.find((e) => e.id === desc.id);
    if (!entity) {
      return {
        ok: false,
        error: `Target ${desc.id} is no longer in the drawing. Generate the preview again.`,
      };
    }
    if (fingerprintEntity(entity) !== prepared.stretch.entityFingerprints[entity.id]) {
      return {
        ok: false,
        error: `Geometry for ${entity.id} changed after the preview. Generate the preview again.`,
      };
    }
    const layer = doc.layers.find((l) => l.id === entity.layerId);
    if (!layer) {
      return { ok: false, error: `Layer for ${entity.id} is missing.` };
    }
    if (layer.locked || !layer.visible) {
      return {
        ok: false,
        error: `Layer "${layer.name}" is locked or hidden. Unlock or show it before applying.`,
      };
    }
    if (entity.locked || !entity.visible) {
      return {
        ok: false,
        error: `${entity.type} ${entity.id} is locked or hidden.`,
      };
    }
    snapshot.push(structuredClone(entity));
  }

  // Selection provenance: require the same selected ids still present for selected-based prompts
  const expected = new Set(prepared.stretch.selectionIds);
  const current = new Set(doc.selection);
  if (
    expected.size > 0 &&
    (expected.size !== current.size ||
      [...expected].some((id) => !current.has(id)))
  ) {
    return {
      ok: false,
      error:
        'Selection changed after the STRETCH preview. Generate the preview again.',
    };
  }

  const revalidate = applyStretch(
    snapshot,
    prepared.stretch.targets,
    prepared.stretch.delta,
  );
  if (!revalidate.ok) {
    return { ok: false, error: revalidate.error };
  }

  try {
    const cmd = new StretchEntitiesCommand(
      snapshot,
      prepared.stretch.targets,
      prepared.stretch.delta,
      doc.entities,
    );
    if (cmd.isNoOp) {
      return { ok: false, error: 'STRETCH would not change the drawing.' };
    }
    bus.execute(cmd);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'The STRETCH could not be applied.',
    };
  }
}

function previewOffsetPrompt(
  prompt: string,
  document: DrawingDocument,
): ModifyPreviewResult {
  const normalized = normalizeDrawPrompt(prompt);
  const worldUnit = document.settings.worldUnit ?? 'ft';
  const displayUnit = document.settings.units;
  const unitsLabel = `${LENGTH_UNIT_LABELS[displayUnit]} · stored in ${LENGTH_UNIT_LABELS[worldUnit]}`;

  const length = readLength(prompt, worldUnit, displayUnit);
  if (length == null || !(length > 0)) {
    return {
      ok: false,
      error: `OFFSET needs a positive distance (for example 9 inches or 500 mm). ${NOT_CREATED}`,
    };
  }

  const bothSides = /\bboth\s+sides?\b/.test(normalized);
  let multipleCount = readOffsetMultipleCount(normalized);
  if (multipleCount > AI_OFFSET_MAX_COUNT) {
    return {
      ok: false,
      error: `OFFSET Multiple count exceeds the safe limit of ${AI_OFFSET_MAX_COUNT}. ${NOT_CREATED}`,
    };
  }

  const sideKind = readOffsetSideIntent(normalized, bothSides);
  if (!sideKind.ok) return sideKind;

  const reference = readOffsetReference(prompt, normalized);
  if (!reference.ok) return reference;
  const resolved = resolveReference(reference.reference, document, 'offset');
  if (!resolved.ok) return resolved;
  if (resolved.entities.length !== 1) {
    return {
      ok: false,
      error: `Select exactly one object to OFFSET. ${NOT_CREATED}`,
    };
  }

  const entity = document.entities.find((e) => e.id === resolved.entities[0]!.id);
  if (!entity) {
    return { ok: false, error: `No valid OFFSET target. ${NOT_CREATED}` };
  }
  if (!isSupportedOffsetSource(entity)) {
    return {
      ok: false,
      error: `${entity.type} OFFSET is not supported. ${NOT_CREATED}`,
    };
  }
  const layer = document.layers.find((l) => l.id === entity.layerId);
  if (!layer || layer.locked || !layer.visible) {
    return {
      ok: false,
      error: `Source layer is locked, hidden, or missing. ${NOT_CREATED}`,
    };
  }
  if (entity.locked || !entity.visible) {
    return {
      ok: false,
      error: `${entity.type} ${entity.id} is locked or hidden. ${NOT_CREATED}`,
    };
  }

  const sidePoints = resolveOffsetSidePoints(entity, sideKind.side, length);
  if (!sidePoints.ok) return sidePoints;

  // Dry-run entire batch before enabling Apply
  let drySource = entity;
  const chainPreview = sidePoints.points.length === 1 && multipleCount > 1;
  for (let i = 0; i < multipleCount; i += 1) {
    const probes =
      chainPreview && i > 0
        ? resolveOffsetSidePoints(drySource, sideKind.side, length)
        : sidePoints;
    if (!probes.ok) return probes;
    for (const sp of probes.points) {
      const dry = computeOffset({
        source: drySource,
        mode: 'distance',
        distance: length,
        sideOrThroughPoint: sp,
        gapType: 0,
        layerPolicy: 'source',
        eraseSource: false,
      });
      if (!dry.ok) {
        return { ok: false, error: `${dry.reason} ${NOT_CREATED}` };
      }
      if (chainPreview) {
        drySource = dry.entities[0]!;
      }
    }
  }

  const formatted = formatWorldLength(length, worldUnit, displayUnit, {
    precision: 4,
  });
  const summary = `OFFSET — ${entity.type} ${entity.id}. ${formatted} ${sideKind.side}${
    bothSides ? ' (both sides)' : ''
  }${multipleCount > 1 ? ` ×${multipleCount}` : ''}. Ready to apply.`;

  return {
    ok: true,
    prepared: {
      kind: 'modify',
      canApply: true,
      prompt: prompt.trim(),
      operation: 'offset',
      summary,
      assumptions: [
        'Erase Source = No (AI default).',
        'Layer = Source.',
        'OFFSETGAPTYPE = 0 (sharp).',
      ],
      unitsLabel,
      executionNote:
        'Preview validated. Apply runs OffsetEntityCommand through the CommandBus (one undo).',
      entities: resolved.entities,
      offset: {
        sourceId: entity.id,
        distance: length,
        sidePoints: sidePoints.points,
        side: sideKind.side,
        multipleCount,
        eraseSource: false,
        layerPolicy: 'source',
        documentUpdatedAt: document.meta.updatedAt,
        entityRoster: rosterFingerprint(document),
        entityFingerprints: { [entity.id]: fingerprintEntity(entity) },
        selectionIds: [...document.selection],
      },
    },
  };
}

function readChamferLengthValues(
  prompt: string,
  worldUnit: LengthUnit,
  displayUnit: LengthUnit,
): number[] {
  const values: number[] = [];
  const re =
    /(\d+(?:\.\d+)?)\s*(millimeters?|millimetres?|mm|centimeters?|centimetres?|cm|meters?|metres?|m|inches|inch|in|feet|foot|ft|')\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(prompt)) != null) {
    const parsed = parseLength(match[0], worldUnit, displayUnit);
    if (parsed && parsed.worldValue >= 0 && Number.isFinite(parsed.worldValue)) {
      values.push(parsed.worldValue);
    }
  }
  return values;
}

function readChamferMethod(
  normalized: string,
  document: DrawingDocument,
): ChamferMethod {
  if (/\bangle\s+method\b/.test(normalized) || /\bchamfer\s+angle\b/.test(normalized)) {
    return 'angle';
  }
  if (/\bdistance\s+method\b/.test(normalized)) return 'distance';
  return document.settings.chamMode === 1 ? 'angle' : 'distance';
}

function chamferOptionsFromPrompt(
  prompt: string,
  document: DrawingDocument,
): { ok: true; options: ChamferOptions } | { ok: false; error: string } {
  const normalized = normalizeDrawPrompt(prompt);
  const worldUnit = document.settings.worldUnit ?? 'ft';
  const displayUnit = document.settings.units;
  const lengths = readChamferLengthValues(prompt, worldUnit, displayUnit);
  const method = readChamferMethod(normalized, document);
  const trim = /\b(?:without\s+trimming|no[\s-]?trim|do\s+not\s+trim)\b/.test(
    normalized,
  )
    ? false
    : document.settings.filletTrim !== false;

  if (method === 'angle') {
    const angleMatch = normalized.match(/(-?\d+(?:\.\d+)?)\s*(?:deg|degrees|°)/);
    const angleDeg = angleMatch
      ? Number(angleMatch[1])
      : document.settings.chamferD ?? 45;
  if (!Number.isFinite(angleDeg)) {
      return {
        ok: false,
        error: `CHAMFER angle method needs an angle in degrees. ${NOT_CREATED}`,
      };
    }
    const angleDistance =
      lengths[0] ?? document.settings.chamferC ?? 0;
    if (!(angleDistance >= 0)) {
      return {
        ok: false,
        error: `CHAMFER angle method needs a length on the first line. ${NOT_CREATED}`,
      };
    }
    return {
      ok: true,
      options: {
        method: 'angle',
        distance1: 0,
        distance2: 0,
        angleDistance,
        angle: (angleDeg * Math.PI) / 180,
        trim,
        currentLayerId: document.currentLayerId,
      },
    };
  }

  const sharp =
    /\bsharp\s+corner\b/.test(normalized) &&
    (/\bchamfer\b/.test(normalized) || /\bbevel\b/.test(normalized));
  const d1 = sharp ? 0 : (lengths[0] ?? document.settings.chamferA ?? 0);
  const d2 = sharp ? 0 : (lengths[1] ?? lengths[0] ?? document.settings.chamferB ?? d1);
  if (!sharp && lengths.length === 0 && d1 <= 0 && d2 <= 0) {
    return {
      ok: false,
      error: `CHAMFER needs one or two distances (for example 6 inches or 150 mm). ${NOT_CREATED}`,
    };
  }
  return {
    ok: true,
    options: {
      method: 'distance',
      distance1: d1,
      distance2: d2,
      angleDistance: 0,
      angle: 0,
      trim,
      currentLayerId: document.currentLayerId,
    },
  };
}

function lineEndpointsForChamfer(
  entity: Entity,
): readonly [Vec2, Vec2] | null {
  if (entity.type === 'line') {
    return [entity.geometry.start, entity.geometry.end];
  }
  if (entity.type === 'wall') {
    return [entity.geometry.start, entity.geometry.end];
  }
  return null;
}

function pickAlongSegment(corner: Vec2, start: Vec2, end: Vec2): Vec2 {
  const useStart = Math.hypot(start.x - corner.x, start.y - corner.y) <
    Math.hypot(end.x - corner.x, end.y - corner.y);
  const other = useStart ? end : start;
  const dx = other.x - corner.x;
  const dy = other.y - corner.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return { ...corner };
  const step = Math.min(len * 0.25, Math.max(len - 1e-6, 0.05));
  return {
    x: corner.x + (dx / len) * step,
    y: corner.y + (dy / len) * step,
  };
}

function inferChamferPicks(
  first: Entity,
  second: Entity,
): { ok: true; firstPick: Vec2; secondPick: Vec2 } | { ok: false; error: string } {
  const a = lineEndpointsForChamfer(first);
  const b = lineEndpointsForChamfer(second);
  if (!a || !b) {
    return {
      ok: false,
      error: `CHAMFER pair mode needs two lines or walls. ${NOT_CREATED}`,
    };
  }
  let corner: Vec2 | null = null;
  let best = Infinity;
  for (const pa of a) {
    for (const pb of b) {
      const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
      if (d < best) {
        best = d;
        corner = d < 1e-6 ? pa : { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
      }
    }
  }
  if (!corner || best > 0.05) {
    const hit = intersectInfiniteLines(a[0], a[1], b[0], b[1]);
    if (!hit) {
      return {
        ok: false,
        error: `These objects do not share a clear corner for CHAMFER. ${NOT_CREATED}`,
      };
    }
    corner = hit;
  }
  return {
    ok: true,
    firstPick: pickAlongSegment(corner, a[0], a[1]),
    secondPick: pickAlongSegment(corner, b[0], b[1]),
  };
}

function chamferPolylineIntent(normalized: string): boolean {
  return /\b(all\s+corners|every\s+corner|chamfer\s+(?:the\s+)?(?:entire\s+)?(?:polyline|rectangle)|bevel\s+all|all\s+four\s+corners)\b/.test(
    normalized,
  );
}

function rectangleConversionAuthorized(normalized: string): boolean {
  return /\b(?:convert(?:ing)?(?:\s+(?:the|this))?\s+rectangle|authorize(?:d)?\s+conversion|confirm(?:ed)?\s+conversion|allow(?:ed)?\s+conversion|as\s+(?:a\s+)?closed\s+polyline|to\s+(?:a\s+)?(?:closed\s+)?polyline)\b/.test(
    normalized,
  );
}

type CompassCorner = 'NE' | 'NW' | 'SE' | 'SW';

function readCompassCorner(normalized: string): CompassCorner | null {
  if (/\b(?:north[\s-]*east|northeast|\bne\b)\b/.test(normalized)) return 'NE';
  if (/\b(?:north[\s-]*west|northwest|\bnw\b)\b/.test(normalized)) return 'NW';
  if (/\b(?:south[\s-]*east|southeast|\bse\b)\b/.test(normalized)) return 'SE';
  if (/\b(?:south[\s-]*west|southwest|\bsw\b)\b/.test(normalized)) return 'SW';
  return null;
}

function rectangleCornerPicks(
  rect: Extract<Entity, { type: 'rectangle' }>,
  corner: CompassCorner,
): { firstPick: Vec2; secondPick: Vec2 } {
  const minX = Math.min(rect.geometry.corner1.x, rect.geometry.corner2.x);
  const maxX = Math.max(rect.geometry.corner1.x, rect.geometry.corner2.x);
  const minY = Math.min(rect.geometry.corner1.y, rect.geometry.corner2.y);
  const maxY = Math.max(rect.geometry.corner1.y, rect.geometry.corner2.y);
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  switch (corner) {
    case 'NE':
      return {
        firstPick: { x: maxX, y: midY },
        secondPick: { x: midX, y: maxY },
      };
    case 'NW':
      return {
        firstPick: { x: minX, y: midY },
        secondPick: { x: midX, y: maxY },
      };
    case 'SE':
      return {
        firstPick: { x: maxX, y: midY },
        secondPick: { x: midX, y: minY },
      };
    case 'SW':
      return {
        firstPick: { x: minX, y: midY },
        secondPick: { x: midX, y: minY },
      };
  }
}

function previewChamferPrompt(
  prompt: string,
  document: DrawingDocument,
): ModifyPreviewResult {
  const normalized = normalizeDrawPrompt(prompt);
  const worldUnit = document.settings.worldUnit ?? 'ft';
  const displayUnit = document.settings.units;
  const unitsLabel = `${LENGTH_UNIT_LABELS[displayUnit]} · stored in ${LENGTH_UNIT_LABELS[worldUnit]}`;

  const optionsResult = chamferOptionsFromPrompt(prompt, document);
  if (!optionsResult.ok) return optionsResult;

  const polylineMode = chamferPolylineIntent(normalized);
  const reference = readReference(prompt, normalized);
  if (!reference.ok) return reference;
  const resolved = resolveReference(
    reference.reference,
    document,
    polylineMode ? 'chamfer' : 'chamfer',
  );
  if (!resolved.ok) return resolved;

  const entities = resolved.entities
    .map((desc) => document.entities.find((e) => e.id === desc.id))
    .filter((e): e is Entity => Boolean(e));

  if (entities.length === 0) {
    return {
      ok: false,
      error: `No valid targets are selected. ${NOT_CREATED}`,
    };
  }

  for (const entity of entities) {
    const layer = document.layers.find((l) => l.id === entity.layerId);
    if (!layer || layer.locked || !layer.visible) {
      return {
        ok: false,
        error: `Layer for ${entity.id} is locked, hidden, or missing. ${NOT_CREATED}`,
      };
    }
    if (entity.locked || !entity.visible) {
      return {
        ok: false,
        error: `${entity.type} ${entity.id} is locked or hidden. ${NOT_CREATED}`,
      };
    }
  }

  let dry:
    | ReturnType<typeof computeChamfer>
    | ReturnType<typeof chamferPolylineAll>
    | ReturnType<typeof chamferRectangleAll>;
  let mode: PreparedChamferPayload['mode'] = 'pair';
  let firstPick: Vec2 | undefined;
  let secondPick: Vec2 | undefined;
  let allowRectangleConversion = false;

  if (polylineMode || entities.length === 1) {
    const target = entities[0]!;
    if (target.type === 'rectangle') {
      const corner = readCompassCorner(normalized);
      const authorized = rectangleConversionAuthorized(normalized);
      if (!authorized) {
        return {
          ok: false,
          error: `Rectangle CHAMFER requires explicit conversion authorization (for example: "convert the rectangle to a polyline"). ${NOT_CREATED}`,
        };
      }
      allowRectangleConversion = true;
      const opts = {
        ...optionsResult.options,
        allowRectangleConversion: true,
      };
      if (corner && !polylineMode) {
        const picks = rectangleCornerPicks(target, corner);
        firstPick = picks.firstPick;
        secondPick = picks.secondPick;
        mode = 'rectangle-corner';
        dry = computeChamfer(
          { entity: target, worldPoint: picks.firstPick },
          { entity: target, worldPoint: picks.secondPick },
          opts,
          'chamfer-ai-preview' as EntityId,
        );
      } else {
        mode = 'rectangle-all';
        dry = chamferRectangleAll(target, opts);
      }
    } else if (target.type !== 'polyline') {
      return {
        ok: false,
        error: `CHAMFER all-corners needs one polyline selected. ${NOT_CREATED}`,
      };
    } else {
      mode = 'polyline';
      dry = chamferPolylineAll(target, optionsResult.options);
    }
  } else {
    if (entities.length !== 2) {
      return {
        ok: false,
        error: `Select exactly two lines to chamfer between them, or one polyline for all corners. ${NOT_CREATED}`,
      };
    }
    const picks = inferChamferPicks(entities[0]!, entities[1]!);
    if (!picks.ok) return picks;
    firstPick = picks.firstPick;
    secondPick = picks.secondPick;
    mode = 'pair';
    dry = computeChamfer(
      { entity: entities[0]!, worldPoint: picks.firstPick },
      { entity: entities[1]!, worldPoint: picks.secondPick },
      optionsResult.options,
      'chamfer-ai-preview' as EntityId,
    );
  }

  if (!dry.ok) {
    return { ok: false, error: `${dry.reason} ${NOT_CREATED}` };
  }
  if (dry.requiresRectangleConversion && !allowRectangleConversion) {
    return {
      ok: false,
      error: `Rectangle conversion is not authorized. ${NOT_CREATED}`,
    };
  }
  if (!validateChamferResult(dry) || dry.requiresRectangleConversion) {
    return {
      ok: false,
      error: `CHAMFER preview validation failed. ${NOT_CREATED}`,
    };
  }

  const formatted =
    optionsResult.options.method === 'distance'
      ? `${formatWorldLength(optionsResult.options.distance1, worldUnit, displayUnit, { precision: 4 })} / ${formatWorldLength(optionsResult.options.distance2, worldUnit, displayUnit, { precision: 4 })}`
      : `${formatWorldLength(optionsResult.options.angleDistance, worldUnit, displayUnit, { precision: 4 })} @ ${((optionsResult.options.angle * 180) / Math.PI).toFixed(2)}°`;

  const summary = `CHAMFER — ${entities.map((e) => e.id).join(' + ')}. ${formatted}. Ready to apply.`;
  const entityFingerprints: Record<string, string> = {};
  for (const entity of entities) {
    entityFingerprints[entity.id] = fingerprintEntity(entity);
  }

  const payload: PreparedChamferPayload = {
    mode,
    firstEntityId: entities[0]!.id,
    secondEntityId: entities[1]?.id,
    firstPick,
    secondPick,
    options: {
      method: optionsResult.options.method,
      distance1: optionsResult.options.distance1,
      distance2: optionsResult.options.distance2,
      angleDistance: optionsResult.options.angleDistance,
      angleDeg: (optionsResult.options.angle * 180) / Math.PI,
      trim: optionsResult.options.trim,
      allowRectangleConversion: allowRectangleConversion || undefined,
    },
    documentUpdatedAt: document.meta.updatedAt,
    entityRoster: rosterFingerprint(document),
    entityFingerprints,
    selectionIds: [...document.selection],
  };

  return {
    ok: true,
    prepared: {
      kind: 'modify',
      canApply: true,
      prompt: prompt.trim(),
      operation: 'chamfer',
      summary,
      assumptions: [
        optionsResult.options.trim
          ? 'Trim mode follows drawing TRIMMODE (filletTrim).'
          : 'No Trim: source endpoints preserved; independent chamfer line(s).',
        allowRectangleConversion
          ? 'Rectangle → closed polyline conversion authorized by prompt.'
          : 'Rectangle → polyline conversion is not applied from AI without authorization.',
      ],
      unitsLabel,
      executionNote:
        'Preview validated. Apply runs ChamferEntitiesCommand through the CommandBus (one undo).',
      entities: resolved.entities,
      chamfer: payload,
    },
  };
}

export function applyPreparedChamfer(
  bus: CommandBus,
  prepared: Extract<PreparedModify, { canApply: true; operation: 'chamfer' }>,
  workspaceMode: WorkspaceMode,
): ApplyModifyResult {
  if (workspaceMode !== 'MODEL_SPACE') {
    return {
      ok: false,
      error: 'AI CHAMFER works in model space. Switch to the Model tab and try again.',
    };
  }
  const doc = bus.getDocument();
  if (
    doc.meta.updatedAt !== prepared.chamfer.documentUpdatedAt ||
    rosterFingerprint(doc) !== prepared.chamfer.entityRoster
  ) {
    return {
      ok: false,
      error:
        'The drawing changed after the CHAMFER preview. Generate the preview again.',
    };
  }
  const expected = new Set(prepared.chamfer.selectionIds);
  const current = new Set(doc.selection);
  if (
    expected.size > 0 &&
    (expected.size !== current.size ||
      [...expected].some((id) => !current.has(id)))
  ) {
    return {
      ok: false,
      error:
        'Selection changed after the CHAMFER preview. Generate the preview again.',
    };
  }

  const first = doc.entities.find((e) => e.id === prepared.chamfer.firstEntityId);
  if (!first) {
    return {
      ok: false,
      error: `Object ${prepared.chamfer.firstEntityId} is no longer in the drawing.`,
    };
  }
  if (
    fingerprintEntity(first) !==
    prepared.chamfer.entityFingerprints[first.id]
  ) {
    return {
      ok: false,
      error: `Geometry for ${first.id} changed after the preview. Generate the preview again.`,
    };
  }

  const opts: ChamferOptions = {
    method: prepared.chamfer.options.method,
    distance1: prepared.chamfer.options.distance1,
    distance2: prepared.chamfer.options.distance2,
    angleDistance: prepared.chamfer.options.angleDistance,
    angle: (prepared.chamfer.options.angleDeg * Math.PI) / 180,
    trim: prepared.chamfer.options.trim,
    allowRectangleConversion:
      prepared.chamfer.options.allowRectangleConversion === true,
    currentLayerId: doc.currentLayerId,
  };

  let result:
    | ReturnType<typeof computeChamfer>
    | ReturnType<typeof chamferPolylineAll>
    | ReturnType<typeof chamferRectangleAll>;

  if (prepared.chamfer.mode === 'polyline') {
    if (first.type !== 'polyline') {
      return {
        ok: false,
        error: 'CHAMFER polyline target is no longer a polyline.',
      };
    }
    result = chamferPolylineAll(first, opts);
  } else if (prepared.chamfer.mode === 'rectangle-all') {
    if (first.type !== 'rectangle') {
      return {
        ok: false,
        error: 'CHAMFER rectangle target is no longer a rectangle.',
      };
    }
    if (!opts.allowRectangleConversion) {
      return {
        ok: false,
        error: 'Rectangle conversion is not authorized.',
      };
    }
    result = chamferRectangleAll(first, opts);
  } else if (prepared.chamfer.mode === 'rectangle-corner') {
    if (first.type !== 'rectangle') {
      return {
        ok: false,
        error: 'CHAMFER rectangle target is no longer a rectangle.',
      };
    }
    if (
      !opts.allowRectangleConversion ||
      !prepared.chamfer.firstPick ||
      !prepared.chamfer.secondPick
    ) {
      return {
        ok: false,
        error: 'Rectangle corner CHAMFER is incomplete or unauthorized.',
      };
    }
    result = computeChamfer(
      { entity: first, worldPoint: prepared.chamfer.firstPick },
      { entity: first, worldPoint: prepared.chamfer.secondPick },
      opts,
      'chamfer-ai-apply' as EntityId,
    );
  } else {
    const secondId = prepared.chamfer.secondEntityId;
    const second = secondId
      ? doc.entities.find((e) => e.id === secondId)
      : undefined;
    if (!second || !prepared.chamfer.firstPick || !prepared.chamfer.secondPick) {
      return {
        ok: false,
        error: 'CHAMFER pair targets are incomplete.',
      };
    }
    if (
      fingerprintEntity(second) !==
      prepared.chamfer.entityFingerprints[second.id]
    ) {
      return {
        ok: false,
        error: `Geometry for ${second.id} changed after the preview. Generate the preview again.`,
      };
    }
    result = computeChamfer(
      { entity: first, worldPoint: prepared.chamfer.firstPick },
      { entity: second, worldPoint: prepared.chamfer.secondPick },
      opts,
      'chamfer-ai-apply' as EntityId,
    );
  }

  if (!result.ok) {
    return { ok: false, error: result.reason };
  }
  if (result.requiresRectangleConversion) {
    return { ok: false, error: 'Rectangle conversion is not authorized.' };
  }
  if (!validateChamferResult(result)) {
    return { ok: false, error: 'CHAMFER validation failed at apply time.' };
  }

  try {
    bus.execute(new ChamferEntitiesCommand(result, doc.entities));
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'The CHAMFER could not be applied.',
    };
  }
}

export function applyPreparedOffset(
  bus: CommandBus,
  prepared: Extract<PreparedModify, { canApply: true; operation: 'offset' }>,
  workspaceMode: WorkspaceMode,
): ApplyModifyResult {
  if (workspaceMode !== 'MODEL_SPACE') {
    return {
      ok: false,
      error: 'AI OFFSET works in model space. Switch to the Model tab and try again.',
    };
  }
  const doc = bus.getDocument();
  if (
    doc.meta.updatedAt !== prepared.offset.documentUpdatedAt ||
    rosterFingerprint(doc) !== prepared.offset.entityRoster
  ) {
    return {
      ok: false,
      error:
        'The drawing changed after the OFFSET preview. Generate the preview again.',
    };
  }
  const expected = new Set(prepared.offset.selectionIds);
  const current = new Set(doc.selection);
  if (
    expected.size > 0 &&
    (expected.size !== current.size ||
      [...expected].some((id) => !current.has(id)))
  ) {
    return {
      ok: false,
      error:
        'Selection changed after the OFFSET preview. Generate the preview again.',
    };
  }

  const source = doc.entities.find((e) => e.id === prepared.offset.sourceId);
  if (!source) {
    return {
      ok: false,
      error: `Source ${prepared.offset.sourceId} is no longer in the drawing.`,
    };
  }
  if (
    fingerprintEntity(source) !==
    prepared.offset.entityFingerprints[source.id]
  ) {
    return {
      ok: false,
      error: `Geometry for ${source.id} changed after the preview. Generate the preview again.`,
    };
  }
  const layer = doc.layers.find((l) => l.id === source.layerId);
  if (!layer || layer.locked || !layer.visible) {
    return { ok: false, error: 'Source layer is locked, hidden, or missing.' };
  }

  const commands: OffsetEntityCommand[] = [];
  let currentSource: Entity = structuredClone(source);
  const chainMultiple =
    prepared.offset.sidePoints.length === 1 &&
    prepared.offset.multipleCount > 1;
  for (let i = 0; i < prepared.offset.multipleCount; i += 1) {
    const resolvedSides =
      chainMultiple && i > 0
        ? resolveOffsetSidePoints(
            currentSource,
            prepared.offset.side,
            prepared.offset.distance,
          )
        : ({ ok: true as const, points: prepared.offset.sidePoints });
    if (!resolvedSides.ok) return resolvedSides;
    for (const sp of resolvedSides.points) {
      try {
        const cmd = new OffsetEntityCommand(
          currentSource,
          prepared.offset.distance,
          sp,
          undefined,
          {
            mode: 'distance',
            gapType: 0,
            layerPolicy: prepared.offset.layerPolicy,
            currentLayerId: doc.currentLayerId,
            eraseSource: false,
          },
        );
        commands.push(cmd);
        if (chainMultiple) {
          const nextId = cmd.getCreatedId();
          const dry = computeOffset({
            source: currentSource,
            mode: 'distance',
            distance: prepared.offset.distance,
            sideOrThroughPoint: sp,
            gapType: 0,
            layerPolicy: prepared.offset.layerPolicy,
            currentLayerId: doc.currentLayerId,
            eraseSource: false,
            newIds: [nextId],
          });
          if (!dry.ok) {
            return { ok: false, error: dry.reason };
          }
          currentSource = structuredClone(dry.entities[0]!);
        }
      } catch (error) {
        return {
          ok: false,
          error:
            error instanceof Error
              ? error.message
              : 'The OFFSET could not be prepared.',
        };
      }
    }
  }

  if (commands.length === 0) {
    return { ok: false, error: 'OFFSET would not change the drawing.' };
  }

  try {
    if (commands.length === 1) {
      bus.execute(commands[0]!);
    } else {
      bus.execute(new BatchCommand(commands));
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'The OFFSET could not be applied.',
    };
  }
}

function readOffsetMultipleCount(normalized: string): number {
  const wordMap: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
  };
  const digit = normalized.match(
    /\b(?:create\s+)?(\d+)\s+(?:parallel\s+)?offsets?\b/,
  )?.[1];
  if (digit) {
    const n = Number(digit);
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }
  const word = normalized.match(
    /\b(?:create\s+)?(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:parallel\s+)?offsets?\b/,
  )?.[1];
  if (word && wordMap[word]) return wordMap[word]!;
  return 1;
}

function readOffsetSideIntent(
  normalized: string,
  bothSides: boolean,
):
  | { ok: true; side: string }
  | { ok: false; error: string } {
  if (bothSides) return { ok: true, side: 'both' };
  const inward = /\b(inward|inside)\b/.test(normalized);
  const outward = /\b(outward|outside)\b/.test(normalized);
  if (inward && !outward) return { ok: true, side: 'inward' };
  if (outward && !inward) return { ok: true, side: 'outward' };
  if (/\babove\b/.test(normalized)) return { ok: true, side: 'up' };
  if (/\bbelow\b/.test(normalized)) return { ok: true, side: 'down' };
  const dir = readDirection(normalized);
  if (dir) return { ok: true, side: dir };
  return {
    ok: false,
    error: `OFFSET needs a side or direction (inward, outward, up, down, left, or right). ${NOT_CREATED}`,
  };
}

function readOffsetReference(
  original: string,
  normalized: string,
): { ok: true; reference: Reference } | { ok: false; error: string } {
  const selected = normalized.match(
    /\b(?:the\s+)?selected\s+(line|circle|rectangle|polyline|arc|wall|object|entity|boundary|centerline)\b/,
  );
  if (selected) {
    const word = selected[1]!;
    const type =
      word === 'boundary' || word === 'centerline' || word === 'object' || word === 'entity'
        ? 'any'
        : referenceType(word);
    return {
      ok: true,
      reference: { mode: 'selected', type, count: 1 },
    };
  }
  const thisObj = normalized.match(
    /\bthis\s+(line|circle|rectangle|polyline|arc|wall|closed\s+boundary|centerline)\b/,
  );
  if (thisObj) {
    const word = thisObj[1]!.replace('closed ', '');
    const type =
      word === 'boundary' || word === 'centerline' ? 'any' : referenceType(word);
    return {
      ok: true,
      reference: { mode: 'selected', type, count: 1 },
    };
  }
  return readReference(original, normalized);
}

function resolveOffsetSidePoints(
  entity: Entity,
  side: string,
  distance: number,
): { ok: true; points: Vec2[] } | { ok: false; error: string } {
  void distance;
  if (side === 'both') {
    if (entity.type === 'line' || entity.type === 'wall') {
      const mid = {
        x: (entity.geometry.start.x + entity.geometry.end.x) / 2,
        y: (entity.geometry.start.y + entity.geometry.end.y) / 2,
      };
      return {
        ok: true,
        points: [
          { x: mid.x, y: mid.y + 1 },
          { x: mid.x, y: mid.y - 1 },
        ],
      };
    }
    return {
      ok: false,
      error: `Both-side OFFSET is supported for lines and walls. ${NOT_CREATED}`,
    };
  }

  if (entity.type === 'circle' || entity.type === 'arc') {
    const { center, radius } = entity.geometry;
    if (side === 'inward' || side === 'outward') {
      const r = side === 'outward' ? radius + 1 : Math.max(radius * 0.5, radius - 1);
      return {
        ok: true,
        points: [{ x: center.x + r, y: center.y }],
      };
    }
    return {
      ok: false,
      error: `Circle/arc OFFSET needs inward or outward. ${NOT_CREATED}`,
    };
  }

  if (entity.type === 'rectangle' || (entity.type === 'polyline' && entity.geometry.closed)) {
    if (side !== 'inward' && side !== 'outward') {
      return {
        ok: false,
        error: `Closed contour OFFSET needs inward or outward. ${NOT_CREATED}`,
      };
    }
    // Use existing helper via a probe from computeOffset dry path: pick center/out
    if (entity.type === 'rectangle') {
      const minX = Math.min(entity.geometry.corner1.x, entity.geometry.corner2.x);
      const maxX = Math.max(entity.geometry.corner1.x, entity.geometry.corner2.x);
      const minY = Math.min(entity.geometry.corner1.y, entity.geometry.corner2.y);
      const maxY = Math.max(entity.geometry.corner1.y, entity.geometry.corner2.y);
      if (side === 'inward') {
        return {
          ok: true,
          points: [{ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }],
        };
      }
      return { ok: true, points: [{ x: maxX + 1, y: (minY + maxY) / 2 }] };
    }
    const v = entity.geometry.vertices;
    const cx = v.reduce((s, p) => s + p.x, 0) / v.length;
    const cy = v.reduce((s, p) => s + p.y, 0) / v.length;
    if (side === 'inward') return { ok: true, points: [{ x: cx, y: cy }] };
    return { ok: true, points: [{ x: cx + 1e6, y: cy }] };
  }

  if (entity.type === 'line' || entity.type === 'wall') {
    const mid = {
      x: (entity.geometry.start.x + entity.geometry.end.x) / 2,
      y: (entity.geometry.start.y + entity.geometry.end.y) / 2,
    };
    const map: Record<string, Vec2> = {
      up: { x: mid.x, y: mid.y + 1 },
      north: { x: mid.x, y: mid.y + 1 },
      down: { x: mid.x, y: mid.y - 1 },
      south: { x: mid.x, y: mid.y - 1 },
      right: { x: mid.x + 1, y: mid.y },
      east: { x: mid.x + 1, y: mid.y },
      left: { x: mid.x - 1, y: mid.y },
      west: { x: mid.x - 1, y: mid.y },
    };
    const pt = map[side];
    if (!pt) {
      return {
        ok: false,
        error: `Could not resolve OFFSET side "${side}". ${NOT_CREATED}`,
      };
    }
    return { ok: true, points: [pt] };
  }

  if (entity.type === 'polyline') {
    const map: Record<string, Vec2> = {
      up: { x: 0, y: 1 },
      north: { x: 0, y: 1 },
      down: { x: 0, y: -1 },
      south: { x: 0, y: -1 },
      right: { x: 1, y: 0 },
      east: { x: 1, y: 0 },
      left: { x: -1, y: 0 },
      west: { x: -1, y: 0 },
    };
    const delta = map[side];
    if (!delta) {
      return {
        ok: false,
        error: `Open polyline OFFSET needs a direction. ${NOT_CREATED}`,
      };
    }
    const a = entity.geometry.vertices[0]!;
    return { ok: true, points: [{ x: a.x + delta.x, y: a.y + delta.y }] };
  }

  return {
    ok: false,
    error: `${entity.type} OFFSET side could not be resolved. ${NOT_CREATED}`,
  };
}

type StretchPointIntent =
  | { kind: 'whole' }
  | { kind: 'side'; side: 'right' | 'left' | 'top' | 'bottom' }
  | { kind: 'wall-endpoint'; toward: 'east' | 'west' | 'north' | 'south' }
  | { kind: 'ambiguous-vertices' };

function readStretchPointIntent(normalized: string): StretchPointIntent {
  if (/\bwall\s+endpoint\b/.test(normalized)) {
    const toward = normalized.match(
      /\btoward(?:s)?\s+the\s+(east|west|north|south)\b/,
    )?.[1] as 'east' | 'west' | 'north' | 'south' | undefined;
    if (!toward) return { kind: 'ambiguous-vertices' };
    return { kind: 'wall-endpoint', toward };
  }

  const side = normalized.match(
    /\b(right|left|top|bottom)(?:-side)?\s+(?:side\s+)?(?:endpoints?|vertices)\b/,
  )?.[1] as 'right' | 'left' | 'top' | 'bottom' | undefined;
  if (side) return { kind: 'side', side };

  const sideAlt = normalized.match(
    /\b(right|left|top|bottom)\s+side\b/,
  )?.[1] as 'right' | 'left' | 'top' | 'bottom' | undefined;
  if (sideAlt && /\b(vertices|endpoints?)\b/.test(normalized)) {
    return { kind: 'side', side: sideAlt };
  }

  if (/\b(vertices|endpoints?)\b/.test(normalized)) {
    return { kind: 'ambiguous-vertices' };
  }
  return { kind: 'whole' };
}

type Reference =
  | { mode: 'id'; id: string }
  | { mode: 'selected'; type: DrawType | 'any'; count: 1 | 2 | 'many' }
  | { mode: 'last'; type: DrawType | 'any' };

function readStretchReference(
  original: string,
  normalized: string,
  intent: StretchPointIntent,
): { ok: true; reference: Reference } | { ok: false; error: string } {
  if (intent.kind === 'ambiguous-vertices') {
    return {
      ok: false,
      error: `Selected vertices cannot be determined. Name a side (right, left, top, or bottom), or stretch the whole object. ${NOT_CREATED}`,
    };
  }

  const polySide = normalized.match(
    /\b(?:right|left|top|bottom)(?:-side)?\s+vertices\s+of\s+(?:this\s+)?(?:closed\s+)?polyline\b/,
  );
  if (polySide) {
    return {
      ok: true,
      reference: { mode: 'selected', type: 'polyline', count: 1 },
    };
  }

  if (/\bselected\s+wall\s+endpoint\b/.test(normalized) || intent.kind === 'wall-endpoint') {
    return {
      ok: true,
      reference: { mode: 'selected', type: 'wall', count: 1 },
    };
  }

  if (
    /\bselected\s+(?:(?:right|left|top|bottom)(?:-side)?\s+)?(?:endpoints?|vertices)\b/.test(
      normalized,
    )
  ) {
    return {
      ok: true,
      reference: { mode: 'selected', type: 'any', count: 'many' },
    };
  }

  return readReference(original, normalized);
}

function buildStretchTargets(
  entities: Entity[],
  intent: StretchPointIntent,
  direction: string,
):
  | { ok: true; targets: StretchTarget[]; assumptions: string[] }
  | { ok: false; error: string } {
  if (intent.kind === 'ambiguous-vertices') {
    return {
      ok: false,
      error: `Selected vertices cannot be determined. ${NOT_CREATED}`,
    };
  }

  const assumptions: string[] = [];
  const targets: StretchTarget[] = [];

  if (intent.kind === 'whole') {
    for (const entity of entities) {
      targets.push({ entityId: entity.id, mode: 'whole', points: [] });
    }
    assumptions.push('Whole-object stretch (no partial vertex side named).');
    return { ok: true, targets, assumptions };
  }

  if (intent.kind === 'wall-endpoint') {
    if (entities.length !== 1 || entities[0]!.type !== 'wall') {
      return {
        ok: false,
        error: `Select exactly one wall for wall-endpoint STRETCH. ${NOT_CREATED}`,
      };
    }
    const wall = entities[0]!;
    const points = getDefiningPoints(wall);
    const toward = normalizeCardinal(intent.toward);
    const key = pickEndpointToward(points, toward);
    if (!key) {
      return {
        ok: false,
        error: `Could not determine which wall endpoint faces ${intent.toward}. ${NOT_CREATED}`,
      };
    }
    targets.push({ entityId: wall.id, mode: 'partial', points: [key] });
    assumptions.push(`Wall endpoint toward ${intent.toward} (${key}).`);
    return { ok: true, targets, assumptions };
  }

  // Side-based partial points
  for (const entity of entities) {
    if (
      entity.type === 'circle' ||
      entity.type === 'block' ||
      entity.type === 'text'
    ) {
      return {
        ok: false,
        error: `${entity.type} does not support partial vertex STRETCH from AI. Select a line, polyline, rectangle, or wall. ${NOT_CREATED}`,
      };
    }
    const keys = sideDefiningKeys(entity, intent.side);
    if (keys.length === 0) {
      return {
        ok: false,
        error: `No ${intent.side}-side defining points found on ${entity.type} ${entity.id}. ${NOT_CREATED}`,
      };
    }
    targets.push({ entityId: entity.id, mode: 'partial', points: keys });
  }
  assumptions.push(
    `Partial STRETCH of ${intent.side}-side defining points (${direction}).`,
  );
  return { ok: true, targets, assumptions };
}

function sideDefiningKeys(
  entity: Entity,
  side: 'right' | 'left' | 'top' | 'bottom',
): StretchPointKey[] {
  const pts = getDefiningPoints(entity);
  if (pts.length === 0) return [];
  if (side === 'right') {
    const maxX = Math.max(...pts.map((p) => p.point.x));
    return pts
      .filter((p) => Math.abs(p.point.x - maxX) <= 1e-9)
      .map((p) => p.key);
  }
  if (side === 'left') {
    const minX = Math.min(...pts.map((p) => p.point.x));
    return pts
      .filter((p) => Math.abs(p.point.x - minX) <= 1e-9)
      .map((p) => p.key);
  }
  if (side === 'top') {
    const maxY = Math.max(...pts.map((p) => p.point.y));
    return pts
      .filter((p) => Math.abs(p.point.y - maxY) <= 1e-9)
      .map((p) => p.key);
  }
  const minY = Math.min(...pts.map((p) => p.point.y));
  return pts
    .filter((p) => Math.abs(p.point.y - minY) <= 1e-9)
    .map((p) => p.key);
}

function normalizeCardinal(
  dir: string,
): 'east' | 'west' | 'north' | 'south' {
  if (dir === 'right' || dir === 'east') return 'east';
  if (dir === 'left' || dir === 'west') return 'west';
  if (dir === 'up' || dir === 'north') return 'north';
  return 'south';
}

function pickEndpointToward(
  points: ReturnType<typeof getDefiningPoints>,
  toward: 'east' | 'west' | 'north' | 'south',
): StretchPointKey | null {
  if (points.length < 2) return points[0]?.key ?? null;
  if (toward === 'east') {
    return points.reduce((a, b) => (a.point.x >= b.point.x ? a : b)).key;
  }
  if (toward === 'west') {
    return points.reduce((a, b) => (a.point.x <= b.point.x ? a : b)).key;
  }
  if (toward === 'north') {
    return points.reduce((a, b) => (a.point.y >= b.point.y ? a : b)).key;
  }
  return points.reduce((a, b) => (a.point.y <= b.point.y ? a : b)).key;
}

function normalizeDirectionToken(
  match: string,
): 'right' | 'left' | 'up' | 'down' | 'east' | 'west' | 'north' | 'south' {
  if (match === 'rightward') return 'right';
  if (match === 'leftward') return 'left';
  if (match === 'upward') return 'up';
  if (match === 'downward') return 'down';
  return match as
    | 'right'
    | 'left'
    | 'up'
    | 'down'
    | 'east'
    | 'west'
    | 'north'
    | 'south';
}

function readDirection(
  normalized: string,
): 'right' | 'left' | 'up' | 'down' | 'east' | 'west' | 'north' | 'south' | null {
  // Prefer direction after the distance so "right-side vertices … upward" works.
  const afterDistance = normalized.match(
    /(\d+(?:\.\d+)?)\s*(?:millimeters?|millimetres?|mm|centimeters?|centimetres?|cm|meters?|metres?|m|inches|inch|in|feet|foot|ft)\s+(?:to\s+the\s+)?(rightward|leftward|upward|downward|right|left|up|down|east|west|north|south)\b/,
  )?.[2];
  if (afterDistance) return normalizeDirectionToken(afterDistance);

  const toward = normalized.match(
    /\btoward(?:s)?\s+the\s+(east|west|north|south)\b/,
  )?.[1];
  if (toward) return toward as 'east' | 'west' | 'north' | 'south';

  // Strip side-selection phrases before falling back to a bare direction word.
  const cleaned = normalized
    .replace(
      /\b(right|left|top|bottom)(?:-side)?\s+(?:side\s+)?(?:endpoints?|vertices)\b/g,
      ' ',
    )
    .replace(/\b(right|left|top|bottom)\s+side\b/g, ' ');
  const match = cleaned.match(
    /\b(rightward|leftward|upward|downward|right|left|up|down|east|west|north|south)\b/,
  )?.[1];
  if (!match) return null;
  return normalizeDirectionToken(match);
}

function directionToDelta(direction: string, distance: number): Vec2 {
  switch (direction) {
    case 'right':
    case 'east':
      return { x: distance, y: 0 };
    case 'left':
    case 'west':
      return { x: -distance, y: 0 };
    case 'up':
    case 'north':
      return { x: 0, y: distance };
    case 'down':
    case 'south':
      return { x: 0, y: -distance };
    default:
      return { x: distance, y: 0 };
  }
}

function fingerprintEntity(entity: Entity): string {
  return JSON.stringify({
    type: entity.type,
    layerId: entity.layerId,
    locked: entity.locked,
    visible: entity.visible,
    geometry: entity.geometry,
    metadata: entity.metadata ?? null,
  });
}

function rosterFingerprint(document: DrawingDocument): string {
  return document.entities.map((e) => e.id).join('|');
}

function readReference(
  original: string,
  normalized: string,
): { ok: true; reference: Reference } | { ok: false; error: string } {
  const id =
    original.match(/\bentity\s+id\s+([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\b/i)?.[1] ??
    original.match(/\bid\s+([A-Za-z0-9]+-[A-Za-z0-9-]+)\b/i)?.[1];
  const mentionsSelected = /\bselected\b/.test(normalized);
  const mentionsLast = /\blast(?:\s+created)?\b/.test(normalized);
  const signals = [Boolean(id), mentionsSelected, mentionsLast].filter(Boolean);
  if (signals.length > 1) {
    return {
      ok: false,
      error: `The prompt names more than one object. Use the selection, the last created entity, or one entity id. ${NOT_CREATED}`,
    };
  }
  if (id) return { ok: true, reference: { mode: 'id', id } };

  const two = normalized.match(
    /\btwo selected (lines|circles|rectangles|polylines)\b/,
  );
  if (two) {
    return {
      ok: true,
      reference: { mode: 'selected', type: singular(two[1]!), count: 2 },
    };
  }
  const selectedPlural = normalized.match(
    /\b(?:the\s+)?selected\s+(lines|circles|rectangles|polylines|objects|entities)\b/,
  );
  if (selectedPlural) {
    return {
      ok: true,
      reference: {
        mode: 'selected',
        type: singular(selectedPlural[1]!),
        count: 'many',
      },
    };
  }
  const selected = normalized.match(
    /\bthe selected (line|circle|rectangle|polyline|arc|wall|object|entity)\b/,
  );
  if (selected) {
    return {
      ok: true,
      reference: {
        mode: 'selected',
        type: referenceType(selected[1]!),
        count: 1,
      },
    };
  }
  const last = normalized.match(
    /\bthe last(?:\s+created)? (line|circle|rectangle|polyline|arc|wall|entity|object)\b/,
  );
  if (last) {
    return {
      ok: true,
      reference: { mode: 'last', type: referenceType(last[1]!) },
    };
  }
  return {
    ok: false,
    error: `Name the object as the selected line, circle, rectangle, polyline, or wall, the last created entity, or an entity id. ${NOT_CREATED}`,
  };
}

function referenceType(word: string): DrawType | 'any' {
  if (
    word === 'line' ||
    word === 'circle' ||
    word === 'rectangle' ||
    word === 'polyline' ||
    word === 'arc' ||
    word === 'wall'
  ) {
    return word;
  }
  return 'any';
}

function singular(word: string): DrawType {
  if (word === 'lines') return 'line';
  if (word === 'circles') return 'circle';
  if (word === 'rectangles') return 'rectangle';
  return 'polyline';
}

function resolveReference(
  reference: Reference,
  document: DrawingDocument,
  operation: ModifyOperation,
): { ok: true; entities: EntityDescription[] } | { ok: false; error: string } {
  if (reference.mode === 'id') {
    const matches = document.entities.filter(
      (entity) => entity.id.toLowerCase() === reference.id.toLowerCase(),
    );
    if (matches.length === 0) {
      return {
        ok: false,
        error: `No object has id "${reference.id}". ${NOT_CREATED}`,
      };
    }
    if (matches.length > 1) {
      return {
        ok: false,
        error: `More than one object matches id "${reference.id}". Select the intended object. ${NOT_CREATED}`,
      };
    }
    return { ok: true, entities: [describeEntity(matches[0]!, document)] };
  }
  if (reference.mode === 'last') {
    const pool = document.entities.filter((entity) =>
      reference.type === 'any' ? true : entity.type === reference.type,
    );
    const entity = pool[pool.length - 1];
    if (!entity) {
      const which = reference.type === 'any' ? 'object' : reference.type;
      return {
        ok: false,
        error: `This drawing has no ${which} yet. ${NOT_CREATED}`,
      };
    }
    return { ok: true, entities: [describeEntity(entity, document)] };
  }
  const selected = document.entities.filter((entity) =>
    document.selection.includes(entity.id),
  );
  const matched =
    reference.type === 'any'
      ? selected
      : selected.filter((entity) => entity.type === reference.type);
  return acceptCount(matched, reference.type, reference.count, operation, document);
}

function acceptCount(
  matched: Entity[],
  type: DrawType | 'any',
  count: 1 | 2 | 'many',
  operation: ModifyOperation,
  document: DrawingDocument,
): { ok: true; entities: EntityDescription[] } | { ok: false; error: string } {
  const label = type === 'any' ? 'object' : type;
  if (matched.length === 0) {
    return {
      ok: false,
      error: `No ${label} is selected. Select ${count === 2 ? `two ${label}s` : count === 'many' ? `one or more ${label}s` : `a ${label}`} on the canvas, then preview again. ${NOT_CREATED}`,
    };
  }
  if (count === 'many') {
    return {
      ok: true,
      entities: matched.map((entity) => describeEntity(entity, document)),
    };
  }
  if (matched.length !== count) {
    const noun = matched.length === 1 ? label : `${label}s`;
    const verb = matched.length === 1 ? 'is' : 'are';
    return {
      ok: false,
      error: `${matched.length} ${noun} ${verb} selected. Select ${count === 1 ? `the one ${label}` : `exactly two ${label}s`} to ${operation}. ${NOT_CREATED}`,
    };
  }
  return {
    ok: true,
    entities: matched.map((entity) => describeEntity(entity, document)),
  };
}

function readOperand(
  operation: ModifyOperation,
  prompt: string,
  document: DrawingDocument,
): { ok: true; detail: string } | { ok: false; error: string } {
  const worldUnit = document.settings.worldUnit ?? 'ft';
  const displayUnit = document.settings.units;
  const normalized = normalizeDrawPrompt(prompt);
  const length = readLength(prompt, worldUnit, displayUnit);
  const formatted =
    length == null
      ? null
      : formatWorldLength(length, worldUnit, displayUnit, { precision: 4 });
  if (operation === 'move' || operation === 'copy' || operation === 'stretch') {
    const direction = readDirection(normalized);
    if (!formatted || !direction) {
      return {
        ok: false,
        error: `${operation.toUpperCase()} needs a distance and a direction (right, left, up, or down). ${NOT_CREATED}`,
      };
    }
    const side = normalized.match(
      /\b(right|left|top|bottom)\s+(?:side|endpoints?|vertices|wall|boundary)\b/,
    )?.[1];
    const detail = side
      ? `${formatted} ${direction} (${side} side)`
      : `${formatted} ${direction}`;
    return { ok: true, detail };
  }
  if (operation === 'offset') {
    const side = normalized.match(/\b(inward|outward|inside|outside)\b/)?.[1];
    if (!formatted) {
      return {
        ok: false,
        error: `OFFSET needs a distance. ${NOT_CREATED}`,
      };
    }
    if (!side) {
      return {
        ok: false,
        error: `OFFSET needs a side, such as inward or outward. ${NOT_CREATED}`,
      };
    }
    return { ok: true, detail: `${side} by ${formatted}` };
  }
  if (operation === 'fillet') {
    if (!formatted) {
      return {
        ok: false,
        error: `FILLET needs a radius. ${NOT_CREATED}`,
      };
    }
    return { ok: true, detail: `radius ${formatted}` };
  }
  if (operation === 'chamfer') {
    const lengths = readChamferLengthValues(
      prompt,
      worldUnit,
      displayUnit,
    );
    if (lengths.length === 0 && !/\bsharp\s+corner\b/.test(normalized)) {
      return {
        ok: false,
        error: `CHAMFER needs one or two distances. ${NOT_CREATED}`,
      };
    }
    const detail =
      lengths.length >= 2
        ? `distances ${lengths.map((l) => formatWorldLength(l, worldUnit, displayUnit, { precision: 4 })).join(' / ')}`
        : lengths.length === 1
          ? `distance ${formatWorldLength(lengths[0]!, worldUnit, displayUnit, { precision: 4 })}`
          : 'sharp corner (zero chamfer)';
    return { ok: true, detail };
  }
  if (operation === 'rotate') {
    const angle = normalized.match(/(-?\d+(?:\.\d+)?)\s*(?:deg|degrees|°)/);
    if (!angle) {
      return {
        ok: false,
        error: `ROTATE needs an angle in degrees. ${NOT_CREATED}`,
      };
    }
    return { ok: true, detail: `${angle[1]} degrees` };
  }
  if (operation === 'scale') {
    const factor = normalized.match(/\b(?:by|factor(?:\s+of)?)\s+(\d+(?:\.\d+)?)\b/);
    if (!factor) {
      return {
        ok: false,
        error: `SCALE needs a factor, such as "by 2". ${NOT_CREATED}`,
      };
    }
    return { ok: true, detail: `factor ${factor[1]}` };
  }
  const boundary = prompt.match(
    /\bboundary\s+entity(?:\s+id)?\s+([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\b/i,
  )?.[1];
  if (!boundary) {
    return {
      ok: false,
      error: `${operation.toUpperCase()} needs one boundary named by entity id. ${NOT_CREATED}`,
    };
  }
  const found = document.entities.filter(
    (entity) => entity.id.toLowerCase() === boundary.toLowerCase(),
  );
  if (found.length !== 1) {
    return {
      ok: false,
      error: `The boundary id "${boundary}" does not identify one object. ${NOT_CREATED}`,
    };
  }
  return { ok: true, detail: `boundary ${found[0]!.id}` };
}

function readLength(
  prompt: string,
  worldUnit: LengthUnit,
  displayUnit: LengthUnit,
): number | null {
  const match = prompt.match(
    /(\d+(?:\.\d+)?)\s*(millimeters?|millimetres?|mm|centimeters?|centimetres?|cm|meters?|metres?|m|inches|inch|in|feet|foot|ft)\b/i,
  );
  if (!match) return null;
  const parsed = parseLength(match[0], worldUnit, displayUnit);
  return parsed ? parsed.worldValue : null;
}
