/**
 * AutoCAD-style OFFSET command (Stage 6).
 * Shares computeOffset with tool preview and AI Apply.
 */
import {
  OffsetEntityCommand,
  type CommandBus,
} from '@ratecad/commands';
import {
  createEntityId,
  getEntity,
  type Entity,
  type EntityId,
  type Vec2,
} from '@ratecad/core';
import {
  computeOffset,
  formatWorldLength,
  isSupportedOffsetSource,
  parseLength,
  type OffsetGapType,
  type OffsetLayerPolicy,
} from '@ratecad/geometry';
import type { CadEngineCommand, CadPromptDefinition } from '../types.js';

type OffsetPhase =
  | 'distance'
  | 'select'
  | 'side'
  | 'through-point'
  | 'erase-prompt'
  | 'layer-prompt'
  | 'gap-prompt';

interface OffsetState {
  bus: CommandBus;
  phase: OffsetPhase;
  distance: number | null;
  mode: 'distance' | 'through';
  eraseSource: boolean;
  layerPolicy: OffsetLayerPolicy;
  gapType: OffsetGapType;
  sourceId: EntityId | null;
  /** Source used before the latest Multiple commit (for in-command Undo). */
  previousSourceId: EntityId | null;
  multiple: boolean;
  sessionUndoCount: number;
  lastCreatedIds: EntityId[];
  /** First click for two-point distance measurement. */
  distancePoint1: Vec2 | null;
}

const DIST_OPTIONS = [
  { id: 'through', label: 'Through', aliases: ['T', 'THROUGH'] },
  { id: 'erase', label: 'Erase', aliases: ['E', 'ERASE'] },
  { id: 'layer', label: 'Layer', aliases: ['L', 'LAYER'] },
  { id: 'gap', label: 'Gap type', aliases: ['G', 'GAP', 'OFFSETGAPTYPE'] },
];

const SELECT_OPTIONS = [
  { id: 'exit', label: 'Exit', aliases: ['EXIT'] },
  { id: 'undo', label: 'Undo', aliases: ['U', 'UNDO'] },
];

const SIDE_OPTIONS = [
  { id: 'exit', label: 'Exit', aliases: ['EXIT'] },
  { id: 'multiple', label: 'Multiple', aliases: ['M', 'MULTIPLE'] },
  { id: 'undo', label: 'Undo', aliases: ['U', 'UNDO'] },
];

function settingsLine(s: OffsetState): string {
  return `Erase source=${s.eraseSource ? 'Yes' : 'No'}  Layer=${s.layerPolicy === 'source' ? 'Source' : 'Current'}  OFFSETGAPTYPE=${s.gapType}`;
}

function distancePrompt(s: OffsetState): CadPromptDefinition {
  const world = s.bus.getDocument().settings.worldUnit ?? 'ft';
  const display = s.bus.getDocument().settings.units;
  const def =
    s.distance != null && s.distance > 0
      ? formatWorldLength(s.distance, world, display, { precision: 4 })
      : undefined;
  return {
    id: 'distance',
    message: `Specify offset distance or [Through/Erase/Layer]:`,
    // `distance` accepts typed lengths and two-point pointer measurement.
    inputType: 'distance',
    options: DIST_OPTIONS,
    defaultValue: def,
    optional: true,
  };
}

function selectPrompt(): CadPromptDefinition {
  return {
    id: 'select',
    message: 'Select object to offset or [Exit/Undo]:',
    // Use point so canvas clicks reach onPoint (engine ignores non-point/distance).
    inputType: 'point',
    options: SELECT_OPTIONS,
    optional: true,
  };
}

function sidePrompt(): CadPromptDefinition {
  return {
    id: 'side',
    message: 'Specify point on side to offset or [Exit/Multiple/Undo]:',
    inputType: 'point',
    options: SIDE_OPTIONS,
  };
}

