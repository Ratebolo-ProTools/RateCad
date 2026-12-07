import type {
  DrawingDocument,
  Entity,
  LengthUnit,
  Vec2,
  WorkspaceMode,
} from '@ratecad/core';
import { StretchEntitiesCommand } from '@ratecad/commands';
import type { CommandBus } from '@ratecad/commands';
import {
  LENGTH_UNIT_LABELS,
  applyStretch,
  formatWorldLength,
  getDefiningPoints,
  parseLength,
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
  'mirror',
  'rotate',
  'scale',
] as const;

export type ModifyOperation = (typeof MODIFY_OPERATIONS)[number];

const UNSUPPORTED_VERBS = new Set([
  'erase',
  'delete',
  'chamfer',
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
  if (/^(?:draw|create|add)\b/.test(text)) return { kind: 'draw' };
  // "Move the selected vertices …" is STRETCH intent, not whole-object MOVE.
  if (
    /^(?:move)\b/.test(text) &&
    /\b(vertices|endpoints?|wall\s+endpoint)\b/.test(text)
  ) {
    return { kind: 'modify', operation: 'stretch' };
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
