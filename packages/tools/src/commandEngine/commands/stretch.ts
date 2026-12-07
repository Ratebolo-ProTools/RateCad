/**
 * STRETCH — AutoCAD-style selection-aware stretch (Command Engine V2).
 *
 * Selection policy (RateCAD):
 * - Individual click / left→right window / preselect → whole-object translation
 * - Right→left crossing / Crossing Polygon (CP) → defining points inside region
 * - Explicit whole-object selection takes precedence over partial until removed
 * - Same defining point selected by multiple regions moves once
 *
 * Displacement:
 * - Base point + second point
 * - D = Displacement vector (point interpreted as delta from origin)
 * - Enter at second-point prompt → first point is displacement from origin
 */

import type { CommandBus } from '@ratecad/commands';
import { StretchEntitiesCommand } from '@ratecad/commands';
import {
  isEntityModifiable,
  setSelection,
  type Entity,
  type EntityId,
  type Vec2,
} from '@ratecad/core';
import {
  accumulateRegionTargets,
  accumulateWindowTargets,
  applyStretch,
  distance,
  isZeroDisplacement,
  markWholeObjectTargets,
  normalizeRect,
  removeStretchTargets,
  resolveRectSelectMode,
  validateCrossingPolygon,
  vecDelta,
  type StretchRegion,
  type StretchTarget,
} from '@ratecad/geometry';
import { hitTestDocument } from '@ratecad/viewport';
import type {
  CadCommandOption,
  CadEngineCommand,
  CadPromptDefinition,
} from '../types.js';
import { matchOption } from '../parsers.js';

type StretchPhase =
  | 'select'
  | 'cpolygon'
  | 'base'
  | 'second'
  | 'displacement';

type StretchState = {
  bus: CommandBus;
  phase: StretchPhase;
  targets: StretchTarget[];
  /** Frozen entity snapshot used for preview + commit (pre-stretch geometry). */
  snapshot: Entity[];
  base: Vec2 | null;
  /** In-progress crossing/window corner (pointer stroke). */
  strokeStart: Vec2 | null;
  /** Crossing polygon vertices while phase === 'cpolygon'. */
  polygon: Vec2[];
  removeMode: boolean;
  /** True when Displacement option is active. */
  displacementMode: boolean;
  /** Next drag forced as left→right window. */
  forceWindow?: boolean;
  /** Pointer Shift modifier (remove). */
  shiftKey?: boolean;
};

const SELECT_OPTIONS: CadCommandOption[] = [
  { id: 'crossing', label: 'Crossing', aliases: ['C', 'CROSSING'] },
  {
    id: 'cpolygon',
    label: 'CPolygon',
    aliases: ['CP', 'CPOLYGON', 'CROSSINGPOLYGON'],
  },
  { id: 'window', label: 'Window', aliases: ['W', 'WINDOW'] },
  { id: 'add', label: 'Add', aliases: ['A', 'ADD'] },
  { id: 'remove', label: 'Remove', aliases: ['R', 'REMOVE'] },
  /** Enter finishes selection; DONE is for touch — do not alias D (Displacement). */
  { id: 'done', label: 'Done', aliases: ['DONE'] },
];

const BASE_OPTIONS: CadCommandOption[] = [
  { id: 'displacement', label: 'Displacement', aliases: ['D', 'DISPLACEMENT'] },
];

function selectPrompt(s: StretchState): CadPromptDefinition {
  const n = s.targets.length;
  return {
    id: 'select',
    message:
      n > 0
        ? `Select objects to stretch (${n}) or [Crossing/CPolygon/Window/Add/Remove/Done]:`
        : 'Select objects to stretch by crossing-window or [Crossing/CPolygon/Window/Add/Remove]:',
    inputType: 'point',
    options: SELECT_OPTIONS,
    optional: true,
  };
}

function cpolygonPrompt(count: number): CadPromptDefinition {
  return {
    id: 'cpolygon',
    message:
      count < 3
        ? `Crossing polygon — specify point ${count + 1} (min 3):`
        : 'Crossing polygon — specify next point or Enter to finish:',
    inputType: 'point',
    optional: count >= 3,
  };
}

const basePrompt: CadPromptDefinition = {
  id: 'base',
  message: 'Specify base point or [Displacement]:',
  inputType: 'point',
  options: BASE_OPTIONS,
};

