import {
  ActiveSelection,
  Canvas,
  FabricImage,
  Line,
  PencilBrush,
  Point,
  Polyline,
  Rect,
  util,
  type FabricObject,
  type TPointerEvent,
  type TPointerEventInfo,
  type Transform,
} from 'fabric';
import {
  DEFAULT_APPEARANCE,
  type AppearanceSettings,
} from '../../../shared/appearance';
import {
  BASE_CANVAS_LAYER_ID,
  type Annotation,
  type CanvasLayer,
  type InternalLinkTarget,
  type Result,
  type Tag,
  type TextLinkSpan,
} from '../../../shared/domain';
import {
  removeTextLinkTarget,
  setTextLinkTarget,
  transformTextLinkSpans,
} from '../../../shared/textLinkSpans';
import {
  ArrowPoly,
  MM_MIN_WIDTH,
  MeasuredMove,
  TextBoxAnnotation,
  TJ_PROPS,
  attachSegmentControls,
  attachTextControls,
  ensureAnnotation,
  isAnnotation,
  isChrome,
  isGhost,
  isLocked,
  isTitle,
  attachMmControls,
  measuredMoveContainsPoint,
  mmAnchorScene,
  reattachControls,
  segmentContainsPoint,
  setMmFromAnchors,
  snapTo45,
  tjMeta,
} from './annotations';
import { highlightDurationMs, paintHighlight } from './highlight';
import { CandleMagnet, type MagnetMode } from './candleMagnet';

export type Tool = 'select' | 'rect' | 'line' | 'arrow' | 'hline' | 'mm' | 'text' | 'draw';
export type DashStyle = 'solid' | 'dashed' | 'dotted';

export interface DrawStyle {
  stroke: string;
  fill: string;
  opacity: number;
  strokeWidth: number;
  dash: DashStyle;
  borderless: boolean;
  textColor: string;
  fontSize: number;
  bold: boolean;
}

export interface EditorState {
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  hasSelection: boolean;
  arrange: ArrangeState;
}

export interface ArrangeState {
  localForward: boolean;
  localBackward: boolean;
  localFront: boolean;
  localBack: boolean;
  layerUp: boolean;
  layerDown: boolean;
  absoluteTop: boolean;
  absoluteBottom: boolean;
}

const NO_ARRANGE: ArrangeState = {
  localForward: false,
  localBackward: false,
  localFront: false,
  localBack: false,
  layerUp: false,
  layerDown: false,
  absoluteTop: false,
  absoluteBottom: false,
};

/** The selected annotation data shown by the contextual ribbon. */
export interface AnnotationSelection {
  id: string;
  tags: Tag[];
  result: Result;
  layerId: string;
  isStamp: boolean;
}

/** A right-click on the canvas, asking the shell to open the canvas context menu. */
export interface CanvasContextRequest {
  x: number;
  y: number;
  hasSelection: boolean;
  isImage: boolean;
  isLocked: boolean;
  layerId: string | null;
  isStamp: boolean;
  arrange: ArrangeState;
  /** The right-clicked taggable annotation, or null for a screenshot / empty space. */
  annotation: AnnotationSelection | null;
  textLink: TextLinkContext | null;
}

export interface TextLinkContext {
  text: string;
  start: number;
  end: number;
  target?: InternalLinkTarget;
}

type Region = 'page' | 'strip';

const MIN_DRAG = 3;
const DEFAULT_PAGE = { width: 2900, height: 1600 };
// The stamp strip lives to the right of the review page on the SAME canvas, so both share one
// zoom (drag-in / drag-out keep their size) and dragging across is continuous (never clipped).
const GAP = 12; // scene px between page and strip — a slim divider band
const STRIP_W = 570; // scene px width of the stamp strip
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const THUMB_W = 400; // list-thumbnail width in px; the review page is captured at this size
const TITLE_H = 100; // scene px: a title band carved from the page top; the work area is below it
const TITLE_FONT = 36;
const TITLE_PAD = 32; // left/right inset of the title text within the band
const TITLE_INK = '#33302a';

