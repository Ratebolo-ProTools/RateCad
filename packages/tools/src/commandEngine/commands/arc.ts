/**
 * Professional AutoCAD-style ARC command — 11 construction methods.
 * Geometry always goes through @ratecad/geometry arcSolver.
 */

import { CreateArcCommand, type CommandBus } from '@ratecad/commands';
import {
  getCurrentLayer,
  type ArcEntity,
  type Entity,
  type Vec2,
} from '@ratecad/core';
import {
  angleOf,
  distance,
  solveCenterStartAngle,
  solveCenterStartChord,
  solveCenterStartEnd,
  solveContinueArc,
  solveStartCenterAngle,
  solveStartCenterChord,
  solveStartCenterEnd,
  solveStartEndAngle,
  solveStartEndDirection,
  solveStartEndRadius,
  solveThreePointArc,
  type ArcConstructionMode,
  type ArcSolveOk,
  type ArcSolveResult,
} from '@ratecad/geometry';
import { matchOption, parseDistanceInput } from '../parsers.js';
import type {
  CadCommandContext,
  CadEngineCommand,
  CadPromptDefinition,
} from '../types.js';

export type { ArcConstructionMode };

type ArcPhase =
  | 'start-or-center'
  | 'second-or-options'
  | 'center'
  | 'end-or-al'
  | 'end'
  | 'sea-options'
  | 'angle'
  | 'length'
  | 'direction'
  | 'radius'
  | 'continue-end'
  | 'c-start'
  | 'c-end-or-al';

interface ArcState {
  bus: CommandBus;
  mode: ArcConstructionMode;
  phase: ArcPhase;
  start?: Vec2;
  mid?: Vec2;
  center?: Vec2;
  end?: Vec2;
  tangent?: Vec2;
  /** Last committed continuation tip (endpoint + forward tangent). */
  continueOrigin?: Vec2;
  continueTangent?: Vec2;
  /** Ctrl held → prefer clockwise where applicable. */
  shiftKey?: boolean;
  ctrlKey?: boolean;
  preferCw?: boolean;
  /**
   * Sticky CW/CCW from accessible direction control.
   * true = CW, false = CCW, undefined = follow Ctrl/default.
   */
  preferCwSticky?: boolean;
}

interface ArcHost {
  getPendingArcMode?: () => ArcConstructionMode | null;
  getLastArcContinuation?: () => {
    origin: Vec2;
    tangent: Vec2;
  } | null;
  setLastArcContinuation?: (next: { origin: Vec2; tangent: Vec2 } | null) => void;
}

/** Sticky CW from mobile/desktop direction control (overrides Ctrl for the session). */
function resolveCw(state: ArcState): boolean {
  if (typeof state.preferCwSticky === 'boolean') return state.preferCwSticky;
  return !!(state.ctrlKey || state.shiftKey);
}

const OPT_CENTER = { id: 'center', label: 'Center', aliases: ['C', 'CENTER'] };
const OPT_END = { id: 'end', label: 'End', aliases: ['E', 'END'] };
const OPT_ANGLE = { id: 'angle', label: 'Angle', aliases: ['A', 'ANGLE'] };
const OPT_LENGTH = { id: 'length', label: 'Length', aliases: ['L', 'LENGTH'] };
const OPT_DIRECTION = {
  id: 'direction',
  label: 'Direction',
  aliases: ['D', 'DIRECTION'],
};
const OPT_RADIUS = { id: 'radius', label: 'Radius', aliases: ['R', 'RADIUS'] };

function startPrompt(centerFirst: boolean): CadPromptDefinition {
  if (centerFirst) {
    return {
      id: 'center',
      message: 'Specify center point of arc:',
      inputType: 'point',
    };
  }
  return {
    id: 'start-or-center',
    message: 'Specify start point of arc or [Center]:',
    inputType: 'point',
    options: [OPT_CENTER],
    optional: true,
  };
}

function secondPrompt(): CadPromptDefinition {
  return {
    id: 'second-or-options',
    message: 'Specify second point of arc or [Center/End]:',
    inputType: 'point',
    options: [OPT_CENTER, OPT_END],
  };
}

function centerPrompt(): CadPromptDefinition {
  return {
    id: 'center',
    message: 'Specify center point of arc:',
    inputType: 'point',
  };
}

