export {
  TAU,
  angleOf,
  angleOnArc,
  arcEndpoints,
  arcExtremePoints,
  ccwSweep,
  dedupeAngles,
  intersectCircles,
  normalizeAngle,
  pointOnArc,
  pointOnCircle,
} from './arc.js';

export type {
  ArcConstructionMode,
  ArcSolveErr,
  ArcSolveOk,
  ArcSolveResult,
} from './arcSolver.js';
export {
  ARC_COLLINEAR_TOL,
  ARC_MATH_TOL,
  midOnCcwSweep,
  packArcGeometry,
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
  sweepDegrees,
} from './arcSolver.js';

export type { AABB, Vec2 } from './math.js';
export {
  aabbFromPoints,
  add,
  distance,
  formatLength,
  midpoint,
  pointInAABB,
  pointNearCircle,
  pointNearSegment,
  scale,
  snapToGrid,
  sub,
  vec2,
} from './math.js';

export type { SnapCandidate, SnapKind, SnapOptions, SnapResult } from './snap.js';
export {
  collectSnapCandidates,
  resolveSnap,
  resolveSnapCycle,
  snapCandidatesInAperture,
} from './snap.js';

export type {
  DirectionConstraintKind,
  DirectionConstraintResult,
  OrthoTrackingOptions,
  PolarTrackingOptions,
} from './polarTracking.js';
export {
  PolarTrackingEngine,
  applyDirectionConstraint,
  buildPolarAngles,
  nearestPolarAngle,
} from './polarTracking.js';

export type { GripEditTarget } from './transform.js';
export {
  applyGripEdit,
  cloneEntityWithNewId,
  dimensionLayout,
  isFiniteVec2,
  offsetFromPlacement,
  translateEntity,
  translatePoint,
  validateEntityGeometry,
  vecDelta,
} from './transform.js';

export type {
  DefiningPoint,
  StretchApplyErr,
  StretchApplyOk,
  StretchApplyResult,
  StretchClassification,
  StretchPointKey,
  StretchRegion,
  StretchTarget,
  StretchTargetMode,
} from './stretchEngine.js';
export {
  STRETCH_POINT_TOL,
  accumulateRegionTargets,
  accumulateWindowTargets,
  applyStretch,
  classifyEntityForStretch,
  entityIntersectsStretchRegion,
  getDefiningPoints,
  isZeroDisplacement,
  markWholeObjectTargets,
  mergeStretchTarget,
  normalizeRect,
  pointInStretchRegion,
  rectangleCorners,
  removeStretchTargets,
  stretchChangedEntities,
  validateCrossingPolygon,
} from './stretchEngine.js';

export type {
  DimensionDraft,
  HoverMeasurement,
  LinearDimMode,
  LinearTarget,
  ModelDimensionBinding,
  RadialTarget,
} from './dimensionEngine.js';
export {
  OBJECT_HIT_TOLERANCE,
  angularDraft,
  arcLengthMeasurement,
  chooseLinearKind,
  describeHover,
  dimensionAnnotationText,
  dimensionMeasuredValue,
  linearDimensionDraft,
  linearEdges,
  nearestLinearTarget,
  nearestRadialTarget,
  radialDimensionDraft,
  refreshModelSpaceDimensions,
  threePointAngle,
} from './dimensionEngine.js';

export type {
  ArcPolylineMeta,
  ArcMetaMapOptions,
  NativeArcDrawnMeta,
} from './arcMetadata.js';
export {
  arcMetaConsistentWithVertices,
  arcMetaTolerance,
  nativeArcDrawnConsistent,
  normalizeAngleRad,
  readArcPolylineMeta,
  readNativeArcDrawn,
  stripArcPolylineMeta,
  stripNativeArcDrawn,
  syncArcPolylineMetadata,
  syncNativeArcDrawnMetadata,
} from './arcMetadata.js';

export {
  formatAngleDegrees,
  formatLengthInUnits,
  measuredAngleDeg,
  measuredLength,
} from './units.js';

export type {
  DecimalPrecision,
  FractionDenominator,
  ParsedLength,
} from './unitEngine.js';
export {
  DECIMAL_PRECISIONS,
  FRACTION_DENOMINATORS,
  LENGTH_UNIT_LABELS,
  MM_PER,
  SUPPORTED_LENGTH_UNITS,
  convertArea,
  convertLength,
  convertVolume,
  displayToWorld,
  formatArchitecturalFeet,
  formatLengthValue,
  formatWorldArea,
  formatWorldLength,
  formatWorldVolume,
  fromMillimeters,
  normalizeLengthUnit,
  parseArchitecturalLength,
  parseLength,
  resolveUnitAlias,
  suggestedGridSize,
  toMillimeters,
  worldToDisplay,
} from './unitEngine.js';

