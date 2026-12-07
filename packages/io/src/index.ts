import {
  DEFAULT_CONSTRUCTION,
  DEFAULT_CURRENT_APPEARANCE,
  DEFAULT_DIMENSION_STYLE,
  DEFAULT_LAYER_ID,
  SCHEMA_VERSION,
  blockNameError,
  createDefaultLayers,
  createDefaultLayout,
  drawingUnitsFromLegacy,
  isBlockContentEntity,
  isBlockContentType,
  migrateDimensionStylesFromLegacy,
  normalizeBlockName,
  normalizeColorProperty,
  normalizeDrawingUnits,
  type BlockContentEntity,
  type BlockDefinition,
  type CurrentAppearance,
  type DrawingDocument,
  type Entity,
  type Layout,
  type Layer,
  type LayerId,
  type LayoutViewport,
  type PageSettings,
} from '@ratecad/core';

export const RATECAD_FILE_EXTENSION = '.ratecad';

export interface RatecadFile {
  format: 'ratecad';
  schemaVersion: number;
  document: Omit<DrawingDocument, 'selection'>;
}

export class RatecadParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RatecadParseError';
  }
}

const ENTITY_TYPES = new Set([
  'line',
  'rectangle',
  'circle',
  'arc',
  'polyline',
  'dimension',
  'text',
  'leader',
  'wall',
  'door',
  'window',
  'room',
  'block',
]);

function isVec2(value: unknown): value is { x: number; y: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { x?: unknown }).x === 'number' &&
    typeof (value as { y?: unknown }).y === 'number' &&
    Number.isFinite((value as { x: number }).x) &&
    Number.isFinite((value as { y: number }).y)
  );
}