const secondPrompt: CadPromptDefinition = {
  id: 'second',
  message: 'Specify second point or [use first point as displacement]:',
  inputType: 'point',
  optional: true,
};

const displacementPrompt: CadPromptDefinition = {
  id: 'displacement',
  message: 'Specify displacement vector:',
  inputType: 'point',
};

function modifiableEntities(bus: CommandBus): Entity[] {
  const doc = bus.getDocument();
  return doc.entities.filter((e) => isEntityModifiable(doc, e) && e.visible);
}

function syncDocSelection(bus: CommandBus, targets: StretchTarget[]): void {
  const ids = targets.map((t) => t.entityId);
  bus.updateWithoutHistory((doc) => setSelection(doc, ids));
}

function freezeSnapshot(s: StretchState): void {
  const doc = s.bus.getDocument();
  const ids = new Set(s.targets.map((t) => t.entityId));
  s.snapshot = doc.entities
    .filter((e) => ids.has(e.id))
    .map((e) => structuredClone(e));
}

function targetSummary(targets: StretchTarget[]): string {
  const whole = targets.filter((t) => t.mode === 'whole').length;
  const partial = targets.length - whole;
  if (partial === 0) return `${whole} object(s)`;
  if (whole === 0) return `${partial} partial`;
  return `${whole} whole, ${partial} partial`;
}

function pickEntity(
  bus: CommandBus,
  point: Vec2,
  pickTol: number,
): Entity | null {
  const id = hitTestDocument(bus.getDocument(), point, pickTol);
  if (!id) return null;
  const ent = bus.getDocument().entities.find((e) => e.id === id) ?? null;
  if (!ent || !isEntityModifiable(bus.getDocument(), ent)) return null;
  return ent;
}

function applyClickSelect(
  s: StretchState,
  entity: Entity,
  remove: boolean,
): void {
  if (remove || s.removeMode) {
    s.targets = removeStretchTargets(s.targets, [entity.id]);
  } else {
    s.targets = markWholeObjectTargets([entity.id], s.targets);
  }
  syncDocSelection(s.bus, s.targets);
}

function applyRectRegion(
  s: StretchState,
  a: Vec2,
  b: Vec2,
  forceMode?: 'window' | 'crossing',
): { added: number; mode: 'window' | 'crossing' } {
  const mode = forceMode ?? resolveRectSelectMode(a, b);
  const rect = normalizeRect(a, b);
  const region: StretchRegion = { kind: 'rect', min: rect.min, max: rect.max };
  const entities = modifiableEntities(s.bus);
  const before = s.targets.length;
  if (s.removeMode) {
    const classified =
      mode === 'window'
        ? accumulateWindowTargets(entities, region, [])
        : accumulateRegionTargets(entities, region, []);
    const ids = classified.map((t) => t.entityId);
    s.targets = removeStretchTargets(s.targets, ids);
  } else if (mode === 'window') {
    s.targets = accumulateWindowTargets(entities, region, s.targets);
  } else {
    s.targets = accumulateRegionTargets(entities, region, s.targets);
  }
  syncDocSelection(s.bus, s.targets);
  return { added: Math.abs(s.targets.length - before), mode };
}

function applyPolygonRegion(s: StretchState, vertices: Vec2[]): string | null {
  const valid = validateCrossingPolygon(vertices);
  if (!valid.ok) return valid.error;
  const region: StretchRegion = { kind: 'polygon', vertices };
  const entities = modifiableEntities(s.bus);
  if (s.removeMode) {
    const classified = accumulateRegionTargets(entities, region, []);
    s.targets = removeStretchTargets(
      s.targets,
      classified.map((t) => t.entityId),
    );
  } else {
    s.targets = accumulateRegionTargets(entities, region, s.targets);
  }
  syncDocSelection(s.bus, s.targets);
  return null;
}

function finishSelection(
  s: StretchState,
): ReturnType<CadEngineCommand['onText']> {
  if (!s.targets.length) {
    return {
      kind: 'reject',
      message: 'No stretch targets selected',
      prompt: selectPrompt(s),
    };
  }
  freezeSnapshot(s);
  s.phase = 'base';
  s.base = null;
  s.displacementMode = false;
  return {
    kind: 'continue',
    prompt: basePrompt,
    status: `STRETCH: Specify base point (${targetSummary(s.targets)}):`,
    message: `${targetSummary(s.targets)} selected`,
    preview: null,
  };
}

