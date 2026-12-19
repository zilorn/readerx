import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { createAndroidBackHandler } from "../lib/androidBack";
import { t } from "../lib/i18n";
import { CloseIcon, MinusIcon, PlusIcon, SaveIcon, RefreshIcon } from "./icons";

interface ReaderImagePreviewProps {
  src: string;
  alt?: string;
  saving?: boolean;
  onSave?: () => void;
  onClose: () => void;
}

interface Point {
  x: number;
  y: number;
}

interface ActivePointer {
  x: number;
  y: number;
  type: string;
}

interface PanGesture {
  kind: "pan";
  pointerId: number;
  startX: number;
  startY: number;
  startOffset: Point;
  moved: boolean;
}

interface PinchGesture {
  kind: "pinch";
  ids: [number, number];
  startDistance: number;
  startScale: number;
  /** 初始双指中点对应的图片坐标（相对图片中心，按初始缩放折算） */
  imageX: number;
  imageY: number;
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;
const ZOOM_STEP = 0.5;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * 阅读器插图预览：整屏查看原图，支持双指 / 滚轮缩放、缩放后拖动与双击复位。
 * 只消费已经可渲染的图片地址；原图保存由调用方通过 onSave 交给原生保存通道。
 */
export function ReaderImagePreview(props: ReaderImagePreviewProps) {
  const [scale, setScale] = createSignal(MIN_SCALE);
  const [offset, setOffset] = createSignal<Point>({ x: 0, y: 0 });
  const [loaded, setLoaded] = createSignal(false);
  const [broken, setBroken] = createSignal(false);

  let viewportRef: HTMLDivElement | undefined;
  let imageRef: HTMLImageElement | undefined;

  const pointers = new Map<number, ActivePointer>();
  let gesture: PanGesture | PinchGesture | null = null;
  let suppressClick = false;
  let previousFocus: HTMLElement | null = null;

  createAndroidBackHandler(() => true, () => props.onClose());

  function pointFromCenter(clientX: number, clientY: number): Point {
    const rect = viewportRef?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: clientX - (rect.left + rect.width / 2),
      y: clientY - (rect.top + rect.height / 2),
    };
  }

  function clampOffset(x: number, y: number, nextScale = scale()): Point {
    const view = viewportRef;
    const image = imageRef;
    if (!view || !image || !loaded()) return { x: 0, y: 0 };
    // clientWidth / clientHeight 是未应用 transform 的布局尺寸，即适应屏幕后的基准大小。
    const extraX = Math.max(0, (image.clientWidth * nextScale - view.clientWidth) / 2);
    const extraY = Math.max(0, (image.clientHeight * nextScale - view.clientHeight) / 2);
    return {
      x: clamp(x, -extraX, extraX),
      y: clamp(y, -extraY, extraY),
    };
  }

  function zoomAt(nextScale: number, clientX?: number, clientY?: number): void {
    if (!loaded()) return;
    const target = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    if (target === MIN_SCALE) {
      setScale(MIN_SCALE);
      setOffset({ x: 0, y: 0 });
      return;
    }
    const anchor =
      clientX === undefined || clientY === undefined
        ? { x: 0, y: 0 }
        : pointFromCenter(clientX, clientY);
    const previousScale = scale();
    const previousOffset = offset();
    // 锚点在图片上的位置保持不变：缩放后图片不会从手指 / 光标下跑开。
    const imageX = (anchor.x - previousOffset.x) / previousScale;
    const imageY = (anchor.y - previousOffset.y) / previousScale;
    setScale(target);
    setOffset(
      clampOffset(
        anchor.x - imageX * target,
        anchor.y - imageY * target,
        target,
      ),
    );
  }

  function beginPan(pointerId: number, x: number, y: number, moved = false): void {
    gesture = {
      kind: "pan",
      pointerId,
      startX: x,
      startY: y,
      startOffset: offset(),
      moved,
    };
  }

  function beginPinch(): void {
    const first = [...pointers.entries()][0];
    const second = [...pointers.entries()][1];
    if (!first || !second) return;
    const [idA, a] = first;
    const [idB, b] = second;
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const anchor = pointFromCenter(midX, midY);
    const currentScale = scale();
    const currentOffset = offset();
    gesture = {
      kind: "pinch",
      ids: [idA, idB],
      startDistance: Math.max(1, distance),
      startScale: currentScale,
      imageX: (anchor.x - currentOffset.x) / currentScale,
      imageY: (anchor.y - currentOffset.y) / currentScale,
    };
    suppressClick = true;
  }