function assertEntity(raw: unknown, index: number): Entity {
  if (!raw || typeof raw !== 'object') {
    throw new RatecadParseError(`Invalid entity at index ${index}`);
  }
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== 'string' || !e.id) {
    throw new RatecadParseError(`Entity ${index} missing id`);
  }
  if (typeof e.type !== 'string' || !ENTITY_TYPES.has(e.type)) {
    throw new RatecadParseError(`Entity ${e.id}: unsupported type`);
  }
  if (typeof e.layerId !== 'string') {
    throw new RatecadParseError(`Entity ${e.id}: missing layerId`);
  }
  const geometry = e.geometry;
  if (!geometry || typeof geometry !== 'object') {
    throw new RatecadParseError(`Entity ${e.id}: missing geometry`);
  }
  const g = geometry as Record<string, unknown>;

  switch (e.type) {
    case 'line':
      if (!isVec2(g.start) || !isVec2(g.end)) {
        throw new RatecadParseError(`Entity ${e.id}: invalid line geometry`);
      }
      break;
    case 'rectangle':
      if (!isVec2(g.corner1) || !isVec2(g.corner2)) {
        throw new RatecadParseError(`Entity ${e.id}: invalid rectangle geometry`);
      }
      break;
    case 'circle':
      if (!isVec2(g.center) || typeof g.radius !== 'number' || !(g.radius >= 0)) {
        throw new RatecadParseError(`Entity ${e.id}: invalid circle geometry`);
      }
      break;
    case 'arc': {
      const sweep = (angle: number, start: number) => {
        const tau = Math.PI * 2;
        const d = (((angle - start) % tau) + tau) % tau;
        return d === 0 ? tau : d;
      };
      if (
        !isVec2(g.center) ||
        typeof g.radius !== 'number' ||
        !(g.radius > 0) ||
        typeof g.startAngle !== 'number' ||
        !Number.isFinite(g.startAngle) ||
        typeof g.endAngle !== 'number' ||
        !Number.isFinite(g.endAngle) ||
        !(sweep(g.endAngle, g.startAngle) < Math.PI * 2 - 1e-6)
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid arc geometry`);
      }
      break;
    }
    case 'polyline': {
      if (!Array.isArray(g.vertices) || g.vertices.length < 2) {
        throw new RatecadParseError(`Entity ${e.id}: polyline needs ≥2 vertices`);
      }
      if (!g.vertices.every(isVec2)) {
        throw new RatecadParseError(`Entity ${e.id}: invalid polyline vertices`);
      }
      break;
    }
    case 'dimension': {
      if (
        typeof g.kind !== 'string' ||
        ![
          'horizontal',
          'vertical',
          'aligned',
          'angular',
          'radius',
          'diameter',
          'arc-length',
        ].includes(g.kind) ||
        !isVec2(g.start) ||
        !isVec2(g.end) ||
        typeof g.offset !== 'number' ||
        !Number.isFinite(g.offset)
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid dimension geometry`);
      }
      break;
    }
    case 'text': {
      if (
        !isVec2(g.position) ||
        typeof g.content !== 'string' ||
        typeof g.height !== 'number' ||
        !(g.height > 0) ||
        typeof g.rotation !== 'number'
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid text geometry`);
      }
      if (g.width !== undefined && (typeof g.width !== 'number' || !(g.width > 0))) {
        throw new RatecadParseError(`Entity ${e.id}: invalid multiline text width`);
      }
      if (
        g.attachment !== undefined &&
        (typeof g.attachment !== 'string' ||
          !['TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'].includes(g.attachment))
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid multiline text attachment`);
      }
      if (g.body !== undefined) {
        const paragraphs =
          g.body && typeof g.body === 'object' && 'paragraphs' in g.body
            ? g.body.paragraphs
            : undefined;
        const spansOk =
          Array.isArray(paragraphs) &&
          paragraphs.every((paragraph) => {
            if (!paragraph || typeof paragraph !== 'object' || !('spans' in paragraph)) return false;
            const spans = paragraph.spans;
            return (
              Array.isArray(spans) &&
              spans.every(
                (span) =>
                  !!span &&
                  typeof span === 'object' &&
                  'text' in span &&
                  typeof span.text === 'string',
              )
            );
          });
        if (!spansOk) {
          throw new RatecadParseError(`Entity ${e.id}: invalid multiline text body`);
        }
      }
      break;
    }
    case 'leader': {
      if (
        !isVec2(g.arrow) ||
        !Array.isArray(g.vertices) ||
        g.vertices.length < 1 ||
        !g.vertices.every(isVec2) ||
        typeof g.content !== 'string' ||
        typeof g.textHeight !== 'number' ||
        !(g.textHeight > 0)
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid leader geometry`);
      }
      break;
    }
    case 'wall': {
      if (
        !isVec2(g.start) ||
        !isVec2(g.end) ||
        typeof g.thickness !== 'number' ||
        !(g.thickness > 0) ||
        typeof g.height !== 'number' ||
        !(g.height > 0) ||
        (g.justification !== undefined &&
          !['center', 'left', 'right'].includes(g.justification as string))
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid wall geometry`);
      }
      break;
    }
    case 'door': {
      if (
        typeof g.hostWallId !== 'string' ||
        typeof g.position !== 'number' ||
        typeof g.width !== 'number' ||
        !(g.width > 0) ||
        typeof g.height !== 'number' ||
        !(g.height > 0) ||
        (g.swing !== undefined && !['left', 'right'].includes(g.swing as string)) ||
        (g.swingAngle !== undefined && typeof g.swingAngle !== 'number')
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid door geometry`);
      }
      break;
    }
    case 'window': {
      if (
        typeof g.hostWallId !== 'string' ||
        typeof g.position !== 'number' ||
        typeof g.width !== 'number' ||
        !(g.width > 0) ||
        typeof g.height !== 'number' ||
        !(g.height > 0) ||
        typeof g.sillHeight !== 'number' ||
        g.sillHeight < 0
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid window geometry`);
      }
      break;
    }
    case 'room': {
      const props = (e.properties ?? {}) as Record<string, unknown>;
      if (
        !Array.isArray(g.wallIds) ||
        g.wallIds.length < 3 ||
        !g.wallIds.every((id) => typeof id === 'string') ||
        !Array.isArray(g.wallDirs) ||
        g.wallDirs.length !== g.wallIds.length ||
        !g.wallDirs.every((d) => d === 'forward' || d === 'reverse') ||
        !Array.isArray(g.polygon) ||
        g.polygon.length < 3 ||
        !g.polygon.every(isVec2) ||
        !isVec2(g.labelPosition) ||
        typeof g.area !== 'number' ||
        !(g.area > 0) ||
        typeof props.name !== 'string' ||
        !props.name.trim()
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid room geometry`);
      }
      break;
    }
    case 'block': {
      if (
        typeof g.definitionId !== 'string' ||
        !g.definitionId ||
        !isVec2(g.position) ||
        typeof g.scaleX !== 'number' ||
        !Number.isFinite(g.scaleX) ||
        g.scaleX === 0 ||
        typeof g.scaleY !== 'number' ||
        !Number.isFinite(g.scaleY) ||
        g.scaleY === 0 ||
        typeof g.rotation !== 'number' ||
        !Number.isFinite(g.rotation)
      ) {
        throw new RatecadParseError(`Entity ${e.id}: invalid block reference`);
      }
      break;
    }
  }

  return raw as Entity;
}

function contentGeometryError(entity: BlockContentEntity): string | null {
  if (entity.type === 'line') {
    const dx = entity.geometry.end.x - entity.geometry.start.x;
    const dy = entity.geometry.end.y - entity.geometry.start.y;
    if (dx * dx + dy * dy <= 1e-24) return 'invalid line geometry';
  }
  if (entity.type === 'rectangle') {
    const { corner1, corner2 } = entity.geometry;
    if (
      Math.abs(corner1.x - corner2.x) <= 1e-12 ||
      Math.abs(corner1.y - corner2.y) <= 1e-12
    ) {
      return 'invalid rectangle geometry';
    }
  }
  if (entity.type === 'circle' && !(entity.geometry.radius > 1e-12)) {
    return 'invalid circle geometry';
  }
  return null;
}

function parseBlockDefinitions(fileSchema: number, raw: unknown): BlockDefinition[] {
  if (fileSchema < 11) return [];
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw new RatecadParseError('blockDefinitions must be an array');
  }
  const definitions: BlockDefinition[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') {
      throw new RatecadParseError(`Invalid block definition at index ${i}`);
    }
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || !record.id) {
      throw new RatecadParseError(`Block definition ${i} is missing an id`);
    }
    if (ids.has(record.id)) {
      throw new RatecadParseError(`Duplicate block definition id ${record.id}`);
    }
    if (typeof record.name !== 'string') {
      throw new RatecadParseError(`Block definition ${record.id} is missing a name`);
    }
    const nameError = blockNameError(record.name);
    if (nameError) {
      throw new RatecadParseError(`Block definition ${record.id}: ${nameError}`);
    }
    const nameKey = normalizeBlockName(record.name);
    if (names.has(nameKey)) {
      throw new RatecadParseError(
        `Duplicate block name "${record.name.trim()}"`,
      );
    }
    if (!Array.isArray(record.entities) || record.entities.length === 0) {
      throw new RatecadParseError(
        `Block definition ${record.id} has no geometry`,
      );
    }
    const entities: BlockContentEntity[] = [];
    const contentIds = new Set<string>();
    for (let ei = 0; ei < record.entities.length; ei += 1) {
      const content = record.entities[ei];
      const contentType =
        content && typeof content === 'object'
          ? (content as { type?: unknown }).type
          : undefined;
      if (contentType === 'block') {
        throw new RatecadParseError(
          `Block definition ${record.id} cannot contain a nested block`,
        );
      }
      if (typeof contentType !== 'string' || !isBlockContentType(contentType)) {
        throw new RatecadParseError(
          `Block definition ${record.id} cannot contain ${String(contentType)}`,
        );
      }
      const entity = assertEntity(content, ei);
      if (!isBlockContentEntity(entity)) {
        throw new RatecadParseError(
          `Block definition ${record.id} cannot contain ${entity.type}`,
        );
      }
      if (contentIds.has(entity.id)) {
        throw new RatecadParseError(
          `Block definition ${record.id} has duplicate entity id ${entity.id}`,
        );
      }
      const geometryError = contentGeometryError(entity);
      if (geometryError) {
        throw new RatecadParseError(
          `Block definition ${record.id}: ${geometryError}`,
        );
      }
      contentIds.add(entity.id);
      entities.push(entity);
    }
    ids.add(record.id);
    names.add(nameKey);
    definitions.push({
      id: record.id,
      name: record.name.trim(),
      basePoint:
        record.basePoint && isVec2(record.basePoint)
          ? { x: record.basePoint.x, y: record.basePoint.y }
          : { x: 0, y: 0 },
      entities,
    });
  }
  return definitions;
}

function assertBlockReferences(entities: Entity[], definitions: BlockDefinition[]): void {
  const ids = new Set(definitions.map((definition) => definition.id));
  for (const entity of entities) {
    if (entity.type !== 'block') continue;
    if (!ids.has(entity.geometry.definitionId)) {
      throw new RatecadParseError(
        `Block reference ${entity.id} uses missing definition ${entity.geometry.definitionId}`,
      );
    }
  }
}

function assertLayer(raw: unknown, index: number): Layer {
  if (!raw || typeof raw !== 'object') {
    throw new RatecadParseError(`Invalid layer at index ${index}`);
  }
  const l = raw as Record<string, unknown>;
  if (typeof l.id !== 'string' || typeof l.name !== 'string') {
    throw new RatecadParseError(`Layer ${index} invalid`);
  }
  return {
    id: l.id as LayerId,
    name: l.name,
    color: typeof l.color === 'string' ? l.color : '#d4d4d4',
    linetype: typeof l.linetype === 'string' ? l.linetype : 'Continuous',
    lineweight:
      typeof l.lineweight === 'number' && Number.isFinite(l.lineweight)
        ? l.lineweight
        : 0.25,
    transparency:
      typeof l.transparency === 'number' && Number.isFinite(l.transparency)
        ? Math.max(0, Math.min(100, l.transparency))
        : 0,
    visible: typeof l.visible === 'boolean' ? l.visible : true,
    locked: typeof l.locked === 'boolean' ? l.locked : false,
  };
}

function parseCurrentAppearance(raw: unknown): CurrentAppearance {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CURRENT_APPEARANCE };
  }
  const r = raw as Record<string, unknown>;
  return {
    color: normalizeColorProperty(r.color as CurrentAppearance['color']),
    linetype:
      r.linetype == null
        ? { mode: 'BY_LAYER' }
        : typeof r.linetype === 'object'
          ? (r.linetype as CurrentAppearance['linetype'])
          : typeof r.linetype === 'string'
            ? r.linetype.toUpperCase() === 'BYLAYER' ||
              r.linetype.toUpperCase() === 'BY_LAYER'
              ? { mode: 'BY_LAYER' }
              : { mode: 'EXPLICIT', value: r.linetype }
            : { mode: 'BY_LAYER' },
    linetypeScale:
      typeof r.linetypeScale === 'number' && Number.isFinite(r.linetypeScale)
        ? r.linetypeScale
        : 1,
    lineweight:
      r.lineweight == null
        ? { mode: 'BY_LAYER' }
        : typeof r.lineweight === 'object'
          ? (r.lineweight as CurrentAppearance['lineweight'])
          : typeof r.lineweight === 'number'
            ? { mode: 'EXPLICIT', value: r.lineweight }
            : { mode: 'BY_LAYER' },
    transparency:
      r.transparency == null
        ? { mode: 'BY_LAYER' }
        : typeof r.transparency === 'object'
          ? (r.transparency as CurrentAppearance['transparency'])
          : typeof r.transparency === 'number'
            ? { mode: 'EXPLICIT', value: r.transparency }
            : { mode: 'BY_LAYER' },
  };
}

function migrateDocument(
  fileSchema: number,
  d: Partial<DrawingDocument> & Record<string, unknown>,
  layers: Layer[],
  entities: Entity[],
): DrawingDocument {
  let nextLayers = layers;
  let currentLayerId =
    typeof d.currentLayerId === 'string'
      ? (d.currentLayerId as LayerId)
      : DEFAULT_LAYER_ID;

  // v1 → v2: ensure default annotation layers exist, add dimensionStyle + currentLayerId
  if (fileSchema < 2) {
    const defaults = createDefaultLayers();
    const byName = new Map(nextLayers.map((l) => [l.name.toLowerCase(), l]));
    for (const def of defaults) {
      if (!byName.has(def.name.toLowerCase()) && !nextLayers.some((l) => l.id === def.id)) {
        nextLayers = [...nextLayers, def];
      }
    }
    if (!nextLayers.some((l) => l.id === currentLayerId)) {
      currentLayerId = nextLayers[0]?.id ?? DEFAULT_LAYER_ID;
    }
  }

  // v2 → v3: construction defaults; ensure Walls/Doors/Windows layers
  if (fileSchema < 3) {
    const defaults = createDefaultLayers();
    for (const def of defaults) {
      if (!nextLayers.some((l) => l.id === def.id || l.name === def.name)) {
        nextLayers = [...nextLayers, def];
      }
    }
  }

  // v3 → v4: Rooms layer
  if (fileSchema < 4) {
    const defaults = createDefaultLayers();
    for (const def of defaults) {
      if (!nextLayers.some((l) => l.id === def.id || l.name === def.name)) {
        nextLayers = [...nextLayers, def];
      }
    }
  }

  // v7 → v8: TitleBlock paper-space layer
  if (fileSchema < 8) {
    const defaults = createDefaultLayers();
    for (const def of defaults) {
      if (!nextLayers.some((l) => l.id === def.id || l.name === def.name)) {
        nextLayers = [...nextLayers, def];
      }
    }
  }

  // v4 → v5: worldUnit + fractionDenominator; legacy 'ft' display → 'ft-in'
  // (geometry stays in previous world units — no scaling on migration)

  // Validate host relationships — drop orphaned doors/windows with warning via filter
  const wallIds = new Set(
    entities.filter((e) => e.type === 'wall').map((e) => e.id),
  );
  let nextEntities = entities.filter((e) => {
    if (e.type === 'door' || e.type === 'window') {
      return wallIds.has(e.geometry.hostWallId);
    }
    return true;
  });
  // Drop rooms whose boundary walls are missing
  nextEntities = nextEntities.filter((e) => {
    if (e.type !== 'room') return true;
    return (
      e.geometry.wallIds.length >= 3 &&
      e.geometry.wallIds.every((id) => wallIds.has(id))
    );
  });

  const blockDefinitions = parseBlockDefinitions(fileSchema, d.blockDefinitions);
  assertBlockReferences(nextEntities, blockDefinitions);

  const settingsRaw = (d.settings ?? {}) as Record<string, unknown>;
  const dimStyleRaw =
    settingsRaw.dimensionStyle && typeof settingsRaw.dimensionStyle === 'object'
      ? (settingsRaw.dimensionStyle as Record<string, unknown>)
      : {};
  const constructionRaw =
    settingsRaw.constructionDefaults &&
    typeof settingsRaw.constructionDefaults === 'object'
      ? (settingsRaw.constructionDefaults as Record<string, unknown>)
      : {};

  const doc: DrawingDocument = {
    schemaVersion: SCHEMA_VERSION,
    meta: {
      name: (d.meta as DrawingDocument['meta']).name,
      createdAt:
        typeof (d.meta as DrawingDocument['meta']).createdAt === 'string'
          ? (d.meta as DrawingDocument['meta']).createdAt
          : new Date().toISOString(),
      updatedAt:
        typeof (d.meta as DrawingDocument['meta']).updatedAt === 'string'
          ? (d.meta as DrawingDocument['meta']).updatedAt
          : new Date().toISOString(),
      appVersion:
        typeof (d.meta as DrawingDocument['meta']).appVersion === 'string'
          ? (d.meta as DrawingDocument['meta']).appVersion
          : '0.0.0',
    },
    settings: {
      worldUnit: (() => {
        const raw = settingsRaw.worldUnit;
        if (
          raw === 'ft' ||
          raw === 'in' ||
          raw === 'm' ||
          raw === 'cm' ||
          raw === 'mm'
        ) {
          return raw;
        }
        // Legacy: coordinates were stored in settings.units (ft meant foot world)
        const legacy = settingsRaw.units;
        if (legacy === 'ft' || legacy === 'ft-in') return 'ft';
        if (
          legacy === 'in' ||
          legacy === 'm' ||
          legacy === 'cm' ||
          legacy === 'mm'
        ) {
          return legacy;
        }
        return 'ft';
      })(),
      units: (() => {
        const raw = settingsRaw.units;
        if (
          raw === 'ft-in' ||
          raw === 'ft' ||
          raw === 'in' ||
          raw === 'm' ||
          raw === 'cm' ||
          raw === 'mm'
        ) {
          // Pre-v5 files used 'ft' for architectural feet-inches display
          if (fileSchema < 5 && raw === 'ft' && settingsRaw.worldUnit == null) {
            return 'ft-in';
          }
          return raw;
        }
        return 'ft-in';
      })(),
      precision:
        typeof settingsRaw.precision === 'number' ? settingsRaw.precision : 2,
      fractionDenominator:
        typeof settingsRaw.fractionDenominator === 'number' &&
        [1, 2, 4, 8, 16, 32].includes(settingsRaw.fractionDenominator)
          ? settingsRaw.fractionDenominator
          : 16,
      gridSize:
        typeof settingsRaw.gridSize === 'number' ? settingsRaw.gridSize : 1,
      showGrid:
        typeof settingsRaw.showGrid === 'boolean' ? settingsRaw.showGrid : true,
      snapToGrid:
        typeof settingsRaw.snapToGrid === 'boolean'
          ? settingsRaw.snapToGrid
          : true,
      trimMode:
        settingsRaw.trimMode === 'standard' || settingsRaw.trimMode === 'quick'
          ? settingsRaw.trimMode
          : 'quick',
      edgeMode:
        settingsRaw.edgeMode === 'extend' || settingsRaw.edgeMode === 'no-extend'
          ? settingsRaw.edgeMode
          : 'no-extend',
      projectMode:
        settingsRaw.projectMode === 'ucs' ||
        settingsRaw.projectMode === 'view' ||
        settingsRaw.projectMode === 'none'
          ? settingsRaw.projectMode
          : 'none',
      trimEraseUntrimmable:
        typeof settingsRaw.trimEraseUntrimmable === 'boolean'
          ? settingsRaw.trimEraseUntrimmable
          : false,
      filletRadius:
        typeof settingsRaw.filletRadius === 'number' &&
        Number.isFinite(settingsRaw.filletRadius) &&
        settingsRaw.filletRadius >= 0
          ? settingsRaw.filletRadius
          : 0,
      filletTrim:
        typeof settingsRaw.filletTrim === 'boolean'
          ? settingsRaw.filletTrim
          : true,
      chamferA:
        typeof settingsRaw.chamferA === 'number' &&
        Number.isFinite(settingsRaw.chamferA) &&
        settingsRaw.chamferA >= 0
          ? settingsRaw.chamferA
          : 0,
      chamferB:
        typeof settingsRaw.chamferB === 'number' &&
        Number.isFinite(settingsRaw.chamferB) &&
        settingsRaw.chamferB >= 0
          ? settingsRaw.chamferB
          : 0,
      chamferC:
        typeof settingsRaw.chamferC === 'number' &&
        Number.isFinite(settingsRaw.chamferC) &&
        settingsRaw.chamferC >= 0
          ? settingsRaw.chamferC
          : 0,
      chamferD:
        typeof settingsRaw.chamferD === 'number' &&
        Number.isFinite(settingsRaw.chamferD)
          ? settingsRaw.chamferD
          : 0,
      chamMode:
        settingsRaw.chamMode === 1 || settingsRaw.chamMode === 0
          ? settingsRaw.chamMode
          : 0,
      currentAppearance: parseCurrentAppearance(settingsRaw.currentAppearance),
      linetypeScale:
        typeof settingsRaw.linetypeScale === 'number' &&
        Number.isFinite(settingsRaw.linetypeScale)
          ? settingsRaw.linetypeScale
          : 1,
      showLineweights:
        typeof settingsRaw.showLineweights === 'boolean'
          ? settingsRaw.showLineweights
          : true,
      annotationScale: (() => {
        const raw =
          settingsRaw.annotationScale &&
          typeof settingsRaw.annotationScale === 'object'
            ? (settingsRaw.annotationScale as Record<string, unknown>)
            : {};
        return {
          ratio:
            typeof raw.ratio === 'number' && raw.ratio > 0 ? raw.ratio : 50,
          paperTextHeightMm:
            typeof raw.paperTextHeightMm === 'number' && raw.paperTextHeightMm > 0
              ? raw.paperTextHeightMm
              : 2.5,
          paperDimTextHeightMm:
            typeof raw.paperDimTextHeightMm === 'number' &&
            raw.paperDimTextHeightMm > 0
              ? raw.paperDimTextHeightMm
              : 2.5,
          paperArrowSizeMm:
            typeof raw.paperArrowSizeMm === 'number' && raw.paperArrowSizeMm > 0
              ? raw.paperArrowSizeMm
              : 2.0,
          annotativeByDefault:
            typeof raw.annotativeByDefault === 'boolean'
              ? raw.annotativeByDefault
              : true,
        };
      })(),
      dimensionStyle: {
        textHeight:
          typeof dimStyleRaw.textHeight === 'number'
            ? dimStyleRaw.textHeight
            : DEFAULT_DIMENSION_STYLE.textHeight,
        arrowSize:
          typeof dimStyleRaw.arrowSize === 'number'
            ? dimStyleRaw.arrowSize
            : DEFAULT_DIMENSION_STYLE.arrowSize,
        precision:
          typeof dimStyleRaw.precision === 'number'
            ? dimStyleRaw.precision
            : DEFAULT_DIMENSION_STYLE.precision,
        extensionGap:
          typeof dimStyleRaw.extensionGap === 'number'
            ? dimStyleRaw.extensionGap
            : DEFAULT_DIMENSION_STYLE.extensionGap,
        extensionBeyond:
          typeof dimStyleRaw.extensionBeyond === 'number'
            ? dimStyleRaw.extensionBeyond
            : DEFAULT_DIMENSION_STYLE.extensionBeyond,
      },
      drawingUnits: normalizeDrawingUnits(settingsRaw.drawingUnits),
      dimensionStyles: [],
      activeDimensionStyleName: 'Standard',
      constructionDefaults: {
        wallThickness:
          typeof constructionRaw.wallThickness === 'number'
            ? constructionRaw.wallThickness
            : DEFAULT_CONSTRUCTION.wallThickness,
        wallHeight:
          typeof constructionRaw.wallHeight === 'number'
            ? constructionRaw.wallHeight
            : DEFAULT_CONSTRUCTION.wallHeight,
        doorWidth:
          typeof constructionRaw.doorWidth === 'number'
            ? constructionRaw.doorWidth
            : DEFAULT_CONSTRUCTION.doorWidth,
        doorHeight:
          typeof constructionRaw.doorHeight === 'number'
            ? constructionRaw.doorHeight
            : DEFAULT_CONSTRUCTION.doorHeight,
        windowWidth:
          typeof constructionRaw.windowWidth === 'number'
            ? constructionRaw.windowWidth
            : DEFAULT_CONSTRUCTION.windowWidth,
        windowHeight:
          typeof constructionRaw.windowHeight === 'number'
            ? constructionRaw.windowHeight
            : DEFAULT_CONSTRUCTION.windowHeight,
        windowSill:
          typeof constructionRaw.windowSill === 'number'
            ? constructionRaw.windowSill
            : DEFAULT_CONSTRUCTION.windowSill,
      },
    },
    layers: nextLayers,
    currentLayerId,
    entities: nextEntities,
    blockDefinitions,
    layouts: parseLayouts(d.layouts, fileSchema),
    activeLayoutId: parseActiveLayoutId(d.activeLayoutId, d.layouts),
    selection: [],
  };

  // v9 → v10: ensure AutoCAD-style drawingUnits + named DIMSTYLE table.
  // Existing geometry and legacy dimensionStyle sizes are preserved.
  const migratedDims = migrateDimensionStylesFromLegacy(
    doc.settings.dimensionStyle,
    settingsRaw.dimensionStyles,
    settingsRaw.activeDimensionStyleName,
  );
  doc.settings.dimensionStyles = migratedDims.dimensionStyles;
  doc.settings.activeDimensionStyleName = migratedDims.activeDimensionStyleName;
  doc.settings.dimensionStyle = migratedDims.dimensionStyle;

  if (!settingsRaw.drawingUnits || typeof settingsRaw.drawingUnits !== 'object') {
    doc.settings.drawingUnits = drawingUnitsFromLegacy({
      units: doc.settings.units,
      precision: doc.settings.precision,
      fractionDenominator: doc.settings.fractionDenominator,
      worldUnit: doc.settings.worldUnit,
    });
  } else {
    doc.settings.drawingUnits = normalizeDrawingUnits(settingsRaw.drawingUnits);
  }

  return doc;
}

function parsePageSettings(raw: unknown): PageSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const paperSize =
    r.paperSize === 'A0' ||
    r.paperSize === 'A1' ||
    r.paperSize === 'A2' ||
    r.paperSize === 'A3' ||
    r.paperSize === 'A4'
      ? r.paperSize
      : 'A4';
  return {
    paperSize,
    orientation: r.orientation === 'portrait' ? 'portrait' : 'landscape',
    units: r.units === 'inch' ? 'inch' : 'mm',
    margin:
      typeof r.margin === 'number' && Number.isFinite(r.margin) && r.margin >= 0
        ? r.margin
        : 10,
  };
}

function parseViewport(raw: unknown, index: number): LayoutViewport {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const overrides =
    r.layerVisibilityOverrides && typeof r.layerVisibilityOverrides === 'object'
      ? (r.layerVisibilityOverrides as Record<string, boolean>)
      : {};
  return {
    id: typeof r.id === 'string' ? r.id : `vp-migrated-${index}`,
    x: typeof r.x === 'number' ? r.x : 25,
    y: typeof r.y === 'number' ? r.y : 25,
    width: typeof r.width === 'number' && r.width > 0 ? r.width : 200,
    height: typeof r.height === 'number' && r.height > 0 ? r.height : 140,
    modelCenterX: typeof r.modelCenterX === 'number' ? r.modelCenterX : 0,
    modelCenterY: typeof r.modelCenterY === 'number' ? r.modelCenterY : 0,
    scale:
      typeof r.scale === 'number' && Number.isFinite(r.scale) && r.scale > 0
        ? r.scale
        : 0.05,
    rotation: typeof r.rotation === 'number' ? r.rotation : 0,
    locked: r.locked === true,
    visible: r.visible !== false,
    label: typeof r.label === 'string' ? r.label : undefined,
    scaleLabel: typeof r.scaleLabel === 'string' ? r.scaleLabel : undefined,
    showLabel: r.showLabel === true,
    layerVisibilityOverrides: overrides,
  };
}

function parseSheetInfo(raw: unknown): import('@ratecad/core').SheetInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    project: typeof r.project === 'string' ? r.project : 'PROJECT',
    drawingTitle:
      typeof r.drawingTitle === 'string' ? r.drawingTitle : 'DRAWING TITLE',
    drawingNo: typeof r.drawingNo === 'string' ? r.drawingNo : 'A-101',
    scale: typeof r.scale === 'string' ? r.scale : '1:50',
    date: typeof r.date === 'string' ? r.date : '',
    drawnBy: typeof r.drawnBy === 'string' ? r.drawnBy : '',
    checkedBy: typeof r.checkedBy === 'string' ? r.checkedBy : '',
    revision: typeof r.revision === 'string' ? r.revision : '0',
  };
}

function parseTitleBlock(
  raw: unknown,
): import('@ratecad/core').TitleBlock | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    templateId:
      typeof r.templateId === 'string' ? r.templateId : 'default-professional',
    enabled: r.enabled === true,
    x: typeof r.x === 'number' ? r.x : 0,
    y: typeof r.y === 'number' ? r.y : 0,
    width: typeof r.width === 'number' ? r.width : 100,
    height: typeof r.height === 'number' ? r.height : 40,
  };
}

function parsePaperCamera(
  raw: unknown,
): import('@ratecad/core').PaperCameraState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    offsetX: typeof r.offsetX === 'number' ? r.offsetX : 0,
    offsetY: typeof r.offsetY === 'number' ? r.offsetY : 0,
    zoom:
      typeof r.zoom === 'number' && r.zoom > 0 ? r.zoom : 1,
  };
}

function parseLayouts(raw: unknown, fileSchema: number): Layout[] {
  if (fileSchema < 7 || !Array.isArray(raw) || raw.length === 0) {
    return [createDefaultLayout('Layout1')];
  }
  const layouts: Layout[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const r = raw[i] as Record<string, unknown>;
    if (!r || typeof r !== 'object') continue;
    const pageSettings = parsePageSettings(r.pageSettings);
    const viewportsRaw = Array.isArray(r.viewports) ? r.viewports : [];
    let viewports = viewportsRaw.map((v, vi) => parseViewport(v, vi));
    if (viewports.length === 0) {
      viewports = [createDefaultLayout().viewports[0]!];
    }
    const paperRaw = Array.isArray(r.paperSpaceEntities)
      ? r.paperSpaceEntities
      : [];
    const paperSpaceEntities: Entity[] = [];
    for (let pi = 0; pi < paperRaw.length; pi += 1) {
      const paperItem = paperRaw[pi];
      if (
        paperItem &&
        typeof paperItem === 'object' &&
        (paperItem as { type?: unknown }).type === 'block'
      ) {
        throw new RatecadParseError(
          'Block references cannot be stored in paper space',
        );
      }
      try {
        paperSpaceEntities.push(assertEntity(paperRaw[pi], pi));
      } catch {
        // Skip invalid paper entities on migration
      }
    }
    layouts.push({
      id: typeof r.id === 'string' ? r.id : `layout-migrated-${i + 1}`,
      name:
        typeof r.name === 'string' && r.name.trim()
          ? r.name.trim()
          : `Layout${i + 1}`,
      pageSettings,
      paperSpaceEntities,
      viewports,
      sheetInfo: parseSheetInfo(r.sheetInfo),
      titleBlock: parseTitleBlock(r.titleBlock),
      paperCamera: parsePaperCamera(r.paperCamera),
    });
  }
  if (layouts.length === 0) return [createDefaultLayout('Layout1')];
  // Ensure unique names
  const seen = new Set<string>();
  for (const layout of layouts) {
    let name = layout.name;
    let n = 2;
    while (seen.has(name.toLowerCase())) {
      name = `${layout.name}_${n}`;
      n += 1;
    }
    layout.name = name;
    seen.add(name.toLowerCase());
  }
  return layouts;
}

function parseActiveLayoutId(
  raw: unknown,
  layoutsRaw: unknown,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return null;
  if (!Array.isArray(layoutsRaw)) return null;
  const ids = new Set(
    layoutsRaw
      .filter((l): l is { id?: string } => !!l && typeof l === 'object')
      .map((l) => l.id)
      .filter((id): id is string => typeof id === 'string'),
  );
  return ids.has(raw) ? raw : null;
}

export function serializeDocument(doc: DrawingDocument): string {
  const file: RatecadFile = {
    format: 'ratecad',
    schemaVersion: doc.schemaVersion,
    document: {
      schemaVersion: doc.schemaVersion,
      meta: doc.meta,
      settings: doc.settings,
      layers: doc.layers,
      currentLayerId: doc.currentLayerId,
      entities: doc.entities,
      blockDefinitions: doc.blockDefinitions ?? [],
      layouts: doc.layouts ?? [createDefaultLayout('Layout1')],
      activeLayoutId: doc.activeLayoutId ?? null,
    },
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export function parseDocument(text: string): DrawingDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RatecadParseError('File is not valid JSON');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new RatecadParseError('Invalid RateCAD file structure');
  }

  const file = parsed as Partial<RatecadFile>;
  if (file.format !== 'ratecad') {
    throw new RatecadParseError('Not a RateCAD file (missing format: ratecad)');
  }
  if (typeof file.schemaVersion !== 'number') {
    throw new RatecadParseError('Missing schemaVersion');
  }
  if (file.schemaVersion > SCHEMA_VERSION) {
    throw new RatecadParseError(
      `Unsupported schema version ${file.schemaVersion} (app supports ${SCHEMA_VERSION})`,
    );
  }
  if (!file.document || typeof file.document !== 'object') {
    throw new RatecadParseError('Missing document payload');
  }

  const d = file.document as Partial<DrawingDocument> & Record<string, unknown>;
  if (!d.meta || typeof d.meta !== 'object' || typeof d.meta.name !== 'string') {
    throw new RatecadParseError('Invalid document meta');
  }
  if (!d.settings || typeof d.settings !== 'object') {
    throw new RatecadParseError('Invalid document settings');
  }
  if (!Array.isArray(d.layers) || d.layers.length === 0) {
    throw new RatecadParseError('Document must contain at least one layer');
  }
  if (!Array.isArray(d.entities)) {
    throw new RatecadParseError('Document entities must be an array');
  }

  const layers = d.layers.map(assertLayer);
  const entities = d.entities.map(assertEntity);
  return migrateDocument(file.schemaVersion, d, layers, entities);
}

export function tryParseDocument(
  text: string,
): { ok: true; document: DrawingDocument } | { ok: false; error: string } {
  try {
    return { ok: true, document: parseDocument(text) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unknown parse error',
    };
  }
}
