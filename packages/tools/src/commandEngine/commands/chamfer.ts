import type { CommandBus } from '@ratecad/commands';
import { ChamferEntitiesCommand } from '@ratecad/commands';
import {
  createEntityId,
  getEntity,
  isEntityModifiable,
  setSelection,
  type Entity,
  type EntityId,
  type Vec2,
} from '@ratecad/core';
import {
  chamferPolylineAll,
  chamferRectangleAll,
  computeChamfer,
  formatWorldLength,
  parseLength,
  validateChamferResult,
  type ChamferComputeResult,
  type ChamferMethod,
  type ChamferOptions,
} from '@ratecad/geometry';
import { hitTestDocument } from '@ratecad/viewport';
import type {
  CadCommandOption,
  CadEngineCommand,
  CadPromptDefinition,
} from '../types.js';

type ChamferPhase =
  | 'first'
  | 'second'
  | 'distance1'
  | 'distance2'
  | 'angleDistance'
  | 'angleDeg'
  | 'method'
  | 'trim'
  | 'polyline'
  | 'rectangleConfirm';

type ChamferState = {
  bus: CommandBus;
  method: ChamferMethod;
  distance1: number;
  distance2: number;
  angleDistance: number;
  angleDeg: number;
  trim: boolean;
  multiple: boolean;
  phase: ChamferPhase;
  first: { id: EntityId; point: Vec2 } | null;
  sessionCount: number;
  shiftZero: boolean;
  pendingRectangleConfirm: {
    entityId: EntityId;
    options: ChamferOptions;
    mode: 'all' | 'corner';
    firstPoint?: Vec2;
    secondPoint?: Vec2;
  } | null;
};

const CHAMFER_OPTIONS: CadCommandOption[] = [
  { id: 'distance', label: 'Distance', aliases: ['D', 'DISTANCE'] },
  { id: 'angle', label: 'Angle', aliases: ['A', 'ANGLE'] },
  { id: 'method', label: 'Method', aliases: ['E', 'METHOD'] },
  { id: 'polyline', label: 'Polyline', aliases: ['P', 'POLYLINE'] },
  { id: 'trim', label: 'Trim', aliases: ['T', 'TRIM'] },
  { id: 'multiple', label: 'Multiple', aliases: ['M', 'MULTIPLE'] },
  { id: 'undo', label: 'Undo', aliases: ['U', 'UNDO'] },
  { id: 'sharp', label: 'Sharp', aliases: ['S', 'SHARP'] },
];

function fmtLen(bus: CommandBus, value: number): string {
  const s = bus.getDocument().settings;
  return formatWorldLength(value, s.worldUnit ?? 'ft', s.units, {
    precision: s.precision ?? 2,
    fractionDenominator: ([1, 2, 4, 8, 16, 32].includes(s.fractionDenominator)
      ? s.fractionDenominator
      : 16) as 1 | 2 | 4 | 8 | 16 | 32,
  });
}

function methodLabel(method: ChamferMethod): string {
  return method === 'distance' ? 'Distance' : 'Angle';
}

function statusPrefix(s: ChamferState): string {
  const trimLabel = s.trim ? 'Trim' : 'No trim';
  const mode =
    s.method === 'distance'
      ? `D1=${fmtLen(s.bus, s.distance1)} D2=${fmtLen(s.bus, s.distance2)}`
      : `C=${fmtLen(s.bus, s.angleDistance)} ∠${s.angleDeg}°`;
  return `CHAMFER · ${methodLabel(s.method)} · ${mode} · ${trimLabel}${s.multiple ? ' · Multiple' : ''}`;
}

function firstPrompt(): CadPromptDefinition {
  return {
    id: 'first',
    message:
      'Select first line or [Distance/Angle/Method/Polyline/Trim/Multiple/Undo/Sharp]:',
    inputType: 'point',
    options: CHAMFER_OPTIONS,
    optional: true,
  };
}

function secondPrompt(): CadPromptDefinition {
  return {
    id: 'second',
    message:
      'Select second line or [Distance/Angle/Method/Polyline/Trim/Multiple/Undo/Sharp]:',
    inputType: 'point',
    options: CHAMFER_OPTIONS,
    optional: true,
  };
}

