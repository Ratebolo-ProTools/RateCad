import type { AppearanceProperties, CurrentAppearance } from './appearance.js';
import type { AnnotationScaleSettings } from './annotationScale.js';
import type { Layout, LayoutId, WorkspaceMode } from './layout.js';
import type { DrawingUnitsSettings } from './drawingUnits.js';
import type { DimensionStyleDefinition } from './dimensionStyles.js';

export type { AppearanceProperties, CurrentAppearance } from './appearance.js';
export type { AnnotationScaleSettings } from './annotationScale.js';
export type {
  Layout,
  LayoutId,
  LayoutViewport,
  PageOrientation,
  PageSettings,
  PageUnit,
  PaperSizeId,
  ViewportId,
  WorkspaceMode,
} from './layout.js';
export type {
  AngularUnitFormat,
  DrawingUnitsSettings,
  InsertionUnit,
  LinearUnitFormat,
} from './drawingUnits.js';
export type {
  DimensionStyleDefinition,
  DimensionStyleId,
  DimAlternateUnits,
  DimFitSettings,
  DimLineSettings,
  DimPrimaryUnits,
  DimSymbolsSettings,
  DimTextSettings,
  DimToleranceSettings,
} from './dimensionStyles.js';

export type EntityId = string;
export type LayerId = string;

export type LengthUnit = 'ft' | 'ft-in' | 'in' | 'm' | 'cm' | 'mm';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Layer {
  id: LayerId;
  name: string;
  /** Explicit layer color (hex). Used when entity color is ByLayer. */
  color: string;
  /** Named linetype id (Continuous, Dashed, …). */
  linetype: string;
  /** Lineweight in millimetres. */
  lineweight: number;
  /** 0 = opaque, 100 = fully transparent. */
  transparency: number;
  visible: boolean;
  locked: boolean;
}

export interface EntityBase {
  id: EntityId;
  layerId: LayerId;
  visible: boolean;
  locked: boolean;
  metadata?: Record<string, unknown>;
}

export interface LineEntity extends EntityBase {
  type: 'line';
  geometry: {
    start: Vec2;
    end: Vec2;
  };
  properties: AppearanceProperties;
}

export interface RectangleEntity extends EntityBase {
  type: 'rectangle';
  geometry: {
    corner1: Vec2;
    corner2: Vec2;
  };
  properties: AppearanceProperties;
}

export interface CircleEntity extends EntityBase {
  type: 'circle';
  geometry: {
    center: Vec2;
    radius: number;
  };
  properties: AppearanceProperties;
}

/**
 * Exact circular arc. Angles are radians, 0 at +X, positive counterclockwise.
 * The stored curve is the counterclockwise sweep from startAngle to endAngle.
 */
export interface ArcEntity extends EntityBase {
  type: 'arc';
  geometry: {
    center: Vec2;
    radius: number;
    startAngle: number;
    endAngle: number;
  };
  properties: AppearanceProperties;
}

/** Ordered polyline — one structured entity, not unrelated lines. */
export interface PolylineEntity extends EntityBase {
  type: 'polyline';
  geometry: {
    vertices: Vec2[];
    closed: boolean;
  };
  properties: AppearanceProperties;
}

export type DimensionKind =
  | 'horizontal'
  | 'vertical'
  | 'aligned'
  | 'angular'
  | 'radius'
  | 'diameter'
  | 'arc-length';

/**
 * Structured dimension — measurement is always derived from geometry.
 * Offset controls dimension-line placement (world units along the
 * perpendicular from the measured geometry midpoint).
 *
 * kind:
 *  - horizontal / vertical / aligned → linear (start–end)
 *  - radius / diameter → start = center, end = rim point
 *  - angular → start/end are points on the rays, vertex is the corner
 *  - arc-length → start/end are the arc endpoints, vertex is the center,
 *    and metadata.sweepRadians is the exact counterclockwise sweep
 */