function pickEntity(bus: CommandBus, point: Vec2, tol: number): Entity | null {
  const doc = bus.getDocument();
  let best: Entity | null = null;
  let bestD = Infinity;
  for (const e of doc.entities) {
    if (!e.visible || e.locked) continue;
    if (!isSupportedOffsetSource(e)) continue;
    // coarse AABB / defining-point proximity
    let d = Infinity;
    if (e.type === 'line' || e.type === 'wall') {
      const mid = {
        x: (e.geometry.start.x + e.geometry.end.x) / 2,
        y: (e.geometry.start.y + e.geometry.end.y) / 2,
      };
      d = Math.hypot(mid.x - point.x, mid.y - point.y);
    } else if (e.type === 'circle' || e.type === 'arc') {
      d = Math.abs(
        Math.hypot(e.geometry.center.x - point.x, e.geometry.center.y - point.y) -
          e.geometry.radius,
      );
    } else if (e.type === 'rectangle') {
      const minX = Math.min(e.geometry.corner1.x, e.geometry.corner2.x);
      const maxX = Math.max(e.geometry.corner1.x, e.geometry.corner2.x);
      const minY = Math.min(e.geometry.corner1.y, e.geometry.corner2.y);
      const maxY = Math.max(e.geometry.corner1.y, e.geometry.corner2.y);
      const cx = Math.min(Math.max(point.x, minX), maxX);
      const cy = Math.min(Math.max(point.y, minY), maxY);
      d = Math.hypot(cx - point.x, cy - point.y);
    } else if (e.type === 'polyline' && e.geometry.vertices[0]) {
      d = Math.hypot(
        e.geometry.vertices[0].x - point.x,
        e.geometry.vertices[0].y - point.y,
      );
    }
    if (d < bestD && d <= Math.max(tol * 4, 1)) {
      bestD = d;
      best = e;
    }
  }
  return best;
}

function previewOffset(s: OffsetState, sidePoint: Vec2): Entity[] | null {
  if (!s.sourceId) return null;
  const source = getEntity(s.bus.getDocument(), s.sourceId);
  if (!source) return null;
  const result = computeOffset({
    source,
    mode: s.mode,
    distance: s.mode === 'distance' ? s.distance ?? undefined : undefined,
    sideOrThroughPoint: sidePoint,
    gapType: s.gapType,
    layerPolicy: s.layerPolicy,
    currentLayerId: s.bus.getDocument().currentLayerId,
    eraseSource: false,
    newIds: [createEntityId('preview')],
  });
  if (!result.ok) return null;
  return result.entities;
}

function commitOffset(s: OffsetState, sidePoint: Vec2): ReturnType<CadEngineCommand['onPoint']> {
  const source = s.sourceId
    ? getEntity(s.bus.getDocument(), s.sourceId)
    : null;
  if (!source) {
    return {
      kind: 'reject',
      message: 'No source object',
      prompt: selectPrompt(),
    };
  }
  try {
    const cmd = new OffsetEntityCommand(
      source,
      s.distance ?? 0,
      sidePoint,
      undefined,
      {
        mode: s.mode,
        gapType: s.gapType,
        layerPolicy: s.layerPolicy,
        currentLayerId: s.bus.getDocument().currentLayerId,
        eraseSource: s.eraseSource,
        sourcePick: sidePoint,
      },
    );
    const priorSourceId = source.id;
    s.bus.execute(cmd);
    s.sessionUndoCount += 1;
    s.lastCreatedIds = cmd.getCreatedIds();
    s.previousSourceId = priorSourceId;

    // Multi-entity results (e.g. rounded gap = lines+arcs) are not one contour.
    // Do not pick the first LINE/ARC as the next whole-contour Multiple source.
    if (s.multiple && s.lastCreatedIds.length !== 1) {
      s.multiple = false;
      s.sourceId = null;
      s.phase = 'select';
      return {
        kind: 'continue',
        prompt: selectPrompt(),
        status: `OFFSET — select next object (${settingsLine(s)})`,
        message:
          'Offset created as multiple entities. Multiple mode ended — select the next source contour explicitly.',
        preview: null,
      };
    }

    const nextSource = s.multiple
      ? getEntity(s.bus.getDocument(), s.lastCreatedIds[0]!)
      : null;
    if (s.multiple && nextSource && isSupportedOffsetSource(nextSource)) {
      s.sourceId = nextSource.id;
      return {
        kind: 'continue',
        prompt: sidePrompt(),
        status: `OFFSET Multiple — side for next copy (${settingsLine(s)})`,
        message: 'Offset created',
        preview: null,
      };
    }
    s.sourceId = null;
    s.multiple = false;
    s.phase = 'select';
    return {
      kind: 'continue',
      prompt: selectPrompt(),
      status: `OFFSET — select next object (${settingsLine(s)})`,
      message: 'Offset created',
      preview: null,
    };
  } catch (err) {
    return {
      kind: 'reject',
      message: err instanceof Error ? err.message : 'OFFSET failed',
      prompt: sidePrompt(),
    };
  }
}