/** Distance 1 prompt — Enter accepts the bracketed default. */
function distance1Prompt(s: ChamferState): CadPromptDefinition {
  const shown = fmtLen(s.bus, s.distance1);
  return {
    id: 'distance1',
    message: `Specify first chamfer distance <${shown}>:`,
    inputType: 'distance',
    defaultValue: shown,
    optional: true,
  };
}

/**
 * Distance 2 prompt. After a new Distance 1 value, default to Distance 1 so
 * Enter produces an equal chamfer (AutoCAD-style convenience).
 */
function distance2Prompt(
  s: ChamferState,
  preferEqualToD1: boolean,
): CadPromptDefinition {
  const shown = fmtLen(
    s.bus,
    preferEqualToD1 ? s.distance1 : s.distance2,
  );
  return {
    id: 'distance2',
    message: `Specify second chamfer distance <${shown}>:`,
    inputType: 'distance',
    defaultValue: shown,
    optional: true,
  };
}

function acceptLengthOrDefault(
  text: string,
  current: number,
  bus: CommandBus,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: current };
  // Engine may re-submit the formatted default on empty Enter — treat as accept.
  if (trimmed === fmtLen(bus, current) || trimmed === '—' || trimmed === '-') {
    return { ok: true, value: current };
  }
  return parseLengthText(trimmed, bus);
}

function readSettings(bus: CommandBus): Omit<
  ChamferState,
  | 'bus'
  | 'multiple'
  | 'phase'
  | 'first'
  | 'sessionCount'
  | 'shiftZero'
  | 'pendingRectangleConfirm'
> {
  const doc = bus.getDocument().settings;
  const method: ChamferMethod = doc.chamMode === 1 ? 'angle' : 'distance';
  return {
    method,
    distance1:
      typeof doc.chamferA === 'number' && doc.chamferA >= 0 ? doc.chamferA : 0,
    distance2:
      typeof doc.chamferB === 'number' && doc.chamferB >= 0 ? doc.chamferB : 0,
    angleDistance:
      typeof doc.chamferC === 'number' && doc.chamferC >= 0 ? doc.chamferC : 0,
    angleDeg:
      typeof doc.chamferD === 'number' && Number.isFinite(doc.chamferD)
        ? doc.chamferD
        : 0,
    trim: doc.filletTrim !== false,
  };
}

function persistSettings(s: ChamferState): void {
  s.bus.updateWithoutHistory((d) => ({
    ...d,
    settings: {
      ...d.settings,
      chamferA: s.distance1,
      chamferB: s.distance2,
      chamferC: s.angleDistance,
      chamferD: s.angleDeg,
      chamMode: s.method === 'angle' ? 1 : 0,
      filletTrim: s.trim,
    },
    meta: { ...d.meta, updatedAt: new Date().toISOString() },
  }));
}

function pickEntityAt(bus: CommandBus, point: Vec2): Entity | null {
  const grid = bus.getDocument().settings.gridSize || 1;
  const tol = Math.max(grid * 0.35, 0.05);
  const id = hitTestDocument(bus.getDocument(), point, tol);
  if (!id) return null;
  return getEntity(bus.getDocument(), id) ?? null;
}

function parseLengthText(
  text: string,
  bus: CommandBus,
): { ok: true; value: number } | { ok: false; error: string } {
  const doc = bus.getDocument();
  const parsed = parseLength(
    text,
    doc.settings.worldUnit ?? 'ft',
    doc.settings.units,
  );
  if (!parsed || !(parsed.worldValue >= 0) || !Number.isFinite(parsed.worldValue)) {
    return {
      ok: false,
      error: 'Enter a non-negative length (e.g. 0.5, 500mm, 1\')',
    };
  }
  return { ok: true, value: parsed.worldValue };
}

function parseAngleText(
  text: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = text.trim().replace(/°/g, '');
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)/);
  if (!match) {
    return { ok: false, error: 'Enter an angle in degrees (e.g. 45)' };
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value)) {
    return { ok: false, error: 'Enter an angle in degrees (e.g. 45)' };
  }
  return { ok: true, value };
}