export interface DimensionEntity extends EntityBase {
  type: 'dimension';
  geometry: {
    kind: DimensionKind;
    start: Vec2;
    end: Vec2;
    /** Signed offset distance from measured geometry to dimension line. */
    offset: number;
    /** Optional text shift along the dimension line (0 = centered). */
    textOffset?: number;
    /**
     * Angular dimensions: third point (vertex). When omitted, vertex is
     * inferred as the intersection / start point.
     */
    vertex?: Vec2;
  };
  properties: AppearanceProperties & {
    textHeight?: number;
    arrowSize?: number;
    precision?: number;
  };
}

export type MTextAttachment =
  | 'TL'
  | 'TC'
  | 'TR'
  | 'ML'
  | 'MC'
  | 'MR'
  | 'BL'
  | 'BC'
  | 'BR';

export type MTextAlign = 'left' | 'center' | 'right' | 'justify' | 'distribute';

/** One formatted run. This is the stored text, not HTML. */
export interface MTextSpan {
  text: string;
  fontFamily?: string;
  /** Drawing units. Omitted spans use the object height. */
  height?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  overline?: boolean;
  strikethrough?: boolean;
  color?: string;
  /** Character width scale. 1 is the font's natural width. */
  widthFactor?: number;
  /** Extra space, in drawing units, inserted after each character. */
  tracking?: number;
  baseline?: 'normal' | 'super' | 'sub';
}

export interface MTextParagraph {
  align?: MTextAlign;
  /** Multiple of the line height. */
  lineSpacing?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  indent?: number;
  firstLineIndent?: number;
  tabs?: number[];
  list?: 'none' | 'bullet' | 'number';
  spans: MTextSpan[];
}

export interface MTextBody {
  paragraphs: MTextParagraph[];
}

export interface TextEntity extends EntityBase {
  type: 'text';
  geometry: {
    position: Vec2;
    content: string;
    height: number;
    rotation: number;
    /** Horizontal alignment foundation (Paper Space / Model). */
    alignment?: 'left' | 'center' | 'right';
    /**
     * Present on multiline text. The boundary width in drawing units.
     * Wrapping uses this width. It does not stretch the glyphs.
     */
    width?: number;
    /** Which point of the boundary `position` is attached to. */
    attachment?: MTextAttachment;
    /** Structured paragraphs. Plain `content` stays in sync for older readers. */
    body?: MTextBody;
  };
  properties: AppearanceProperties;
}

export interface LeaderEntity extends EntityBase {
  type: 'leader';
  geometry: {
    /** Tip of the arrow (callout point). */
    arrow: Vec2;
    /** Landing / elbow points ending at text anchor. */
    vertices: Vec2[];
    content: string;
    textHeight: number;
  };
  properties: AppearanceProperties & {
    arrowSize?: number;
  };
}

export type WallJustification = 'center' | 'left' | 'right';

/**
 * Semantic wall — reference line + thickness/height are source of truth.
 * Plan geometry is derived, not stored as boundary lines.
 */
export interface WallEntity extends EntityBase {
  type: 'wall';
  geometry: {
    start: Vec2;
    end: Vec2;
    /** Wall thickness in document world units. */
    thickness: number;
    /** Wall height (elevation) in document world units. */
    height: number;
    justification: WallJustification;
  };
  properties: AppearanceProperties & {
    material?: string;
    wallType?: string;
  };
}

export type DoorSwing = 'left' | 'right';

/**
 * Hosted door — position is parametric along the host wall [0,1].
 * World placement is always derived from the host WallEntity.
 */
export interface DoorEntity extends EntityBase {
  type: 'door';
  geometry: {
    hostWallId: EntityId;
    /** Parametric center position along host wall, clamped [0,1]. */
    position: number;
    width: number;
    height: number;
    swing: DoorSwing;
    /** Opening angle in radians (typically π/2). */
    swingAngle: number;
  };
  properties: AppearanceProperties & {
    doorType?: string;
  };
}

/**
 * Hosted window — position is parametric along the host wall [0,1].
 */
export interface WindowEntity extends EntityBase {
  type: 'window';
  geometry: {
    hostWallId: EntityId;
    position: number;
    width: number;
    height: number;
    sillHeight: number;
  };
  properties: AppearanceProperties & {
    windowType?: string;
  };
}

export type WallDir = 'forward' | 'reverse';

/**
 * Semantic room — bounded by WallEntity IDs (walls remain geometry source of truth).
 * polygon/area are derived caches, recalculated when boundary walls change.
 */