function undoSession(s: OffsetState): ReturnType<CadEngineCommand['onText']> {
  if (s.sessionUndoCount <= 0 || !s.bus.canUndo()) {
    return {
      kind: 'reject',
      message: 'Nothing to undo in OFFSET session',
      prompt: s.phase === 'side' ? sidePrompt() : selectPrompt(),
    };
  }
  const restoreSourceId = s.previousSourceId;
  const wasMultiple = s.multiple || restoreSourceId != null;
  s.bus.undo();
  s.sessionUndoCount -= 1;
  s.lastCreatedIds = [];
  s.previousSourceId = null;
  const restored =
    restoreSourceId != null
      ? getEntity(s.bus.getDocument(), restoreSourceId)
      : null;
  if (restored && isSupportedOffsetSource(restored) && wasMultiple) {
    s.sourceId = restored.id;
    s.multiple = true;
    s.phase = 'side';
    return {
      kind: 'continue',
      prompt: sidePrompt(),
      status: 'OFFSET Multiple — undone; specify next side',
      message: 'Undo',
      preview: null,
    };
  }
  s.sourceId = null;
  s.multiple = false;
  s.phase = 'select';
  return {
    kind: 'continue',
    prompt: selectPrompt(),
    status: 'OFFSET — undone last offset',
    message: 'Undo',
    preview: null,
  };
}