function buildOptions(
  s: ChamferState,
  forceZero: boolean,
  allowRectangleConversion?: boolean,
): ChamferOptions {
  const doc = s.bus.getDocument();
  if (forceZero) {
    return {
      method: 'distance',
      distance1: 0,
      distance2: 0,
      angleDistance: 0,
      angle: 0,
      trim: s.trim,
      allowRectangleConversion,
      currentLayerId: doc.currentLayerId,
    };
  }
  return {
    method: s.method,
    distance1: s.distance1,
    distance2: s.distance2,
    angleDistance: s.angleDistance,
    angle: (s.angleDeg * Math.PI) / 180,
    trim: s.trim,
    allowRectangleConversion,
    currentLayerId: doc.currentLayerId,
  };
}

function commitResult(
  s: ChamferState,
  result: ChamferComputeResult,
): ReturnType<CadEngineCommand['onPoint']> {
  if (!result.ok) {
    return {
      kind: 'reject',
      message: result.reason,
      prompt: s.first ? secondPrompt() : firstPrompt(),
    };
  }
  if (result.requiresRectangleConversion) {
    const pendingId = s.pendingRectangleConfirm?.entityId;
    const ent = pendingId
      ? getEntity(s.bus.getDocument(), pendingId)
      : null;
    if (ent?.type === 'rectangle' || s.pendingRectangleConfirm) {
      s.phase = 'rectangleConfirm';
      return {
        kind: 'continue',
        prompt: {
          id: 'rectangleConfirm',
          message:
            'This operation converts the rectangle to a closed polyline. Proceed? [Yes/No] <Yes>:',
          inputType: 'option',
          options: [
            { id: 'yes', label: 'Yes', aliases: ['Y', 'YES'] },
            { id: 'no', label: 'No', aliases: ['N', 'NO'] },
          ],
          defaultValue: 'Yes',
          optional: true,
        },
        status: `${statusPrefix(s)}: Confirm rectangle conversion`,
        message: result.message,
        previewEntities: result.previewEntities,
      };
    }
  }
  if (!validateChamferResult(result)) {
    return {
      kind: 'reject',
      message: 'Chamfer validation failed — geometry unchanged',
      prompt: s.first ? secondPrompt() : firstPrompt(),
    };
  }
  try {
    const withIds: ChamferComputeResult = result.ok
      ? {
          ...result,
          created: result.created.map((e) => ({
            ...e,
            id: createEntityId('chamfer'),
          })),
        }
      : result;
    s.bus.execute(
      new ChamferEntitiesCommand(withIds, s.bus.getDocument().entities),
    );
    s.sessionCount += 1;
    s.first = null;
    s.pendingRectangleConfirm = null;
    s.phase = 'first';
    s.bus.updateWithoutHistory((d) => setSelection(d, []));
    const msg = result.ok ? result.message : undefined;
    if (s.multiple) {
      return {
        kind: 'continue',
        prompt: firstPrompt(),
        status: `${statusPrefix(s)}: Select first object:`,
        message: msg ?? 'Chamfer created',
        preview: null,
        dynamic: { label: statusPrefix(s) },
      };
    }
    return {
      kind: 'complete',
      status: msg ?? `CHAMFER complete (${s.sessionCount})`,
      message: msg ?? 'Chamfer created',
    };
  } catch (err) {
    return {
      kind: 'reject',
      message: err instanceof Error ? err.message : 'Chamfer failed',
      prompt: firstPrompt(),
    };
  }
}