export interface RoomEntity extends EntityBase {
  type: 'room';
  geometry: {
    /** Ordered wall IDs forming a closed loop. */
    wallIds: EntityId[];
    /** Direction of each wall along the loop (forward = start→end). */
    wallDirs: WallDir[];
    /** Derived closed polygon (first point not repeated). */
    polygon: Vec2[];
    /** Label anchor in world units. */
    labelPosition: Vec2;
    /** Area in document world square units (derived). */
    area: number;
  };
  properties: AppearanceProperties & {
    name: string;
    roomType?: string;
  };
}

export type BlockDefinitionId = string;

/** Geometry that may be stored inside a block definition. */
export type BlockContentEntity =
  | LineEntity
  | RectangleEntity
  | CircleEntity
  | PolylineEntity
  | TextEntity
  | LeaderEntity;

/**
 * Reusable local-coordinate geometry shared by every reference.
 * Content points are relative to `basePoint` (the creation base, stored as the local origin).
 */
export interface BlockDefinition {
  id: BlockDefinitionId;
  /** Unique among definitions. Compared case-insensitively. */
  name: string;
  basePoint: Vec2;
  entities: BlockContentEntity[];
}

export interface BlockReferenceEntity extends EntityBase {
  type: 'block';
  geometry: {
    definitionId: BlockDefinitionId;
    /** World insertion point. */
    position: Vec2;
    scaleX: number;
    scaleY: number;
    /** Radians, counterclockwise from +X. */
    rotation: number;
  };
  properties: AppearanceProperties;
}

export type Entity =
  | LineEntity
  | RectangleEntity
  | CircleEntity
  | ArcEntity
  | PolylineEntity
  | DimensionEntity
  | TextEntity
  | LeaderEntity
  | WallEntity
  | DoorEntity
  | WindowEntity
  | RoomEntity
  | BlockReferenceEntity;
export type EntityType = Entity['type'];

/**
 * Legacy flat dimension style snapshot (active style sizes).
 * Prefer `dimensionStyles` + `activeDimensionStyleName` for full DIMSTYLE data.
 */
export interface DimensionStyle {
  textHeight: number;
  arrowSize: number;
  precision: number;
  extensionGap: number;
  extensionBeyond: number;
}

/** Default construction sizes in document world units (typically feet). */
export interface ConstructionDefaults {
  wallThickness: number;
  wallHeight: number;
  doorWidth: number;
  doorHeight: number;
  windowWidth: number;
  windowHeight: number;
  windowSill: number;
}