function dashArray(dash: DashStyle, width: number): number[] | null {
  if (dash === 'dashed') return [width * 4, width * 3];
  if (dash === 'dotted') return [Math.max(1, width), width * 2];
  return null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** How each drawing tool latches to candles while Alt is held; text and freehand never do. */
const TOOL_MAGNET: Partial<Record<Tool, MagnetMode>> = { line: 'xy', arrow: 'xy', mm: 'xy', hline: 'y', rect: 'y' };
const RECT_EDGE_HANDLES = new Set(['tl', 'tr', 'bl', 'br', 'mt', 'mb']);

function isRectAnnotation(obj: FabricObject): boolean {
  return obj instanceof Rect && isAnnotation(obj);
}

/** The magnet mode for dragging this handle, or null when the gesture is not a magnet edit. */
function editMagnetMode(transform: Transform): MagnetMode | null {
  const { target, corner } = transform;
  if (target.group) return null;
  if (target instanceof MeasuredMove) return corner === 'a' || corner === 'b' ? 'xy' : null;
  if (target instanceof Polyline) return /^p\d+$/.test(corner) ? 'xy' : null;
  // An axis-aligned rectangle's top / bottom edge; a rotated one has no horizontal edge to latch.
  if (isRectAnnotation(target) && !target.angle) return RECT_EDGE_HANDLES.has(corner) ? 'y' : null;
  return null;
}

/** Live state of a locked-palette drag-out: a translucent copy tracks the cursor; the source never moves. */
interface GhostDrag {
  source: FabricObject; // the pinned stamp being copied out
  obj: FabricObject | null; // the translucent clone (null until the async enliven resolves)
  grab: { dx: number; dy: number }; // cursor offset within the object at grab time
  lastP: { x: number; y: number }; // latest scene-space cursor position
  opacity: number; // the source's real opacity, restored on the solid copy
  moved: boolean; // whether the cursor has moved since grab (a plain click makes no copy)
}

/**
 * Imperative Fabric wrapper for one Entry's review page AND the global stamp palette, rendered as
 * one continuous white surface: the review page on the left, a thin divider, then the stamp strip
 * on the right. Both share a single zoom, so a drawing keeps its size when dragged between them and
 * the drag is never clipped at a canvas edge. Storage still splits by region — page-region objects
 * belong to the Entry, strip-region objects are global stamps.
 *
 * Lives outside React: React owns the surrounding shell/ribbon and calls these methods; the canvas
 * is mounted once and never re-rendered by the framework. Geometry is page-pixel coordinates; a fit
 * zoom scales the view only. Page size travels in the Entry JSON as `tjPage`.
 */
export class CanvasController {
  private readonly canvas: Canvas;
  private tool: Tool = 'select';
  private style: DrawStyle = {
    stroke: '#f85149',
    fill: 'transparent',
    opacity: 1,
    strokeWidth: 3,
    dash: 'solid',
    borderless: false,
    textColor: '#111827',
    fontSize: 22,
    bold: false,
  };
  private drawing = false;
  private startX = 0;
  private startY = 0;
  private endX = 0;
  private endY = 0;
  private draft: FabricObject | null = null;
  private history: string[] = [];
  private historyRevisions: number[] = [];
  private nextHistoryRevision = 0;
  private histIndex = -1;
  private savedRevision = 0;
  private restoring = false;
  private availW = 800;
  private availH = 600;
  private pageW = DEFAULT_PAGE.width;
  private pageH = DEFAULT_PAGE.height;
  private zoom = 1;
  private fitMode = true;
  private paletteLocked = true;
  private layers: CanvasLayer[] = [{ id: BASE_CANVAS_LAYER_ID, name: '基层', isBase: true }];
  private dragHome: { obj: FabricObject; left: number; top: number; region: Region } | null = null;
  private didMove = false;
  // A locked-palette drag pulls out a translucent COPY (the original stays put) that lands solid on the page.
  private ghostDrag: GhostDrag | null = null;
  private stateCb: ((s: EditorState) => void) | null = null;
  private toolCb: ((t: Tool) => void) | null = null;
  private contextCb: ((r: CanvasContextRequest) => void) | null = null;
  private linkActivateCb: ((target: InternalLinkTarget) => void) | null = null;
  private zoomCb: ((z: { percent: number; fitMode: boolean }) => void) | null = null;
  private contentChangedCb: (() => void) | null = null;
  private contextTarget: FabricObject | null = null;
  private frozenTextLinkRange: {
    obj: TextBoxAnnotation;
    start: number;
    end: number;
    textSnapshot: string;
  } | null = null;
  private pendingLinkClick: { target: InternalLinkTarget; x: number; y: number } | null = null;
  private newTextBox: TextBoxAnnotation | null = null;
  // Set while a press on a non-selectable object suppressed group-selection; restored on mouse:up.
  private selectionSuppressed = false;
  private pointerSelectionTarget: FabricObject | null = null;
  private selectionCb: ((sel: AnnotationSelection | null, source: 'sync' | 'pointer') => void) | null = null;
  private selectionStyleCb: ((s: DrawStyle | null) => void) | null = null;
  // A frozen character range for the current text-style gesture: captured on a ribbon control's
  // pointer-down (before the blur collapses the live selection), consumed by applyTextRun, invalidated
  // whenever the selection changes. Lets "colour just these characters" survive the ribbon click.
  private styleRange: { obj: TextBoxAnnotation; start: number; end: number } | null = null;
  // Transient browse highlight: haloed annotation bounds (scene coords) + start time. Derived from the
  // active tag at render time; never an object, never in canvas JSON / history, never in the thumbnail.
  private flash: { bounds: Array<{ left: number; top: number; width: number; height: number }>; start: number } | null =
    null;
  private flashRAF = 0;
  // How the halo is painted. A machine-local UI preference, never journal data.
  private appearance: AppearanceSettings = DEFAULT_APPEARANCE;
  private capturing = false;
  // Alt candle magnet: the latched point (scene coords) shown as a dot, and whether the magnet acted
  // during the current Alt press (then releasing Alt must not toggle the window menu bar).
  private readonly magnet = new CandleMagnet();
  private magnetMark: Point | null = null;
  private magnetUsedThisAlt = false;
  private lastHover: Point | null = null;

  constructor(el: HTMLCanvasElement) {
    this.canvas = new Canvas(el, {
      selection: true,
      preserveObjectStacking: true,
      fireRightClick: true,
      stopContextMenu: true,
      // Office-style corners: dragging a corner stretches width and height freely; hold Shift to keep aspect.
      uniformScaling: false,
    });
    // Office-style line hit target: a line / arrow is selected along its stroke within a small,
    // zoom-independent screen band — not by its (diagonal, or sliver-thin) bounding box. Fabric v6
    // point-hit runs `_pointIsInObjectSelectionArea(obj, viewportPoint)` against the bounding polygon;
    // for polylines we replace that with perpendicular distance to the stroke (in scene space).
    const selArea = this.canvas as unknown as {
      _pointIsInObjectSelectionArea: (obj: FabricObject, point: Point) => boolean;
    };
    const originalSelArea = selArea._pointIsInObjectSelectionArea.bind(this.canvas);
    selArea._pointIsInObjectSelectionArea = (obj: FabricObject, point: Point): boolean => {
      // Fabric hands `point` here already in scene coordinates (see its `_checkTarget`).
      if (obj instanceof MeasuredMove) {
        return measuredMoveContainsPoint(obj, point);
      }
      if (obj instanceof Polyline) {
        return segmentContainsPoint(obj, point);
      }
      return originalSelArea(obj, point);
    };
    // Alt candle magnet while editing: a dragged line / arrow / measured-move anchor or a rectangle's
    // horizontal edge latches to the screenshot's candles, exactly as when the shape was first drawn.
    const transformer = this.canvas as unknown as {
      _performTransformAction: (e: TPointerEvent, transform: Transform, pointer: Point) => void;
      _shouldCenterTransform: (target: FabricObject, action: string, modifierKeyPressed: boolean) => boolean;
    };
    const originalPerform = transformer._performTransformAction.bind(this.canvas);
    transformer._performTransformAction = (e: TPointerEvent, transform: Transform, pointer: Point): void => {
      const mode = editMagnetMode(transform);
      originalPerform(e, transform, mode ? this.magnetize(e, pointer, mode) : pointer);
      if (!mode) this.setMagnetMark(null);
    };
    // Alt on a rectangle's handle means "magnet", not Fabric's default "scale from the centre".
    const originalCenter = transformer._shouldCenterTransform.bind(this.canvas);
    transformer._shouldCenterTransform = (target, action, modifierKeyPressed) =>
      originalCenter(target, action, modifierKeyPressed && !isRectAnnotation(target));
    this.canvas.on('mouse:down:before', (opt) => this.onDownBefore(opt));
    this.canvas.on('mouse:down', (opt) => this.onDown(opt));
    this.canvas.on('mouse:move', (opt) => this.onMove(opt));
    this.canvas.on('mouse:up', () => this.onUp());
    // Leaving the canvas forgets the hover point (Fabric's own mouse:out also fires per object).
    this.canvas.upperCanvasEl.addEventListener('mouseleave', () => {
      this.lastHover = null;
      if (!this.drawing) this.setMagnetMark(null);
    });
    this.canvas.on('object:moving', () => {
      this.didMove = true;
    });
    this.canvas.on('path:created', (e) => {
      const path = (e as unknown as { path?: FabricObject }).path;
      if (path) {
        ensureAnnotation(path);
        this.insertAtLayer(path, this.highestLayerId(), 'top');
        this.pushHistory();
      }
    });
    this.canvas.on('object:modified', () => {
      // Fabric fires this before our mouse:up drop resolver. During a drag the object may still be in
      // a forbidden region (e.g. a page drawing momentarily over the locked strip); saving that
      // transient position would publish a phantom stamp. handleDrop records the one resolved state.
      if (this.dragHome && this.didMove) return;
      this.pushHistory();
    });
    this.canvas.on('selection:created', () => {
      this.styleRange = null;
      this.emit();
    });
    this.canvas.on('selection:updated', () => {
      this.styleRange = null;
      this.emit();
    });
    this.canvas.on('selection:cleared', () => {
      this.styleRange = null;
      this.emit();
    });
    this.canvas.on('text:editing:exited', (e) => this.onTextEditExit((e.target as FabricObject | undefined) ?? null));
    // Moving the caret / changing the in-text selection updates the ribbon readout and invalidates any
    // stale frozen range (a fresh one is captured on the next ribbon pointer-down).
    this.canvas.on('text:selection:changed', () => {
      this.styleRange = null;
      this.emitSelectionStyle();
    });
    this.canvas.on('after:render', () => {
      this.drawFlash();
      this.drawMagnetMark();
    });
    // Resample images at high quality. The 2D context defaults to 'low' (bilinear), which visibly
    // softens any scaled screenshot; 'high' keeps pasted charts crisp. The context resets this flag
    // whenever the backing store is resized (every zoom), so re-apply it each frame. Using the event's
    // context also sharpens the off-screen thumbnail export, which renders through the same path.
    this.canvas.on('before:render', (opt) => {
      const ctx = (opt as { ctx?: CanvasRenderingContext2D }).ctx ?? this.canvas.getContext();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
    });
  }

  onState(cb: (s: EditorState) => void): void {
    this.stateCb = cb;
    this.emit();
  }

  onToolChange(cb: (t: Tool) => void): void {
    this.toolCb = cb;
  }

  onContext(cb: (r: CanvasContextRequest) => void): void {
    this.contextCb = cb;
  }

  onLinkActivate(cb: (target: InternalLinkTarget) => void): void {
    this.linkActivateCb = cb;
  }

  onZoom(cb: (z: { percent: number; fitMode: boolean }) => void): void {
    this.zoomCb = cb;
    this.emitZoom();
  }

  /** Fired after every committed edit (any page or strip change), so the shell can auto-save both stores. */
  onContentChanged(cb: () => void): void {
    this.contentChangedCb = cb;
  }

  /** Fired for the one selected taggable annotation, or null. Pointer selection is identified so the shell can open its contextual tab. */
  onAnnotationSelection(cb: (sel: AnnotationSelection | null, source: 'sync' | 'pointer') => void): void {
    this.selectionCb = cb;
    this.emitSelection();
  }

  /** Fired when the selection's effective style changes, so the ribbon's controls read the selection
   *  (Office-style "format follows selection"); null for nothing / a multi-selection. */
  onSelectionStyle(cb: (s: DrawStyle | null) => void): void {
    this.selectionStyleCb = cb;
    this.emitSelectionStyle();
  }

  /** The visible stage area (px). Re-fits the surface while in fit mode. */
  setViewport(w: number, h: number): void {
    this.availW = Math.max(1, w);
    this.availH = Math.max(1, h);
    if (this.fitMode && !this.restoring) this.applyFit();
  }

  // ---- Scene = page + gap + strip, all on one canvas. ----

  private sceneW(): number {
    return this.pageW + GAP + STRIP_W;
  }

  private sceneH(): number {
    return this.pageH;
  }

  /** Which paper an object sits on, by its centre (the strip starts after the divider). */
  private regionOf(obj: FabricObject): Region {
    return this.regionAt(obj.getCenterPoint().x);
  }

  /** Which region a scene x-coordinate falls in (page on the left, stamp strip on the right). */
  private regionAt(x: number): Region {
    return x >= this.pageW + GAP / 2 ? 'strip' : 'page';
  }

  setLayers(layers: CanvasLayer[]): void {
    if (layers.length === 0 || !layers[0].isBase || layers[0].id !== BASE_CANVAS_LAYER_ID) {
      throw new Error('canvas layer directory is missing its permanent base layer');
    }
    this.layers = layers.map((layer) => ({ ...layer }));
  }

  private highestLayerId(): string {
    return this.layers[this.layers.length - 1].id;
  }

  private layerRank(id: string | undefined): number {
    const rank = this.layers.findIndex((layer) => layer.id === id);
    if (rank < 0) throw new Error(`canvas object references an unknown layer: ${id ?? '(missing)'}`);
    return rank;
  }

  private isPageDrawable(obj: FabricObject): boolean {
    return !isChrome(obj) && !isGhost(obj) && !isTitle(obj) && this.regionOf(obj) === 'page';
  }

  private pageDrawables(): FabricObject[] {
    return this.canvas.getObjects().filter((object) => this.isPageDrawable(object));
  }

  /** Reorder only the slots occupied by page drawables; title/chrome/strip objects keep their slots. */
  private applyPageDrawableOrder(order: FabricObject[]): void {
    const all = this.canvas.getObjects();
    const current = all.filter((object) => this.isPageDrawable(object));
    if (order.length !== current.length || order.some((object) => !current.includes(object))) {
      throw new Error('invalid page drawable order');
    }
    const slots = all.flatMap((object, index) => (this.isPageDrawable(object) ? [index] : []));
    order.forEach((object, index) => this.canvas.moveObjectTo(object, slots[index]));
  }

  private insertAtLayer(obj: FabricObject, layerId: string, placement: 'top' | 'bottom'): void {
    const rank = this.layerRank(layerId);
    tjMeta(obj).tjLayerId = layerId;
    if (!this.canvas.getObjects().includes(obj)) this.canvas.add(obj);
    const order = this.pageDrawables().filter((object) => object !== obj);
    let index: number;
    if (placement === 'top') {
      const firstHigher = order.findIndex((object) => this.layerRank(tjMeta(object).tjLayerId) > rank);
      index = firstHigher < 0 ? order.length : firstHigher;
    } else {
      const firstSameOrHigher = order.findIndex((object) => this.layerRank(tjMeta(object).tjLayerId) >= rank);
      index = firstSameOrHigher < 0 ? order.length : firstSameOrHigher;
    }
    order.splice(index, 0, obj);
    this.applyPageDrawableOrder(order);
  }

  private arrangeObjects(objects: FabricObject[]): ArrangeState {
    if (objects.length === 0 || objects.some((object) => !this.isPageDrawable(object))) return NO_ARRANGE;
    const layerIds = new Set(objects.map((object) => tjMeta(object).tjLayerId));
    const sameLayer = layerIds.size === 1;
    const selected = new Set(objects);
    let localForward = false;
    let localBackward = false;
    let localFront = false;
    let localBack = false;
    if (sameLayer) {
      const layerId = tjMeta(objects[0]).tjLayerId;
      this.layerRank(layerId);
      const members = this.pageDrawables().filter((object) => tjMeta(object).tjLayerId === layerId);
      const selectedIndexes = members.flatMap((object, index) => (selected.has(object) ? [index] : []));
      localForward = selectedIndexes.some((index) => index < members.length - 1 && !selected.has(members[index + 1]));
      localBackward = selectedIndexes.some((index) => index > 0 && !selected.has(members[index - 1]));
      const count = selectedIndexes.length;
      localFront = members.slice(-count).some((object) => !selected.has(object));
      localBack = members.slice(0, count).some((object) => !selected.has(object));
    }
    if (objects.length !== 1) {
      return { localForward, localBackward, localFront, localBack, layerUp: false, layerDown: false, absoluteTop: false, absoluteBottom: false };
    }
    const rank = this.layerRank(tjMeta(objects[0]).tjLayerId);
    const members = this.pageDrawables();
    return {
      localForward,
      localBackward,
      localFront,
      localBack,
      layerUp: rank < this.layers.length - 1,
      layerDown: rank > 0,
      absoluteTop: objects[0] !== members[members.length - 1],
      absoluteBottom: objects[0] !== members[0],
    };
  }

  private activeArrangeObjects(): FabricObject[] {
    return this.canvas.getActiveObjects().filter((object) => this.isPageDrawable(object));
  }

  /**
   * Topmost stamp in the strip whose bounds contain the scene point. The locked-palette pull-out is
   * driven by this geometry rather than Fabric's `evented` hit-target, so an async-load timing glitch
   * that momentarily leaves a stamp un-hittable can never make the palette feel dead (the reported
   * "dragging a stamp out sometimes does nothing until you flip a page and come back").
   */
  private stripStampUnder(p: Point): FabricObject | null {
    const objs = this.canvas.getObjects();
    for (let i = objs.length - 1; i >= 0; i -= 1) {
      const o = objs[i];
      if (isChrome(o) || isGhost(o) || !isAnnotation(o) || this.regionOf(o) !== 'strip') continue;
      if (this.hitsStamp(o, p)) return o;
    }
    return null;
  }

  /**
   * Does the scene point actually land on this stamp? Uses the SAME hit model as the hover cursor /
   * selection (the `_pointIsInObjectSelectionArea` override): a line / arrow is hit along its stroke
   * within a screen band (never its diagonal / sliver-thin bounding box), everything else by its
   * bounds. Keeping drag-out and hover on ONE model is what makes "if the cursor says grab, the drag
   * grabs exactly that stamp": a diagonal line no longer resolves to whichever box is topmost, and a
   * thin horizontal line no longer has a grabbable-but-empty band outside its few-pixel box.
   */
  private hitsStamp(o: FabricObject, p: Point): boolean {
    if (o instanceof MeasuredMove) return measuredMoveContainsPoint(o, p);
    if (o instanceof Polyline) return segmentContainsPoint(o, p);
    o.setCoords();
    const r = o.getBoundingRect();
    return p.x >= r.left && p.x <= r.left + r.width && p.y >= r.top && p.y <= r.top + r.height;
  }

  /** The (non-serialized) page chrome: the title band + its hairline, and the soft groove between page and strip. */
  private addChrome(): void {
    for (const o of this.canvas.getObjects()) if (isChrome(o)) this.canvas.remove(o);
    // Title band: a soft warm strip across the page top (the review's title lives here), set off from
    // the white work area below by a hairline. Chrome — rendered + in the thumbnail, never serialized.
    const band = new Rect({
      left: 0,
      top: 0,
      width: this.pageW,
      height: TITLE_H,
      fill: '#f8f4ec',
      selectable: false,
      evented: false,
      excludeFromExport: true,
    });
    tjMeta(band).tjChrome = true;
    const hairline = new Rect({
      left: 0,
      top: TITLE_H - 1.5,
      width: this.pageW,
      height: 1.5,
      fill: 'rgba(74, 63, 44, 0.16)',
      selectable: false,
      evented: false,
      excludeFromExport: true,
    });
    tjMeta(hairline).tjChrome = true;
    // A slim hairline marks the boundary between the white page and the white strip — sitting at the
    // centre of the gap so a sliver of white breathes on either side (no heavy recessed valley).
    const divider = new Rect({
      left: this.pageW + GAP / 2 - 2,
      top: 0,
      width: 4,
      height: this.pageH,
      fill: 'rgba(52, 46, 36, 0.42)',
      selectable: false,
      evented: false,
      excludeFromExport: true,
    });
    tjMeta(divider).tjChrome = true;
    this.canvas.add(band, hairline, divider);
    // All chrome sits at the very back: band, then hairline, then divider, then real content on top.
    this.canvas.sendObjectToBack(divider);
    this.canvas.sendObjectToBack(hairline);
    this.canvas.sendObjectToBack(band);
  }

  private makeTitleBox(): TextBoxAnnotation {
    const tb = new TextBoxAnnotation('', {
      left: TITLE_PAD,
      top: TITLE_H / 2,
      originY: 'center',
      width: this.pageW - TITLE_PAD * 2,
      fontSize: TITLE_FONT,
      fill: TITLE_INK,
      textAlign: 'left',
      padding: 6,
      objectCaching: false,
      splitByGrapheme: true,
    });
    tb.tjRole = 'title';
    tb.boxFill = 'transparent';
    tb.boxStrokeWidth = 0;
    attachTextControls(tb);
    return tb;
  }

  /** Every review has exactly one structural title box in the band; create it if the page lacks one. */
  private ensureTitleBox(): void {
    if (this.canvas.getObjects().some((o) => isTitle(o))) return;
    this.canvas.add(this.makeTitleBox());
  }

  async loadEntry(canvasJson: string, coverUrl: string | null, stampJson: string): Promise<void> {
    this.restoring = true;
    this.flash = null;
    cancelAnimationFrame(this.flashRAF);
    const pageData = safeParse(canvasJson);
    const stripData = safeParse(stampJson);
    const page = (pageData?.tjPage as { width?: number; height?: number } | undefined) ?? DEFAULT_PAGE;
    this.pageW = Math.max(1, Math.round(page.width ?? DEFAULT_PAGE.width));
    this.pageH = Math.max(1, Math.round(page.height ?? DEFAULT_PAGE.height));

    const pageObjs = (pageData?.objects as unknown[] | undefined) ?? [];
    const stripObjs = (stripData?.objects as unknown[] | undefined) ?? [];

    this.canvas.remove(...this.canvas.getObjects());
    this.canvas.backgroundImage = undefined;
    this.canvas.backgroundColor = '#ffffff';

    const combined = [...pageObjs, ...stripObjs];
    if (combined.length > 0) {
      const objs = await util.enlivenObjects<FabricObject>(combined);
      const stripStart = pageObjs.length;
      const stripX = this.pageW + GAP;
      objs.forEach((obj, i) => {
        reattachControls(obj);
        if (obj instanceof FabricImage) obj.objectCaching = false; // crisp: no intermediate cache resample
        // Invariant: a library stamp lives in the strip region. Heal any stamp that arrives at
        // page coordinates (data from before the unified canvas) so it never bleeds onto the page
        // or gets projected as an Entry annotation.
        if (i >= stripStart && this.regionOf(obj) === 'page') {
          obj.set({ left: (obj.left ?? 0) + stripX });
          obj.setCoords();
        }
        this.canvas.add(obj);
      });
    }
    if (pageObjs.length === 0 && coverUrl) {
      // Fresh page but a cover exists: materialise it as the base image.
      const img = await FabricImage.fromURL(coverUrl);
      this.placeContained(img, true);
      this.insertAtLayer(img, BASE_CANVAS_LAYER_ID, 'top');
    }

    this.ensureTitleBox();
    this.addChrome();
    this.fitMode = true;
    this.refreshZoom();
    this.applyTool('select');
    this.canvas.requestRenderAll();
    this.restoring = false;

    this.history = [this.serializeAll()];
    const initialRevision = ++this.nextHistoryRevision;
    this.historyRevisions = [initialRevision];
    this.histIndex = 0;
    this.savedRevision = initialRevision;
    this.emit();
  }

  private async hydrate(data: Record<string, unknown>): Promise<void> {
    const page = (data.tjPage as { width?: number; height?: number } | undefined) ?? DEFAULT_PAGE;
    await this.canvas.loadFromJSON(data);
    for (const obj of this.canvas.getObjects()) {
      reattachControls(obj);
      if (obj instanceof FabricImage) obj.objectCaching = false; // crisp: no intermediate cache resample
    }
    this.canvas.backgroundImage = undefined;
    this.canvas.backgroundColor = '#ffffff';
    this.pageW = Math.max(1, Math.round(page.width ?? DEFAULT_PAGE.width));
    this.pageH = Math.max(1, Math.round(page.height ?? DEFAULT_PAGE.height));
    this.addChrome();
  }

  // ---- Zoom: the surface is a fixed size; zoom only scales the view. ----

  private refreshZoom(): void {
    if (this.fitMode) this.applyFit();
    else this.applyZoom();
  }

  private computeFitZoom(): number {
    // Leave a small margin so the fitted surface never touches the edges (no scrollbars).
    const raw = Math.min(this.availW / this.sceneW(), this.availH / this.sceneH()) * 0.98;
    return clamp(raw, MIN_ZOOM, MAX_ZOOM);
  }

  private applyFit(): void {
    this.zoom = this.computeFitZoom();
    this.applyZoom();
  }

  private applyZoom(): void {
    this.canvas.setDimensions({
      width: Math.round(this.sceneW() * this.zoom),
      height: Math.round(this.sceneH() * this.zoom),
    });
    this.canvas.setZoom(this.zoom);
    this.canvas.requestRenderAll();
    this.emitZoom();
  }

  /** Auto-scale so the whole surface fits the stage; grows with the window. */
  fitToViewport(): void {
    this.fitMode = true;
    this.applyFit();
  }

  setZoomPercent(percent: number): void {
    this.fitMode = false;
    this.zoom = clamp(percent / 100, MIN_ZOOM, MAX_ZOOM);
    this.applyZoom();
  }

  zoomIn(): void {
    this.fitMode = false;
    this.zoom = clamp(this.zoom * 1.2, MIN_ZOOM, MAX_ZOOM);
    this.applyZoom();
  }

  zoomOut(): void {
    this.fitMode = false;
    this.zoom = clamp(this.zoom / 1.2, MIN_ZOOM, MAX_ZOOM);
    this.applyZoom();
  }

  private emitZoom(): void {
    this.zoomCb?.({ percent: Math.round(this.zoom * 100), fitMode: this.fitMode });
  }

  /**
   * Center an image in the work area **below the title band**. `fillPage` lets the first screenshot
   * grow up to the full work area; a later paste comes in at ≤60% of it. Neither ever upscales past
   * native resolution (enlarging a screenshot only interpolates detail away). The page size itself is
   * never changed by an image.
   */
  private placeContained(img: FabricImage, fillPage: boolean): void {
    const iw = img.width || 1;
    const ih = img.height || 1;
    const areaH = this.pageH - TITLE_H;
    const frac = fillPage ? 1 : 0.6;
    // Cap at 1: a screenshot keeps its native resolution (like a PowerPoint paste) and is only shrunk
    // to fit the work area when it is larger than the page — never stretched up into a blur.
    const scale = Math.min(1, (this.pageW * frac) / iw, (areaH * frac) / ih);
    img.scale(scale);
    img.set({
      left: (this.pageW - iw * scale) / 2,
      top: TITLE_H + (areaH - ih * scale) / 2,
      selectable: true,
      evented: true,
      objectCaching: false, // render straight to the high-quality main context (no cache resample)
    });
  }

  /** Insert a screenshot as a movable image object on the review page (never resizes the page). */
  async addImage(imageUrl: string, canCommit: () => boolean = () => true): Promise<{ isFirst: boolean } | null> {
    const img = await FabricImage.fromURL(imageUrl);
    if (!canCommit()) {
      img.dispose();
      return null;
    }
    const isFirst = this.canvas.getObjects().every((o) => !(o instanceof FabricImage));
    this.placeContained(img, isFirst);
    this.insertAtLayer(img, BASE_CANVAS_LAYER_ID, 'top');
    this.applyTool('select');
    this.canvas.setActiveObject(img);
    this.canvas.requestRenderAll();
    this.pushHistory();
    return { isFirst };
  }

  /** Scale the selected image to fill the work area below the title band, preserving aspect. */
  fitActiveToCanvas(): void {
    const obj = this.canvas.getActiveObject();
    if (!(obj instanceof FabricImage)) return;
    const iw = obj.width || 1;
    const ih = obj.height || 1;
    const areaH = this.pageH - TITLE_H;
    const scale = Math.min(this.pageW / iw, areaH / ih);
    obj.set({
      scaleX: scale,
      scaleY: scale,
      left: (this.pageW - iw * scale) / 2,
      top: TITLE_H + (areaH - ih * scale) / 2,
    });
    obj.setCoords();
    this.canvas.requestRenderAll();
    this.pushHistory();
  }

  moveForward(): void {
    this.moveSelectionWithinLayer('forward');
  }

  moveBackward(): void {
    this.moveSelectionWithinLayer('backward');
  }

  bringToLayerFront(): void {
    this.moveSelectionWithinLayer('front');
  }

  sendToLayerBack(): void {
    this.moveSelectionWithinLayer('back');
  }

  moveLayerUp(): void {
    this.moveSingleAcrossLayers(1, 'bottom');
  }

  moveLayerDown(): void {
    this.moveSingleAcrossLayers(-1, 'top');
  }

  bringToFront(): void {
    this.moveSingleAbsolute('top');
  }

  sendToBack(): void {
    this.moveSingleAbsolute('bottom');
  }

  /** Lock the active object: it can no longer be selected / moved / resized, only right-clicked. */
  lockActive(): void {
    const obj = this.canvas.getActiveObject();
    if (!obj) return;
    tjMeta(obj).tjLocked = true;
    this.canvas.discardActiveObject();
    this.applyTool(this.tool);
    this.canvas.requestRenderAll();
    this.pushHistory();
  }

  /** Unlock the right-clicked object and select it again. */
  unlockContext(): void {
    const obj = this.contextTarget;
    if (!obj) return;
    tjMeta(obj).tjLocked = false;
    this.applyTool(this.tool);
    this.canvas.setActiveObject(obj);
    this.canvas.requestRenderAll();
    this.pushHistory();
  }

  arrangeContext(action: 'forward' | 'backward' | 'layer-front' | 'layer-back' | 'layer-up' | 'layer-down' | 'top' | 'bottom'): void {
    const target = this.contextTarget;
    if (!target || !this.isPageDrawable(target)) return;
    if (action === 'forward' || action === 'backward' || action === 'layer-front' || action === 'layer-back') {
      const op = action === 'layer-front' ? 'front' : action === 'layer-back' ? 'back' : action;
      this.moveWithinLayer([target], op);
      return;
    }
    if (action === 'layer-up' || action === 'layer-down') {
      this.moveAcrossLayers(target, action === 'layer-up' ? 1 : -1, action === 'layer-up' ? 'bottom' : 'top');
      return;
    }
    this.moveAbsolute(target, action);
  }

  private moveSelectionWithinLayer(action: 'forward' | 'backward' | 'front' | 'back'): void {
    this.moveWithinLayer(this.activeArrangeObjects(), action);
  }

  private moveWithinLayer(objects: FabricObject[], action: 'forward' | 'backward' | 'front' | 'back'): void {
    const state = this.arrangeObjects(objects);
    const allowed = action === 'forward' ? state.localForward : action === 'backward' ? state.localBackward : action === 'front' ? state.localFront : state.localBack;
    if (!allowed) return;
    const layerId = tjMeta(objects[0]).tjLayerId;
    const selected = new Set(objects);
    const order = this.pageDrawables();
    const slots = order.flatMap((object, index) => (tjMeta(object).tjLayerId === layerId ? [index] : []));
    const members = slots.map((index) => order[index]);
    let arranged: FabricObject[];
    if (action === 'front') arranged = [...members.filter((object) => !selected.has(object)), ...members.filter((object) => selected.has(object))];
    else if (action === 'back') arranged = [...members.filter((object) => selected.has(object)), ...members.filter((object) => !selected.has(object))];
    else {
      arranged = [...members];
      if (action === 'forward') {
        for (let index = arranged.length - 2; index >= 0; index -= 1) {
          if (selected.has(arranged[index]) && !selected.has(arranged[index + 1])) {
            [arranged[index], arranged[index + 1]] = [arranged[index + 1], arranged[index]];
          }
        }
      } else {
        for (let index = 1; index < arranged.length; index += 1) {
          if (selected.has(arranged[index]) && !selected.has(arranged[index - 1])) {
            [arranged[index], arranged[index - 1]] = [arranged[index - 1], arranged[index]];
          }
        }
      }
    }
    slots.forEach((slot, index) => {
      order[slot] = arranged[index];
    });
    this.commitPageOrder(order);
  }

  private moveSingleAcrossLayers(delta: -1 | 1, placement: 'top' | 'bottom'): void {
    const objects = this.activeArrangeObjects();
    if (objects.length !== 1) return;
    this.moveAcrossLayers(objects[0], delta, placement);
  }

  private moveAcrossLayers(obj: FabricObject, delta: -1 | 1, placement: 'top' | 'bottom'): void {
    const state = this.arrangeObjects([obj]);
    if ((delta === 1 && !state.layerUp) || (delta === -1 && !state.layerDown)) return;
    const rank = this.layerRank(tjMeta(obj).tjLayerId);
    this.insertAtLayer(obj, this.layers[rank + delta].id, placement);
    this.commitCurrentOrder();
  }

  private moveSingleAbsolute(placement: 'top' | 'bottom'): void {
    const objects = this.activeArrangeObjects();
    if (objects.length !== 1) return;
    this.moveAbsolute(objects[0], placement);
  }

  private moveAbsolute(obj: FabricObject, placement: 'top' | 'bottom'): void {
    const state = this.arrangeObjects([obj]);
    if ((placement === 'top' && !state.absoluteTop) || (placement === 'bottom' && !state.absoluteBottom)) return;
    this.insertAtLayer(obj, placement === 'top' ? this.highestLayerId() : BASE_CANVAS_LAYER_ID, placement);
    this.commitCurrentOrder();
  }

  private commitPageOrder(order: FabricObject[]): void {
    this.applyPageDrawableOrder(order);
    this.commitCurrentOrder();
  }

  private commitCurrentOrder(): void {
    this.canvas.requestRenderAll();
    this.pushHistory();
  }

  setTool(tool: Tool): void {
    this.applyTool(tool);
  }

  private applyTool(tool: Tool): void {
    this.tool = tool;
    this.magnetMark = null;
    this.canvas.isDrawingMode = tool === 'draw';
    this.canvas.selection = tool === 'select';
    for (const obj of this.canvas.getObjects()) {
      if (isChrome(obj) || isGhost(obj)) {
        obj.selectable = false;
        obj.evented = false;
        continue;
      }
      if (isLocked(obj)) {
        // Pinned: never grabbable, but still hit-tested so right-click can reach it.
        obj.selectable = false;
        obj.evented = true;
        obj.hoverCursor = 'default';
        continue;
      }
      if (this.paletteLocked && isAnnotation(obj) && this.regionOf(obj) === 'strip') {
        // A locked palette stamp is not draggable in place; pressing it pulls out a translucent copy.
        obj.selectable = false;
        obj.evented = tool === 'select';
        obj.hoverCursor = 'copy';
        continue;
      }
      obj.selectable = tool === 'select';
      obj.evented = tool === 'select';
      obj.hoverCursor = null;
    }
    if (tool === 'draw') {
      const brush = new PencilBrush(this.canvas);
      brush.color = this.style.stroke;
      brush.width = this.style.strokeWidth;
      brush.strokeDashArray = dashArray(this.style.dash, this.style.strokeWidth);
      this.canvas.freeDrawingBrush = brush;
    }
    this.canvas.defaultCursor = tool === 'select' ? 'default' : 'crosshair';
    if (tool !== 'select') this.canvas.discardActiveObject();
    this.canvas.requestRenderAll();
    this.toolCb?.(tool);
  }

  getTool(): Tool {
    return this.tool;
  }

  /**
   * Locked (default): the strip is a fixed library — a drag pulls out a translucent COPY (ghost).
   * Unlocked: the whole surface is one canvas — stamps move freely across the divider (drag a stamp
   * out onto the page = move it out of the palette; drag a drawing in = it becomes a stamp).
   * Re-run the tool so stamp selectability matches the new mode immediately.
   */
  setPaletteLocked(locked: boolean): void {
    if (this.paletteLocked === locked) return;
    this.paletteLocked = locked;
    this.applyTool(this.tool);
  }

  /** Freeze the current in-text character range so a ribbon click (which blurs the hidden textarea and
   *  collapses the selection) can still target it. Called on pointer-down of a text-style control. */
  snapshotTextSelection(): void {
    const obj = this.canvas.getActiveObject();
    this.styleRange =
      obj instanceof TextBoxAnnotation && obj.isEditing && (obj.selectionEnd ?? 0) > (obj.selectionStart ?? 0)
        ? { obj, start: obj.selectionStart, end: obj.selectionEnd }
        : null;
  }

  freezeCurrentTextLinkSelection(): TextLinkContext | null {
    const obj = this.canvas.getActiveObject();
    if (!(obj instanceof TextBoxAnnotation) || !obj.isEditing || obj.selectionEnd <= obj.selectionStart) return null;
    return this.freezeTextLinkRange(obj, obj.selectionStart, obj.selectionEnd);
  }

  commitFrozenTextEditing(): void {
    const frozen = this.frozenTextLinkRange;
    if (frozen?.obj.isEditing) frozen.obj.exitEditing();
  }

  applyFrozenTextLink(displayText: string, target: InternalLinkTarget): boolean {
    const frozen = this.frozenTextLinkRange;
    if (!frozen || !this.canvas.getObjects().includes(frozen.obj) || frozen.obj.text !== frozen.textSnapshot) return false;
    const obj = frozen.obj;
    const oldGraphemes = obj.graphemeSplit(obj.text ?? '');
    const insertedGraphemes = obj.graphemeSplit(displayText);
    if (insertedGraphemes.length === 0) return false;
    const transformed = transformTextLinkSpans(obj.tjTextLinks ?? [], oldGraphemes.length, {
      from: frozen.start,
      to: frozen.end,
      insertedGraphemes,
    });
    const styleIndex = Math.min(Math.max(0, frozen.start), Math.max(0, oldGraphemes.length - 1));
    const inheritedStyle = oldGraphemes.length > 0 ? obj.getSelectionStyles(styleIndex, styleIndex + 1, false)[0] : undefined;
    const styles = inheritedStyle ? insertedGraphemes.map(() => ({ ...inheritedStyle })) : undefined;
    obj.insertChars(displayText, styles, frozen.start, frozen.end);
    const nextLength = oldGraphemes.length - (frozen.end - frozen.start) + insertedGraphemes.length;
    obj.tjTextLinks = setTextLinkTarget(
      transformed,
      nextLength,
      frozen.start,
      frozen.start + insertedGraphemes.length,
      target,
    );
    obj.set('dirty', true);
    obj.initDimensions();
    obj.setCoords();
    this.frozenTextLinkRange = null;
    this.canvas.requestRenderAll();
    this.pushHistory();
    return true;
  }

  removeFrozenTextLink(): boolean {
    const frozen = this.frozenTextLinkRange;
    if (!frozen || !this.canvas.getObjects().includes(frozen.obj) || frozen.obj.text !== frozen.textSnapshot) return false;
    const obj = frozen.obj;
    const textLength = obj.graphemeSplit(obj.text ?? '').length;
    const next = removeTextLinkTarget(obj.tjTextLinks ?? [], textLength, frozen.start, frozen.end);
    obj.tjTextLinks = next.length > 0 ? next : undefined;
    obj.set('dirty', true);
    this.frozenTextLinkRange = null;
    this.canvas.requestRenderAll();
    this.pushHistory();
    return true;
  }

  setStyle(patch: Partial<DrawStyle>): void {
    this.style = { ...this.style, ...patch };
    const active = this.canvas.getActiveObjects();
    for (const obj of active) this.applyStylePatch(obj, patch);
    if (active.length > 0) {
      this.canvas.requestRenderAll();
      this.pushHistory();
      this.emitSelectionStyle(); // the controls now read the object's new values
    }
    if (this.canvas.isDrawingMode && this.canvas.freeDrawingBrush) {
      const brush = this.canvas.freeDrawingBrush;
      if (patch.stroke !== undefined) brush.color = this.style.stroke;
      if (patch.strokeWidth !== undefined) brush.width = this.style.strokeWidth;
      if (patch.strokeWidth !== undefined || patch.dash !== undefined) {
        brush.strokeDashArray = dashArray(this.style.dash, this.style.strokeWidth);
      }
    }
  }

  /** Map a style change onto one object: on a text box Stroke/Fill are the box, plus its own text colour/size. */
  private applyStylePatch(obj: FabricObject, patch: Partial<DrawStyle>): void {
    const borderW = this.style.borderless ? 0 : this.style.strokeWidth;
    if (obj instanceof TextBoxAnnotation) {
      // Box border / fill / opacity are always whole-box (no per-character meaning).
      if (patch.stroke !== undefined) obj.boxStroke = patch.stroke;
      if (patch.strokeWidth !== undefined || patch.borderless !== undefined) obj.boxStrokeWidth = borderW;
      if (patch.strokeWidth !== undefined || patch.dash !== undefined) {
        obj.boxDash = dashArray(this.style.dash, this.style.strokeWidth);
      }
      if (patch.fill !== undefined) obj.boxFill = patch.fill;
      if (patch.opacity !== undefined) obj.set('opacity', patch.opacity);
      // Colour / size / bold are text-run props: apply to the frozen character range if there is one,
      // else to the whole box (Office-style — select some characters to format just them).
      const run: { fill?: string; fontSize?: number; fontWeight?: string } = {};
      if (patch.textColor !== undefined) run.fill = patch.textColor;
      if (patch.fontSize !== undefined) run.fontSize = patch.fontSize;
      if (patch.bold !== undefined) run.fontWeight = patch.bold ? 'bold' : 'normal';
      if (run.fill !== undefined || run.fontSize !== undefined || run.fontWeight !== undefined) {
        this.applyTextRun(obj, run);
      }
      return;
    }
    if (patch.opacity !== undefined) obj.set('opacity', patch.opacity);
    if (patch.stroke !== undefined) obj.set('stroke', patch.stroke);
    if (obj instanceof Rect) {
      if (patch.strokeWidth !== undefined || patch.borderless !== undefined) obj.set('strokeWidth', borderW);
    } else if (patch.strokeWidth !== undefined) {
      // Lines / arrows are the stroke itself — “no border” never applies to them.
      obj.set('strokeWidth', this.style.strokeWidth);
    }
    if (patch.strokeWidth !== undefined || patch.dash !== undefined) {
      obj.set('strokeDashArray', dashArray(this.style.dash, this.style.strokeWidth));
    }
    if (patch.fill !== undefined && obj instanceof Rect) obj.set('fill', patch.fill);
  }

  /** Apply colour / size / weight to the frozen character range if it belongs to this box, else the
   *  whole box (object-level value + drop that one property's per-character runs so it wins). */
  private applyTextRun(obj: TextBoxAnnotation, run: { fill?: string; fontSize?: number; fontWeight?: string }): void {
    const r = this.styleRange;
    if (r && r.obj === obj && r.end > r.start) {
      obj.setSelectionStyles(run, r.start, r.end);
    } else {
      if (run.fill !== undefined) {
        obj.set('fill', run.fill);
        obj.removeStyle('fill');
      }
      if (run.fontSize !== undefined) {
        obj.set('fontSize', run.fontSize);
        obj.removeStyle('fontSize');
      }
      if (run.fontWeight !== undefined) {
        obj.set('fontWeight', run.fontWeight);
        obj.removeStyle('fontWeight');
      }
    }
    obj.set('dirty', true);
    obj.initDimensions();
    obj.setCoords();
  }

  private emitSelectionStyle(): void {
    this.selectionStyleCb?.(this.readSelectionStyle());
  }

  /** The effective style of the single selected object (a text run, a text box, or a shape), or null
   *  for none / a multi-selection — the ribbon shows this so its controls read the current selection. */
  private readSelectionStyle(): DrawStyle | null {
    const active = this.canvas.getActiveObjects();
    if (active.length !== 1) return null;
    const obj = active[0];
    const s: DrawStyle = { ...this.style };
    if (typeof obj.opacity === 'number') s.opacity = obj.opacity;
    if (obj instanceof TextBoxAnnotation) {
      if (typeof obj.boxStroke === 'string') s.stroke = obj.boxStroke;
      s.borderless = (obj.boxStrokeWidth ?? 0) === 0;
      if (!s.borderless) s.strokeWidth = obj.boxStrokeWidth ?? s.strokeWidth;
      if (typeof obj.boxFill === 'string') s.fill = obj.boxFill;
      const t = this.effectiveTextStyle(obj);
      s.textColor = t.textColor;
      s.fontSize = t.fontSize;
      s.bold = t.bold;
      return s;
    }
    if (typeof obj.stroke === 'string') s.stroke = obj.stroke;
    if (obj instanceof Rect) {
      s.borderless = (obj.strokeWidth ?? 0) === 0;
      if (!s.borderless) s.strokeWidth = obj.strokeWidth ?? s.strokeWidth;
      if (typeof obj.fill === 'string') s.fill = obj.fill;
    } else if (typeof obj.strokeWidth === 'number') {
      s.strokeWidth = obj.strokeWidth;
    }
    return s;
  }

  /** Colour / size / bold shown for a text box: the selected range's first char while editing, else
   *  the whole-box values. */
  private effectiveTextStyle(obj: TextBoxAnnotation): { textColor: string; fontSize: number; bold: boolean } {
    const hasRange = obj.isEditing && (obj.selectionEnd ?? 0) > (obj.selectionStart ?? 0);
    const st = hasRange ? obj.getSelectionStyles(obj.selectionStart, obj.selectionStart + 1, true)[0] : undefined;
    const weight = (st?.fontWeight ?? obj.fontWeight) as string | number | undefined;
    return {
      textColor: (st?.fill as string) ?? (obj.fill as string) ?? this.style.textColor,
      fontSize: (st?.fontSize as number) ?? (obj.fontSize as number) ?? this.style.fontSize,
      bold: weight === 'bold' || weight === 700,
    };
  }

  getStyle(): DrawStyle {
    return this.style;
  }

  deleteSelected(): void {
    // The title box is structural — never deletable, even inside a multi-selection.
    const active = this.canvas.getActiveObjects().filter((o) => !isTitle(o));
    if (active.length === 0) return;
    this.canvas.remove(...active);
    this.canvas.discardActiveObject();
    this.canvas.requestRenderAll();
    this.pushHistory();
  }

  async undo(): Promise<void> {
    if (this.histIndex <= 0) return;
    this.histIndex -= 1;
    await this.applyState(this.history[this.histIndex]);
  }

  async redo(): Promise<void> {
    if (this.histIndex >= this.history.length - 1) return;
    this.histIndex += 1;
    await this.applyState(this.history[this.histIndex]);
  }

  // ---- Serialization: split the one canvas by region. ----

  private editableObjects(): FabricObject[] {
    return this.canvas.getObjects().filter((o) => !isChrome(o) && !isGhost(o));
  }

  /**
   * One object's durable representation, always in PAGE coordinates. While a multi-selection is live
   * Fabric re-bases its members into the transient ActiveSelection's own coordinate space, so a plain
   * `toObject()` would write selection-relative left/top into the saved document and every drawing in
   * that selection would jump the next time the review is opened. The selection is a UI artifact; the
   * document is always canvas space, so serialize through the group transform and restore the object
   * to the selection's space untouched.
   */
  private objectJson(obj: FabricObject): Record<string, unknown> {
    const group = obj.group;
    if (!group) return obj.toObject([...TJ_PROPS]) as Record<string, unknown>;
    const inSelection = obj.calcOwnMatrix();
    util.sendObjectToPlane(obj, group.calcTransformMatrix());
    const data = obj.toObject([...TJ_PROPS]) as Record<string, unknown>;
    util.applyTransformToObject(obj, inSelection);
    obj.setCoords();
    return data;
  }

  private objectsJson(objs: FabricObject[], withPage: boolean): string {
    const data: Record<string, unknown> = { version: '6', objects: objs.map((o) => this.objectJson(o)) };
    if (withPage) data.tjPage = { width: this.pageW, height: this.pageH };
    return JSON.stringify(data);
  }

  /** The review page's objects (+ page size) — the Entry's durable canvas JSON. */
  serializePage(): string {
    return this.objectsJson(
      this.editableObjects().filter((o) => this.regionOf(o) === 'page'),
      true,
    );
  }

  /** The stamp strip's objects — the global stamp library document. */
  serializeStrip(): string {
    return this.objectsJson(
      this.editableObjects().filter((o) => this.regionOf(o) === 'strip'),
      false,
    );
  }

  /** Everything editable (page + strip) — the undo/redo snapshot. */
  private serializeAll(): string {
    return this.objectsJson(this.editableObjects(), true);
  }

  /**
   * A scaled-down JPEG snapshot of the review PAGE (screenshots + annotations; the strip and divider
   * are cropped out) for the list thumbnail. Rendered view-independently: the on-screen zoom is
   * momentarily reset so the capture always covers exactly [0..pageW] x [0..pageH] at a fixed width.
   */
  renderThumbnail(): string {
    const saved = this.canvas.viewportTransform;
    this.canvas.setViewportTransform([1, 0, 0, 1, 0, 0]);
    this.capturing = true; // keep the transient browse-highlight halo out of the saved thumbnail
    try {
      return this.canvas.toDataURL({
        format: 'jpeg',
        quality: 0.72,
        multiplier: THUMB_W / this.pageW,
        left: 0,
        top: 0,
        width: this.pageW,
        height: this.pageH,
        enableRetinaScaling: false,
      });
    } finally {
      this.capturing = false;
      this.canvas.setViewportTransform(saved);
    }
  }

  /** Capture the exact history revision about to be serialized, or null before an Entry has loaded. */
  captureSaveVersion(): number | null {
    return this.histIndex >= 0 ? this.historyRevisions[this.histIndex] : null;
  }

  /** Confirm only the revision that was actually written; later edits remain dirty. */
  markSaved(version: number): void {
    this.savedRevision = version;
    this.emit();
  }

  /** True when there are edits not yet written (history is ahead of the last save). */
  isDirty(): boolean {
    return this.histIndex >= 0 && this.historyRevisions[this.histIndex] !== this.savedRevision;
  }

  /**
   * Force-commit an in-progress text edit. Fabric does NOT exit text editing when focus leaves the
   * canvas (its blur() only stops the cursor blink), so switching reviews or closing the app would
   * otherwise silently discard freshly typed text. Exiting runs the normal commit / empty-box-drop +
   * autosave path. A no-op when nothing is being edited, so it is safe to call at any teardown boundary.
   */
  commitTextEditing(): void {
    const obj = this.canvas.getActiveObject();
    if (obj instanceof TextBoxAnnotation && obj.isEditing) obj.exitEditing();
  }

  dispose(): void {
    cancelAnimationFrame(this.flashRAF);
    void this.canvas.dispose();
  }

  /**
   * Fires before Fabric decides whether to begin a rubber-band group selector. Fabric starts one for
   * ANY evented-but-non-selectable target (a pinned/locked drawing, a locked-palette stamp), which
   * makes pressing such an object "pull a selection box out of it" instead of doing nothing. Turn
   * group-selection off for this gesture here — before Fabric's decision — and restore it on mouse:up.
   * An empty-space press (no target) still starts a marquee as usual.
   */
  private onDownBefore(opt: TPointerEventInfo<TPointerEvent>): void {
    if ((opt.e as MouseEvent).button !== 0 || this.tool !== 'select') return;
    const t = opt.target ?? null;
    if (t && !isChrome(t) && !t.selectable) {
      this.canvas.selection = false;
      this.selectionSuppressed = true;
    }
  }

  /**
   * Creation-only minimum width: keep the second point at least MM_MIN_WIDTH from the first so a bare
   * click or a near-vertical drag still leaves a grabbable mark. Editing a handle imposes NO minimum —
   * the two anchors stay symmetric and may share an x, so dragging one never pushes the other.
   */
  private mmCreatePoint(x: number, y: number): { x: number; y: number } {
    const dx = x - this.startX;
    if (Math.abs(dx) >= MM_MIN_WIDTH) return { x, y };
    return { x: this.startX + (dx < 0 ? -MM_MIN_WIDTH : MM_MIN_WIDTH), y };
  }

  private onDown(opt: TPointerEventInfo<TPointerEvent>): void {
    const e = opt.e as MouseEvent;
    if (e.button === 2) {
      this.onRightClick(opt, e);
      return;
    }
    this.pointerSelectionTarget = null;
    if (this.tool === 'select') {
      const t = opt.target ?? null;
      this.didMove = false;
      const p = this.canvas.getScenePoint(opt.e);
      if (t instanceof TextBoxAnnotation) {
        const hit = this.textLinkAtPointer(t, opt.e);
        if (hit && (!t.isEditing || e.ctrlKey || e.metaKey)) {
          this.pendingLinkClick = { target: { ...hit.target }, x: p.x, y: p.y };
        } else {
          this.pendingLinkClick = null;
        }
      } else {
        this.pendingLinkClick = null;
      }
      // Locked palette: pressing a stamp in the strip pulls out a translucent COPY (the original stays
      // put). Resolve the stamp by GEOMETRY — the pointer is over a strip stamp — rather than Fabric's
      // `evented` hit-target, so a transient load/hit glitch can never make the strip feel dead.
      if (this.paletteLocked && this.regionAt(p.x) === 'strip') {
        const stamp = this.stripStampUnder(p);
        if (stamp) {
          this.startGhostDrag(stamp, p.x, p.y);
          this.dragHome = null;
          return;
        }
      }
      // Otherwise remember where a drag starts so a cross-region drop can move / snap back.
      this.dragHome =
        t && !isChrome(t) && !isLocked(t)
          ? { obj: t, left: t.left ?? 0, top: t.top ?? 0, region: this.regionOf(t) }
          : null;
      this.pointerSelectionTarget = t && !isLocked(t) && isAnnotation(t) ? t : null;
      return;
    }
    if (this.tool === 'draw') return;
    const toolMagnet = TOOL_MAGNET[this.tool];
    const raw = this.canvas.getScenePoint(opt.e);
    const p = toolMagnet ? this.magnetize(opt.e, raw, toolMagnet) : raw;
    this.startX = p.x;
    this.startY = p.y;
    this.endX = p.x;
    this.endY = p.y;

    if (this.tool === 'text') {
      const tb = this.makeTextBox(p.x, p.y);
      this.insertAtLayer(tb, this.highestLayerId(), 'top');
      this.applyTool('select');
      this.canvas.setActiveObject(tb);
      this.newTextBox = tb;
      tb.enterEditing();
      return;
    }

    this.drawing = true;
    const dash = dashArray(this.style.dash, this.style.strokeWidth);
    if (this.tool === 'rect') {
      this.draft = new Rect({
        left: p.x,
        top: p.y,
        width: 1,
        height: 1,
        fill: this.style.fill,
        stroke: this.style.stroke,
        strokeWidth: this.style.borderless ? 0 : this.style.strokeWidth,
        opacity: this.style.opacity,
        strokeDashArray: dash,
      });
    } else if (this.tool === 'mm') {
      const mm = new MeasuredMove({
        stroke: this.style.stroke,
        strokeWidth: this.style.strokeWidth,
        opacity: this.style.opacity,
      });
      const b = this.mmCreatePoint(p.x, p.y);
      setMmFromAnchors(mm, p.x, p.y, b.x, b.y);
      attachMmControls(mm);
      this.draft = mm;
    } else {
      this.draft = new Line([p.x, p.y, p.x, p.y], {
        stroke: this.style.stroke,
        strokeWidth: this.style.strokeWidth,
        opacity: this.style.opacity,
        strokeDashArray: dash,
      });
    }
    this.draft.selectable = false;
    this.draft.evented = false;
    this.canvas.add(this.draft);
  }

  private onRightClick(opt: TPointerEventInfo<TPointerEvent>, e: MouseEvent): void {
    const target = opt.target ?? null;
    const targetIsStamp = target !== null && isAnnotation(target) && this.regionOf(target) === 'strip';
    if (targetIsStamp && this.paletteLocked) return;
    this.contextTarget = target;
    const textLink = target instanceof TextBoxAnnotation ? this.textContextAtPointer(target, opt.e) : null;
    const locked = target ? isLocked(target) : false;
    if (target && !locked) {
      this.canvas.setActiveObject(target);
      this.canvas.requestRenderAll();
    }
    this.contextCb?.({
      x: e.clientX,
      y: e.clientY,
      hasSelection: target !== null || this.canvas.getActiveObjects().length > 0,
      isImage: target instanceof FabricImage,
      isLocked: locked,
      layerId: target ? (tjMeta(target).tjLayerId ?? null) : null,
      isStamp: targetIsStamp,
      arrange: target ? this.arrangeObjects([target]) : this.arrangeObjects(this.activeArrangeObjects()),
      annotation:
        target && isAnnotation(target) ? this.readAnnotation(target) : null,
      textLink,
    });
  }

  private onMove(opt: TPointerEventInfo<TPointerEvent>): void {
    if (this.pendingLinkClick) {
      const p = this.canvas.getScenePoint(opt.e);
      if (Math.hypot(p.x - this.pendingLinkClick.x, p.y - this.pendingLinkClick.y) >= MIN_DRAG) {
        this.pendingLinkClick = null;
      }
    }
    if (!this.drawing && !this.ghostDrag && this.tool === 'select') {
      const target = opt.target;
      const event = opt.e as MouseEvent;
      const linked =
        target instanceof TextBoxAnnotation &&
        this.textLinkAtPointer(target, opt.e) !== null &&
        (!target.isEditing || event.ctrlKey || event.metaKey);
      // Fabric has already resolved the active control's directional resize/rotate cursor before this
      // event reaches us. Override it only for an actual hyperlink; otherwise leave that result intact.
      if (linked) this.canvas.setCursor('pointer');
    }
    if (this.ghostDrag) {
      const drag = this.ghostDrag;
      const p = this.canvas.getScenePoint(opt.e);
      drag.lastP = { x: p.x, y: p.y };
      drag.moved = true;
      if (drag.obj) {
        drag.obj.visible = true;
        drag.obj.set({ left: p.x - drag.grab.dx, top: p.y - drag.grab.dy });
        drag.obj.setCoords();
        this.canvas.requestRenderAll();
      }
      return;
    }
    if (!this.drawing || !this.draft) {
      // Before pressing, Alt shows where a new shape would start.
      if (!this.drawing && !this.ghostDrag) {
        const hoverMagnet = TOOL_MAGNET[this.tool];
        const hover = this.canvas.getScenePoint(opt.e);
        this.lastHover = hover;
        if (hoverMagnet) this.magnetize(opt.e, hover, hoverMagnet);
      }
      return;
    }
    const p = this.canvas.getScenePoint(opt.e);
    let x = p.x;
    let y = p.y;

    if (this.tool === 'rect') {
      ({ x, y } = this.magnetize(opt.e, p, 'y'));
      const rect = this.draft as Rect;
      rect.set({
        left: Math.min(this.startX, x),
        top: Math.min(this.startY, y),
        width: Math.abs(x - this.startX),
        height: Math.abs(y - this.startY),
      });
    } else if (this.tool === 'mm') {
      const mm = this.draft as MeasuredMove;
      const m = this.magnetize(opt.e, p, 'xy');
      // Ctrl holds the measured level where it is (latched or not) and only stretches the lines sideways.
      const by = (opt.e as MouseEvent).ctrlKey ? mmAnchorScene(mm, 'b').y : m.y;
      const b = this.mmCreatePoint(m.x, by);
      setMmFromAnchors(mm, this.startX, this.startY, b.x, b.y);
    } else {
      if (this.tool === 'hline') {
        // The line's height was fixed (and latched) at the press; the drag only sets its length.
        y = this.startY;
        this.setMagnetMark(null);
      } else if ((opt.e as MouseEvent).ctrlKey) {
        [x, y] = snapTo45(this.startX, this.startY, x, y);
        this.setMagnetMark(null);
      } else {
        ({ x, y } = this.magnetize(opt.e, p, 'xy'));
      }
      this.endX = x;
      this.endY = y;
      (this.draft as Line).set({ x2: x, y2: y });
    }
    this.canvas.requestRenderAll();
  }

  private onUp(): void {
    this.setMagnetMark(null);
    const linkClick = !this.didMove ? this.pendingLinkClick : null;
    this.pendingLinkClick = null;
    const clickedAnnotation = !this.didMove ? this.pointerSelectionTarget : null;
    this.pointerSelectionTarget = null;
    if (this.selectionSuppressed) {
      this.selectionSuppressed = false;
      this.canvas.selection = this.tool === 'select';
    }
    if (this.ghostDrag) {
      const activate = linkClick && !this.ghostDrag.moved ? linkClick.target : null;
      this.finishGhostDrag();
      if (activate) this.linkActivateCb?.(activate);
      return;
    }
    if (this.dragHome && this.didMove) {
      this.handleDrop();
      this.dragHome = null;
      this.didMove = false;
    }
    if (clickedAnnotation) {
      const active = this.canvas.getActiveObjects();
      if (active.length === 1 && active[0] === clickedAnnotation) this.emitSelection('pointer');
    }
    if (linkClick) this.linkActivateCb?.(linkClick.target);
    if (!this.drawing) return;
    this.drawing = false;
    const draft = this.draft;
    this.draft = null;
    if (!draft) return;

    let created: FabricObject | null = null;
    if (this.tool === 'rect') {
      const rect = draft as Rect;
      if ((rect.width ?? 0) >= MIN_DRAG || (rect.height ?? 0) >= MIN_DRAG) {
        ensureAnnotation(rect);
        tjMeta(rect).tjLayerId = this.highestLayerId();
        created = rect;
      } else {
        this.canvas.remove(rect);
      }
    } else if (this.tool === 'mm') {
      // A measured move is never discarded — a bare click keeps a min-width flat line you can pull open.
      ensureAnnotation(draft);
      tjMeta(draft).tjLayerId = this.highestLayerId();
      created = draft;
    } else {
      // line / hline / arrow: swap the preview for an endpoint-editable segment.
      this.canvas.remove(draft);
      if (Math.hypot(this.endX - this.startX, this.endY - this.startY) >= MIN_DRAG) {
        created = this.makeSegment(this.startX, this.startY, this.endX, this.endY, this.tool === 'arrow');
        this.insertAtLayer(created, this.highestLayerId(), 'top');
      }
    }

    if (created) {
      this.insertAtLayer(created, tjMeta(created).tjLayerId ?? this.highestLayerId(), 'top');
      // PPT-style: finishing a shape returns to select so any object is movable on hover.
      this.applyTool('select');
      this.canvas.setActiveObject(created);
      this.canvas.requestRenderAll();
      this.pushHistory();
    } else {
      this.canvas.requestRenderAll();
    }
  }

  /**
   * Resolve a drag that just ended. Region crossings decide the outcome:
   * pulling a stamp onto the page leaves a fresh copy (the palette keeps the original); dropping a
   * page drawing into an unlocked strip turns it into a stamp; disallowed moves snap back.
   */
  private handleDrop(): void {
    const home = this.dragHome;
    if (!home) return;
    const obj = home.obj;
    // Dragging several drawings at once reports Fabric's transient ActiveSelection, which never lives
    // in the canvas object list — only a real object that vanished mid-drag aborts the drop. Without
    // this the whole move was silently dropped (mouse:up suppresses Fabric's own object:modified).
    const selection = obj instanceof ActiveSelection ? obj : null;
    if (!selection && !this.canvas.getObjects().includes(obj)) return;
    // The region rules read every dropped drawing, so a multi-selection can never sneak a page drawing
    // into the locked palette just because the group's centre happened to stay on the page.
    const dropped = selection ? selection.getObjects() : [obj];
    const landedInStrip = dropped.filter((o) => this.regionOf(o) === 'strip');
    const end = this.regionOf(obj);

    if (this.paletteLocked) {
      if (landedInStrip.length > 0) this.snapBack(obj, home); // locked: can't add to the palette by dragging in
    } else if (landedInStrip.some((o) => o instanceof FabricImage)) {
      this.snapBack(obj, home); // screenshots can't become stamps
    }
    // Otherwise the palette is unlocked and the canvas behaves as one continuous surface: a stamp
    // dragged onto the page MOVES out of the palette, a drawing dragged into the strip becomes a
    // stamp, and a same-region drag just rearranges — all kept exactly where they were dropped.

    if (!selection && home.region === 'strip' && end === 'page') {
      this.insertAtLayer(obj, tjMeta(obj).tjLayerId ?? this.highestLayerId(), 'top');
    }
    obj.setCoords();
    this.canvas.requestRenderAll();
    this.pushHistory();
  }

  private snapBack(obj: FabricObject, home: { left: number; top: number }): void {
    obj.set({ left: home.left, top: home.top });
    obj.setCoords();
  }

  // ---- Locked-palette drag-out: a translucent copy follows the cursor; the original never moves. ----

  private startGhostDrag(source: FabricObject, px: number, py: number): void {
    const drag: GhostDrag = {
      source,
      obj: null,
      grab: { dx: px - (source.left ?? 0), dy: py - (source.top ?? 0) },
      lastP: { x: px, y: py },
      opacity: source.opacity ?? 1,
      moved: false,
    };
    this.ghostDrag = drag;
    this.canvas.discardActiveObject();
    // Suppress marquee selection for the duration of the pull-out (restored on mouse:up), even when the
    // press produced no Fabric target (the transient this whole path guards against).
    this.canvas.selection = false;
    this.selectionSuppressed = true;
    const serialized = source.toObject([...TJ_PROPS]) as Record<string, unknown>;
    void (async () => {
      const [g] = await util.enlivenObjects<FabricObject>([serialized]);
      if (this.ghostDrag !== drag) return; // gesture ended before the clone was ready
      reattachControls(g);
      tjMeta(g).tjGhost = true;
      g.set({ opacity: drag.opacity * 0.45, selectable: false, evented: false });
      g.visible = drag.moved; // stay hidden until the first move (no flicker on a plain click)
      g.set({ left: drag.lastP.x - drag.grab.dx, top: drag.lastP.y - drag.grab.dy });
      g.setCoords();
      drag.obj = g;
      this.canvas.add(g);
      this.canvas.requestRenderAll();
    })();
  }

  private finishGhostDrag(): void {
    const drag = this.ghostDrag;
    this.ghostDrag = null;
    if (!drag) return;
    if (drag.obj) this.canvas.remove(drag.obj);
    // Solidify only if the copy was actually dragged onto the page (the copy is built from the
    // source, not the ghost, so it works even if the async ghost never rendered).
    if (drag.moved && drag.lastP.x < this.pageW + GAP / 2) {
      void this.solidifyCopy(drag.source, drag.lastP.x - drag.grab.dx, drag.lastP.y - drag.grab.dy, drag.opacity);
    } else {
      this.canvas.requestRenderAll();
    }
  }

  /** Enliven a serialized drawing into a fresh, independent annotation (new id; optionally drop result). */
  private async reviveClone(
    serialized: Record<string, unknown>,
    opts: { dropResult?: boolean } = {},
  ): Promise<FabricObject> {
    const [obj] = await util.enlivenObjects<FabricObject>([serialized]);
    reattachControls(obj);
    const a = tjMeta(obj);
    a.tjId = crypto.randomUUID();
    if (opts.dropResult) {
      a.tjResult = undefined;
    }
    return obj;
  }

  /** Add a freshly-built object to the page, select it, and record one history step. */
  private placeNew(obj: FabricObject): void {
    obj.setCoords();
    this.insertAtLayer(obj, tjMeta(obj).tjLayerId ?? this.highestLayerId(), 'top');
    this.applyTool('select');
    this.canvas.setActiveObject(obj);
    this.canvas.requestRenderAll();
    this.pushHistory();
  }

  /** Materialise the dragged-out copy as a solid, independent page annotation (new id, no result). */
  private async solidifyCopy(source: FabricObject, left: number, top: number, opacity: number): Promise<void> {
    const obj = await this.reviveClone(source.toObject([...TJ_PROPS]) as Record<string, unknown>, {
      dropResult: true,
    });
    obj.set({ left, top, opacity, selectable: true, evented: true });
    this.placeNew(obj);
  }

  private makeSegment(x1: number, y1: number, x2: number, y2: number, arrow: boolean): Polyline {
    const points = [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ];
    const options = {
      stroke: this.style.stroke,
      strokeWidth: this.style.strokeWidth,
      fill: '',
      opacity: this.style.opacity,
      strokeDashArray: dashArray(this.style.dash, this.style.strokeWidth),
      strokeLineCap: 'round' as const,
      objectCaching: false,
    };
    const seg = arrow ? new ArrowPoly(points, options) : new Polyline(points, options);
    attachSegmentControls(seg);
    ensureAnnotation(seg);
    return seg;
  }

  private makeTextBox(x: number, y: number): TextBoxAnnotation {
    const tb = new TextBoxAnnotation('', {
      left: x,
      top: y,
      width: 200,
      fontSize: this.style.fontSize,
      fill: this.style.textColor,
      fontWeight: this.style.bold ? 'bold' : 'normal',
      opacity: this.style.opacity,
      padding: 6,
      objectCaching: false,
      // Wrap per grapheme so narrowing the width always adds lines, even for a
      // single spaceless word or CJK text (Fabric word-wrap can't break those).
      splitByGrapheme: true,
    });
    tb.boxStroke = this.style.stroke;
    tb.boxStrokeWidth = this.style.borderless ? 0 : this.style.strokeWidth;
    tb.boxFill = this.style.fill;
    tb.boxDash = dashArray(this.style.dash, this.style.strokeWidth);
    attachTextControls(tb);
    ensureAnnotation(tb);
    return tb;
  }

  /** On exit: discard an empty box (Office-style — no text means it was never created); else commit. */
  private onTextEditExit(target: FabricObject | null): void {
    if (target instanceof TextBoxAnnotation) {
      if ((target.text ?? '').trim() === '' && !isTitle(target)) {
        this.canvas.remove(target);
        this.canvas.requestRenderAll();
        if (this.newTextBox !== target) this.pushHistory();
      } else {
        this.pushHistory();
      }
    }
    this.newTextBox = null;
    this.emitSelectionStyle();
  }

  private freezeTextLinkRange(
    obj: TextBoxAnnotation,
    start: number,
    end: number,
    target?: InternalLinkTarget,
  ): TextLinkContext {
    const graphemes = obj.graphemeSplit(obj.text ?? '');
    this.frozenTextLinkRange = { obj, start, end, textSnapshot: obj.text ?? '' };
    return { text: graphemes.slice(start, end).join(''), start, end, target };
  }

  private textLinkAtPointer(obj: TextBoxAnnotation, event: TPointerEvent): TextLinkSpan | null {
    const index = obj.getSelectionStartFromPointer(event);
    return (obj.tjTextLinks ?? []).find((span) => span.start <= index && index < span.end) ?? null;
  }

  private textContextAtPointer(obj: TextBoxAnnotation, event: TPointerEvent): TextLinkContext | null {
    const hit = this.textLinkAtPointer(obj, event);
    if (hit) return this.freezeTextLinkRange(obj, hit.start, hit.end, hit.target);
    if (obj.isEditing && obj.selectionEnd > obj.selectionStart) {
      return this.freezeTextLinkRange(obj, obj.selectionStart, obj.selectionEnd);
    }
    this.frozenTextLinkRange = null;
    return null;
  }

  private pushHistory(): void {
    if (this.restoring) return;
    const snapshot = this.serializeAll();
    if (this.histIndex >= 0 && this.history[this.histIndex] === snapshot) return;
    this.history = this.history.slice(0, this.histIndex + 1);
    this.historyRevisions = this.historyRevisions.slice(0, this.histIndex + 1);
    this.history.push(snapshot);
    this.historyRevisions.push(++this.nextHistoryRevision);
    this.histIndex = this.history.length - 1;
    this.emit();
    this.contentChangedCb?.(); // every committed edit auto-saves (page + strip)
  }

  private async applyState(json: string): Promise<void> {
    this.restoring = true;
    await this.hydrate(safeParse(json) ?? { objects: [] });
    this.refreshZoom();
    this.applyTool(this.tool);
    this.canvas.requestRenderAll();
    this.restoring = false;
    this.emit();
  }

  // ---- Annotation data: any page drawing carries id + tags + result. ----

  /** The review-page annotations, projected for the index (screenshots and stamps are excluded). */
  extractAnnotations(): Annotation[] {
    const out: Annotation[] = [];
    for (const obj of this.canvas.getObjects()) {
      const a = tjMeta(obj);
      if (typeof a.tjId !== 'string') continue; // images (screenshots) / chrome are not annotations
      if (isGhost(obj)) continue; // a transient drag-out ghost is not an annotation
      if (this.regionOf(obj) === 'strip') continue; // strip stamps belong to the palette, not the Entry
      obj.setCoords();
      const box = obj.getBoundingRect();
      const ann: Annotation = {
        id: a.tjId,
        bounds: { x: box.left, y: box.top, width: box.width, height: box.height },
        tags: (a.tjTags ?? []).map((t) => ({ group: t.group, value: t.value })),
      };
      if (a.tjResult && Object.keys(a.tjResult).length > 0) ann.result = { ...a.tjResult };
      out.push(ann);
    }
    return out;
  }

  /** Read an annotation object's tag / result data. */
  private readAnnotation(obj: FabricObject): AnnotationSelection {
    const a = tjMeta(obj);
    return {
      id: a.tjId as string,
      tags: (a.tjTags ?? []).map((t) => ({ group: t.group, value: t.value })),
      result: { ...(a.tjResult ?? {}) },
      layerId: a.tjLayerId ?? BASE_CANVAS_LAYER_ID,
      isStamp: this.regionOf(obj) === 'strip',
    };
  }

  setStampTargetLayer(id: string, layerId: string): void {
    this.layerRank(layerId);
    const obj = this.canvas.getObjects().find((object) => tjMeta(object).tjId === id);
    if (!obj || this.regionOf(obj) !== 'strip') return;
    tjMeta(obj).tjLayerId = layerId;
    this.pushHistory();
    this.emitSelection();
  }

  /** Select an annotation by id (following a link); false if it is not on this page. */
  selectAnnotationById(annotationId: string): boolean {
    const obj = this.canvas.getObjects().find((o) => tjMeta(o).tjId === annotationId);
    if (!obj) return false;
    this.applyTool('select');
    this.canvas.setActiveObject(obj);
    this.canvas.requestRenderAll();
    return true;
  }

  /** Replace an annotation's tags and result as one history step. */
  applyAnnotationEdits(id: string, tags: Tag[], result: Result): void {
    const obj = this.canvas.getObjects().find((o) => tjMeta(o).tjId === id);
    if (!obj) return;
    const a = tjMeta(obj);
    a.tjTags = tags.map((t) => ({ group: t.group, value: t.value }));
    a.tjResult = Object.keys(result).length > 0 ? { ...result } : undefined;
    this.canvas.requestRenderAll();
    this.pushHistory();
  }

  /**
   * Briefly halo the annotations carrying any of `tags` when a review is opened from a value bucket.
   * Callers resolve a folder tag to its string descendants before calling this (a folder can never be
   * an object's own tag) — this always does a plain OR-match against the objects' own stored tags.
   * Pure render transform: computed from the active tag(s) + live bounds, drawn in `after:render`,
   * never an object / never persisted. No viewport change, no dimming.
   */
  flashTagsHighlight(tags: Tag[]): void {
    this.flashObjects(
      this.taggableObjects().filter((o) =>
        (tjMeta(o).tjTags ?? []).some((t) => tags.some((tag) => t.group === tag.group && t.value === tag.value)),
      ),
    );
  }

  /** Briefly halo specific annotations by id — the View-match highlight (the co-occurring trade). */
  flashAnnotationHighlight(ids: string[]): void {
    if (ids.length === 0) return;
    const want = new Set(ids);
    this.flashObjects(this.taggableObjects().filter((o) => want.has(tjMeta(o).tjId as string)));
  }

  /** Where an annotation currently sits on screen (client CSS px), or null when it is not on this page. */
  annotationClientRect(id: string): DOMRect | null {
    const obj = this.taggableObjects().find((o) => tjMeta(o).tjId === id);
    if (!obj) return null;
    obj.setCoords();
    const r = obj.getBoundingRect();
    const vt = this.canvas.viewportTransform;
    const zoom = vt[0];
    const element = this.canvas.getElement().getBoundingClientRect();
    return new DOMRect(element.left + r.left * zoom + vt[4], element.top + r.top * zoom + vt[5], r.width * zoom, r.height * zoom);
  }

  /** How long one halo plays with the current appearance. */
  highlightDurationMs(): number {
    return highlightDurationMs(this.appearance.highlightStyle);
  }

  /** Page annotations only (carry a tjId, not a strip stamp) — the highlight candidates. */
  private taggableObjects(): FabricObject[] {
    return this.canvas.getObjects().filter((o) => typeof tjMeta(o).tjId === 'string' && this.regionOf(o) !== 'strip');
  }

  /** Choose how the halo is painted (machine-local preference; changes take effect on the next flash). */
  setHighlightAppearance(appearance: AppearanceSettings): void {
    this.appearance = appearance;
  }

  /** The chart candle colours the Alt magnet looks for (machine-local; undefined = estimate per screenshot). */
  setCandleColors(up: string | undefined, down: string | undefined): void {
    this.magnet.setColours(up, down);
  }

  /** Alt went down: a fresh press, and the latch preview appears at once if a drawing tool hovers a candle. */
  magnetKeyDown(): void {
    this.magnetUsedThisAlt = false;
    const mode = TOOL_MAGNET[this.tool];
    if (mode && !this.drawing && this.lastHover) this.setMagnetMark(this.snapToCandle(this.lastHover, mode));
  }

  /**
   * Alt was released (or the window lost it): the latch disappears. Returns true when a pointer gesture
   * latched during this press, so the shell can keep that release from also toggling the window menu
   * bar. The key-down preview alone does not count: a bare Alt tap still reaches the menu bar.
   */
  magnetKeyUp(): boolean {
    const used = this.magnetUsedThisAlt;
    this.magnetUsedThisAlt = false;
    this.setMagnetMark(null);
    return used;
  }

  /** Snap `p` to a candle while Alt (and not Ctrl) is held, showing the latch; otherwise `p` unchanged. */
  private magnetize(e: TPointerEvent, p: Point, mode: MagnetMode): Point {
    const ev = e as MouseEvent;
    const hit = ev.altKey && !ev.ctrlKey && !ev.metaKey ? this.snapToCandle(p, mode) : null;
    if (hit) this.magnetUsedThisAlt = true;
    this.setMagnetMark(hit);
    return hit ?? p;
  }

  private snapToCandle(p: Point, mode: MagnetMode): Point | null {
    const screenshots = this.canvas
      .getObjects()
      .filter((o): o is FabricImage => o instanceof FabricImage && o.visible && this.regionOf(o) === 'page');
    return this.magnet.snap(p, mode, this.canvas.getZoom(), screenshots);
  }

  private setMagnetMark(mark: Point | null): void {
    const current = this.magnetMark;
    if (current === mark || (current && mark && current.x === mark.x && current.y === mark.y)) return;
    this.magnetMark = mark;
    this.canvas.requestRenderAll();
  }

  /** The latch dot: drawn over everything in screen space (constant size at any zoom), never an object. */
  private drawMagnetMark(): void {
    const mark = this.magnetMark;
    if (!mark || this.capturing) return;
    const vt = this.canvas.viewportTransform;
    const x = mark.x * vt[0] + vt[4];
    const y = mark.y * vt[3] + vt[5];
    const ctx = this.canvas.getContext();
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#2962ff';
    ctx.fill();
    ctx.restore();
  }

  /** Start the transient halo over these objects' live bounds (derived, never persisted). */
  private flashObjects(objs: FabricObject[]): void {
    const bounds = objs.map((o) => {
      o.setCoords();
      return o.getBoundingRect();
    });
    if (bounds.length === 0) return;
    this.flash = { bounds, start: performance.now() };
    cancelAnimationFrame(this.flashRAF);
    const life = highlightDurationMs(this.appearance.highlightStyle);
    const tick = (): void => {
      if (!this.flash) return;
      if (performance.now() - this.flash.start >= life) {
        this.flash = null;
        this.canvas.requestRenderAll();
        return;
      }
      this.canvas.requestRenderAll();
      this.flashRAF = requestAnimationFrame(tick);
    };
    this.canvas.requestRenderAll();
    this.flashRAF = requestAnimationFrame(tick);
  }

  /**
   * Paint the transient browse highlight after Fabric draws the objects. The bounds are read live from
   * the tagged annotations and converted to device space, so the halo's weight and feather stay
   * constant at any zoom. Purely derived from the active tag + live bounds: never an object, never
   * persisted, and skipped while capturing the thumbnail.
   */
  private drawFlash(): void {
    if (!this.flash || this.capturing) return;
    const t = (performance.now() - this.flash.start) / highlightDurationMs(this.appearance.highlightStyle);
    const vt = this.canvas.viewportTransform;
    const zoom = vt[0];
    const rects = this.flash.bounds.map((r) => ({
      x: r.left * zoom + vt[4],
      y: r.top * zoom + vt[5],
      w: r.width * zoom,
      h: r.height * zoom,
    }));
    paintHighlight(this.canvas.getContext(), rects, t, this.appearance);
  }

  // ---- Clipboard: Ctrl+C / Ctrl+V duplicates a drawing on the page. ----

  /** Serialize the active annotation for the internal clipboard (Ctrl+C); null if none / a screenshot. */
  copyActiveAnnotation(): Record<string, unknown> | null {
    const obj = this.canvas.getActiveObject();
    if (!obj || !isAnnotation(obj)) return null;
    return obj.toObject([...TJ_PROPS]) as Record<string, unknown>;
  }

  /** Paste a serialized drawing as an independent new annotation, offset from the original (Ctrl+V). */
  async pasteSerializedAnnotation(serialized: Record<string, unknown>): Promise<void> {
    const obj = await this.reviveClone(serialized);
    obj.set({ left: (obj.left ?? 0) + 24, top: (obj.top ?? 0) + 24 });
    this.placeNew(obj);
  }

  /** True while a text box is open for editing (its caret is active) — a paste then belongs to the text. */
  isEditingText(): boolean {
    const obj = this.canvas.getActiveObject();
    return obj instanceof TextBoxAnnotation && obj.isEditing === true;
  }

  /**
   * Append clipboard text to the selected (not-editing) text box as plain characters that adopt the
   * box's OWN colour / size — never the source's, and never per-character styles (so the box-level
   * text-colour control stays authoritative). Returns false when no text box is the active target.
   */
  insertTextIntoActiveTextBox(text: string): boolean {
    const obj = this.canvas.getActiveObject();
    if (!(obj instanceof TextBoxAnnotation)) return false;
    // Append plain characters: they carry no per-character style, so they adopt the box's own colour /
    // size, while any manual per-character formatting already in the box is preserved.
    obj.set('text', (obj.text ?? '') + text.replace(/\r\n?/g, '\n'));
    obj.set('dirty', true);
    obj.initDimensions();
    obj.setCoords();
    this.canvas.requestRenderAll();
    this.pushHistory();
    return true;
  }

  private emit(): void {
    this.stateCb?.({
      canUndo: this.histIndex > 0,
      canRedo: this.histIndex < this.history.length - 1,
      dirty: this.isDirty(),
      hasSelection: this.canvas.getActiveObjects().length > 0,
      arrange: this.arrangeObjects(this.activeArrangeObjects()),
    });
    this.emitSelection();
    this.emitSelectionStyle();
  }

  private emitSelection(source: 'sync' | 'pointer' = 'sync'): void {
    if (!this.selectionCb) return;
    const active = this.canvas.getActiveObjects();
    const only = active.length === 1 ? active[0] : null;
    this.selectionCb(only && isAnnotation(only) ? this.readAnnotation(only) : null, source);
  }
}

function safeParse(json: string): { objects?: unknown[]; tjPage?: unknown } | null {
  try {
    return JSON.parse(json) as { objects?: unknown[]; tjPage?: unknown };
  } catch {
    return null;
  }
}