function endOrALPrompt(): CadPromptDefinition {
  return {
    id: 'end-or-al',
    message: 'Specify end point of arc or [Angle/Length]:',
    inputType: 'point',
    options: [OPT_ANGLE, OPT_LENGTH],
  };
}

function endPrompt(): CadPromptDefinition {
  return {
    id: 'end',
    message: 'Specify end point of arc:',
    inputType: 'point',
  };
}

function seaOptionsPrompt(): CadPromptDefinition {
  return {
    id: 'sea-options',
    message: 'Specify [Angle/Direction/Radius]:',
    inputType: 'point',
    options: [OPT_ANGLE, OPT_DIRECTION, OPT_RADIUS],
  };
}

function anglePrompt(): CadPromptDefinition {
  return {
    id: 'angle',
    message: 'Specify included angle:',
    inputType: 'distance',
  };
}

function lengthPrompt(): CadPromptDefinition {
  return {
    id: 'length',
    message: 'Specify chord length:',
    inputType: 'distance',
  };
}

function directionPrompt(): CadPromptDefinition {
  return {
    id: 'direction',
    message: 'Specify tangent direction for the start point:',
    inputType: 'point',
  };
}

function radiusPrompt(): CadPromptDefinition {
  return {
    id: 'radius',
    message: 'Specify radius of arc:',
    inputType: 'distance',
  };
}

function continueEndPrompt(): CadPromptDefinition {
  return {
    id: 'continue-end',
    message: 'Specify end point of arc:',
    inputType: 'point',
  };
}

function cStartPrompt(): CadPromptDefinition {
  return {
    id: 'c-start',
    message: 'Specify start point of arc:',
    inputType: 'point',
  };
}

function ctrlCw(state: ArcState): boolean {
  return resolveCw(state);
}

function previewEntity(solved: ArcSolveOk, layerId: string): ArcEntity {
  return {
    id: 'preview-arc',
    type: 'arc',
    layerId,
    visible: true,
    locked: false,
    geometry: {
      center: { ...solved.center },
      radius: solved.radius,
      startAngle: solved.startAngle,
      endAngle: solved.endAngle,
    },
    properties: {},
  };
}

function commit(
  state: ArcState,
  solved: ArcSolveOk,
  host?: ArcHost,
): ReturnType<CadEngineCommand['onPoint']> {
  state.bus.execute(
    new CreateArcCommand(
      solved.center,
      solved.radius,
      solved.startAngle,
      solved.endAngle,
      undefined,
      undefined,
      {
        arcDrawn: {
          from: solved.from,
          to: solved.to,
          drawnCcw: solved.drawnCcw,
        },
      },
    ),
  );
  // Continuation tip: forward tangent at `to`.
  const aEnd = angleOf(solved.center, solved.to);
  const tangent = solved.drawnCcw
    ? { x: -Math.sin(aEnd), y: Math.cos(aEnd) }
    : { x: Math.sin(aEnd), y: -Math.cos(aEnd) };
  host?.setLastArcContinuation?.({
    origin: { ...solved.to },
    tangent,
  });

  // Reset for continuous ARC (like CIRCLE).
  const mode = state.mode;
  const bus = state.bus;
  for (const key of Object.keys(state) as (keyof ArcState)[]) {
    if (key === 'bus' || key === 'mode' || key === 'phase') continue;
    delete state[key];
  }
  state.bus = bus;
  state.mode = mode;
  state.phase =
    mode === 'cse' || mode === 'csa' || mode === 'csl'
      ? 'center'
      : 'start-or-center';

  const next = mode.startsWith('c') && mode !== 'continue'
    ? centerPrompt()
    : startPrompt(false);

  return {
    kind: 'continue',
    committed: true,
    prompt: next,
    status: `ARC: Arc created — ${next.message}`,
    message: `Arc R=${solved.radius.toFixed(4)}`,
    preview: null,
    previewEntities: null,
    lastPoint: solved.to,
  };
}

function rejectSolve(
  result: ArcSolveResult,
  prompt: CadPromptDefinition,
): ReturnType<CadEngineCommand['onPoint']> {
  if (result.ok) {
    return { kind: 'reject', message: 'Unexpected solver success', prompt };
  }
  return { kind: 'reject', message: result.error, prompt };
}

function resolveMode(mode: ArcConstructionMode | null | undefined): ArcConstructionMode {
  return mode ?? '3point';
}

function initialPhase(mode: ArcConstructionMode): ArcPhase {
  if (mode === 'cse' || mode === 'csa' || mode === 'csl') return 'center';
  if (mode === 'continue') return 'start-or-center';
  return 'start-or-center';
}