export {
  formatAngleByDrawingUnits,
  formatLinearByFormat,
  formatWorldByDrawingUnits,
  roundTo,
} from './drawingUnitFormat.js';

export {
  dimConversionMultiplier,
  formatDimensionLength,
  formatDimensionTolerance,
} from './dimStyleFormat.js';
export type { FormatDimensionOptions } from './dimStyleFormat.js';

export {
  AreaMeasurementEngine,
  areaMeasurementEngine,
  formatAreaMeasurement,
  toAreaMeasurement,
} from './areaMeasurementEngine.js';
export type {
  AreaMeasurement,
  AreaMeasurementDisplay,
} from './areaMeasurementEngine.js';

export type { OpeningLayout, WallLayout } from './construction.js';
export {
  clampHostedPosition,
  convertToWorld,
  doorLayout,
  parseLengthInput,
  pointAlongWall,
  projectOntoWall,
  validateDoorGeometry,
  validateWallGeometry,
  validateWindowGeometry,
  wallDirection,
  wallLayout,
  wallLength,
  wallNormal,
  wallOutlineSegments,
  windowLayout,
} from './construction.js';

export type { DetectedLoop, RoomDetectionError, RoomDetectionResult } from './rooms.js';
export {
  detectClosedLoops,
  findAffectedRoomsForWall,
  findDoorsForRoom,
  findLoopAtPoint,
  findRoomById,
  findRooms,
  findRoomsContainingPoint,
  findRoomsForDoor,
  findRoomsForWindow,
  findWallsForRoom,
  findWindowsForRoom,
  formatAreaInUnits,
  formatRoomLabelLines,
  joinToleranceForWalls,
  pointInPolygon,
  polygonAABBSize,
  polygonArea,
  polygonCentroid,
  polygonSignedArea,
  recalculateAffectedRooms,
  recalculateRoomFromDocument,
  rebuildRoomGeometry,
  validateRoomGeometry,
} from './rooms.js';

export {
  angleBetween,
  closestPointOnSegment,
  cross,
  degreesToRadians,
  dot,
  intersectLineCircle,
  intersectRaySegment,
  intersectSegmentCircle,
  intersectSegments,
  leftNormal,
  normalize,
  pointOnSegment,
  projectParam,
  radiansToDegrees,
  reflectPoint,
  rotatePoint,
  scalePoint,
} from './intersect.js';

export type { ModifyResult, OffsetSide, RectangleBounds } from './cadOps.js';
export {
  entitySegments,
  extendEntity,
  extendLineEntity,
  extendPolylineEntity,
  mirrorEntity,
  classifyClosedPolylineOffsetSide,
  classifyRectangleOffsetSide,
  closedPolylineBoundaryDistance,
  offsetEntity,
  offsetLineEntity,
  offsetPolylineEntity,
  offsetRectangleEntity,
  offsetCircleEntity,
  offsetArcEntity,
  offsetSidePoint,
  rectangleBoundaryDistance,
  rectangleBounds,
  parseAngleDegrees,
  parsePositiveScale,
  rotateEntity,
  scaleEntity,
  trimEntity,
  trimLineEntity,
  trimPolylineEntity,
  trimRemovalPreview,
} from './cadOps.js';

export type {
  OffsetComputeResult,
  OffsetDiagnostics,
  OffsetGapType,
  OffsetLayerPolicy,
  OffsetMode,
  OffsetRequest,
} from './offsetEngine.js';
export {
  OFFSET_MITER_LIMIT,
  computeOffset,
  isSupportedOffsetSource,
  offsetEntityEnhanced,
  offsetWallEntity,
  resolveThroughDistance,
  signedLineDistance,
} from './offsetEngine.js';

export type {
  CurveInterval,
  EdgeMode,
  ProjectMode,
  TrimExtendOperation,
  TrimExtendOptions,
  TrimMode,
  TrimPick,
} from './trimExtendEngine.js';
export type {
  OpenSegmentExtendPlan,
  PolylineExtendPlan,
} from './trimExtendEngine.js';
export {
  applyTrimExtend,
  buildIntervals,
  canExtendEntity,
  canTrimEntity,
  collectIntersectionsOnSegment,
  collectIntersectionsWithCutters,
  crossingTrimPick,
  cuttingSegments,
  defaultTrimSettings,
  entitiesCrossedByFence,
  extendEntityMulti,
  extendPreviewMulti,
  fencePickPoint,
  intersectInfiniteLineSegment,
  intersectInfiniteLines,
  nearbyCutters,
  planOpenSegmentExtend,
  planOpenSegmentTrim,
  planPolylineExtend,
  resolvePickInterval,
  resolveRectSelectMode,
  segmentsAreCollinear,
  segmentsAreParallel,
  sortHitsAlongSegment,
  trimEntityMulti,
  trimRemovalPreviewMulti,
} from './trimExtendEngine.js';