  function onPointerDown(e: PointerEvent): void {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!viewportRef) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    try {
      viewportRef.setPointerCapture(e.pointerId);
    } catch {
      // 某些 WebView 在指针已失效时会拒绝捕获：手势仍按普通事件处理。
    }
    if (pointers.size === 1) beginPan(e.pointerId, e.clientX, e.clientY);
    else if (pointers.size === 2) beginPinch();
  }

  function onPointerMove(e: PointerEvent): void {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    const current = gesture;
    if (!current) return;
    if (current.kind === "pan") {
      if (current.pointerId !== e.pointerId) return;
      const dx = e.clientX - current.startX;
      const dy = e.clientY - current.startY;
      if (Math.hypot(dx, dy) > 6) current.moved = true;
      if (Math.hypot(dx, dy) > 6) suppressClick = true;
      if (!current.moved || !loaded()) return;
      setOffset(
        clampOffset(
          current.startOffset.x + dx,
          current.startOffset.y + dy,
        ),
      );
      return;
    }
    const a = pointers.get(current.ids[0]);
    const b = pointers.get(current.ids[1]);
    if (!a || !b || !loaded()) return;
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    const mid = pointFromCenter((a.x + b.x) / 2, (a.y + b.y) / 2);
    const nextScale = clamp(
      current.startScale * (distance / current.startDistance),
      MIN_SCALE,
      MAX_SCALE,
    );
    setScale(nextScale);
    setOffset(
      clampOffset(
        mid.x - current.imageX * nextScale,
        mid.y - current.imageY * nextScale,
        nextScale,
      ),
    );
  }

  function endPointer(e: PointerEvent): void {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    try {
      if (viewportRef?.hasPointerCapture(e.pointerId)) {
        viewportRef.releasePointerCapture(e.pointerId);
      }
    } catch {
      // 捕获已经失效时无需处理。
    }
    if (pointers.size === 0) {
      gesture = null;
      if (suppressClick) {
        // 本次 pointerup 之后合成的 click 不再当作「点背景关闭」。
        window.setTimeout(() => {
          suppressClick = false;
        }, 0);
      }
      return;
    }
    if (pointers.size === 1) {
      const [id, point] = [...pointers.entries()][0];
      // 双指抬起一指后继续拖动，不让剩下的手指突然跳回原位。
      beginPan(id, point.x, point.y, true);
    }
  }

  function onClick(e: MouseEvent): void {
    if (suppressClick) {
      e.preventDefault();
      e.stopPropagation();
      suppressClick = false;
      return;
    }
    // 点图片本身不关闭；双击图片用于切换放大。
    if ((e.target as Element | null)?.closest("img")) return;
    props.onClose();
  }

  function onDoubleClick(e: MouseEvent): void {
    if (!(e.target as Element | null)?.closest("img")) return;
    e.preventDefault();
    e.stopPropagation();
    if (scale() > MIN_SCALE + 0.01) zoomAt(MIN_SCALE);
    else zoomAt(2, e.clientX, e.clientY);
  }

  function toggleZoomIn(): void {
    zoomAt(scale() + ZOOM_STEP);
  }

  function toggleZoomOut(): void {
    zoomAt(scale() - ZOOM_STEP);
  }

  function onWheel(e: WheelEvent): void {
    if (!loaded()) return;
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0015);
    zoomAt(scale() * factor, e.clientX, e.clientY);
  }

  function onResize(): void {
    setOffset((current) => clampOffset(current.x, current.y));
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      props.onClose();
      return;
    }
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      e.stopPropagation();
      toggleZoomIn();
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      e.stopPropagation();
      toggleZoomOut();
    } else if (e.key === "0") {
      e.preventDefault();
      e.stopPropagation();
      zoomAt(MIN_SCALE);
    }
  }

  onMount(() => {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    viewportRef?.focus({ preventScroll: true });
    viewportRef?.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeydown, true);
    window.addEventListener("resize", onResize);
  });

  onCleanup(() => {
    viewportRef?.removeEventListener("wheel", onWheel);
    window.removeEventListener("keydown", onKeydown, true);
    window.removeEventListener("resize", onResize);
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  });

  return (
    <div
      data-reader-ui
      role="dialog"
      aria-modal="true"
      aria-label={t("reader.imagePreview")}
      class="absolute inset-0 z-[90] flex select-none flex-col bg-black text-white"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        class="flex flex-none items-center gap-2 px-3"
        style={{
          "padding-top": "calc(env(safe-area-inset-top) + 8px)",
          "padding-bottom": "8px",
        }}
      >
        <button
          type="button"
          class="grid h-10 w-10 flex-none place-items-center rounded-full bg-white/10 text-white transition-[scale,background-color] duration-100 hover:bg-white/20 active:scale-[0.94]"
          aria-label={t("common.close")}
          onClick={() => props.onClose()}
        >
          <CloseIcon size={20} />
        </button>
        <span class="min-w-0 flex-1 truncate text-center text-[14px] font-semibold">
          {props.alt?.trim() || t("reader.imagePreview")}
        </span>
        <Show
          when={props.onSave}
          fallback={<span class="h-10 w-10 flex-none" aria-hidden="true" />}
        >
          <button
            type="button"
            class="inline-flex h-10 flex-none items-center justify-center gap-1.5 rounded-full bg-white/10 px-3.5 text-[13px] font-semibold text-white transition-[scale,background-color,opacity] duration-100 hover:bg-white/20 active:scale-[0.96] disabled:opacity-50"
            aria-label={t("reader.saveImage")}
            disabled={props.saving}
            onClick={() => props.onSave?.()}
          >
            <Show
              when={!props.saving}
              fallback={<RefreshIcon size={16} class="animate-spin [animation-duration:1.2s]" />}
            >
              <SaveIcon size={16} />
            </Show>
            <span>{t("reader.saveImage")}</span>
          </button>
        </Show>
      </div>

      <div
        ref={viewportRef}
        tabIndex={-1}
        class="relative min-h-0 flex-1 touch-none overflow-hidden outline-none"
        style={{ "touch-action": "none" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onLostPointerCapture={endPointer}
        onClick={onClick}
        onDblClick={onDoubleClick}
      >
        <Show
          when={!broken()}
          fallback={
            <p class="pointer-events-none absolute inset-0 grid place-items-center px-8 text-center text-sm text-white/70">
              {t("reader.imageMissing")}
            </p>
          }
        >
          <img
            ref={imageRef}
            src={props.src}
            alt={props.alt ?? ""}
            draggable={false}
            class="pointer-events-auto absolute left-1/2 top-1/2 max-h-full max-w-full object-contain will-change-transform"
            style={{
              transform: `translate(-50%, -50%) translate3d(${offset().x}px, ${offset().y}px, 0) scale(${scale()})`,
              "touch-action": "none",
            }}
            onLoad={() => setLoaded(true)}
            onError={() => setBroken(true)}
          />
        </Show>
      </div>

      <Show when={!broken()}>
        <div
          class="flex flex-none items-center justify-center gap-2 px-4"
          style={{
            "padding-top": "8px",
            "padding-bottom": "calc(env(safe-area-inset-bottom) + 10px)",
          }}
        >
          <button
            type="button"
            class="grid h-10 w-10 place-items-center rounded-full bg-white/10 text-white transition-[scale,background-color,opacity] duration-100 hover:bg-white/20 active:scale-[0.94] disabled:opacity-35"
            aria-label={t("reader.zoomOut")}
            disabled={scale() <= MIN_SCALE}
            onClick={toggleZoomOut}
          >
            <MinusIcon size={18} />
          </button>
          <button
            type="button"
            class="h-10 min-w-[64px] rounded-full px-3 text-[13px] font-semibold tabular-nums text-white/90 transition-[background-color] duration-100 hover:bg-white/10"
            aria-label={t("reader.resetZoom")}
            onClick={() => zoomAt(MIN_SCALE)}
          >
            {Math.round(scale() * 100)}%
          </button>
          <button
            type="button"
            class="grid h-10 w-10 place-items-center rounded-full bg-white/10 text-white transition-[scale,background-color,opacity] duration-100 hover:bg-white/20 active:scale-[0.94] disabled:opacity-35"
            aria-label={t("reader.zoomIn")}
            disabled={scale() >= MAX_SCALE}
            onClick={toggleZoomIn}
          >
            <PlusIcon size={18} />
          </button>
        </div>
      </Show>
    </div>
  );
}
