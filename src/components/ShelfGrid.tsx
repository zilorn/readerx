import { For, Show, onCleanup, onMount } from "solid-js";
import { BookCover } from "./BookCover";
import { CheckIcon } from "./icons";
import { bookMetaById } from "../lib/books";
import type { BookMeta } from "../lib/booksTypes";
import { hanText } from "../lib/hanDisplay";
import { t } from "../lib/i18n";
import { metaCardStatus } from "../lib/progress";
import type { ShelfEntry } from "../lib/store";
import { createBookTitle } from "../lib/translation/title";

export interface ShelfItem {
  entry: ShelfEntry;
  book: BookMeta;
}

/**
 * 按“正文文本位置”计算进度（基于书库元数据的章节字符数，不物化整书）：
 * 已读章节累计字符 + 当前章节内偏移 → 整书百分比。
 */
function cardProgress(entry: ShelfEntry, book: BookMeta): {
  hasRead: boolean;
  finished: boolean;
  percent: number;
} {
  return metaCardStatus(book, entry);
}

/** 单本书卡片：点击由 ShelfGrid 统一分发（长按与滑动连选需要跨卡片跟踪） */
function BookCard(props: {
  item: ShelfItem;
  selectMode: boolean;
  selected: boolean;
  onActivate: (id: string) => void;
}) {
  const { entry, book } = props.item;
  const { hasRead, finished, percent } = cardProgress(entry, book);
  const translatedTitle = createBookTitle(() => bookMetaById(book.id) ?? book);
  const title = () => hanText(translatedTitle());

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    props.onActivate(book.id);
  }

  return (
    <div
      data-shelf-card-id={book.id}
      class="flex w-full select-none flex-col items-start gap-[5px] text-left touch-manipulation"
      role="button"
      tabindex={0}
      aria-label={
        props.selectMode
          ? props.selected
            ? t("shelf.deselectBookAria", { title: title() })
            : t("shelf.selectBookAria", { title: title() })
          : t("shelf.openAria", { title: title() })
      }
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
    >
      <div class="relative w-full rounded-[10px]">
        <BookCover bookId={book.id} variant="grid" />
        <Show when={props.selectMode && props.selected}>
          <span class="absolute right-[5px] top-[5px] z-[2] grid h-[26px] w-[26px] animate-pop-in place-items-center rounded-full bg-accent text-on-accent shadow-md">
            <CheckIcon size={15} />
          </span>
          <span class="pointer-events-none absolute inset-0 rounded-[10px] ring-2 ring-accent" />
        </Show>
      </div>
      <span class="max-w-full truncate text-[13.5px] font-semibold">
        {title()}
      </span>
      <Show when={hasRead}>
        <span
          class={`text-[11px] font-medium ${
            finished ? "text-success" : "text-accent"
          }`}
        >
          {finished
            ? t("shelf.progress.finished")
            : t("shelf.progress.percent", { percent })}
        </span>
        <span class="h-[3px] w-full overflow-hidden rounded-[2px] bg-surface-2" aria-hidden="true">
          <i
            class="block h-full rounded-[2px] bg-accent transition-[width] duration-200"
            style={{ width: `${finished ? 100 : percent}%` }}
          />
        </span>
      </Show>
    </div>
  );
}

interface ShelfGridProps {
  items: ShelfItem[];
  selectMode: boolean;
  selectedIds: string[];
  onOpen: (id: string) => void;
  /** 普通模式下长按（或鼠标按住拖动）进入多选并选中第一本 */
  onBeginSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onSetSelected: (id: string, selected: boolean) => void;
}

/** 长按进入多选（普通模式） */
const LONG_PRESS_MS = 480;
/** 多选模式下按住多久后开始上下滑动连选；纵向短划仍用于滚动，横向滑动直接连选 */
const DRAG_HOLD_MS = 300;
/** 位移超过该值才算滑动连选，避免点按误触 */
const DRAG_START_DISTANCE = 8;
/** 尚未进入可拖选状态时，位移超过该值视为滚动并放弃长按 */
const PRESS_CANCEL_DISTANCE = 12;
/** 连选路径取样步长：快速划过时也不能漏掉中间的书 */
const PATH_SAMPLE_DISTANCE = 10;
/** 拖选时靠近上下可见边缘的自动滚动区 */
const EDGE_SCROLL_ZONE = 56;
/** 自动滚动每帧最大距离 */
const EDGE_SCROLL_MAX_STEP = 16;