function commitStretch(
  s: StretchState,
  delta: Vec2,
): ReturnType<CadEngineCommand['onPoint']> {
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
    return {
      kind: 'reject',
      message: 'Non-finite displacement',
      prompt: secondPrompt,
    };
  }
  if (isZeroDisplacement(delta)) {
    return {
      kind: 'complete',
      status: 'STRETCH cancelled (zero displacement)',
      message: 'Zero displacement — no change',
    };
  }
  const context = s.bus.getDocument().entities;
  const snapshot =
    s.snapshot.length > 0
      ? s.snapshot
      : context.filter((e) => s.targets.some((t) => t.entityId === e.id));
  try {
    const cmd = new StretchEntitiesCommand(
      snapshot,
      s.targets,
      delta,
      context,
    );
    if (cmd.isNoOp) {
      return {
        kind: 'complete',
        status: 'STRETCH cancelled (zero displacement)',
      };
    }
    s.bus.execute(cmd);
    const skipped = cmd.skipped.length
      ? ` (skipped ${cmd.skipped.length})`
      : '';
    return {
      kind: 'complete',
      status: `STRETCH complete${skipped}`,
      message: cmd.skipped[0]?.reason,
    };
  } catch (err) {
    return {
      kind: 'reject',
      message: err instanceof Error ? err.message : 'STRETCH failed',
      prompt: secondPrompt,
    };
  }
}

function previewFromDelta(
  s: StretchState,
  delta: Vec2,
): {
  previewEntities: Entity[] | null;
  hideEntityIds: EntityId[];
  dynamic: { distance: number; angleDeg: number; label: string };
} {
  const result = applyStretch(s.snapshot, s.targets, delta);
  if (!result.ok) {
    return {
      previewEntities: null,
      hideEntityIds: [],
      dynamic: {
        distance: distance({ x: 0, y: 0 }, delta),
        angleDeg: (Math.atan2(delta.y, delta.x) * 180) / Math.PI,
        label: 'STRETCH (invalid)',
      },
    };
  }
  const previewEntities = result.entities.filter((e) =>
    result.affectedIds.includes(e.id),
  );
  return {
    previewEntities,
    hideEntityIds: result.affectedIds,
    dynamic: {
      distance: Math.hypot(delta.x, delta.y),
      angleDeg: (Math.atan2(delta.y, delta.x) * 180) / Math.PI,
      label: 'STRETCH',
    },
  };
}

