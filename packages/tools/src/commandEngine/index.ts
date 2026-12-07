import { CadEngineRegistry } from './registry.js';
import { areaCommand } from './commands/area.js';
import { arcCommand } from './commands/arc.js';
import { circleCommand } from './commands/circle.js';
import { eraseCommand } from './commands/erase.js';
import { lineCommand } from './commands/line.js';
import { copyCommand, moveCommand } from './commands/moveCopy.js';
import { stretchCommand } from './commands/stretch.js';
import { offsetCommand } from './commands/offset.js';
import { rectangleCommand } from './commands/rectangle.js';
import { trimCommand } from './commands/trim.js';
import { extendCommand } from './commands/extend.js';
import { chamferCommand } from './commands/chamfer.js';
import { filletCommand } from './commands/fillet.js';
import {
  chpropCommand,
  matchPropCommand,
  propertiesCommand,
  setByLayerCommand,
} from './commands/properties.js';
import {
  layoutCommand,
  mspaceCommand,
  pspaceCommand,
} from './commands/layoutSpace.js';
import { mviewCommand } from './commands/mview.js';
import {
  dashUnitsCommand,
  dimstyleCommand,
  distCommand,
  unitsCommand,
} from './commands/unitsDimStyle.js';
import {
  dimensionCommands,
  measureModeCommands,
  quickMeasureCommand,
} from './commands/dimension.js';
import { mtextCommand } from './commands/mtext.js';
import {
  panCommand,
  zoomCommand,
  zoomExtentsCommand,
} from './commands/zoom.js';
import type { CadCommandCategory, CadEngineCommand } from './types.js';

/** Tool-bridge stubs for remaining aliases (activate existing tool path). */
function toolBridge(
  id: string,
  name: string,
  aliases: string[],
  tool: CadEngineCommand['tool'],
  description: string,
  opts?: {
    keywords?: string[];
    category?: CadCommandCategory;
  },
): CadEngineCommand {
  return {
    id,
    name,
    aliases,
    description,
    tool,
    keywords: opts?.keywords,
    category: opts?.category ?? 'Other',
    handoffToTool: true,
    start: () => ({
      prompt: {
        id: 'handoff',
        message: `${name} tool active`,
        inputType: 'string',
        optional: true,
      },
      status: `${name} tool active`,
    }),
    onPoint: () => ({ kind: 'complete' }),
    onText: () => ({ kind: 'complete' }),
  };
}

export function createDefaultEngineRegistry(): CadEngineRegistry {
  const registry = new CadEngineRegistry();
  const commands: CadEngineCommand[] = [
    lineCommand,
    {
      ...rectangleCommand,
      category: 'Draw',
      keywords: ['rectangle', 'rect', 'box', 'square'],
    },
    circleCommand,
    arcCommand,
    moveCommand,
    copyCommand,
    stretchCommand,
    offsetCommand,
    areaCommand,
    eraseCommand,
    trimCommand,
    extendCommand,
    filletCommand,
    chamferCommand,
    propertiesCommand,
    chpropCommand,
    setByLayerCommand,
    matchPropCommand,
    layoutCommand,
    mspaceCommand,
    pspaceCommand,
    mviewCommand,
    unitsCommand,
    dashUnitsCommand,
    dimstyleCommand,
    distCommand,
    zoomCommand,
    zoomExtentsCommand,
    panCommand,
    toolBridge('polyline', 'POLYLINE', ['PL', 'PLINE'], 'polyline', 'Draw a polyline', {
      category: 'Draw',
      keywords: ['polyline', 'pline', 'path', 'arc'],
    }),
    toolBridge('mirror', 'MIRROR', ['MI'], 'mirror', 'Mirror objects', {
      category: 'Modify',
      keywords: ['mirror', 'reflect', 'flip'],
    }),
    toolBridge('rotate', 'ROTATE', ['RO'], 'rotate', 'Rotate objects', {
      category: 'Modify',
      keywords: ['rotate', 'turn', 'angle'],
    }),
    toolBridge('scale', 'SCALE', ['SC'], 'scale', 'Scale objects', {
      category: 'Modify',
      keywords: ['scale', 'resize'],
    }),
    ...dimensionCommands,
    quickMeasureCommand,
    ...measureModeCommands,
    toolBridge('text', 'TEXT', ['DT'], 'text', 'Place single-line text', {
      category: 'Annotate',
      keywords: ['text', 'label', 'annotation'],
    }),
    mtextCommand,
    toolBridge('leader', 'LEADER', ['LE'], 'leader', 'Create a leader', {
      category: 'Annotate',
      keywords: ['leader', 'callout', 'arrow'],
    }),
    toolBridge('wall', 'WALL', ['WA'], 'wall', 'Draw a wall', {
      category: 'Construction',
      keywords: ['wall', 'partition'],
    }),
    toolBridge('door', 'DOOR', ['DR'], 'door', 'Place a door', {
      category: 'Construction',
      keywords: ['door', 'opening'],
    }),
    toolBridge('window', 'WINDOW', ['WI'], 'window', 'Place a window', {
      category: 'Construction',
      keywords: ['window', 'glazing'],
    }),
    toolBridge('room', 'ROOM', ['RM'], 'room', 'Create a room from walls', {
      category: 'Construction',
      keywords: ['room', 'space'],
    }),
  ];
  for (const c of commands) registry.register(c);
  return registry;
}

export { CadCommandEngine, type EngineHost } from './engine.js';
export { CadCommandHistory } from './history.js';
export { CadEngineRegistry } from './registry.js';
export { CommandUsageTracker } from './usage.js';
export { SelectionManager } from './selectionManager.js';
export {
  classifyActiveCommandInput,
  classifyIdleCommandInput,
  editDistance,
} from './inputClassifier.js';
export {
  isCadKeyboardCaptureContext,
  resolveKeyboardContextFromTarget,
  spaceConfirmsCommand,
  spaceRepeatsLastCommand,
  type KeyboardContext,
} from './keyboardContext.js';
export {
  isCadCommandChar,
  isImeCompositionEvent,
  isRepeatableCommandName,
  shouldCaptureCadCommandChar,
} from './keyboardCadInput.js';
export {
  formatDefaultHint,
  formatOptionsHint,
  matchOption,
  parseAngleInput,
  parseDistanceInput,
  parsePointInput,
  pointFromDirectDistance,
} from './parsers.js';
export type {
  CadCommandCategory,
  CadCommandContext,
  CadCommandUiState,
  CadDynamicInput,
  CadEngineCommand,
  CadInputType,
  CadPromptDefinition,
  CommandSuggestion,
} from './types.js';
export type { EscAction } from './engine.js';
export { setEngineRectangleConstraints } from './commands/rectangle.js';
export { CIRCLE_DEFAULT_RADIUS } from './commands/circle.js';
