import type { ToolId } from '@ratecad/tools';

/**
 * Ribbon tools that activate through CadCommandEngine.start (same path as
 * typed aliases). Keep in sync with App.tsx activateTool.
 */
export const ENGINE_TOOLS: ReadonlySet<ToolId> = new Set([
  'line',
  'polyline',
  'rectangle',
  'circle',
  'arc',
  'move',
  'copy',
  'stretch',
  'trim',
  'fillet',
  'chamfer',
  'extend',
  'offset',
  'mirror',
  'rotate',
  'scale',
  'area',
]);