export const offsetCommand: CadEngineCommand = {
  id: 'offset',
  name: 'OFFSET',
  aliases: ['O'],
  description:
    'Create parallel or concentric geometry at a specified distance or through a point',
  tool: 'offset',
  category: 'Modify',
  keywords: ['offset', 'parallel', 'concentric'],
  start: (ctx) => {
    void ctx;
    // Do not put `bus` here — engine injects `{ bus }` first; a null bus would overwrite it.
    const state = {
      phase: 'distance' as OffsetPhase,
      distance: null as number | null,
      mode: 'distance' as 'distance' | 'through',
      eraseSource: false,
      layerPolicy: 'source' as OffsetLayerPolicy,
      gapType: 0 as OffsetGapType,
      sourceId: null as EntityId | null,
      previousSourceId: null as EntityId | null,
      multiple: false,
      sessionUndoCount: 0,
      lastCreatedIds: [] as EntityId[],
      distancePoint1: null as Vec2 | null,
    };
    return {
      prompt: {
        id: 'distance',
        message: `Current settings: Erase source=No  Layer=Source  OFFSETGAPTYPE=0\nSpecify offset distance or [Through/Erase/Layer]:`,
        inputType: 'distance',
        options: DIST_OPTIONS,
        optional: true,
      },
      status: 'OFFSET: specify distance',
      state,
    };
  },
  onPoint: (point, prompt, ctx, state) => {
    const s = state as unknown as OffsetState;

    if (prompt.id === 'distance') {
      if (s.mode === 'through') {
        s.phase = 'select';
        s.distancePoint1 = null;
        return {
          kind: 'continue',
          prompt: selectPrompt(),
          status: 'OFFSET Through — select object',
          lastPoint: point,
        };
      }
      // Two-point distance measurement in drawing units (not screen pixels).
      if (!s.distancePoint1) {
        s.distancePoint1 = { ...point };
        return {
          kind: 'continue',
          prompt: {
            id: 'distance',
            message: 'Specify second point for offset distance:',
            inputType: 'distance',
            options: DIST_OPTIONS,
            optional: true,
          },
          status: 'OFFSET — specify second distance point',
          lastPoint: point,
          preview: { kind: 'line', start: point, end: point },
        };
      }
      const d = Math.hypot(
        point.x - s.distancePoint1.x,
        point.y - s.distancePoint1.y,
      );
      s.distancePoint1 = null;
      if (!(d > 1e-9)) {
        return {
          kind: 'reject',
          message: 'OFFSET needs a positive two-point distance',
          prompt: distancePrompt(s),
        };
      }
      s.distance = d;
      s.mode = 'distance';
      s.phase = 'select';
      return {
        kind: 'continue',
        prompt: selectPrompt(),
        status: `OFFSET d=${d} — select object`,
        lastPoint: point,
        preview: null,
      };
    }

    if (prompt.id === 'select') {
      const ent =
        pickEntity(s.bus, point, ctx.pickToleranceWorld) ??
        (ctx.selectedIds[0]
          ? getEntity(s.bus.getDocument(), ctx.selectedIds[0])
          : null);
      if (!ent || !isSupportedOffsetSource(ent)) {
        return {
          kind: 'reject',
          message: 'Cannot offset that object.',
          prompt: selectPrompt(),
        };
      }
      s.sourceId = ent.id;
      s.phase = s.mode === 'through' ? 'through-point' : 'side';
      return {
        kind: 'continue',
        prompt:
          s.mode === 'through'
            ? {
                id: 'through-point',
                message: 'Specify through point:',
                inputType: 'point',
              }
            : sidePrompt(),
        status:
          s.mode === 'through'
            ? 'OFFSET Through — specify through point'
            : 'OFFSET — specify side',
        preview: null,
      };
    }

    if (prompt.id === 'through-point' || prompt.id === 'side') {
      if (prompt.id === 'through-point') {
        s.mode = 'through';
      }
      const preview = previewOffset(s, point);
      if (!preview) {
        const source = s.sourceId
          ? getEntity(s.bus.getDocument(), s.sourceId)
          : null;
        const dry = source
          ? computeOffset({
              source,
              mode: s.mode,
              distance: s.distance ?? undefined,
              sideOrThroughPoint: point,
              gapType: s.gapType,
            })
          : null;
        return {
          kind: 'reject',
          message: dry && !dry.ok ? dry.reason : 'Invalid offset',
          prompt: prompt.id === 'through-point'
            ? {
                id: 'through-point',
                message: 'Specify through point:',
                inputType: 'point',
              }
            : sidePrompt(),
        };
      }
      return commitOffset(s, point);
    }

    return { kind: 'reject', message: 'Unexpected point', prompt };
  },
  onText: (text, prompt, ctx, state) => {
    const s = state as unknown as OffsetState;
    void ctx;
    const trimmed = text.trim();
    const upper = trimmed.toUpperCase();

    if (prompt.id === 'distance') {
      if (!trimmed && s.distance != null && s.distance > 0) {
        s.mode = 'distance';
        s.phase = 'select';
        return {
          kind: 'continue',
          prompt: selectPrompt(),
          status: `OFFSET d=${s.distance} — select object`,
        };
      }
      if (/^(T|THROUGH)$/i.test(upper)) {
        s.mode = 'through';
        s.phase = 'select';
        return {
          kind: 'continue',
          prompt: selectPrompt(),
          status: 'OFFSET Through — select object',
        };
      }
      if (/^(E|ERASE)$/i.test(upper)) {
        s.phase = 'erase-prompt';
        return {
          kind: 'continue',
          prompt: {
            id: 'erase-prompt',
            message: 'Erase source object after offsetting? [Yes/No] <No>:',
            inputType: 'option',
            options: [
              { id: 'yes', label: 'Yes', aliases: ['Y', 'YES'] },
              { id: 'no', label: 'No', aliases: ['N', 'NO'] },
            ],
            defaultValue: 'No',
          },
          status: 'OFFSET Erase',
        };
      }
      if (/^(L|LAYER)$/i.test(upper)) {
        s.phase = 'layer-prompt';
        return {
          kind: 'continue',
          prompt: {
            id: 'layer-prompt',
            message: 'Enter layer option for offset objects [Current/Source] <Source>:',
            inputType: 'option',
            options: [
              { id: 'current', label: 'Current', aliases: ['C', 'CURRENT'] },
              { id: 'source', label: 'Source', aliases: ['S', 'SOURCE'] },
            ],
            defaultValue: 'Source',
          },
          status: 'OFFSET Layer',
        };
      }
      if (/^(G|GAP|OFFSETGAPTYPE)$/i.test(upper)) {
        s.phase = 'gap-prompt';
        return {
          kind: 'continue',
          prompt: {
            id: 'gap-prompt',
            message: 'Enter OFFSETGAPTYPE [0=Sharp/1=Round/2=Chamfer] <0>:',
            inputType: 'integer',
            defaultValue: s.gapType,
          },
          status: 'OFFSETGAPTYPE',
        };
      }
      const world = s.bus.getDocument().settings.worldUnit ?? 'ft';
      const display = s.bus.getDocument().settings.units;
      const parsed = parseLength(trimmed, world, display);
      if (!parsed || !(parsed.worldValue > 0)) {
        return {
          kind: 'reject',
          message: 'OFFSET needs a positive distance',
          prompt: distancePrompt(s),
        };
      }
      s.distance = parsed.worldValue;
      s.mode = 'distance';
      s.distancePoint1 = null;
      s.phase = 'select';
      return {
        kind: 'continue',
        prompt: selectPrompt(),
        status: `OFFSET d=${parsed.worldValue} — select object`,
      };
    }

    if (prompt.id === 'erase-prompt') {
      s.eraseSource = /^(Y|YES)$/i.test(upper);
      s.phase = 'distance';
      return {
        kind: 'continue',
        prompt: distancePrompt(s),
        status: settingsLine(s),
        message: `Erase source=${s.eraseSource ? 'Yes' : 'No'}`,
      };
    }

    if (prompt.id === 'layer-prompt') {
      s.layerPolicy = /^(C|CURRENT)$/i.test(upper) ? 'current' : 'source';
      s.phase = 'distance';
      return {
        kind: 'continue',
        prompt: distancePrompt(s),
        status: settingsLine(s),
        message: `Layer=${s.layerPolicy}`,
      };
    }

    if (prompt.id === 'gap-prompt') {
      const n = Number(trimmed);
      if (n !== 0 && n !== 1 && n !== 2) {
        return {
          kind: 'reject',
          message: 'OFFSETGAPTYPE must be 0, 1, or 2',
          prompt: {
            id: 'gap-prompt',
            message: 'Enter OFFSETGAPTYPE [0=Sharp/1=Round/2=Chamfer] <0>:',
            inputType: 'integer',
            defaultValue: 0,
          },
        };
      }
      s.gapType = n as OffsetGapType;
      s.phase = 'distance';
      return {
        kind: 'continue',
        prompt: distancePrompt(s),
        status: settingsLine(s),
        message: `OFFSETGAPTYPE=${s.gapType}`,
      };
    }

    if (prompt.id === 'select') {
      if (!trimmed || /^(EXIT)$/i.test(upper)) {
        return { kind: 'complete', status: 'OFFSET complete' };
      }
      if (/^(U|UNDO)$/i.test(upper)) return undoSession(s);
      return {
        kind: 'reject',
        message: 'Select an object',
        prompt: selectPrompt(),
      };
    }

    if (prompt.id === 'side') {
      if (/^(EXIT)$/i.test(upper)) {
        return { kind: 'complete', status: 'OFFSET complete' };
      }
      if (/^(U|UNDO)$/i.test(upper)) return undoSession(s);
      if (/^(M|MULTIPLE)$/i.test(upper)) {
        s.multiple = true;
        return {
          kind: 'continue',
          prompt: sidePrompt(),
          status: 'OFFSET Multiple — specify side',
          message: 'Multiple mode',
        };
      }
      return {
        kind: 'reject',
        message: 'Specify a side point',
        prompt: sidePrompt(),
      };
    }

    return { kind: 'reject', message: 'Unexpected input', prompt };
  },
  onMove: (point, prompt, ctx, state) => {
    const s = state as unknown as OffsetState;
    void ctx;
    if (prompt.id === 'distance' && s.distancePoint1) {
      return {
        preview: { kind: 'line', start: s.distancePoint1, end: point },
        previewEntities: null,
        status: 'OFFSET — specify second distance point',
      };
    }
    if (
      (prompt.id !== 'side' && prompt.id !== 'through-point') ||
      !s.sourceId
    ) {
      return { preview: null, previewEntities: null };
    }
    if (prompt.id === 'through-point') {
      s.mode = 'through';
    }
    const entities = previewOffset(s, point);
    if (!entities) {
      return {
        preview: null,
        previewEntities: null,
        status: 'OFFSET — invalid preview',
      };
    }
    const world = s.bus.getDocument().settings.worldUnit ?? 'ft';
    const display = s.bus.getDocument().settings.units;
    const distLabel =
      s.mode === 'distance' && s.distance != null
        ? formatWorldLength(s.distance, world, display, { precision: 4 })
        : 'through';
    return {
      preview: null,
      previewEntities: entities,
      status: `OFFSET preview (${distLabel})`,
    };
  },
  onCancel: () => ({ kind: 'cancel', status: 'OFFSET cancelled' }),
};