function runChamfer(
  s: ChamferState,
  firstId: EntityId,
  firstPt: Vec2,
  secondId: EntityId,
  secondPt: Vec2,
  forceZero: boolean,
): ReturnType<CadEngineCommand['onPoint']> {
  const doc = s.bus.getDocument();
  const a = getEntity(doc, firstId);
  const b = getEntity(doc, secondId);
  if (!a || !b) {
    return {
      kind: 'reject',
      message: 'Object lost',
      prompt: firstPrompt(),
    };
  }
  if (
    (a.type !== 'circle' && !isEntityModifiable(doc, a)) ||
    (b.type !== 'circle' && !isEntityModifiable(doc, b))
  ) {
    return {
      kind: 'reject',
      message: 'Locked layer — cannot chamfer',
      prompt: firstPrompt(),
    };
  }

  const options = buildOptions(s, forceZero);
  const result = computeChamfer(
    { entity: a, worldPoint: firstPt },
    { entity: b, worldPoint: secondPt },
    options,
    createEntityId('chamfer'),
  );
  if (
    result.ok &&
    result.requiresRectangleConversion &&
    a.type === 'rectangle' &&
    a.id === b.id
  ) {
    s.pendingRectangleConfirm = {
      entityId: a.id,
      options,
      mode: 'corner',
      firstPoint: firstPt,
      secondPoint: secondPt,
    };
  }
  return commitResult(s, result);
}

function runPolylineChamfer(
  s: ChamferState,
  ent: Entity,
  forceZero: boolean,
): ReturnType<CadEngineCommand['onPoint']> {
  const options = buildOptions(s, forceZero);
  if (ent.type === 'rectangle') {
    s.pendingRectangleConfirm = {
      entityId: ent.id,
      options,
      mode: 'all',
    };
    return commitResult(s, chamferRectangleAll(ent, options));
  }
  if (ent.type !== 'polyline') {
    return {
      kind: 'reject',
      message: 'Select a polyline or rectangle',
      prompt: {
        id: 'polyline',
        message: 'Select 2D polyline:',
        inputType: 'point',
      },
    };
  }
  s.pendingRectangleConfirm = null;
  return commitResult(s, chamferPolylineAll(ent, options));
}

function handleOption(
  s: ChamferState,
  optionId: string,
): ReturnType<CadEngineCommand['onText']> {
  switch (optionId) {
    case 'distance':
      s.phase = 'distance1';
      return {
        kind: 'continue',
        prompt: distance1Prompt(s),
        status: `${statusPrefix(s)}: First distance — type value, Enter accepts default`,
        message: `Distance 1 <${fmtLen(s.bus, s.distance1)}> · Distance 2 <${fmtLen(s.bus, s.distance2)}>`,
      };
    case 'angle':
      s.phase = 'angleDistance';
      return {
        kind: 'continue',
        prompt: {
          id: 'angleDistance',
          message: `Specify length on first line <${fmtLen(s.bus, s.angleDistance)}>:`,
          inputType: 'distance',
          defaultValue: fmtLen(s.bus, s.angleDistance),
          optional: true,
        },
        status: `${statusPrefix(s)}: Length on first line`,
      };
    case 'method':
      s.phase = 'method';
      return {
        kind: 'continue',
        prompt: {
          id: 'method',
          message: `Enter chamfer method [Distance/Angle] <${methodLabel(s.method)}>:`,
          inputType: 'option',
          options: [
            { id: 'method-distance', label: 'Distance', aliases: ['D', 'DISTANCE'] },
            { id: 'method-angle', label: 'Angle', aliases: ['A', 'ANGLE'] },
          ],
          defaultValue: methodLabel(s.method),
          optional: true,
        },
        status: `${statusPrefix(s)}: Chamfer method`,
      };
    case 'trim':
      s.phase = 'trim';
      return {
        kind: 'continue',
        prompt: {
          id: 'trim',
          message: 'Enter trim mode [Trim/No trim] <Trim>:',
          inputType: 'option',
          options: [
            { id: 'trim-on', label: 'Trim', aliases: ['T', 'TRIM'] },
            { id: 'trim-off', label: 'No trim', aliases: ['N', 'NO'] },
          ],
          defaultValue: s.trim ? 'Trim' : 'No trim',
          optional: true,
        },
        status: `${statusPrefix(s)}: Trim mode`,
      };
    case 'multiple':
      s.multiple = true;
      s.first = null;
      s.phase = 'first';
      return {
        kind: 'continue',
        prompt: firstPrompt(),
        status: `${statusPrefix(s)}: Select first object:`,
        message: 'Multiple mode — Enter/Esc to finish',
      };
    case 'polyline':
      s.phase = 'polyline';
      return {
        kind: 'continue',
        prompt: {
          id: 'polyline',
          message: 'Select 2D polyline:',
          inputType: 'point',
        },
        status: `${statusPrefix(s)}: Select polyline:`,
      };
    case 'sharp':
      s.shiftZero = true;
      return {
        kind: 'continue',
        prompt: s.first ? secondPrompt() : firstPrompt(),
        status: `${statusPrefix(s)}: Sharp corner (zero chamfer) on next pick`,
        message: 'Sharp corner — next chamfer uses zero distance',
      };
    case 'undo':
      if (s.sessionCount <= 0) {
        return {
          kind: 'reject',
          message: 'Nothing to undo in this CHAMFER session',
          prompt: firstPrompt(),
        };
      }
      if (s.bus.canUndo()) {
        s.bus.undo();
        s.sessionCount -= 1;
      }
      s.first = null;
      s.phase = 'first';
      return {
        kind: 'continue',
        prompt: firstPrompt(),
        status: `${statusPrefix(s)}: Undid last chamfer`,
        message: 'Undo',
      };
    default:
      return {
        kind: 'reject',
        message: `Unknown option: ${optionId}`,
        prompt: firstPrompt(),
      };
  }
}