interface ShelfDragGesture {
  pointerId: number;
  pointerType: string;
  anchorId: string;
  anchorEl: HTMLElement;
  /** 已可拖选：鼠标在多选模式下立即就绪，触摸需要先按住 */
  armed: boolean;
  dragging: boolean;
  /** 普通模式下已进入多选（避免重复触发 onBeginSelect） */
  enteredSelection: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  /** 进入多选时内容整体位移（提示行插入、页头变化），命中测试沿用按下时的相对位置 */
  shiftX: number;
  shiftY: number;
  /** 本次拖动已触及的卡片：来回经过不重复处理 */
  touched: Set<string>;
  longPressTimer?: number;
  scrollRaf: number;
}

/**
 * 书架网格：封面固定宽度 96px（改宽度就改这里的 `auto-fill` 轨道值），
 * **每行放几本由容器宽度决定**（`auto-fill` 按 96px 轨道尽量铺满一行），不再写死三列；
 * 轨道整体居中（`justify-center`），余量均分到两侧，窄窗口到宽窗口都是同一套规则：
 * 封面尺寸不变，只是每行本数增减。
 *
 * 手势也在这里统一处理：
 * - 普通模式：长按（鼠标可直接按住拖动）进入多选，选中按下的那本；
 * - 多选模式：按住后滑过其它书即可连续勾选，鼠标直接拖动即可；
 * - 触摸需要先按住再滑动，普通滑动仍交给页面滚动。
 */