export type {
  FilletArcSpec,
  FilletComputeResult,
  FilletOptions,
  FilletPick,
} from './filletEngine.js';
export {
  computeFillet,
  defaultFilletSettings,
  filletLineCircle,
  filletLineLine,
  filletPolylineAll,
  makeArcPolylineEntity,
  resolveLinearEdge,
  sampleFilletArc,
  validateFilletResult,
} from './filletEngine.js';

export type {
  ChamferComputeResult,
  ChamferGeometry,
  ChamferMethod,
  ChamferOptions,
  ChamferPick,
  ChamferSkippedCorner,
} from './chamferEngine.js';
export {
  chamferLineLine,
  chamferPolylineAll,
  chamferRectangleAll,
  computeChamfer,
  defaultChamferSettings,
  validateChamferResult,
} from './chamferEngine.js';

export type {
  AreaCalculationMethod,
  AreaComputation,
  AreaError,
  AreaResult,
  AreaSession,
  AreaSessionEntry,
  AreaSessionMode,
} from './areaEngine.js';
export {
  addAreaEntry,
  arcSignedAreaContribution,
  areaFromArcClosedByPath,
  areaFromLineArcLoop,
  areaFromCircle,
  areaFromEntity,
  areaFromOrientedRectangle,
  areaFromPoints,
  areaFromPolygon,
  areaFromPolyline,
  areaFromRectangle,
  circularArcLength,
  circularChordLength,
  circularSegmentArea,
  createAreaSession,
  formatAreaResult,
  formatAreaSessionReport,
  isSelfIntersectingPolygon,
  polygonPerimeter,
  previewAreaFromPoints,
  segmentsProperlyIntersect,
  setAreaSessionMode,
  undoAreaEntry,
} from './areaEngine.js';

export type {
  BoundaryEngineOptions,
  BoundarySegment,
  DetectedBoundary,
} from './boundaryEngine.js';
export {
  collectBoundarySegments,
  defaultBoundaryTolerance,
  detectSegmentLoops,
  findArcClosedBoundariesAtPoint,
  findBoundaryAtPoint,
  splitSegmentsAtIntersections,
} from './boundaryEngine.js';

export type {
  AppearancePatch,
  PropertyCategory,
  PropertyDataType,
  PropertyDescriptor,
  ResolvedPropertyPair,
  StoredAppearanceView,
} from './propertyEngine.js';
export {
  appearanceForNewEntity,
  applyAppearancePatch,
  applyGeometryPropertyEdit,
  canEditEntityProperties,
  colorEqual,
  commonValue,
  formatColorLabel,
  formatLinetypeLabel,
  formatLineweightLabel,
  formatTransparencyLabel,
  getCurrentAppearance,
  getGeneralPropertyDescriptors,
  getGeometryPropertyValue,
  getPropertyDescriptors,
  getStoredAppearance,
  isArcPolyline,
  isLayerLocked,
  lineweightToScreenPx,
  matchPropPatch,
  registerGeometryProperties,
  resolveEffectiveAppearance,
  resolvePropertyPair,
  setByLayerPatch,
} from './propertyEngine.js';

export type { MTextLayout, MTextMeasure, MTextRun, ResolvedMTextSpan } from './mtext.js';
export {
  MTEXT_ATTACHMENTS,
  MTEXT_DEFAULT_FONT,
  MTEXT_FONTS,
  MTEXT_HEIGHT_STEP,
  MTEXT_SYMBOLS,
  applyStyleToRange,
  approximateMeasure,
  attachmentOffset,
  bodyFromPlain,
  caretFromIndex,
  deleteTextRange,
  fitTextWidthFactor,
  indexAtLocal,
  insertTextAt,
  isMText,
  layoutMText,
  mtextBounds,
  mtextLocalToWorld,
  plainTextFromBody,
  pointInMText,
  resizeMTextWidth,
  scaleBody,
  scaleMTextGeometry,
  setAttachment,
  setBodyHeight,
  setParagraphAlign,
  splitParagraphAt,
  widthFromCorners,
  widthFromRightGrip,
} from './mtext.js';

export {
  blockCircleWorldPoints,
  blockContentLocalPoints,
  blockReferenceBounds,
  contentToLocal,
  hitTestBlockReference,
  inverseBlockPoint,
  isUsableBlockScale,
  rectangleLocalCorners,
  suggestBlockBasePoint,
  transformBlockPoint,
  type BlockBounds,
} from './blockTransform.js';