function asState(raw: Record<string, unknown>): ArcState {
  return raw as unknown as ArcState;
}

export const arcCommand: CadEngineCommand = {
  id: 'arc',
  name: 'ARC',
  aliases: ['A'],
  description: 'Draw an arc (3-Point, Center, End, Angle, Length, Direction, Radius, Continue)',
  tool: 'arc',
  category: 'Draw',
  keywords: [
    'arc',
    'curve',
    'circular',
    '3-point',
    'center',
    'chord',
    'tangent',
    'continue',
  ],
  start: () => ({
    prompt: startPrompt(false),
    status: 'ARC: Specify start point of arc or [Center]:',
    state: {
      mode: '3point' satisfies ArcConstructionMode,
      phase: 'start-or-center' satisfies ArcPhase,
    },
  }),
  bootstrap: (bus, hostUnknown) => {
    const host = hostUnknown as ArcHost | undefined;
    const pending = host?.getPendingArcMode?.() ?? null;
    const mode = resolveMode(pending);
    if (mode === 'continue') {
      // Prefer live document tip (LINE / ARC / open PLINE) — same rules as
      // empty-Enter continue — so ribbon Continue works after LINE and does
      // not reuse a stale session tip when a newer entity exists.
      let cont: { origin: Vec2; tangent: Vec2 } | null = null;
      const entities = bus.getDocument().entities;
      for (let i = entities.length - 1; i >= 0; i -= 1) {
        cont = continuationFromEntity(entities[i]!);
        if (cont) break;
      }
      if (!cont) {
        cont = host?.getLastArcContinuation?.() ?? null;
      }
      if (!cont) {
        return {
          prompt: startPrompt(false),
          status: 'ARC: No eligible previous geometry to continue',
          state: {
            mode: '3point',
            phase: 'start-or-center',
          },
        };
      }
      return {
        prompt: continueEndPrompt(),
        status: 'ARC: Specify end point of arc:',
        state: {
          mode: 'continue',
          phase: 'continue-end',
          continueOrigin: cont.origin,
          continueTangent: cont.tangent,
          start: cont.origin,
          tangent: cont.tangent,
        },
      };
    }
    const centerFirst = mode === 'cse' || mode === 'csa' || mode === 'csl';
    return {
      prompt: centerFirst ? centerPrompt() : startPrompt(false),
      status: centerFirst
        ? 'ARC: Specify center point of arc:'
        : 'ARC: Specify start point of arc or [Center]:',
      state: {
        mode,
        phase: initialPhase(mode),
      },
    };
  },
  onPoint: (point, prompt, ctx, raw) => {
    const state = asState(raw);
    // Do not overwrite preferCwSticky — Ctrl is ephemeral per event via ctrlKey.

    const fail = (message: string) =>
      ({ kind: 'reject' as const, message, prompt });

    // Continuation end
    if (state.phase === 'continue-end' && state.continueOrigin && state.continueTangent) {
      const solved = solveContinueArc(
        state.continueOrigin,
        state.continueTangent,
        point,
      );
      if (!solved.ok) return rejectSolve(solved, prompt);
      return commit(state, solved);
    }

    // Center-first / start-then-center: center point
    if (
      state.phase === 'center' ||
      (prompt.id === 'center' && state.phase !== 'start-or-center')
    ) {
      if (
        state.mode === 'cse' ||
        state.mode === 'csa' ||
        state.mode === 'csl' ||
        state.mode === 'sce' ||
        state.mode === 'sca' ||
        state.mode === 'scl' ||
        state.mode === '3point'
      ) {
        // Distinguishing: if we already have start and are picking center (start-first center path)
        if (state.start && (state.mode === 'sce' || state.mode === 'sca' || state.mode === 'scl' || state.mode === '3point')) {
          state.center = point;
          state.mode =
            state.mode === '3point' || state.mode === 'sce'
              ? 'sce'
              : state.mode === 'sca'
                ? 'sca'
                : state.mode === 'scl'
                  ? 'scl'
                  : 'sce';
          if (state.mode === 'sca') {
            state.phase = 'angle';
            return {
              kind: 'continue',
              prompt: anglePrompt(),
              lastPoint: point,
              status: 'ARC: Specify included angle:',
            };
          }
          if (state.mode === 'scl') {
            state.phase = 'length';
            return {
              kind: 'continue',
              prompt: lengthPrompt(),
              lastPoint: point,
              status: 'ARC: Specify chord length:',
            };
          }
          state.phase = 'end-or-al';
          return {
            kind: 'continue',
            prompt: endOrALPrompt(),
            lastPoint: point,
            status: 'ARC: Specify end point of arc or [Angle/Length]:',
          };
        }
        // Center-first center pick
        if (state.mode === 'cse' || state.mode === 'csa' || state.mode === 'csl' || !state.start) {
          if (state.mode === '3point') {
            // User chose Center option from default → switch to sce family
            state.mode = 'sce';
          }
          state.center = point;
          state.phase = 'c-start';
          return {
            kind: 'continue',
            prompt: cStartPrompt(),
            lastPoint: point,
            status: 'ARC: Specify start point of arc:',
          };
        }
      }
    }

    // Center-first start
    if (state.phase === 'c-start' && state.center) {
      state.start = point;
      if (state.mode === 'csa') {
        state.phase = 'angle';
        return {
          kind: 'continue',
          prompt: anglePrompt(),
          lastPoint: point,
          status: 'ARC: Specify included angle:',
        };
      }
      if (state.mode === 'csl') {
        state.phase = 'length';
        return {
          kind: 'continue',
          prompt: lengthPrompt(),
          lastPoint: point,
          status: 'ARC: Specify chord length:',
        };
      }
      state.mode = 'cse';
      state.phase = 'end-or-al';
      return {
        kind: 'continue',
        prompt: endOrALPrompt(),
        lastPoint: point,
        status: 'ARC: Specify end point of arc or [Angle/Length]:',
      };
    }

    // First point (start)
    if (state.phase === 'start-or-center' && !state.start) {
      state.start = point;
      if (state.mode === 'sce' || state.mode === 'sca' || state.mode === 'scl') {
        state.phase = 'center';
        return {
          kind: 'continue',
          prompt: centerPrompt(),
          lastPoint: point,
          status: 'ARC: Specify center point of arc:',
        };
      }
      if (state.mode === 'sea' || state.mode === 'sed' || state.mode === 'ser') {
        state.phase = 'end';
        return {
          kind: 'continue',
          prompt: endPrompt(),
          lastPoint: point,
          status: 'ARC: Specify end point of arc:',
        };
      }
      // Default 3-point
      state.mode = '3point';
      state.phase = 'second-or-options';
      return {
        kind: 'continue',
        prompt: secondPrompt(),
        lastPoint: point,
        status: 'ARC: Specify second point of arc or [Center/End]:',
      };
    }

    // Second point / mid for 3-point
    if (state.phase === 'second-or-options' && state.start) {
      state.mid = point;
      state.phase = 'end';
      return {
        kind: 'continue',
        prompt: endPrompt(),
        lastPoint: point,
        status: 'ARC: Specify end point of arc:',
      };
    }

    // End for 3-point
    if (state.phase === 'end' && state.start && state.mid && state.mode === '3point') {
      const solved = solveThreePointArc(state.start, state.mid, point);
      if (!solved.ok) return rejectSolve(solved, prompt);
      return commit(state, solved);
    }

    // End for start-end-* modes
    if (state.phase === 'end' && state.start && !state.mid) {
      state.end = point;
      if (state.mode === 'sea') {
        state.phase = 'angle';
        return {
          kind: 'continue',
          prompt: anglePrompt(),
          lastPoint: point,
          status: 'ARC: Specify included angle:',
        };
      }
      if (state.mode === 'sed') {
        state.phase = 'direction';
        return {
          kind: 'continue',
          prompt: directionPrompt(),
          lastPoint: point,
          status: 'ARC: Specify tangent direction for the start point:',
        };
      }
      if (state.mode === 'ser') {
        state.phase = 'radius';
        return {
          kind: 'continue',
          prompt: radiusPrompt(),
          lastPoint: point,
          status: 'ARC: Specify radius of arc:',
        };
      }
      // Generic End path from second-or-options → offer Angle/Direction/Radius
      state.mode = 'sea';
      state.phase = 'sea-options';
      return {
        kind: 'continue',
        prompt: seaOptionsPrompt(),
        lastPoint: point,
        status: 'ARC: Specify [Angle/Direction/Radius]:',
      };
    }

    // End direction for SCE / CSE
    if (state.phase === 'end-or-al' && state.start && state.center) {
      const ccw = !ctrlCw(state);
      const solved =
        state.mode === 'cse'
          ? solveCenterStartEnd(state.center, state.start, point, ccw)
          : solveStartCenterEnd(state.start, state.center, point, ccw);
      if (!solved.ok) return rejectSolve(solved, prompt);
      return commit(state, solved);
    }

    // Direction point
    if (state.phase === 'direction' && state.start && state.end) {
      const tangent = {
        x: point.x - state.start.x,
        y: point.y - state.start.y,
      };
      const solved = solveStartEndDirection(state.start, state.end, tangent);
      if (!solved.ok) return rejectSolve(solved, prompt);
      return commit(state, solved);
    }

    // Angle / length / radius via point → treat as distance from last point
    if (state.phase === 'angle' || state.phase === 'length' || state.phase === 'radius') {
      const base = state.center ?? state.start;
      if (!base) return fail('Missing reference point');
      const value = distance(base, point);
      return applyNumeric(state, state.phase, value, prompt, ctx);
    }

    // SEA options: point can act as direction if Direction pending — handled above
    if (state.phase === 'sea-options' && state.start && state.end) {
      // Default pointer in this phase = direction
      const tangent = {
        x: point.x - state.start.x,
        y: point.y - state.start.y,
      };
      const solved = solveStartEndDirection(state.start, state.end, tangent);
      if (!solved.ok) return rejectSolve(solved, prompt);
      return commit(state, solved);
    }

    return fail('Specify a point or choose an option');
  },
  onText: (text, prompt, ctx, raw) => {
    const state = asState(raw);
    const trimmed = text.trim();

    // Empty Enter at start → Continue from last eligible LINE / ARC / open POLYLINE.
    if (!trimmed && state.phase === 'start-or-center' && !state.start) {
      const entities = state.bus.getDocument().entities;
      let tip: { origin: Vec2; tangent: Vec2 } | null = null;
      for (let i = entities.length - 1; i >= 0; i -= 1) {
        tip = continuationFromEntity(entities[i]!);
        if (tip) break;
      }
      if (!tip) {
        return {
          kind: 'reject',
          message:
            'No eligible previous geometry to continue — draw a line or arc first, or specify a start point',
          prompt,
        };
      }
      state.mode = 'continue';
      state.phase = 'continue-end';
      state.continueOrigin = tip.origin;
      state.continueTangent = tip.tangent;
      state.start = tip.origin;
      state.tangent = tip.tangent;
      return {
        kind: 'continue',
        prompt: continueEndPrompt(),
        lastPoint: tip.origin,
        status: 'ARC: Specify end point of arc:',
        message: 'Continuing from previous geometry',
      };
    }

    if (trimmed) {
      const opt = matchOption(trimmed, prompt.options);
      if (opt.ok) {
        return applyOption(state, opt.optionId, prompt, ctx);
      }
    }

    if (
      state.phase === 'angle' ||
      state.phase === 'length' ||
      state.phase === 'radius' ||
      prompt.inputType === 'distance'
    ) {
      // Allow signed values (negative angle / chord / radius).
      const rawNum = trimmed.replace(/,/g, '');
      const signed = Number.parseFloat(rawNum);
      if (Number.isFinite(signed) && /^-?\d/.test(rawNum.trim())) {
        // Prefer unit-aware parse for magnitude when units suffix present.
        const hasUnit = /[a-zA-Z'"]/.test(trimmed);
        if (hasUnit) {
          const d = parseDistanceInput(trimmed.replace(/^-/, ''), ctx.units, ctx.worldUnit);
          if (!d.ok) return { kind: 'reject', message: d.error, prompt };
          const value = trimmed.trim().startsWith('-') ? -d.value : d.value;
          return applyNumeric(state, state.phase === 'start-or-center' ? 'angle' : state.phase, value, prompt, ctx);
        }
        return applyNumeric(
          state,
          state.phase === 'angle' || state.phase === 'length' || state.phase === 'radius'
            ? state.phase
            : 'angle',
          signed,
          prompt,
          ctx,
        );
      }
      const d = parseDistanceInput(trimmed, ctx.units, ctx.worldUnit);
      if (d.ok) {
        return applyNumeric(
          state,
          state.phase === 'angle' || state.phase === 'length' || state.phase === 'radius'
            ? state.phase
            : 'angle',
          d.value,
          prompt,
          ctx,
        );
      }
    }

    if (!trimmed) {
      return {
        kind: 'reject',
        message: 'Press Esc to cancel',
        prompt,
      };
    }
    return { kind: 'reject', message: 'Invalid input', prompt };
  },
  onMove: (point, _prompt, _ctx, raw) => {
    const state = asState(raw);
    const layerId = getCurrentLayer(state.bus.getDocument()).id;
    const ccw = !ctrlCw(state);
    let solved: ArcSolveResult | null = null;

    if (state.phase === 'end' && state.start && state.mid && state.mode === '3point') {
      solved = solveThreePointArc(state.start, state.mid, point);
    } else if (state.phase === 'end-or-al' && state.start && state.center) {
      solved =
        state.mode === 'cse'
          ? solveCenterStartEnd(state.center, state.start, point, ccw)
          : solveStartCenterEnd(state.start, state.center, point, ccw);
    } else if (state.phase === 'continue-end' && state.continueOrigin && state.continueTangent) {
      solved = solveContinueArc(state.continueOrigin, state.continueTangent, point);
    } else if (state.phase === 'direction' && state.start && state.end) {
      solved = solveStartEndDirection(state.start, state.end, {
        x: point.x - state.start.x,
        y: point.y - state.start.y,
      });
    } else if (state.phase === 'second-or-options' && state.start) {
      return {
        preview: { kind: 'line', start: state.start, end: point },
        previewEntities: null,
        dynamic: { distance: distance(state.start, point) },
      };
    }

    if (solved?.ok) {
      return {
        preview: null,
        previewEntities: [previewEntity(solved, layerId)],
        dynamic: {
          distance: solved.radius,
          label: 'Radius',
          angleDeg: (solved.sweep * 180) / Math.PI,
        },
      };
    }
    return { preview: null, previewEntities: null, dynamic: null };
  },
};

function applyOption(
  state: ArcState,
  optionId: string,
  prompt: CadPromptDefinition,
  _ctx: CadCommandContext,
): ReturnType<CadEngineCommand['onText']> {
  if (optionId === 'center') {
    if (state.phase === 'start-or-center' && !state.start) {
      state.mode = 'sce';
      state.phase = 'center';
      return {
        kind: 'continue',
        prompt: centerPrompt(),
        status: 'ARC: Specify center point of arc:',
      };
    }
    if (state.phase === 'second-or-options' && state.start) {
      state.mode = 'sce';
      state.phase = 'center';
      return {
        kind: 'continue',
        prompt: centerPrompt(),
        status: 'ARC: Specify center point of arc:',
      };
    }
  }
  if (optionId === 'end') {
    if (state.phase === 'second-or-options' && state.start) {
      state.mode = 'sea';
      state.phase = 'end';
      return {
        kind: 'continue',
        prompt: endPrompt(),
        status: 'ARC: Specify end point of arc:',
      };
    }
  }
  if (optionId === 'angle') {
    if (state.phase === 'end-or-al' && state.start && state.center) {
      state.mode = state.mode === 'cse' ? 'csa' : 'sca';
      state.phase = 'angle';
      return {
        kind: 'continue',
        prompt: anglePrompt(),
        status: 'ARC: Specify included angle:',
      };
    }
    if (
      (state.phase === 'sea-options' || state.phase === 'end') &&
      state.start &&
      state.end
    ) {
      state.mode = 'sea';
      state.phase = 'angle';
      return {
        kind: 'continue',
        prompt: anglePrompt(),
        status: 'ARC: Specify included angle:',
      };
    }
  }
  if (optionId === 'length') {
    if (state.phase === 'end-or-al' && state.start && state.center) {
      state.mode = state.mode === 'cse' ? 'csl' : 'scl';
      state.phase = 'length';
      return {
        kind: 'continue',
        prompt: lengthPrompt(),
        status: 'ARC: Specify chord length:',
      };
    }
  }
  if (optionId === 'direction') {
    if (state.start && state.end) {
      state.mode = 'sed';
      state.phase = 'direction';
      return {
        kind: 'continue',
        prompt: directionPrompt(),
        status: 'ARC: Specify tangent direction for the start point:',
      };
    }
  }
  if (optionId === 'radius') {
    if (state.start && state.end) {
      state.mode = 'ser';
      state.phase = 'radius';
      return {
        kind: 'continue',
        prompt: radiusPrompt(),
        status: 'ARC: Specify radius of arc:',
      };
    }
  }
  return { kind: 'reject', message: `Option ${optionId} is not available now`, prompt };
}

function applyNumeric(
  state: ArcState,
  kind: ArcPhase | string,
  value: number,
  prompt: CadPromptDefinition,
  _ctx: CadCommandContext,
): ReturnType<CadEngineCommand['onPoint']> {
  const ccw = !ctrlCw(state);
  let solved: ArcSolveResult;

  // Signed included-angle solvers treat +deg as CCW. Sticky CW / Ctrl flips the
  // sign so +90 with CW preference draws clockwise (AutoCAD-compatible).
  const angleForSolver = (deg: number) => (ctrlCw(state) ? -deg : deg);

  if (kind === 'angle' && state.start && state.center) {
    const ang = angleForSolver(value);
    solved =
      state.mode === 'csa'
        ? solveCenterStartAngle(state.center, state.start, ang)
        : solveStartCenterAngle(state.start, state.center, ang);
  } else if (kind === 'angle' && state.start && state.end) {
    solved = solveStartEndAngle(state.start, state.end, angleForSolver(value));
  } else if (kind === 'length' && state.start && state.center) {
    solved =
      state.mode === 'csl'
        ? solveCenterStartChord(state.center, state.start, value, ccw)
        : solveStartCenterChord(state.start, state.center, value, ccw);
  } else if (kind === 'radius' && state.start && state.end) {
    solved = solveStartEndRadius(state.start, state.end, value, ccw);
  } else {
    return { kind: 'reject', message: 'Cannot apply that value yet', prompt };
  }

  if (!solved.ok) return rejectSolve(solved, prompt);
  return commit(state, solved);
}

/** Exported for tests — commit helper using solvers directly. */
export function createArcFromSolve(bus: CommandBus, solved: ArcSolveOk): string {
  const cmd = new CreateArcCommand(
    solved.center,
    solved.radius,
    solved.startAngle,
    solved.endAngle,
  );
  bus.execute(cmd);
  return cmd.getEntityId();
}

/**
 * Continuation tip from LINE / ARC / open POLYLINE.
 * Authoritative geometry first; arcDrawn metadata only when consistent
 * with the current circle (never stale world points after transform).
 */
export function continuationFromEntity(entity: Entity): {
  origin: Vec2;
  tangent: Vec2;
} | null {
  if (entity.type === 'line') {
    const { start, end } = entity.geometry;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 1e-12)) return null;
    return { origin: { ...end }, tangent: { x: dx / len, y: dy / len } };
  }
  if (entity.type === 'arc') {
    const { center, radius, endAngle } = entity.geometry;
    if (!(radius > 1e-12)) return null;
    const geoEnd = {
      x: center.x + radius * Math.cos(endAngle),
      y: center.y + radius * Math.sin(endAngle),
    };
    const meta = entity.metadata?.arcDrawn as
      | { from: Vec2; to: Vec2; drawnCcw: boolean }
      | undefined;
    const tol = Math.max(1e-6, radius * 1e-6, 1e-4);
    const metaOk =
      !!meta &&
      Number.isFinite(meta.to?.x) &&
      Number.isFinite(meta.to?.y) &&
      Number.isFinite(meta.from?.x) &&
      Number.isFinite(meta.from?.y) &&
      Math.abs(Math.hypot(meta.to.x - center.x, meta.to.y - center.y) - radius) <=
        tol &&
      Math.abs(
        Math.hypot(meta.from.x - center.x, meta.from.y - center.y) - radius,
      ) <= tol;

    if (metaOk && meta) {
      const aEnd = angleOf(center, meta.to);
      const tangent = meta.drawnCcw
        ? { x: -Math.sin(aEnd), y: Math.cos(aEnd) }
        : { x: Math.sin(aEnd), y: -Math.cos(aEnd) };
      return { origin: { ...meta.to }, tangent };
    }

    // Fallback: CCW-stored terminal (endAngle) with CCW forward tangent.
    return {
      origin: geoEnd,
      tangent: { x: -Math.sin(endAngle), y: Math.cos(endAngle) },
    };
  }
  if (entity.type === 'polyline' && !entity.geometry.closed) {
    const verts = entity.geometry.vertices;
    if (verts.length < 2) return null;
    const a = verts[verts.length - 2]!;
    const b = verts[verts.length - 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 1e-12)) return null;
    return { origin: { ...b }, tangent: { x: dx / len, y: dy / len } };
  }
  return null;
}