export const stretchCommand: CadEngineCommand = {
  id: 'stretch',
  name: 'STRETCH',
  aliases: ['S'],
  description: 'Stretch selected vertices and endpoints using crossing selection',
  tool: 'stretch',
  category: 'Modify',
  keywords: ['stretch', 'reshape', 'vertices', 'endpoints', 'crossing'],
  start: (ctx) => {
    const preselected = ctx.selectedIds;
    const state: Partial<StretchState> = {
      phase: 'select',
      targets: [],
      snapshot: [],
      base: null,
      strokeStart: null,
      polygon: [],
      removeMode: false,
      displacementMode: false,
    };
    if (preselected.length > 0) {
      // Preselect without crossing provenance → whole-object (RateCAD policy)
      state.targets = markWholeObjectTargets(preselected, []);
    }
    const s = state as StretchState;
    return {
      prompt: selectPrompt({
        ...s,
        bus: null as unknown as CommandBus,
        targets: state.targets ?? [],
      }),
      status:
        (state.targets?.length ?? 0) > 0
          ? `STRETCH: ${targetSummary(state.targets!)} preselected — add more or Enter`
          : 'STRETCH: Select objects by crossing-window or Crossing Polygon',
      state,
    };
  },
  acceptsPointerStroke: (prompt) =>
    prompt.id === 'select' || prompt.id === 'crossing-forced',
  onStrokeStart: (point, prompt, _ctx, state) => {
    const s = state as StretchState;
    if (prompt.id === 'select' || prompt.id === 'crossing-forced') {
      s.strokeStart = point;
    }
  },
  onStrokeMove: (point, prompt, _ctx, state) => {
    const s = state as StretchState;
    if (
      (prompt.id !== 'select' && prompt.id !== 'crossing-forced') ||
      !s.strokeStart
    ) {
      return { preview: null };
    }
    return {
      preview: {
        kind: 'rectangle',
        start: s.strokeStart,
        end: point,
      },
      status: `STRETCH: ${
        resolveRectSelectMode(s.strokeStart, point) === 'crossing'
          ? 'Crossing'
          : 'Window'
      } selection`,
    };
  },
  onStrokeEnd: (point, prompt, ctx, state) => {
    const s = state as StretchState;
    const start = s.strokeStart;
    s.strokeStart = null;
    if (!start) {
      return { kind: 'reject', message: 'No stroke', prompt: selectPrompt(s) };
    }
    const dragDist = distance(start, point);
    // Click (no meaningful drag) → individual pick at release point
    if (dragDist < Math.max(ctx.pickToleranceWorld * 0.5, 1e-6)) {
      const ent = pickEntity(s.bus, point, ctx.pickToleranceWorld);
      if (!ent) {
        return {
          kind: 'continue',
          prompt: selectPrompt(s),
          status: `STRETCH: Select objects (${targetSummary(s.targets)}):`,
          preview: null,
        };
      }
      const remove = !!s.removeMode || !!s.shiftKey;
      applyClickSelect(s, ent, remove);
      return {
        kind: 'continue',
        prompt: selectPrompt(s),
        status: `STRETCH: ${targetSummary(s.targets)} — continue or Enter`,
        message: remove ? `Removed ${ent.type}` : `Selected ${ent.type}`,
        preview: null,
      };
    }
    const force =
      prompt.id === 'crossing-forced'
        ? ('crossing' as const)
        : s.forceWindow
          ? ('window' as const)
          : undefined;
    delete s.forceWindow;
    const { mode } = applyRectRegion(s, start, point, force);
    return {
      kind: 'continue',
      prompt: selectPrompt(s),
      status: `STRETCH: ${mode} — ${targetSummary(s.targets)}`,
      message: `${mode} selection applied`,
      preview: null,
    };
  },
  onPoint: (point, prompt, ctx, state) => {
    const s = state as StretchState;

    if (prompt.id === 'select' || prompt.id === 'crossing-forced') {
      // Non-stroke click path (keyboard-driven hosts): treat as pick
      const ent = pickEntity(s.bus, point, ctx.pickToleranceWorld);
      if (!ent) {
        return {
          kind: 'continue',
          prompt: selectPrompt(s),
          status: `STRETCH: Select objects (${targetSummary(s.targets)}):`,
        };
      }
      applyClickSelect(s, ent, !!s.removeMode || !!s.shiftKey);
      return {
        kind: 'continue',
        prompt: selectPrompt(s),
        status: `STRETCH: ${targetSummary(s.targets)} — continue or Enter`,
        message: `Selected ${ent.type}`,
      };
    }

    if (prompt.id === 'cpolygon') {
      s.polygon.push(point);
      return {
        kind: 'continue',
        prompt: cpolygonPrompt(s.polygon.length),
        lastPoint: point,
        status: `STRETCH: Crossing polygon (${s.polygon.length} pts)`,
        preview: {
          kind: 'polyline',
          start: s.polygon[0]!,
          end: point,
          vertices: [...s.polygon],
        },
      };
    }

    if (prompt.id === 'base') {
      if (!s.targets.length) {
        return {
          kind: 'reject',
          message: 'No stretch targets',
          prompt: selectPrompt(s),
        };
      }
      freezeSnapshot(s);
      s.base = point;
      s.phase = 'second';
      return {
        kind: 'continue',
        prompt: secondPrompt,
        lastPoint: point,
        status: 'STRETCH: Specify second point or Enter for displacement:',
        preview: null,
      };
    }

    if (prompt.id === 'displacement') {
      // Point is the displacement vector from origin
      return commitStretch(s, point);
    }

    if (prompt.id === 'second' && s.base) {
      const delta = vecDelta(s.base, point);
      return commitStretch(s, delta);
    }

    return { kind: 'reject', message: 'Unexpected point', prompt };
  },
  onText: (text, prompt, _ctx, state) => {
    const s = state as StretchState;
    const trimmed = text.trim();

    if (prompt.id === 'select' || prompt.id === 'crossing-forced') {
      if (!trimmed) return finishSelection(s);
      const opt = matchOption(trimmed, SELECT_OPTIONS);
      if (opt.ok) {
        if (opt.optionId === 'done') return finishSelection(s);
        if (opt.optionId === 'add') {
          s.removeMode = false;
          return {
            kind: 'continue',
            prompt: selectPrompt(s),
            status: 'STRETCH: Add mode — select objects',
            message: 'Add mode',
          };
        }
        if (opt.optionId === 'remove') {
          s.removeMode = true;
          return {
            kind: 'continue',
            prompt: selectPrompt(s),
            status: 'STRETCH: Remove mode — select objects to remove',
            message: 'Remove mode',
          };
        }
        if (opt.optionId === 'cpolygon') {
          s.phase = 'cpolygon';
          s.polygon = [];
          return {
            kind: 'continue',
            prompt: cpolygonPrompt(0),
            status: 'STRETCH: Crossing Polygon — specify points',
            preview: null,
          };
        }
        if (opt.optionId === 'crossing') {
          // Next drag forced as crossing; also accept two-point via stroke
          return {
            kind: 'continue',
            prompt: {
              id: 'crossing-forced',
              message: 'Specify first corner of crossing window:',
              inputType: 'point',
              optional: true,
              options: SELECT_OPTIONS,
            },
            status: 'STRETCH: Crossing — specify corners',
          };
        }
        if (opt.optionId === 'window') {
          s.forceWindow = true;
          return {
            kind: 'continue',
            prompt: selectPrompt(s),
            status: 'STRETCH: Window — drag left-to-right (or next drag forced window)',
            message: 'Window mode',
          };
        }
      }
      return {
        kind: 'reject',
        message: 'Select objects, option, or Enter when done',
        prompt: selectPrompt(s),
      };
    }

    if (prompt.id === 'cpolygon') {
      if (!trimmed) {
        if (s.polygon.length < 3) {
          return {
            kind: 'reject',
            message: 'Need at least 3 polygon points',
            prompt: cpolygonPrompt(s.polygon.length),
          };
        }
        const err = applyPolygonRegion(s, s.polygon);
        s.polygon = [];
        s.phase = 'select';
        if (err) {
          return {
            kind: 'reject',
            message: err,
            prompt: selectPrompt(s),
          };
        }
        return {
          kind: 'continue',
          prompt: selectPrompt(s),
          status: `STRETCH: CPolygon — ${targetSummary(s.targets)}`,
          message: 'Crossing polygon applied',
          preview: null,
        };
      }
      return {
        kind: 'reject',
        message: 'Specify polygon point or Enter to finish',
        prompt: cpolygonPrompt(s.polygon.length),
      };
    }

    if (prompt.id === 'base') {
      if (!trimmed) {
        return {
          kind: 'reject',
          message: 'Specify base point or D for Displacement',
          prompt: basePrompt,
        };
      }
      const opt = matchOption(trimmed, BASE_OPTIONS);
      if (opt.ok && opt.optionId === 'displacement') {
        s.displacementMode = true;
        s.phase = 'displacement';
        freezeSnapshot(s);
        return {
          kind: 'continue',
          prompt: displacementPrompt,
          status: 'STRETCH: Specify displacement vector:',
          lastPoint: { x: 0, y: 0 },
        };
      }
      return { kind: 'reject', message: 'Invalid input', prompt: basePrompt };
    }

    if (prompt.id === 'second') {
      if (!trimmed) {
        // Enter → use first point as displacement from origin
        if (!s.base) {
          return {
            kind: 'reject',
            message: 'No base point',
            prompt: basePrompt,
          };
        }
        return commitStretch(s, { ...s.base });
      }
      return { kind: 'reject', message: 'Specify second point or Enter', prompt };
    }

    return { kind: 'reject', message: 'Invalid input', prompt };
  },
  onMove: (point, prompt, _ctx, state) => {
    const s = state as StretchState;
    if (prompt.id === 'cpolygon' && s.polygon.length > 0) {
      return {
        preview: {
          kind: 'polyline',
          start: s.polygon[0]!,
          end: point,
          vertices: [...s.polygon, point],
        },
      };
    }
    if (prompt.id === 'displacement') {
      const preview = previewFromDelta(s, point);
      return {
        ...preview,
        status: 'STRETCH: Specify displacement vector:',
      };
    }
    if (prompt.id === 'second' && s.base && s.snapshot.length) {
      const delta = vecDelta(s.base, point);
      const preview = previewFromDelta(s, delta);
      return {
        ...preview,
        status: 'STRETCH: Specify second point or Enter for displacement:',
      };
    }
    return { preview: null, previewEntities: null, dynamic: null };
  },
  onCancel: (state) => {
    const s = state as StretchState;
    s.targets = [];
    s.snapshot = [];
    s.strokeStart = null;
    s.polygon = [];
  },
};