export interface DrawingSettings {
  /**
   * Canonical storage unit for all coordinates/lengths in this document.
   * Changing display `units` / drawingUnits must NOT change geometry or worldUnit.
   */
  worldUnit: LengthUnit;
  /**
   * AutoCAD-style UNITS settings (LUNITS / AUNITS / INSUNITS).
   * Source of truth for coordinate/distance/angle display formatting.
   * Does not control dimension text (DIMSTYLE).
   */
  drawingUnits: DrawingUnitsSettings;
  /**
   * Legacy linear display unit (formatting only) — kept in sync with drawingUnits.
   */
  units: LengthUnit;
  /** Decimal display precision (0–4) — synced from drawingUnits.linearPrecision. */
  precision: number;
  /**
   * Architectural fractional-inch denominator when units is `ft-in`
   * (1 | 2 | 4 | 8 | 16 | 32) — synced from drawingUnits.
   */
  fractionDenominator: number;
  gridSize: number;
  /** When false, the drafting grid is hidden (display only). */
  showGrid: boolean;
  /** Master snap toggle (grid snap). Distinct from object snap when added later. */
  snapToGrid: boolean;
  /** Named dimension styles (DIMSTYLE). */
  dimensionStyles: DimensionStyleDefinition[];
  /** Active dimension style name. */
  activeDimensionStyleName: string;
  /**
   * Legacy flat snapshot of the active dim style sizes (compat / quick access).
   * Kept in sync when the active style changes.
   */
  dimensionStyle: DimensionStyle;
  constructionDefaults: ConstructionDefaults;
  /** TRIM / EXTEND default mode (Quick = all objects as cutters). */
  trimMode: 'quick' | 'standard';
  /** EDGEMODE: whether natural extensions of cutting edges count. */
  edgeMode: 'extend' | 'no-extend';
  /** Projection mode for TRIM/EXTEND (2D uses none). */
  projectMode: 'none' | 'ucs' | 'view';
  /**
   * When true in Quick mode, untrimmable picks may be erased (AutoCAD-like).
   * Default false — RateCAD requires explicit Erase option instead.
   */
  trimEraseUntrimmable: boolean;
  /** Current FILLET radius in world units (does not affect existing fillets). */
  filletRadius: number;
  /**
   * Shared FILLET/CHAMFER trim mode (RateCAD TRIMMODE equivalent).
   * When true, trim/extend sources to fillet arc or chamfer line endpoints.
   */
  filletTrim: boolean;
  /** CHAMFERA — first chamfer distance for Distance method (world units). */
  chamferA: number;
  /** CHAMFERB — second chamfer distance for Distance method (world units). */
  chamferB: number;
  /** CHAMFERC — first distance for Angle method (world units). */
  chamferC: number;
  /** CHAMFERD — chamfer angle in degrees for Angle method. */
  chamferD: number;
  /** CHAMMODE — 0 = Distance method, 1 = Angle method. */
  chamMode: 0 | 1;
  /** Current (default) appearance for newly created objects. */
  currentAppearance: CurrentAppearance;
  /** Global linetype scale multiplier (model space). */
  linetypeScale: number;
  /** Display setting — when false, draw thin strokes regardless of lineweight. */
  showLineweights: boolean;
  /**
   * Annotation scale foundation for Model Space annotative text/dim/leader.
   * Paper Space annotations ignore this and use paper-unit sizes.
   */
  annotationScale: AnnotationScaleSettings;
}

export interface DrawingMeta {
  name: string;
  createdAt: string;
  updatedAt: string;
  appVersion: string;
}

export interface DrawingDocument {
  schemaVersion: number;
  meta: DrawingMeta;
  settings: DrawingSettings;
  layers: Layer[];
  /** Layer used for newly created entities. */
  currentLayerId: LayerId;
  /**
   * Model Space entities — the sole source of construction/model geometry.
   * Layouts reference this via viewports; they never duplicate these entities.
   */
  entities: Entity[];
  /**
   * Reusable block definitions. References in `entities` share these by id.
   * Definitions are not drawn as loose model-space objects.
   */
  blockDefinitions: BlockDefinition[];
  /**
   * Paper Space layouts (sheets). Always at least Layout1 after migration.
   * Model tab is not a layout — it is represented by activeLayoutId === null.
   */
  layouts: Layout[];
  /**
   * Active layout tab. `null` means the MODEL tab (Model Space).
   * Persisted so reopen restores the last layout tab when appropriate.
   */
  activeLayoutId: LayoutId | null;
  /**
   * Session workspace mode. Prefer App/session ownership; may be present
   * when serializing session snapshots. Not required in .ratecad files.
   */
  workspaceMode?: WorkspaceMode;
  /** Session selection — not required in persisted files */
  selection: EntityId[];
}

export const DEFAULT_LAYER_ID = 'layer-0' as LayerId;
export const WALLS_LAYER_ID = 'layer-walls' as LayerId;
export const DOORS_LAYER_ID = 'layer-doors' as LayerId;
export const WINDOWS_LAYER_ID = 'layer-windows' as LayerId;
export const ROOMS_LAYER_ID = 'layer-rooms' as LayerId;

export const SCHEMA_VERSION = 12;
export const APP_VERSION = '0.10.0';

export const DEFAULT_DIMENSION_STYLE: DimensionStyle = {
  textHeight: 0.35,
  arrowSize: 0.25,
  precision: 2,
  extensionGap: 0.1,
  extensionBeyond: 0.15,
};

/** Defaults assume feet as document units (9" wall, 8' height, 3' door, etc.). */
export const DEFAULT_CONSTRUCTION: ConstructionDefaults = {
  wallThickness: 0.75,
  wallHeight: 8,
  doorWidth: 3,
  doorHeight: 7,
  windowWidth: 3,
  windowHeight: 4,
  windowSill: 3,
};