export function ShelfGrid(props: ShelfGridProps) {
  let rootEl: HTMLDivElement | undefined;
  let gesture: ShelfDragGesture | null = null;
  /** 长按/拖选后浏览器仍可能补发一次 click，吞掉它避免切换掉刚选中的书 */
  let suppressClick = false;

  function activate(id: string) {
    if (props.selectMode) props.onToggle(id);
    else props.onOpen(id);
  }

  function cardIdAtPoint(x: number, y: number): string | null {
    const hit = document.elementFromPoint(x, y);
    const card = hit?.closest<HTMLElement>("[data-shelf-card-id]");
    if (!card || !rootEl?.contains(card)) return null;
    return card.dataset.shelfCardId ?? null;
  }

  function applyCard(g: ShelfDragGesture, id: string) {
    if (g.touched.has(id)) return;
    g.touched.add(id);
    props.onSetSelected(id, true);
  }

  /** 按线段取样命中卡片：鼠标快速划过时不能只取终点下的那一张 */
  function applyCardsAlongPath(
    g: ShelfDragGesture,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / PATH_SAMPLE_DISTANCE));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const id = cardIdAtPoint(x1 + dx * t + g.shiftX, y1 + dy * t + g.shiftY);
      if (id) applyCard(g, id);
    }
  }

  function clearLongPressTimer(g: ShelfDragGesture) {
    if (g.longPressTimer === undefined) return;
    window.clearTimeout(g.longPressTimer);
    g.longPressTimer = undefined;
  }

  function arm(g: ShelfDragGesture) {
    if (g.armed) return;
    g.armed = true;
  }

  function enterSelection(g: ShelfDragGesture) {
    if (g.enteredSelection) return;
    g.enteredSelection = true;
    clearLongPressTimer(g);
    // 进入多选会插入提示行、切换页头操作区，卡片位置会整体位移；
    // 滑动命中必须沿用按下时的相对位置，否则一按住就会选中旁边那本。
    const before = g.anchorEl.isConnected ? g.anchorEl.getBoundingClientRect() : null;
    props.onBeginSelect(g.anchorId);
    const after = g.anchorEl.isConnected ? g.anchorEl.getBoundingClientRect() : null;
    if (before && after) {
      g.shiftX = after.left - before.left;
      g.shiftY = after.top - before.top;
    }
    suppressClick = true;
  }

  function findScrollContainer(): HTMLElement | null {
    for (let node = rootEl?.parentElement ?? null; node; node = node.parentElement) {
      const overflowY = getComputedStyle(node).overflowY;
      if (
        (overflowY === "auto" || overflowY === "scroll") &&
        node.scrollHeight > node.clientHeight + 1
      ) {
        return node;
      }
    }
    return null;
  }

  function startEdgeScroll(g: ShelfDragGesture) {
    if (g.scrollRaf) return;
    const scroller = findScrollContainer();
    if (!scroller) return;
    const containerRect = scroller.getBoundingClientRect();
    const header = rootEl?.closest(".page")?.querySelector<HTMLElement>("header");
    const headerBottom = header ? header.getBoundingClientRect().bottom : containerRect.top;
    const bar = document.querySelector<HTMLElement>("[data-shelf-selection-bar]");
    const barTop = bar ? bar.getBoundingClientRect().top : containerRect.bottom;
    const topEdge = Math.max(containerRect.top, headerBottom);
    const bottomEdge = Math.min(containerRect.bottom, barTop);
    const tick = () => {
      if (gesture !== g || !g.dragging) {
        g.scrollRaf = 0;
        return;
      }
      let step = 0;
      if (g.lastY < topEdge + EDGE_SCROLL_ZONE) {
        step =
          -EDGE_SCROLL_MAX_STEP *
          clamp01((topEdge + EDGE_SCROLL_ZONE - g.lastY) / EDGE_SCROLL_ZONE);
      } else if (g.lastY > bottomEdge - EDGE_SCROLL_ZONE) {
        step =
          EDGE_SCROLL_MAX_STEP *
          clamp01((g.lastY - (bottomEdge - EDGE_SCROLL_ZONE)) / EDGE_SCROLL_ZONE);
      }
      if (step !== 0) {
        const max = scroller.scrollHeight - scroller.clientHeight;
        const next = Math.max(0, Math.min(max, scroller.scrollTop + step));
        if (next !== scroller.scrollTop) {
          scroller.scrollTop = next;
          // 滚动后指针下的卡片换了
          const id = cardIdAtPoint(g.lastX + g.shiftX, g.lastY + g.shiftY);
          if (id) applyCard(g, id);
        }
      }
      g.scrollRaf = window.requestAnimationFrame(tick);
    };
    g.scrollRaf = window.requestAnimationFrame(tick);
  }

  function beginDrag(g: ShelfDragGesture, x: number, y: number) {
    if (g.dragging) return;
    clearLongPressTimer(g);
    if (!g.enteredSelection) enterSelection(g);
    g.dragging = true;
    suppressClick = true;
    applyCardsAlongPath(g, g.startX, g.startY, x, y);
    startEdgeScroll(g);
  }

  function finishGesture() {
    const g = gesture;
    if (!g) return;
    clearLongPressTimer(g);
    gesture = null;
    window.removeEventListener("pointermove", onWindowPointerMove);
    window.removeEventListener("pointerup", onWindowPointerUp);
    window.removeEventListener("pointercancel", onWindowPointerCancel);
    window.removeEventListener("blur", onWindowBlur);
    if (g.scrollRaf) {
      window.cancelAnimationFrame(g.scrollRaf);
      g.scrollRaf = 0;
    }
  }

  /**
   * 触摸滑动接管：必须在 touchstart 之前就以非被动监听挂在网格上。
   * 等到按住计时器触发再注册时，浏览器已经把这次滑动判给原生滚动并派发 pointercancel。
   */
  function onRootTouchMove(e: TouchEvent) {
    const g = gesture;
    if (!g || (!g.armed && !g.dragging)) return;
    if (e.cancelable) e.preventDefault();
  }

  function onWindowPointerMove(e: PointerEvent) {
    const g = gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    // 鼠标在窗口外松开时可能收不到 pointerup，回到页面后按松手状态收尾
    if (g.pointerType === "mouse" && (e.buttons & 1) === 0) {
      finishGesture();
      return;
    }
    const prevX = g.lastX;
    const prevY = g.lastY;
    g.lastX = e.clientX;
    g.lastY = e.clientY;
    const distance = Math.hypot(e.clientX - g.startX, e.clientY - g.startY);
    if (!g.dragging) {
      if (!g.armed) {
        if (distance <= PRESS_CANCEL_DISTANCE) return;
        // 多选模式下横向滑动不会滚动纵向列表：立即转成连选，不用先按住等待。
        // 纵向滑动仍交给页面滚动，连选需先按住或先横向带出拖选。
        if (isHorizontalMove(g, e)) {
          beginDrag(g, e.clientX, e.clientY);
          return;
        }
        finishGesture();
        return;
      }
      if (distance < DRAG_START_DISTANCE) return;
      beginDrag(g, e.clientX, e.clientY);
    } else {
      applyCardsAlongPath(g, prevX, prevY, e.clientX, e.clientY);
    }
    if (g.dragging && g.pointerType === "mouse" && e.cancelable) e.preventDefault();
  }

  function onWindowPointerUp(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    finishGesture();
  }

  function onWindowPointerCancel(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    finishGesture();
  }

  function onWindowBlur() {
    finishGesture();
  }

  /** 多选模式下已按下、且位移以横向为主 */
  function isHorizontalMove(g: ShelfDragGesture, e: PointerEvent): boolean {
    return (
      g.enteredSelection &&
      Math.abs(e.clientX - g.startX) > Math.abs(e.clientY - g.startY)
    );
  }

  function onPointerDown(e: PointerEvent) {
    if (gesture || !e.isPrimary) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const card = (e.target as Element | null)?.closest<HTMLElement>("[data-shelf-card-id]");
    if (!card || !rootEl?.contains(card)) return;
    const id = card.dataset.shelfCardId;
    if (!id) return;
    suppressClick = false;
    const selectMode = props.selectMode;
    const g: ShelfDragGesture = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      anchorId: id,
      anchorEl: card,
      armed: false,
      dragging: false,
      enteredSelection: selectMode,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      shiftX: 0,
      shiftY: 0,
      touched: new Set(),
      scrollRaf: 0,
    };
    gesture = g;
    window.addEventListener("pointermove", onWindowPointerMove, { passive: false });
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    window.addEventListener("blur", onWindowBlur);
    if (e.pointerType === "mouse") {
      // 鼠标没有滚动冲突：多选模式直接拖，普通模式先拖再进多选；
      // 按住不动仍是长按进入多选
      arm(g);
      if (!selectMode) {
        g.longPressTimer = window.setTimeout(() => {
          if (gesture !== g) return;
          clearLongPressTimer(g);
          enterSelection(g);
        }, LONG_PRESS_MS);
      }
      return;
    }
    g.longPressTimer = window.setTimeout(
      () => {
        if (gesture !== g) return;
        clearLongPressTimer(g);
        if (!selectMode) enterSelection(g);
        arm(g);
      },
      selectMode ? DRAG_HOLD_MS : LONG_PRESS_MS,
    );
  }

  function onClick(e: MouseEvent) {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const card = (e.target as Element | null)?.closest<HTMLElement>("[data-shelf-card-id]");
    if (!card || !rootEl?.contains(card)) return;
    const id = card.dataset.shelfCardId;
    if (id) activate(id);
  }

  onMount(() => {
    rootEl?.addEventListener("touchmove", onRootTouchMove, { passive: false });
  });

  onCleanup(() => {
    rootEl?.removeEventListener("touchmove", onRootTouchMove);
    finishGesture();
  });

  return (
    <div
      ref={rootEl}
      class="grid grid-cols-[repeat(auto-fill,96px)] justify-center gap-x-3.5 gap-y-[22px] py-[2px] pb-1.5"
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      <For each={props.items}>
        {(item) => (
          <BookCard
            item={item}
            selectMode={props.selectMode}
            selected={props.selectedIds.includes(item.book.id)}
            onActivate={activate}
          />
        )}
      </For>
    </div>
  );
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}