export function initChamferCommandState(bus: CommandBus): Partial<ChamferState> {
  const cfg = readSettings(bus);
  return {
    bus,
    ...cfg,
    multiple: false,
    phase: 'first',
    first: null,
    sessionCount: 0,
    shiftZero: false,
    pendingRectangleConfirm: null,
  };
}

export const chamferCommand: CadEngineCommand = {
  id: 'chamfer',
  name: 'CHAMFER',
  aliases: ['CHA', 'CHAMFER'],
  description: 'Bevel corners between two objects or on a polyline',
  tool: 'chamfer',
  category: 'Modify',
  keywords: ['chamfer', 'bevel', 'distance', 'angle', 'corner'],
  bootstrap: (bus) => {
    const init = initChamferCommandState(bus);
    return {
      state: init,
      prompt: firstPrompt(),
      status: `${statusPrefix(init as ChamferState)} · Select first object:`,
    };
  },
  start: () => ({
    prompt: firstPrompt(),
    status: 'CHAMFER: Select first object:',
  }),
  onPoint: (point, prompt, _ctx, state) => {
    const s = state as ChamferState;
    if (s.distance1 == null) Object.assign(s, initChamferCommandState(s.bus));

    const forceZero =
      !!(state as { shiftKey?: boolean }).shiftKey || s.shiftZero;
    s.shiftZero = false;
    delete (state as { shiftKey?: boolean }).shiftKey;

    if (prompt.id === 'polyline' || s.phase === 'polyline') {
      const ent = pickEntityAt(s.bus, point);
      if (!ent || (ent.type !== 'polyline' && ent.type !== 'rectangle')) {
        return {
          kind: 'reject',
          message: 'Select a polyline or rectangle',
          prompt: {
            id: 'polyline',
            message: 'Select 2D polyline:',
            inputType: 'point',
          },
        };
      }
      if (!isEntityModifiable(s.bus.getDocument(), ent)) {
        return {
          kind: 'reject',
          message: 'Locked — cannot chamfer',
          prompt: firstPrompt(),
        };
      }
      return runPolylineChamfer(s, ent, forceZero);
    }

    if (prompt.id === 'second' || (s.phase === 'second' && s.first)) {
      const ent = pickEntityAt(s.bus, point);
      if (!ent) {
        return {
          kind: 'reject',
          message: 'Select second object',
          prompt: secondPrompt(),
        };
      }
      if (ent.type === 'block') {
        return {
          kind: 'reject',
          message: 'Block references cannot be chamfered',
          prompt: secondPrompt(),
        };
      }
      return runChamfer(
        s,
        s.first!.id,
        s.first!.point,
        ent.id,
        point,
        forceZero,
      );
    }

    const ent = pickEntityAt(s.bus, point);
    if (!ent) {
      return {
        kind: 'reject',
        message: 'Select first object',
        prompt: firstPrompt(),
      };
    }
    if (ent.type === 'block') {
      return {
        kind: 'reject',
        message: 'Block references cannot be chamfered',
        prompt: firstPrompt(),
      };
    }
    s.first = { id: ent.id, point };
    s.phase = 'second';
    s.bus.updateWithoutHistory((d) => setSelection(d, [ent.id]));
    return {
      kind: 'continue',
      prompt: secondPrompt(),
      status: `${statusPrefix(s)}: Select second object:`,
      message: 'First object selected',
      lastPoint: point,
      dynamic: { label: statusPrefix(s) },
    };
  },
  onText: (text, prompt, _ctx, state) => {
    const s = state as ChamferState;
    if (s.distance1 == null) Object.assign(s, initChamferCommandState(s.bus));
    const trimmed = text.trim();
    const upper = trimmed.toUpperCase();

    const optionIds = [
      'distance',
      'angle',
      'method',
      'polyline',
      'trim',
      'multiple',
      'undo',
      'sharp',
    ];
    if (optionIds.includes(trimmed)) {
      return handleOption(s, trimmed);
    }

    if (prompt.id === 'rectangleConfirm') {
      if (!trimmed || upper === 'Y' || upper === 'YES' || trimmed === 'yes') {
        const pending = s.pendingRectangleConfirm;
        if (!pending) {
          return {
            kind: 'reject',
            message: 'No rectangle conversion pending',
            prompt: firstPrompt(),
          };
        }
        const ent = getEntity(s.bus.getDocument(), pending.entityId);
        if (!ent || ent.type !== 'rectangle') {
          return {
            kind: 'reject',
            message: 'Rectangle no longer available',
            prompt: firstPrompt(),
          };
        }
        const confirmed = {
          ...pending.options,
          allowRectangleConversion: true,
        };
        const result =
          pending.mode === 'corner' &&
          pending.firstPoint &&
          pending.secondPoint
            ? computeChamfer(
                { entity: ent, worldPoint: pending.firstPoint },
                { entity: ent, worldPoint: pending.secondPoint },
                confirmed,
                createEntityId('chamfer'),
              )
            : chamferRectangleAll(ent, confirmed);
        s.pendingRectangleConfirm = null;
        s.phase = 'first';
        return commitResult(s, result);
      }
      if (upper === 'N' || upper === 'NO' || trimmed === 'no') {
        s.pendingRectangleConfirm = null;
        s.phase = 'first';
        return {
          kind: 'continue',
          prompt: firstPrompt(),
          status: `${statusPrefix(s)}: Conversion cancelled`,
          message: 'Rectangle conversion cancelled',
        };
      }
      return { kind: 'reject', message: 'Enter Yes or No', prompt };
    }

    if (prompt.id === 'distance1') {
      const accepted = acceptLengthOrDefault(trimmed, s.distance1, s.bus);
      if (!accepted.ok) return { kind: 'reject', message: accepted.error, prompt };
      const changed = Math.abs(accepted.value - s.distance1) > 1e-12;
      s.distance1 = accepted.value;
      s.method = 'distance';
      persistSettings(s);
      s.phase = 'distance2';
      // New D1 → D2 prompt defaults to D1 (Enter = equal chamfer). Unchanged D1
      // keeps the remembered D2 as the default.
      const preferEqual = changed;
      return {
        kind: 'continue',
        prompt: distance2Prompt(s, preferEqual),
        status: preferEqual
          ? `${statusPrefix(s)}: Second distance — Enter for equal (${fmtLen(s.bus, s.distance1)})`
          : `${statusPrefix(s)}: Second distance — Enter accepts <${fmtLen(s.bus, s.distance2)}>`,
        message: `First distance = ${fmtLen(s.bus, s.distance1)}`,
      };
    }

    if (prompt.id === 'distance2') {
      // Prefer the prompt's displayed default (may be D1 after a new D1 entry).
      let fallback = s.distance2;
      if (prompt.defaultValue != null && String(prompt.defaultValue) !== '') {
        const fromDefault = acceptLengthOrDefault(
          String(prompt.defaultValue),
          s.distance1,
          s.bus,
        );
        if (fromDefault.ok) fallback = fromDefault.value;
      }
      const accepted = acceptLengthOrDefault(trimmed, fallback, s.bus);
      if (!accepted.ok) return { kind: 'reject', message: accepted.error, prompt };
      s.distance2 = accepted.value;
      s.method = 'distance';
      persistSettings(s);
      s.phase = s.first ? 'second' : 'first';
      return {
        kind: 'continue',
        prompt: s.first ? secondPrompt() : firstPrompt(),
        status: `${statusPrefix(s)}: Select first line`,
        message: `Distances = ${fmtLen(s.bus, s.distance1)}, ${fmtLen(s.bus, s.distance2)} — select lines`,
      };
    }

    if (prompt.id === 'angleDistance') {
      const accepted = acceptLengthOrDefault(trimmed, s.angleDistance, s.bus);
      if (!accepted.ok) return { kind: 'reject', message: accepted.error, prompt };
      s.angleDistance = accepted.value;
      s.method = 'angle';
      persistSettings(s);
      s.phase = 'angleDeg';
      return {
        kind: 'continue',
        prompt: {
          id: 'angleDeg',
          message: `Specify chamfer angle <${s.angleDeg}°>:`,
          inputType: 'angle',
          defaultValue: String(s.angleDeg),
          optional: true,
        },
        status: `${statusPrefix(s)}: Chamfer angle — Enter accepts default`,
        message: `Length = ${fmtLen(s.bus, s.angleDistance)}`,
      };
    }

    if (prompt.id === 'angleDeg') {
      if (!trimmed || trimmed === String(s.angleDeg) || trimmed === `${s.angleDeg}°`) {
        s.method = 'angle';
        persistSettings(s);
        s.phase = s.first ? 'second' : 'first';
        return {
          kind: 'continue',
          prompt: s.first ? secondPrompt() : firstPrompt(),
          status: `${statusPrefix(s)}: Select first line`,
          message: `Angle method: ${fmtLen(s.bus, s.angleDistance)} @ ${s.angleDeg}°`,
        };
      }
      const parsed = parseAngleText(trimmed);
      if (!parsed.ok) return { kind: 'reject', message: parsed.error, prompt };
      s.angleDeg = parsed.value;
      s.method = 'angle';
      persistSettings(s);
      s.phase = s.first ? 'second' : 'first';
      return {
        kind: 'continue',
        prompt: s.first ? secondPrompt() : firstPrompt(),
        status: `${statusPrefix(s)}: Select first line`,
        message: `Angle method: ${fmtLen(s.bus, s.angleDistance)} @ ${s.angleDeg}°`,
      };
    }

    if (prompt.id === 'method') {
      if (!trimmed || trimmed === 'method-distance' || upper === 'D' || upper === 'DISTANCE') {
        s.method = 'distance';
      } else if (trimmed === 'method-angle' || upper === 'A' || upper === 'ANGLE') {
        s.method = 'angle';
      } else {
        return { kind: 'reject', message: 'Enter Distance or Angle', prompt };
      }
      persistSettings(s);
      s.phase = s.first ? 'second' : 'first';
      return {
        kind: 'continue',
        prompt: s.first ? secondPrompt() : firstPrompt(),
        status: `${statusPrefix(s)}: Method = ${methodLabel(s.method)}`,
        message: `Method = ${methodLabel(s.method)}`,
      };
    }

    if (prompt.id === 'trim') {
      if (!trimmed || upper === 'T' || upper === 'TRIM') {
        s.trim = true;
      } else if (upper === 'N' || upper.startsWith('NO')) {
        s.trim = false;
      } else if (trimmed === 'trim-on') {
        s.trim = true;
      } else if (trimmed === 'trim-off') {
        s.trim = false;
      } else {
        return { kind: 'reject', message: 'Enter Trim or No trim', prompt };
      }
      persistSettings(s);
      s.phase = s.first ? 'second' : 'first';
      return {
        kind: 'continue',
        prompt: s.first ? secondPrompt() : firstPrompt(),
        status: `${statusPrefix(s)}: Select object:`,
        message: s.trim ? 'Trim ON' : 'Trim OFF',
      };
    }

    if (prompt.id === 'first' || prompt.id === 'second') {
      if (!trimmed) {
        if (s.multiple && prompt.id === 'first') {
          return {
            kind: 'complete',
            status: `CHAMFER complete (${s.sessionCount} chamfer(s))`,
          };
        }
        if (prompt.id === 'second') {
          s.first = null;
          s.phase = 'first';
          return {
            kind: 'continue',
            prompt: firstPrompt(),
            status: `${statusPrefix(s)}: Select first object:`,
          };
        }
        return {
          kind: 'complete',
          status:
            s.sessionCount > 0
              ? `CHAMFER complete (${s.sessionCount})`
              : 'CHAMFER cancelled',
        };
      }
      // Typed length while selecting → treat as Distance option shortcut:
      // set D1, then ask for D2 (default = D1 for equal chamfer).
      const asLen = parseLengthText(trimmed, s.bus);
      if (asLen.ok && /[0-9]/.test(trimmed)) {
        s.distance1 = asLen.value;
        s.distance2 = asLen.value;
        s.method = 'distance';
        persistSettings(s);
        s.phase = 'distance2';
        return {
          kind: 'continue',
          prompt: distance2Prompt(s, true),
          status: `${statusPrefix(s)}: Second distance — Enter for equal`,
          message: `First distance = ${fmtLen(s.bus, s.distance1)}`,
        };
      }
      // Accept D / A / … aliases as well as option ids.
      const opt = CHAMFER_OPTIONS.find(
        (o) =>
          o.id === trimmed.toLowerCase() ||
          o.aliases.some((a) => a.toUpperCase() === upper),
      );
      if (opt) return handleOption(s, opt.id);
      return handleOption(s, trimmed.toLowerCase());
    }

    return { kind: 'reject', message: 'Invalid input', prompt };
  },
  onMove: (point, prompt, _ctx, state) => {
    const s = state as ChamferState;
    if (s.distance1 == null) Object.assign(s, initChamferCommandState(s.bus));

    if (prompt.id !== 'second' || !s.first) {
      return {
        preview: null,
        previewEntities: null,
        hideEntityIds: [],
        dynamic: { label: statusPrefix(s) },
        status: statusPrefix(s),
      };
    }

    const second = pickEntityAt(s.bus, point);
    if (!second) {
      return {
        preview: null,
        previewEntities: null,
        hideEntityIds: [],
        dynamic: { label: statusPrefix(s) },
        status: `${statusPrefix(s)}: Select second object`,
      };
    }

    const a = getEntity(s.bus.getDocument(), s.first.id);
    if (!a) {
      return { preview: null, previewEntities: null, dynamic: null };
    }

    const forceZero = !!(state as { shiftKey?: boolean }).shiftKey;
    const result = computeChamfer(
      { entity: a, worldPoint: s.first.point },
      { entity: second, worldPoint: point },
      buildOptions(s, forceZero),
      'chamfer-preview' as EntityId,
    );

    if (!result.ok) {
      return {
        preview: null,
        previewEntities: null,
        hideEntityIds: [],
        dynamic: { label: statusPrefix(s) },
        status: `${statusPrefix(s)}: ${result.reason}`,
      };
    }

    return {
      preview: null,
      previewEntities: result.previewEntities,
      hideEntityIds: result.hideEntityIds,
      dynamic: {
        label: forceZero
          ? `${statusPrefix(s)} · Shift=sharp`
          : `${statusPrefix(s)} · Click to chamfer`,
      },
      status: `${statusPrefix(s)}: Click to confirm chamfer`,
    };
  },
  onCancel: (state) => {
    const s = state as ChamferState;
    s.first = null;
    s.pendingRectangleConfirm = null;
    s.bus.updateWithoutHistory((d) => setSelection(d, []));
  },
};