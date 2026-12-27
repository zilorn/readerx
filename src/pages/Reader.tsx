import { registerPageTitle, usesWindowPageTitle } from "../shell/pageTitle";
import { ReaderDesktopSearch, ReaderDesktopTocFooter } from "../components/ReaderDesktopChrome";
import { createReaderTranslation } from "../lib/translation/reader";
import { selectionTranslation } from "../lib/translation/engine";
import { TranslationPopup, type TranslationPopupTarget } from "../components/TranslationPopup";
import { TranslateIcon } from "../components/icons";
import { ChapterEditSheet } from "../components/ChapterEditSheet";
import { AnnotationSheet, type AnnotationTarget } from "../components/AnnotationSheet";
import { AnnotationIcon, ExpandIcon } from "../components/icons";
import {
  annotationCacheVersion, annotationsFor, ensureAnnotationsLoaded,
  paragraphAnchor, resolveAnnotationUnit,
} from "../lib/annotations";
import { createReaderAutoPage } from "../lib/readerAutoPage";
import { createReaderPageTurn } from "../lib/readerPageTurn";
import { BOOK_END_PREVIEW, bookEndDragTarget, stepBookEnd } from "../lib/readerBookEnd";
import { trackReadingTime } from "../lib/readingTime";
import { Drawer } from "../components/Drawer";
import {
  For,
  Show,
  createComputed,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
  type JSX,
} from "solid-js";
import { useLocation, useNavigate, useParams } from "@solidjs/router";
import { LoadingScreen } from "../components/LoadingScreen";
import { ReaderSettingsSheet } from "../components/ReaderSettingsSheet";
import { ReplaceRulesSheet } from "../components/ReplaceRulesSheet";
import { ReaderImagePreview } from "../components/ReaderImagePreview";
import { ScrollArea } from "../components/ScrollArea";
import {
  isOnlineBook,
  type ChapterBlock,
  type LocalBook,
  type LocalBookChapter,
} from "../lib/booksTypes";
import {
  LAZY_WINDOW,
  applyOnlineTocUpdate,
  cancelBackgroundFetch,
  cancelChapterDownload,
  cancelChapterReload,
  cancelOnlineRun,
  chapterHasContent,
  diffOnlineBookToc,
  downloadRemainingChapters,
  ensureReadingWindow,
  fetchOnlineBookToc,
  loadReadingChapterImages,
  onlineChapterFailure,
  onlineDownloadActive,
  onlineReloadActive,
  onlineRunBusy,
  onlineRunState,
  reloadChapterContent,
  retryReadingImage,
  windowImagesPending,
  type OnlineDownloadRange,
  type OnlineTocSummary,
} from "../lib/online";
import {
  chapterImageError,
  chapterImageLocal,
  chapterImagePhase,
} from "../lib/chapterImages";
import {
  cachedImageSize,
  chapterImageUrl,
  ensureImageSizes,
  readerImageExportName,
} from "../lib/imageAssets";
import {
  BookSearchPanel,
  type BookSearchOpenTarget,
} from "../components/BookSearchPanel";
import type { BookSearchHit } from "../lib/bookSearch";
import type { ChapterItem } from "../lib/bookSourcesTypes";
import { BookmarkPanel } from "../components/BookmarkPanel";
import { ChapterRangeSheet } from "../components/ChapterRangeSheet";
import { MenuPageSlider } from "../components/MenuPageSlider";
import { OnlineTocUpdateDialog } from "../components/OnlineTocUpdateDialog";
import { ReloadChapterRiskDialog } from "../components/ReloadChapterRiskDialog";
import {
  SelectionMenu,
  type SelectionCustom,
  type SelectionTarget,
} from "../components/SelectionMenu";
import { TtsBubble } from "../components/TtsBubble";
import { TtsSheet } from "../components/TtsSheet";
import { createBookTitle } from "../lib/translation/title";
import { isFallbackBookAuthor } from "../lib/bookDisplay";
import {
  BookInfoIcon,
  BookmarkIcon,
  BrowserIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  FileTextIcon,
  FollowBackIcon,
  HeadphonesIcon,
  ListIcon,
  RefreshIcon,
  RestoreBackIcon,
  SearchIcon,
  SettingsIcon,
} from "../components/icons";
import {
  ensureLocalBooksLoaded,
  ensureLocalBookContent,
  localBookById,
} from "../lib/books";
import { withDisplayReplacements } from "../lib/textReplacements";
import { hanText, withHanBook } from "../lib/hanDisplay";
import { sentenceSelectionRange } from "../lib/textSelection";
import { t, type MessageKey } from "../lib/i18n";
import {
  BOOKMARK_MAX_LEN,
  addBookmark,
  bookmarkAppearance,
  bookmarkAtExactRange,
  bookmarkColorValue,
  bookmarkOverlappingRange,
  buildTextMirror,
  ensureBookmarksLoaded,
  makeBookmark,
  removeBookmark,
  resolveBookmarkTarget,
  sortedBookmarks,
  unitAtGlobalOffset,
  updateBookmarkAppearance,
  type Bookmark,
  type BookmarkAppearance,
  type BookmarkColor,
  type BookmarkInheritPreview,
  type BookmarkStyle,
  type TextMirror,
} from "../lib/bookmarks";
import {
  MISSING_IMAGE_HEIGHT,
  READING_LINE_HEIGHT,
  chapterUnits,
  decodeImageSize,
  figureStyle,
  inlineImageStyle,
  readerImageKey,
  headingStyle,
  paragraphStyle,
  readingBaseStyle,
  titleAuthorStyle,
  titleTextStyle,
  titleWrapperStyle,
  unitImages,
  type CssRecord,
  type PageFragment,
  type PaginateLayout,
  type PaginatedChapter,
  type ReaderBlock,
  type ReaderImageRef,
  type ReaderInlineImage,
  splitParagraphPieces,
} from "../lib/pagination";
import {
  clearChapterPaginationCache,
  startCachedChapterPagination,
} from "../lib/readerChapterPagination";
import {
  currentAutoPageInterval,
  currentFontSize,
  currentMenuSliderEnabled,
  currentPageMode,
  currentVolumeKeyPaging,
  currentParaSpacing,
  currentProgressScope,
  currentStatusBarEnabled,
  ensureShelfEntry,
  shelfEntries,
  updateReadingLocation,
} from "../lib/store";
import { setVolumeKeysActive } from "../lib/volumeKeys";
import { isDesktopShell } from "../lib/platform";
import { progressContextAt, readingPercent, resolveReadingTarget } from "../lib/progress";
import {
  READER_PAGE_PAD_X,
  readerContentWidth,
  resolveReaderGeometry,
  spreadStart,
  type ReaderGeometry,
} from "../lib/readerLayout";
import { createEdgeHoverReveal } from "../lib/readerEdgeHover";
import { sameRenderWindow } from "../lib/renderWindow";
import { centerInScroller } from "../lib/scrollWithin";
import { showToast } from "../lib/toast";
import { createLogger } from "../lib/logger";
import { reportFailure } from "../lib/errorReport";
import {
  openWebviewPage,
  pickBookmarkFile,
  saveBookmarkFile,
  saveReaderImageFile,
} from "../lib/backend";
import {
  bookmarkExportFileName,
  importBookmarks,
  parseBookmarkExport,
  readBookmarksForExport,
} from "../lib/bookmarkTransfer";
import { migrateBookmarksForToc } from "../lib/bookmarkMigration";
import { openExternal } from "../lib/external";
import {
  caretRangeAtGlobalOffset,
  charNodeAtOffset,
  charOffsetInElement,
  copyPlainText,
  dataAnchorOf,
  flashSpan,
  glyphRangeAtGlobalOffset,
  glyphRectOf,
} from "../lib/textAnchor";
import { type TtsFocus } from "../lib/ttsPlayer";
import {
  attachTtsReader,
  claimTtsBook,
  confirmTtsReaderView,
  detachTtsReader,
  globalTtsPlayer,
  setTtsFollowEnabled,
  ttsDecodeGuideOpen,
  ttsFollowEnabled,
  ttsSessionBookId,
} from "../lib/ttsSession";
import { currentTtsEngine, ensureTtsPrefsLoaded } from "../lib/ttsSettings";

const PAD_TOP = 14; // 正文顶部留白
const PAD_BOTTOM_PAGED = 30; // 分页底部留白（容纳页号）
const PAD_BOTTOM_SCROLL = 28; // 滚动底部留白

// 大章节加载优化阈值与节奏
const PAGED_BUSY_DELAY_MS = 150; // 分页排版超过该时长才盖“正在加载”（普通章节不闪烁）
const SCROLL_FIRST_BLOCKS = 160; // 滚动模式首片挂载的正文单元数（先出首屏，避免空首帧）
const SCROLL_APPEND_BLOCKS = 240; // 滚动模式之后每帧追加的正文单元数
// 相邻章节预排版：翻页停稳后等这么久再在后台排版，避免和连续翻页争主线程
const ADJACENT_PRELOAD_DELAY_MS = 600;
// 在线书：排版前最多等本章图片多久（超时先按占位排版，图片到位后再排一次）
const IMAGE_GATE_TIMEOUT_MS = 8_000;
/** 图片解码并发上限：只有「尺寸未知但地址可用」的图（老 data URL / SVG）才进退回解码，
 *  限流避免一次性申请巨量位图内存 */
const IMAGE_DECODE_CONCURRENCY = 3;

/** promise 是否在 timeoutMs 内落定（落定返回 true，超时返回 false；超时后原 promise 继续跑） */
function settlesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(false), timeoutMs);
    const settled = () => {
      window.clearTimeout(timer);
      resolve(true);
    };
    void promise.then(settled, settled);
  });
}

/** 有限并发执行一批任务（按加入顺序取用；用于图片解码这类需要限流的一次性重活） */
async function runWithLimit(
  tasks: ReadonlyArray<() => Promise<void>>,
  limit: number,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, async () => {
    while (next < tasks.length) {
      const task = tasks[next++];
      await task();
    }
  });
  await Promise.all(workers);
}

// 安全区（刘海/系统手势条）探针：用 env(safe-area-inset-*) 解析成像素
let safeInsetsCache: { top: number; bottom: number } | null = null;
function safeInsets(): { top: number; bottom: number } {
  if (safeInsetsCache) return safeInsetsCache;
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;left:0;top:-9999px;width:1px;height:1px;pointer-events:none;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);";
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const num = (v: string) => Math.max(0, parseFloat(v) || 0);
  safeInsetsCache = { top: num(cs.paddingTop), bottom: num(cs.paddingBottom) };
  probe.remove();
  return safeInsetsCache;
}

const topPad = () => safeInsets().top + PAD_TOP;
const bottomPadPaged = () => safeInsets().bottom + PAD_BOTTOM_PAGED;
const bottomPadScroll = () => safeInsets().bottom + PAD_BOTTOM_SCROLL;

// 顶部工具栏上缘留白：env(safe-area-inset-top) 不可用/为 0 的设备回退到 8px 最小间距
const topbarPadTop = () => Math.max(safeInsets().top, 8);
// 底部状态栏下缘留白：env() 失效时也至少保留 10px
const statusBarPadBottom = () => Math.max(safeInsets().bottom, 10);
// 底部菜单栏下缘留白：10px 内容间距 + env() 失效时至少 16px 安全区
const menuBarPadBottom = () => 10 + Math.max(safeInsets().bottom, 16);

/** 分页引擎的行内样式记录 → Solid 样式对象 */
function asCss(record: CssRecord): JSX.CSSProperties {
  return record as JSX.CSSProperties;
}

/**
 * 两份“当前章内容单元”是否逐字一致（字符串克隆后为同一值，=== 即可判定）。
 * 在线书逐批下载会把整本对象替换掉：只要当前章内容没变就复用旧引用，
 * 避免无谓触发正文重排 / 分页 / 分片挂载。
 * 在线图片按 remote（图片身份）比较：阅读时下载好的本地副本写回章节（src 变为 data URL）
 * 不改变图片身份，因此不触发重排 —— 本地副本由渲染侧按身份实时取用。
 */
function sameReaderUnits(a: ReaderBlock[], b: ReaderBlock[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.kind !== y.kind) return false;
    if (x.kind === "img") {
      const yi = y as Extract<ReaderBlock, { kind: "img" }>;
      if ((x.alt ?? "") !== (yi.alt ?? "")) return false;
      if (!sameImageRef(x, yi)) return false;
    } else if (x.kind === "h") {
      const yi = y as Extract<ReaderBlock, { kind: "h" }>;
      if (x.text !== yi.text || x.level !== yi.level) return false;
    } else {
      const yp = y as Extract<ReaderBlock, { kind: "p" }>;
      if (x.text !== yp.text) return false;
      const xi = x.imgs ?? [];
      const yimgs = yp.imgs ?? [];
      if (xi.length !== yimgs.length) return false;
      for (let k = 0; k < xi.length; k++) {
        // 段内图片的锚点与身份都要一致：换了位置同样要重排
        if (xi[k].at !== yimgs[k].at) return false;
        if (!sameImageRef(xi[k], yimgs[k])) return false;
      }
    }
  }
  return true;
}

/** 两张图是否同一张：按图片身份（remote 优先，旧数据退回 src）比较；本地副本写回不算变化 */
function sameImageRef(
  a: { src?: string; remote?: string },
  b: { src?: string; remote?: string },
): boolean {
  if (a.remote || b.remote) return (a.remote ?? "") === (b.remote ?? "");
  return (a.src ?? "") === (b.src ?? "");
}

/** 在线图片的网络地址（图片身份）：优先块里的 remote，兼容旧数据直接以 src 为网络地址 */
function readerImageRemote(src: string | undefined, remote?: string): string | null {
  if (remote) return remote;
  if (!src || src.startsWith("data:")) return null;
  return src.startsWith("http://") || src.startsWith("https://") ? src : null;
}

/** 当前打开的图片预览目标：可渲染地址 + 用于保存原图的本地副本 / data URL。 */
interface ReaderImagePreviewTarget {
  src: string;
  alt?: string;
  local?: string;
  dataUrl?: string;
}

/**
 * 图片当前可渲染的地址：
 * - 已下载的在线图 → 本地文件（经 readerx-img 自定义协议直读，字节不进 JS）；
 * - 老数据内嵌的 data URL → 原样；其余（还没下载 / 下载失败）→ null，由占位框承担。
 *
 * 已下载副本以**本会话的下载结果**为准（块里的 `local` 来自渲染窗口，可能还没拿到
 * 刚落盘的那张图）：这样图片到位后组件立即重渲染，不必等书库回写刷新块视图。
 */
function readerImageSource(
  src: string | undefined,
  local?: string,
  remote?: string,
): string | null {
  const identity = readerImageRemote(src, remote);
  const current = (identity ? chapterImageLocal(identity) : "") || local;
  const file = chapterImageUrl(current);
  if (file) return file;
  return src && src.startsWith("data:") ? src : null;
}

/**
 * 按阅读排版的口径收集一章图片尺寸（只查已下载的本地副本，不发起网络请求）：
 * 在线图还没下载 / 下载失败记为 null（排版按占位框），与阅读路径的尺寸表一致。
 * 当前章分页与相邻章节预排版共用本函数，保证两边算出的缓存键可以对齐。
 */
async function buildChapterImageSizes(
  units: readonly ReaderBlock[],
): Promise<Map<string, { w: number; h: number } | null>> {
  const imageRefs = units.flatMap((unit) => unitImages(unit));
  const sizes = new Map<string, { w: number; h: number } | null>();
  if (imageRefs.length === 0) return sizes;
  // 图片状态是响应式的：分页效果内调用时不能把它变成依赖（否则任意图片落盘都会整章重排）
  const localOf = (image: { src: string; remote?: string; local?: string }): string =>
    untrack(() => chapterImageLocal(readerImageRemote(image.src, image.remote) ?? "")) ||
    image.local ||
    "";
  await ensureImageSizes(imageRefs.map(localOf).filter(Boolean));
  const decodes: Array<() => Promise<void>> = [];
  for (const image of imageRefs) {
    const local = localOf(image);
    // 键必须与分页侧（chapterUnits 出来的单元）算得一致：优先网络地址
    const key = readerImageKey({
      src: image.src,
      ...(image.remote ? { remote: image.remote } : {}),
      ...(local ? { local } : {}),
    });
    const cached = cachedImageSize(local);
    if (cached && cached.w > 0 && cached.h > 0) {
      sizes.set(key, { w: cached.w, h: cached.h });
      continue;
    }
    const renderable =
      chapterImageUrl(local) ?? (image.src.startsWith("data:") ? image.src : null);
    if (!renderable) {
      // 还没下载成功 / 下载失败：按占位高度排版，图片到位后由 imageLayoutTick 重排
      sizes.set(key, null);
      continue;
    }
    decodes.push(async () => {
      sizes.set(key, await decodeImageSize(renderable));
    });
  }
  if (decodes.length > 0) {
    await runWithLimit(decodes, IMAGE_DECODE_CONCURRENCY);
  }
  return sizes;
}

/** 两本书的目录（cid 序列）是否一致：正文回写替换整书对象时目录不变 */
function sameChapterToc(a: Pick<LocalBook, "chapters">, b: Pick<LocalBook, "chapters">): boolean {
  const x = a.chapters;
  const y = b.chapters;
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    if (x[i].cid !== y[i].cid) return false;
  }
  return true;
}

/** 章节范围文案：单章「第 5 章」、跨章「第 3–9 章」（入参为目录下标） */
function chapterRangeLabel(from: number, to: number): string {
  return from === to
    ? t("reader.chapterOrdinal", { index: from + 1 })
    : t("reader.chapterRange", { from: from + 1, to: to + 1 });
}

// ---------------------------------------------------------------------------
// 书签下划线：按单元内字符区间把文本切段渲染
// ---------------------------------------------------------------------------

/** 标记的视觉语义：书签=下划线（可带样式/颜色），朗读中=浅橙底，搜索模式命中=强调底，选取中=拖选底色 */
export type MarkKind = "bookmark" | "speak" | "search" | "searchCurrent" | "select";

/** 单元内被标记覆盖的字符区间（局部于该单元文本） */
export interface UnitMark {
  unit: number;
  s: number;
  e: number;
  /** 缺省视为书签下划线 */
  kind?: MarkKind;
  /** 书签线条样式（kind 为 bookmark 时有效；缺省直线） */
  style?: BookmarkStyle;
  /** 书签颜色（kind 为 bookmark 时有效；缺省跟随主题） */
  color?: BookmarkColor;
}

/** 待定位高亮的字符区间（镜像文本全局坐标） */
interface PendingFlash {
  chapter: number;
  unit: number;
  charStart: number;
  charEnd: number;
}

interface TextSegment {
  text: string;
  bookmark: boolean;
  speak: boolean;
  search: boolean;
  searchCurrent: boolean;
  select: boolean;
  /** 书签样式/颜色（bookmark 为真时有效） */
  style?: BookmarkStyle;
  color?: BookmarkColor;
}

/** 把文本按覆盖区间切段（窗口 [winStart, winStart+text.length) 之外的标记忽略） */
function splitMarkedText(
  text: string,
  winStart: number,
  unit: number,
  marks: UnitMark[],
): TextSegment[] {
  const spans: {
    s: number;
    e: number;
    kind: MarkKind;
    style?: BookmarkStyle;
    color?: BookmarkColor;
  }[] = [];
  for (const mark of marks) {
    if (mark.unit !== unit) continue;
    const winEnd = winStart + text.length;
    const s = Math.max(mark.s, winStart);
    const e = Math.min(mark.e, winEnd);
    if (e <= s) continue;
    spans.push({
      s: s - winStart,
      e: e - winStart,
      kind: mark.kind ?? "bookmark",
      style: mark.style,
      color: mark.color,
    });
  }
  if (spans.length === 0) {
    return [
      { text, bookmark: false, speak: false, search: false, searchCurrent: false, select: false },
    ];
  }
  const points = [0, text.length];
  for (const sp of spans) {
    points.push(sp.s, sp.e);
  }
  points.sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const p of points) {
    if (uniq.length === 0 || uniq[uniq.length - 1] !== p) uniq.push(p);
  }
  const segments: TextSegment[] = [];
  for (let i = 0; i + 1 < uniq.length; i++) {
    const a = uniq[i];
    const b = uniq[i + 1];
    if (b <= a) continue;
    let bookmark = false;
    let speak = false;
    let search = false;
    let searchCurrent = false;
    let select = false;
    let style: BookmarkStyle | undefined;
    let color: BookmarkColor | undefined;
    for (const sp of spans) {
      if (sp.e > a && sp.s < b) {
        if (sp.kind === "speak") speak = true;
        else if (sp.kind === "search") search = true;
        else if (sp.kind === "searchCurrent") searchCurrent = true;
        else if (sp.kind === "select") select = true;
        else {
          bookmark = true;
          style = sp.style;
          color = sp.color;
        }
      }
    }
    segments.push({
      text: text.slice(a, b),
      bookmark,
      speak,
      search,
      searchCurrent,
      select,
      style,
      color,
    });
  }
  return segments;
}

/** 合并两组区间标记（书签 + 朗读高亮），供正文切段渲染共用 */
function combineMarks(...lists: UnitMark[][]): UnitMark[] {
  const out: UnitMark[] = [];
  for (const list of lists) {
    for (const m of list) {
      if (m.e <= m.s) continue;
      out.push(m);
    }
  }
  out.sort((a, b) => a.unit - b.unit || a.s - b.s || a.e - b.e);
  return out;
}

/** 书签片段的内联样式：颜色写进 CSS 变量 --bm-color（默认色不写，由 CSS 跟随主题强调色） */
function bookmarkSegmentColor(seg: TextSegment): JSX.CSSProperties | undefined {
  if (!seg.bookmark) return undefined;
  const value = bookmarkColorValue(seg.color ?? "default");
  return value ? { "--bm-color": value } : undefined;
}

/** 渲染切段：命中书签/朗读/搜索标记的片段包对应样式 span */
function renderMarkedText(
  text: string,
  winStart: number,
  unit: number,
  marks: UnitMark[],
): JSX.Element {
  const segments = splitMarkedText(text, winStart, unit, marks);
  if (
    segments.length === 1 &&
    !segments[0].bookmark &&
    !segments[0].speak &&
    !segments[0].search &&
    !segments[0].searchCurrent &&
    !segments[0].select
  ) {
    return segments[0].text;
  }
  return (
    <>
      {segments.map((seg) => {
        if (
          !seg.bookmark &&
          !seg.speak &&
          !seg.search &&
          !seg.searchCurrent &&
          !seg.select
        ) {
          return seg.text;
        }
        return (
          <span
            classList={{
              "readerx-bookmark": seg.bookmark,
              "readerx-bookmark-dashed": seg.bookmark && seg.style === "dashed",
              "readerx-bookmark-dotted": seg.bookmark && seg.style === "dotted",
              "readerx-bookmark-wavy": seg.bookmark && seg.style === "wavy",
              "readerx-bookmark-marker": seg.bookmark && seg.style === "marker",
              "readerx-speak": seg.speak,
              "readerx-search": seg.search,
              "readerx-search-current": seg.searchCurrent,
              "readerx-select": seg.select,
            }}
            // 书签颜色经 CSS 变量注入（缺省时 CSS 回落到主题强调色）
            style={bookmarkSegmentColor(seg)}
          >
            {seg.text}
          </span>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------------------
// 阅读片段渲染（分页与滚动共用同一套版式样式）
// ---------------------------------------------------------------------------

/** 全书最后的完结说明。分页完结页与滚动模式章末共用，字号跟随正文。 */
function BookEndNote() {
  return (
    <div class="flex max-w-[16rem] flex-col items-center gap-5 px-6 text-center">
      <span class="h-px w-8 bg-border" aria-hidden="true" />
      <p class="m-0 font-medium text-text-2" style={{ "letter-spacing": "0.06em" }}>
        {t("reader.bookFinished")}
      </p>
      <span class="h-px w-8 bg-border" aria-hidden="true" />
    </div>
  );
}

function TitleBlock(props: {
  layout: PaginateLayout;
  title: string;
  author?: string | null;
}) {
  return (
    <div style={asCss(titleWrapperStyle())}>
      <p style={asCss(titleTextStyle(props.layout))}>{props.title}</p>
      <Show when={props.author}>
        <p style={asCss(titleAuthorStyle(props.layout))}>{props.author}</p>
      </Show>
    </div>
  );
}

/** 两边都不小于该像素才显示右下角查看按钮；更小的图（及段内图）改为点击图片本体预览 */
const IMAGE_PREVIEW_BUTTON_MIN_EDGE = 96;

function canShowPreviewButton(w: number, h: number) {
  return w >= IMAGE_PREVIEW_BUTTON_MIN_EDGE && h >= IMAGE_PREVIEW_BUTTON_MIN_EDGE;
}

/** 图片右下角的查看按钮；只拦截按钮自身，图片其余区域仍交给阅读区处理 */
function ImagePreviewButton(props: {
  image: ReaderImageRef;
  onPreview?: (image: ReaderImageRef) => void;
}) {
  return (
    <Show when={props.onPreview}>
      <button
        type="button"
        data-reader-ui
        class="absolute bottom-1.5 right-1.5 z-10 grid size-7 place-items-center rounded-full border border-border bg-surface/95 text-text-2 shadow-md backdrop-blur-md transition-[scale,background-color] duration-100 hover:bg-surface-2 active:scale-90"
        aria-label={t("reader.viewImage")}
        title={t("reader.viewImage")}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={(event) => {
          event.stopPropagation();
          props.onPreview?.(props.image);
        }}
      >
        <ExpandIcon size={14} />
      </button>
    </Show>
  );
}

/**
 * 图片：分页按已计算尺寸渲染；滚动按自然比例自适配。
 * 在线书图片在阅读时下载：未就绪显示占位（转圈），失败显示占位与单张「重试」。
 * 图片本体来自本地文件（readerx-img 协议直读）。滚动模式保持 lazy / async；
 * 分页仅挂载当前与相邻屏，使用 eager / sync 提前解码，落页时复用已加载的节点。
 */
function ImageBlock(props: {
  /** 可直接渲染的地址（在线书为网络地址；老数据可能是 data URL） */
  src?: string;
  remote?: string;
  /** 已下载副本的文件名 */
  local?: string;
  alt?: string;
  /** 分页模式的展示尺寸（px）；0 表示未知/缺失 */
  w?: number;
  h?: number;
  /** 滚动模式：交给 CSS 自适应 */
  natural?: boolean;
  /** 在线书单张图片重试（参数为图片网络地址） */
  onRetry?: (url: string) => void;
  /** 打开放大预览：大图点右下角按钮，小图点击图片本体 */
  onPreview?: (image: ReaderImageRef) => void;
}) {
  /** 图片网络地址（未下载时用于请求 / 重试） */
  const remoteUrl = () => readerImageRemote(props.src, props.remote);
  /** 当前可渲染的地址（本地文件 / 老数据 data URL） */
  const source = () => readerImageSource(props.src, props.local, props.remote);
  /** 加载失败的地址：本地副本文件缺失 / 损坏时置位（换了地址自动复位，无需额外同步） */
  const [brokenSrc, setBrokenSrc] = createSignal<string | null>(null);
  const broken = () => brokenSrc() !== null && brokenSrc() === source();
  const phase = () => {
    const url = remoteUrl();
    return url ? chapterImagePhase(url) : "ready";
  };
  const showImage = () =>
    !!source() && (props.natural || (props.w ?? 0) > 0) && !broken();
  /** 本地图彻底缺失：既没有可渲染地址，也没有可请求的网络地址（EPUB 缺图 / 旧数据失败图） */
  const imageMissing = () => !source() && !remoteUrl();
  /** 按「失败」占位（文字 + 重试）：图片缺失 / 下载失败 / 本地副本损坏读不出来 */
  const failed = () => !showImage() && (imageMissing() || phase() === "failed" || broken());
  const canRetry = () => !!remoteUrl() && !!props.onRetry;
  /** 滚动模式的原始尺寸（加载后才知道）；分页模式直接用排版尺寸 */
  const [naturalSize, setNaturalSize] = createSignal<{ w: number; h: number } | null>(null);
  /** 决定是否显示右下角按钮的尺寸；滚动模式未加载前为空 */
  const edgeSize = () =>
    props.natural ? naturalSize() : { w: props.w ?? 0, h: props.h ?? 0 };
  /** 足够大的图显示右下角按钮；否则（小图、未知尺寸）整图点击预览 */
  const showButton = () => {
    const size = edgeSize();
    return !!props.onPreview && !!size && canShowPreviewButton(size.w, size.h);
  };
  /** 整图可点击预览：有预览回调且不显示角标按钮 */
  const wholePreview = () => !!props.onPreview && !showButton();
  const openPreview = () =>
    props.onPreview?.({
      src: props.src ?? "",
      remote: props.remote,
      local: props.local,
      alt: props.alt,
    });
  return (
    <figure style={asCss(figureStyle())}>
      <Show
        when={showImage()}
        fallback={
          <div
            class="mx-auto flex max-w-full items-center justify-center gap-2 rounded-md border border-dashed border-border bg-surface-2 px-4 text-[12px] text-text-3"
            classList={{ "flex-col": !failed(), "flex-row": failed() }}
            style={{ height: `${MISSING_IMAGE_HEIGHT}px` }}
          >
            <Show
              when={failed()}
              fallback={
                <RefreshIcon
                  size={18}
                  class="animate-spin [animation-duration:1.2s]"
                />
              }
            >
              <span class="min-w-0 max-w-full truncate">
                {props.alt || t("reader.imageMissing")}
              </span>
              <Show when={canRetry()}>
                <button
                  type="button"
                  data-reader-ui
                  class="inline-flex shrink-0 items-center gap-1 rounded-lg bg-surface px-2.5 py-1 text-[11.5px] font-semibold text-text-2 transition-[scale,opacity] duration-100 active:scale-[0.96]"
                  aria-label={t("reader.reloadImage")}
                  onClick={() => {
                    const url = remoteUrl();
                    if (!url) return;
                    setBrokenSrc(null);
                    props.onRetry?.(url);
                  }}
                >
                  <RefreshIcon size={13} />
                  {t("common.retry")}
                </button>
              </Show>
            </Show>
          </div>
        }
      >
        <div class="relative mx-auto w-fit max-w-full">
          <img
            src={source() ?? ""}
            alt={props.alt ?? ""}
            draggable={false}
            loading={props.natural ? "lazy" : "eager"}
            decoding={props.natural ? "async" : "sync"}
            // 本地副本文件缺失（被判为裂图）时立刻转为「可重试」占位
            onError={() => setBrokenSrc(source())}
            onLoad={(event) =>
              setNaturalSize({
                w: event.currentTarget.naturalWidth,
                h: event.currentTarget.naturalHeight,
              })
            }
            data-reader-ui={wholePreview() ? "" : undefined}
            role={wholePreview() ? "button" : undefined}
            tabIndex={wholePreview() ? 0 : undefined}
            aria-label={wholePreview() ? props.alt || t("reader.imagePreview") : undefined}
            onClick={(event) => {
              if (!wholePreview()) return;
              event.stopPropagation();
              openPreview();
            }}
            onKeyDown={(event) => {
              if (!wholePreview()) return;
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.stopPropagation();
              openPreview();
            }}
            class="block max-w-full rounded-md object-contain"
            classList={{
              "max-h-[62vh]": props.natural,
              "cursor-zoom-in": wholePreview(),
            }}
            style={
              props.natural
                ? undefined
                : { width: `${props.w}px`, height: `${props.h}px` }
            }
          />
          <Show when={showButton()}>
            <ImagePreviewButton
              image={{
                src: props.src ?? "",
                remote: props.remote,
                local: props.local,
                alt: props.alt,
              }}
              onPreview={props.onPreview}
            />
          </Show>
        </div>
      </Show>
    </figure>
  );
}

/**
 * 段内插图：与文字**同排**（行内替换元素），文字在图片之后继续排、必要时在行内换行。
 *
 * 尺寸口径与 [`inlineImageStyle`] 完全一致（分页测量用的就是它）：分页模式用排版算好的
 * 展示尺寸（在线图未就绪时是占位小方框的尺寸），滚动模式交给 CSS 按自然比例自适应。
 * 未就绪显示转圈小占位、失败/缺失显示可点重试的小占位 —— 都不打断整行的排版节奏。
 */
function InlineImageBlock(props: {
  /** 可直接渲染的地址（在线书为网络地址；老数据可能是 data URL） */
  src?: string;
  remote?: string;
  /** 已下载副本的文件名 */
  local?: string;
  alt?: string;
  /** 分页模式的展示尺寸 px（0 / 缺省表示未知：按占位小方框排版） */
  w?: number;
  h?: number;
  /** 滚动模式：按自然比例自适应 */
  natural?: boolean;
  /** 在线书单张图片重试（参数为图片网络地址） */
  onRetry?: (url: string) => void;
  /** 点击图片本体打开放大预览（段内图不显示角标按钮） */
  onPreview?: (image: ReaderImageRef) => void;
}) {
  const remoteUrl = () => readerImageRemote(props.src, props.remote);
  const source = () => readerImageSource(props.src, props.local, props.remote);
  const [brokenSrc, setBrokenSrc] = createSignal<string | null>(null);
  const broken = () => brokenSrc() !== null && brokenSrc() === source();
  const phase = () => {
    const url = remoteUrl();
    return url ? chapterImagePhase(url) : "ready";
  };
  /** 分页模式：排版已给出展示尺寸才画图（否则先占位，等图片到位后重排） */
  const sized = () => props.natural || ((props.w ?? 0) > 0 && (props.h ?? 0) > 0);
  const showImage = () => !!source() && sized() && !broken();
  /** 本地图彻底缺失：既没有可渲染地址，也没有可请求的网络地址（EPUB 缺图 / 旧数据失败图） */
  const imageMissing = () => !source() && !remoteUrl();
  const failed = () => !showImage() && (imageMissing() || phase() === "failed" || broken());
  const canRetry = () => !!remoteUrl() && !!props.onRetry;
  /** 占位小方框的尺寸：分页模式用排版给的尺寸，滚动模式用 em 相对单位 */
  const boxSize = (): JSX.CSSProperties =>
    props.natural || !sized()
      ? { "min-width": "3em", height: "1.8em" }
      : { width: `${props.w}px`, height: `${props.h}px` };
  const openPreview = () =>
    props.onPreview?.({
      src: props.src ?? "",
      remote: props.remote,
      local: props.local,
      alt: props.alt,
    });
  return (
    <Show
      when={showImage()}
      fallback={
        <span
          class="mx-[0.12em] inline-flex max-w-full items-center justify-center gap-1 overflow-hidden rounded border border-dashed border-border bg-surface-2 px-1 align-middle text-[10.5px] text-text-3"
          style={boxSize()}
        >
          <Show
            when={failed()}
            fallback={<RefreshIcon size={12} class="animate-spin [animation-duration:1.2s]" />}
          >
            <Show
              when={canRetry()}
              fallback={<span class="truncate">{props.alt || t("reader.imageShort")}</span>}
            >
              <button
                type="button"
                data-reader-ui
                class="inline-flex shrink-0 items-center gap-0.5 rounded bg-surface px-1 py-0.5 text-[10.5px] font-semibold text-text-2 transition-[scale,opacity] duration-100 active:scale-[0.96]"
                aria-label={t("reader.reloadImage")}
                onClick={() => {
                  const url = remoteUrl();
                  if (!url) return;
                  setBrokenSrc(null);
                  props.onRetry?.(url);
                }}
              >
                <RefreshIcon size={11} />
                {t("common.retry")}
              </button>
            </Show>
          </Show>
        </span>
      }
    >
      <span
        class="relative inline-block max-w-full align-middle"
        classList={{ "mx-[0.12em]": !!props.natural }}
        style={props.natural ? undefined : asCss(inlineImageStyle(props.w!, props.h!))}
      >
        <img
          src={source() ?? ""}
          alt={props.alt ?? ""}
          draggable={false}
          loading={props.natural ? "lazy" : "eager"}
          decoding={props.natural ? "async" : "sync"}
          // 本地副本文件缺失（被判为裂图）时立刻转为「可重试」占位
          onError={() => setBrokenSrc(source())}
          data-reader-ui={props.onPreview ? "" : undefined}
          role={props.onPreview ? "button" : undefined}
          tabIndex={props.onPreview ? 0 : undefined}
          aria-label={props.onPreview ? props.alt || t("reader.imagePreview") : undefined}
          onClick={(event) => {
            if (!props.onPreview) return;
            event.stopPropagation();
            openPreview();
          }}
          onKeyDown={(event) => {
            if (!props.onPreview) return;
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            openPreview();
          }}
          class="block max-w-full rounded-sm object-contain"
          classList={{
            "max-h-[62vh]": !!props.natural,
            "cursor-zoom-in": !!props.onPreview,
          }}
          style={props.natural ? undefined : { width: "100%", height: "100%" }}
        />
      </span>
    </Show>
  );
}

/** 段落里的段内插图：分页片段带排版算好的展示尺寸，滚动模式按自然比例（无尺寸） */
type ParagraphImage = ReaderInlineImage & { w?: number; h?: number };

/** 段末图标不占正文字符/排版宽度，沿用页面右留白，避免影响分页与镜像偏移。 */
function AnnotationMarker(props: { onOpen: () => void }) {
  return (
    <span
      data-reader-ui
      class="relative inline-block w-0 select-none"
      style={{ "text-indent": "0", "letter-spacing": "0" }}
    >
      <button
        type="button"
        class="absolute left-[2px] bottom-[-5px] grid h-6 w-6 cursor-pointer place-items-center rounded-md text-accent"
        aria-label={t("readerChrome.annotation.open")}
        onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onClick={(e) => { e.stopPropagation(); props.onOpen(); }}
      >
        <AnnotationIcon size={16} />
      </button>
    </span>
  );
}

/**
 * 段落内容：文字与段内插图按锚点交错渲染。
 * `cstart` 为片段文本在单元原文中的起始偏移（书签/朗读标记用单元内绝对偏移）。
 * 片段序列按文本与图片引用缓存：朗读高亮、选区变化只重渲染文字片段，
 * 图片节点保持不动（不会因为每句高亮而重新解码）。
 *
 * 文字片段必须写成 JSX 表达式（`<>{renderMarkedText(...)}</>`）而不是直接调用后返回：
 * 直接调用时 text 的动态子节点归 `<For>` 的回调（只跑一次）所有，之后 marks 再变也
 * 不会重渲染，书签/朗读高亮/搜索命中就永远停在第一次渲染的那一段上。
 */
function ParagraphContent(props: {
  text: string;
  imgs?: readonly ParagraphImage[];
  cstart: number;
  unit: number;
  marks: UnitMark[];
  natural?: boolean;
  onAnnotation?: () => void;
  onImageRetry?: (url: string) => void;
  onImagePreview?: (image: ReaderImageRef) => void;
}) {
  const pieces = createMemo(() => splitParagraphPieces(props.text, props.imgs));
  return (
    <For each={pieces()}>
      {(piece) =>
        piece.kind === "text" ? (
          <>{renderMarkedText(piece.text, props.cstart + piece.at, props.unit, props.marks)}
            <Show when={props.onAnnotation && piece.at + piece.text.length === props.text.length}>
              <AnnotationMarker onOpen={() => props.onAnnotation?.()} />
            </Show>
          </>
        ) : (
          <InlineImageBlock
            src={piece.img.src}
            remote={piece.img.remote}
            local={piece.img.local}
            alt={piece.img.alt}
            w={piece.img.w}
            h={piece.img.h}
            natural={props.natural}
            onRetry={props.onImageRetry}
            onPreview={props.onImagePreview}
          />
        )
      }
    </For>
  );
}
/** 分页视图里的单个片段 */
function PagedFragment(props: {
  fragment: PageFragment;
  folded?: boolean;
  onTranslate?: (unit: number, element: HTMLElement) => void;
  annotated: boolean;
  onAnnotation: (unit: number) => void;
  layout: PaginateLayout;
  marks: UnitMark[];
  onImageRetry?: (url: string) => void;
  onImagePreview?: (image: ReaderImageRef) => void;
}) {
  const fragment = props.fragment;
  const layout = props.layout;
  if (fragment.kind === "title") {
    return <TitleBlock layout={layout} title={fragment.title} author={fragment.author} />;
  }
  if (fragment.kind === "p") {
    return (
      <p
        data-u={fragment.unit}
        data-c={fragment.cstart}
        data-source-length={fragment.sourceLength}
        data-translation={fragment.translated ? "true" : undefined}
        style={{ ...asCss(paragraphStyle(layout, fragment.indent, fragment.end)), position: "relative", ...(fragment.translated ? { "font-size": `${layout.fontSize * (fragment.translationOnly ? 1 : 0.88)}px`, color: "var(--text-2)", "margin-bottom": fragment.end ? `${layout.fontSize * layout.paraSpacingEm}px` : "0" } : {}) }}
      >
        <ParagraphContent
          text={fragment.text}
          imgs={fragment.imgs}
          cstart={fragment.translated ? 0 : fragment.cstart}
          unit={fragment.unit}
          onAnnotation={!fragment.translated && fragment.end && props.annotated ? () => props.onAnnotation(fragment.unit) : undefined}
          marks={fragment.translated ? [] : props.marks}
          onImageRetry={props.onImageRetry}
          onImagePreview={props.onImagePreview}
        />
        <Show when={props.folded && !fragment.translated && fragment.indent}><button data-reader-ui type="button" class="absolute -right-4 top-0 grid size-4 place-items-center text-accent" aria-label={t("translation.view")} onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => { event.stopPropagation(); props.onTranslate?.(fragment.unit, event.currentTarget.closest("p")!); }}><TranslateIcon size={14} /></button></Show>
      </p>
    );
  }
  if (fragment.kind === "h") {
    return (
      <h3 data-u={fragment.unit} data-c={fragment.cstart} style={asCss(headingStyle(layout, fragment.level))}>
        {renderMarkedText(fragment.text, fragment.cstart, fragment.unit, props.marks)}
      </h3>
    );
  }
  return (
    <ImageBlock
      src={fragment.src}
      remote={fragment.remote}
      local={fragment.local}
      alt={fragment.alt}
      w={fragment.w}
      h={fragment.h}
      onRetry={props.onImageRetry}
      onPreview={props.onImagePreview}
    />
  );
}

/** 滚动模式下的正文单元 */
function ScrollBlock(props: {
  layout: PaginateLayout;
  block: ReaderBlock;
  folded?: boolean;
  onTranslate?: (unit: number, element: HTMLElement) => void;
  annotated: boolean;
  onAnnotation: (unit: number) => void;
  unit: number;
  marks: UnitMark[];
  onImageRetry?: (url: string) => void;
  onImagePreview?: (image: ReaderImageRef) => void;
}) {
  const block = props.block;
  const layout = props.layout;
  if (block.kind === "p") {
    return (
      <>
      <Show when={!block.translation?.only}><p data-u={props.unit} data-c={0} style={{ ...asCss(paragraphStyle(layout, true, true)), position: "relative" }}>
        <ParagraphContent
          text={block.text}
          imgs={block.imgs}
          cstart={0}
          unit={props.unit}
          onAnnotation={props.annotated ? () => props.onAnnotation(props.unit) : undefined}
          marks={props.marks}
          natural
          onImageRetry={props.onImageRetry}
          onImagePreview={props.onImagePreview}
        />
        <Show when={props.folded}><button data-reader-ui type="button" class="absolute -right-4 top-0 grid size-4 place-items-center text-accent" aria-label={t("translation.view")} onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => { event.stopPropagation(); props.onTranslate?.(props.unit, event.currentTarget.closest("p")!); }}><TranslateIcon size={14} /></button></Show>
      </p></Show>
      <Show when={block.translation}>{translation => <p data-u={props.unit} data-c={0} data-source-length={block.text.length} data-translation="true" style={{ ...asCss(paragraphStyle(layout, true, true)), "font-size": `${layout.fontSize * (translation().only ? 1 : 0.88)}px`, color: "var(--text-2)", "margin-bottom": `${layout.fontSize * layout.paraSpacingEm}px` }}><ParagraphContent text={translation().text} imgs={translation().only ? block.imgs?.map(img => ({ ...img, at: block.text.length ? Math.floor(img.at * translation().text.length / block.text.length) : 0 })) : undefined} cstart={0} unit={props.unit} marks={[]} natural onImageRetry={props.onImageRetry} onImagePreview={props.onImagePreview} /></p>}</Show>
      </>
    );
  }
  if (block.kind === "h") {
    return (
      <h3 data-u={props.unit} data-c={0} style={asCss(headingStyle(layout, block.level))}>
        {renderMarkedText(block.text, 0, props.unit, props.marks)}
      </h3>
    );
  }
  return (
    <ImageBlock
      src={block.src}
      remote={block.remote}
      local={block.local}
      alt={block.alt}
      natural
      onRetry={props.onImageRetry}
      onPreview={props.onImagePreview}
    />
  );
}

// ---------------------------------------------------------------------------
// 阅读位置快照：搜索模式进入前 / 目录、菜单进度条等定点跳转前记录“读到哪”，
// 用于事后一键返回原进度
// ---------------------------------------------------------------------------

/** 某瞬间的阅读位置：章节下标 + 稳定 cid + 章节镜像文本字符偏移（0 = 章首） */
interface ReadingPos {
  ci: number;
  cid: string;
  char: number;
  translated?: boolean;
}

/** 「返回原进度」提示自动消失前停留的时长 */
const JUMP_BACK_MS = 5_000;

// ---------------------------------------------------------------------------
// 搜索模式会话：从全书搜索结果逐条查看时的上下文
// ---------------------------------------------------------------------------

interface ReaderSearchSession {
  /** 当前搜索词 */
  term: string;
  /** 打开该书搜索时的全部命中（与结果列表顺序一致） */
  hits: BookSearchHit[];
  /** 正在查看的命中序号（0 起） */
  index: number;
  /** 进入搜索模式前的阅读位置（章节号 + 章节镜像文本字符偏移） */
  prev: ReadingPos | null;
}

// ---------------------------------------------------------------------------
// 阅读页
// ---------------------------------------------------------------------------

const log = createLogger("reader");

export default function ReaderPage() {
  const navigate = useNavigate();
  const params = useParams();
  const location = useLocation();
  const bookId = () => params.id ?? "";
  const [autoPageEnabled, setAutoPageEnabled] = createSignal(false);
  const [autoPageScrollTick, setAutoPageScrollTick] = createSignal(0);
  // 提示栏单独占用顶部空间，分页与滚动正文采用同一留白，避免盖住首行。
  const readerTopPad = () => topPad() + (autoPageEnabled() ? 32 : 0);
  function stopAutoPage(): void {
    if (!autoPageEnabled()) return;
    setAutoPageEnabled(false);
    showToast(t("readerChrome.autoPage.stopped"));
    log.info("停止自动翻页");
  }
  createEffect(on(bookId, stopAutoPage, { defer: true }));

  createEffect(() => {
    void ensureLocalBooksLoaded();
  });

  /**
   * 单本正文「按需物化」状态：
   * 启动只载书库元数据（不含正文），进入阅读页时才把当前这本书的全文取回。
   * ready 之前正文渲染不会发生；missing = 元数据/磁盘里已无此书。
   */
  const [contentLoad, setContentLoad] = createSignal<"loading" | "ready" | "missing">(
    "loading",
  );
  createEffect(
    on(bookId, () => {
      let stale = false;
      setContentLoad("loading");
      void (async () => {
        await ensureLocalBooksLoaded();
        if (stale) return;
        const full = await ensureLocalBookContent(bookId());
        if (stale) return;
        setContentLoad(full ? "ready" : "missing");
      })();
      onCleanup(() => {
        stale = true;
      });
    }),
  );

  /** 书架中的原书（对象身份只随书库内容更新变化） */
  const rawBook = createMemo(() => localBookById(bookId()));
  const originalBookTitle = createBookTitle(rawBook);
  const translatedBookTitle = () => hanText(originalBookTitle());
  /**
   * 实时显示用书：把「对本书生效」的文本替换规则应用到各章正文，再按用户的简繁转换
   * 偏好产出显示副本（都只影响阅读展示，不改动书库原文；没有生效规则 / 未开启转换、
   * 或文本无变化时与原书同一引用）。
   * 目录、下载面板、全书搜索、听书引擎等需要整本书的地方读它；
   * 章节正文是惰性转换的（读到哪一章才转哪一章），打开大书不会先卡一下。
   */
  const book = createMemo(() => withHanBook(withDisplayReplacements(rawBook(), bookId())));
  const [translationTarget, setTranslationTarget] = createSignal<TranslationPopupTarget | null>(null);
  const [chapterIdx, setChapterIdx] = createSignal(0);
  const [pageIdx, setPageIdx] = createSignal(0);
  /**
   * 停在最后一章最后一屏之后的虚拟完结页。
   * 不占用页码：底下的 pageIdx 仍是进入前的正文屏，阅读进度继续记那一屏的字符偏移。
   */
  const [atBookEnd, setAtBookEnd] = createSignal(false);
  const [menuOpen, writeMenuOpen] = createSignal(false);
  const setMenuOpen = (open: boolean) => writeMenuOpen(open && !usesWindowPageTitle());
  const [tocOpen, setTocOpen] = createSignal(false);
  // 桌面端（鼠标贴阅读区边缘呼出，见 lib/readerEdgeHover.ts）：标记本次呼出是悬浮触发的，
  // 鼠标离开边缘与浮层后自动收起；用户点按呼出的菜单 / 目录不在此列
  const [menuByHover, setMenuByHover] = createSignal(false);
  const [tocByHover, setTocByHover] = createSignal(false);
  const [bmPanelOpen, setBmPanelOpen] = createSignal(false);
  const [bookmarkTransferBusy, setBookmarkTransferBusy] = createSignal(false);
  const [readerSettingsOpen, setReaderSettingsOpen] = createSignal(false);
  const [chapterEditTarget, setChapterEditTarget] = createSignal<{ bookId: string; index: number; chapter: LocalBookChapter } | null>(null);
  const [annotationTarget, setAnnotationTarget] = createSignal<AnnotationTarget | null>(null);
  // 正文插图放大预览：目标图片与保存进行中状态（保存走原生保存框，不改变预览缩放）
  const [imagePreview, setImagePreview] = createSignal<ReaderImagePreviewTarget | null>(null);
  const [imageSaving, setImageSaving] = createSignal(false);
  // 文本替换抽屉：replaceSeed 非空表示从选区菜单进入（查找框预填所选文字）
  const [replaceSheetOpen, setReplaceSheetOpen] = createSignal(false);
  const [replaceSeed, setReplaceSeed] = createSignal<string | null>(null);
  // 全书搜索抽屉（阅读器内，不占路由历史）
  const [bookSearchOpen, setBookSearchOpen] = createSignal(false);
  // 搜索模式：点中搜索结果后进入，正文持续高亮命中词，点屏中间呼出搜索模式菜单
  const [searchSession, setSearchSession] =
    createSignal<ReaderSearchSession | null>(null);
  // 当前阅读位置（章节正文镜像偏移：分页=页首行，滚动=视口顶部），状态栏百分比用
  const [viewOffset, setViewOffset] = createSignal(0);

  /**
   * 渲染窗口视图：**阅读视图只读取「当前章 ±1 章」**（判定见 lib/renderWindow.ts）。
   *
   * 后台预取（当前章 ±5 章 / LAZY_WINDOW）与批量下载会不断把窗口外章节的正文写回书库，
   * 书库对象因此被反复整本替换。这些回写与屏幕上的这一页无关：只要窗口内三章与书籍
   * 元信息都没变，渲染链路就沿用上一次的书对象引用 —— 依赖它的 memo / effect
   * （章节内容、分页、进度百分比、面积测量…）全部因引用未变而跳过，
   * 不会被书库里别处的改动惊动（那正是下载时高频闪烁的来源）。
   */
  let renderWindowBook: LocalBook | null = null;
  const windowBook = createMemo<LocalBook | null>(() => {
    const full = rawBook() ?? null;
    if (!full) {
      renderWindowBook = null;
      return null;
    }
    const prev = renderWindowBook;
    if (prev && prev !== full && sameRenderWindow(prev, full, chapterIdx())) return prev;
    renderWindowBook = full;
    return full;
  });

  /** 渲染用书：文本替换与简繁转换只对窗口视图跑一遍 —— 窗口外的正文回写既不重算、也不惊动渲染 */
  const renderBook = createMemo<LocalBook | null>(() => {
    const windowed = windowBook();
    if (!windowed) return null;
    return withHanBook(withDisplayReplacements(windowed, bookId())) ?? null;
  });

  // 精确恢复目标：打开书时按存档的“章节 cid + 文本偏移”置位，就绪后跳到该处一次
  const [resumeTarget, setResumeTarget] = createSignal<{ cid: string; char: number; translated?: boolean } | null>(
    null,
  );
  /**
   * 已完成初始位置恢复的书 id。听书会话要等这里置位后才接管视图：
   * 挂载初期 chapterIdx 还是暂态的 0，直接上报会把暂停中的朗读位置重锚到章首。
   */
  const [restoredBookId, setRestoredBookId] = createSignal<string | null>(null);
  // 章首页回翻的目标必须优先于正文/译文重排时采样的临时章首位置。
  // 只按目标 cid 落地；目录或工具栏改跳其它章节时作废。
  let wantLastPageCid: string | null = null;
  let resumeTick: number | undefined;
  // 阅读位置提交（章节 + 章节正文镜像文本内偏移），去抖合并
  let locationTimer: number | undefined;
  let locationPending: { ci: number; cid: string; off: number; ctx: string } | null = null;
  let scrollFrame = 0;
  let scrollRef: HTMLDivElement | undefined;

  const isPaged = () => currentPageMode() === "paged";

  // 书签与注释按书分文件；换书或注释缓存失效时读取对应文件。
  createEffect(() => {
    void ensureBookmarksLoaded(bookId());
    annotationCacheVersion();
    void ensureAnnotationsLoaded(bookId());
  });

  // 书载入后：补建档案、按存档的精确文本位置（cid+偏移）恢复章节。
  // 以渲染窗口（而非整本书对象）为触发源：窗口外章节的正文回写与阅读位置无关，
  // 不必反复走一遍；目录变化（追加 / 覆盖 / 重新导入）会换掉窗口视图，照常触发。
  // 在线书逐批下载会整本替换书库对象：只要目录（cid 序列）没变就只是正文回写，
  // 不能按「重新打开书」处理（否则下载期间会不断重置页码/恢复位置导致卡顿跳动）。
  createEffect(
    on(renderBook, (current, prev) => {
      if (!current) return;
      if (prev && prev.id === current.id && sameChapterToc(prev, current)) return;
      ensureShelfEntry(current.id);
      const entry = shelfEntries()[current.id];
      const target = entry ? resolveReadingTarget(current, entry) : null;
      const max = Math.max(0, current.chapters.length - 1);
      setChapterIdx(
        Math.min(max, Math.max(0, target?.chapterIndex ?? entry?.chapter ?? 0)),
      );
      setAtBookEnd(false);
      setPageIdx(0);
      // 内存里的“读到哪”跟着回到章首：换书 / 目录变更后它属于上一本书，留着会污染后续定位
      setViewOffset(0);
      // 进入章节开头后，等排版/正文就绪再把视口精确滚动到存档文本位置
      const t = target && target.charOffset > 0 ? target : null;
      const onCid =
        t && t.chapterCid === current.chapters[Math.min(t.chapterIndex, max)]?.cid
          ? { cid: t.chapterCid, char: t.charOffset }
          : null;
      setResumeTarget(onCid);
      setRestoredBookId(current.id);
    }),
  );

  // 恢复目标置位期间定时尝试落地（分页等重排、滚动正文等挂载/图片加载）
  createEffect(() => {
    const pending = resumeTarget() !== null;
    if (pending) {
      window.clearInterval(resumeTick);
      resumeTick = window.setInterval(applyResume, 160);
    } else if (resumeTick !== undefined) {
      window.clearInterval(resumeTick);
      resumeTick = undefined;
    }
  });

  const chapter = createMemo(() => {
    const current = renderBook();
    const list = current?.chapters;
    if (!list || list.length === 0) return undefined;
    return list[Math.min(chapterIdx(), list.length - 1)];
  });

  trackReadingTime(bookId, () => location.pathname === `/book/${encodeURIComponent(bookId())}`
    && contentLoad() === "ready" && !!chapter() && chapterHasContent(chapter()!));

  const isFirstChapter = () => chapterIdx() <= 0;
  const isLastChapter = () => {
    const current = renderBook();
    return current ? chapterIdx() + 1 >= current.chapters.length : true;
  };

  // -------------------------------------------------------------------
  // 在线书：正文由后台按「当前章 ±5」窗口预取，阅读视图只读「当前章 ±1」+
  // 缺失章节 gate 覆盖层 + 下载面板
  // -------------------------------------------------------------------

  const isRemoteBook = createMemo(() => {
    const current = renderBook();
    return !!current && isOnlineBook(current);
  });
  /** 在线书当前章在书源站点的原始网页（本地书没有这一项 → 菜单里不出那一行） */
  const chapterWebUrl = createMemo(() => {
    if (!isRemoteBook()) return "";
    return (chapter()?.url ?? "").trim();
  });

  /** 应用内 WebView 打开本章原网页（Android 浮层 / 桌面独立窗口） */
  function openChapterWebview(): void {
    const url = chapterWebUrl();
    if (!url) return;
    setMenuOpen(false);
    const title = chapter()?.title?.trim() || translatedBookTitle();
    void openWebviewPage(url, title).catch((err) => {
      reportFailure(t("reader.chapterWebviewFailed"), err);
    });
  }

  /** 交给系统浏览器打开本章原网页 */
  function openChapterInBrowser(): void {
    const url = chapterWebUrl();
    if (!url) return;
    setMenuOpen(false);
    void openExternal(url);
  }
  const remoteRun = createMemo(() => onlineRunState(bookId()));
  /** 用户批量下载进行中（与后台窗口预取区分：面板据此显示进度、主按钮据此禁用） */
  const remoteDownloading = createMemo(() => onlineDownloadActive(bookId()));
  /** 有正文拉取在跑（窗口预取 / 批量下载）—— 只用于显示，不再拿它禁用用户操作 */
  const remoteFetching = createMemo(() => onlineRunBusy(bookId()));
  const [downloadOpen, setDownloadOpen] = createSignal(false);
  /** 下载面板选定的章节范围（目录下标，含两端；null = 全书） */
  const [downloadRange, setDownloadRange] = createSignal<OnlineDownloadRange | null>(null);
  /** 正在挑端点的章节抽屉（起始章 / 结束章） */
  const [rangePick, setRangePick] = createSignal<"start" | "end" | null>(null);

  /** 本次要下载的起止章下标（目录更新后自动夹进有效范围；未选范围即全书） */
  const downloadBounds = createMemo<OnlineDownloadRange>(() => {
    const list = book()?.chapters ?? [];
    const last = list.length - 1;
    if (last < 0) return { start: 0, end: -1 };
    const range = downloadRange();
    if (!range) return { start: 0, end: last };
    const start = Math.min(Math.max(range.start, 0), last);
    return { start, end: Math.min(Math.max(range.end, start), last) };
  });

  /** 所选范围内还没正文的章节数（下载面板据此说明还剩多少章要下） */
  const downloadPendingInRange = createMemo(() => {
    const list = book()?.chapters ?? [];
    const { start, end } = downloadBounds();
    let count = 0;
    for (let i = start; i <= end; i++) {
      if (!chapterHasContent(list[i])) count++;
    }
    return count;
  });

  /** 端点按钮文案：「第 12 章 · 章节标题」 */
  const endpointLabel = (index: number): string => {
    const ordinal = t("reader.chapterOrdinal", { index: index + 1 });
    const title = book()?.chapters[index]?.title;
    return title ? `${ordinal} · ${title}` : ordinal;
  };

  /** 在线书拉取中仍待获取的章节下标集合（目录“下载中”徽标用；空闲为 null） */
  const remotePendingSet = createMemo(() => {
    const run = remoteRun();
    return run.busy && run.pending.length > 0 ? new Set(run.pending) : null;
  });

  /** 当前章正文缺失（需覆盖层等待/重试） */
  const remoteMissing = createMemo(() => {
    if (!isRemoteBook()) return false;
    const ch = chapter();
    return !!ch && !chapterHasContent(ch);
  });
  /** 当前章是否已有失败记录（不自动重试，给重试按钮） */
  const remoteGateFailed = createMemo(() => onlineChapterFailure(bookId(), chapterIdx()) !== null);
  /** 覆盖层失败详情文本 */
  const remoteGateFailedText = createMemo(
    () =>
      onlineChapterFailure(bookId(), chapterIdx()) ?? t("common.unknownError"),
  );

  /**
   * 在线书当前章：已获取过但正文为空（拉取成功却未解析出任何内容）。
   * 与 remoteMissing 互斥：此处章节已被标记为“已拉取”，只是正文是空的。
   */
  const remoteBodyEmpty = createMemo(() => {
    if (!isRemoteBook()) return false;
    const ch = chapter();
    if (!ch || !chapterHasContent(ch)) return false;
    return chapterUnits(ch).length === 0;
  });

  /**
   * 阅读设置「重新加载本章」：在线书从书源强制重取当前章正文。
   * 重载会用新正文替换本章，可能影响落在本章的书签——先由 online 层预演，
   * 有新正文无法精确定位的书签时弹窗询问是否继续，用户放弃则不改动正文与书签。
   */
  const [reloadRisk, setReloadRisk] = createSignal<BookmarkInheritPreview | null>(null);
  let reloadRiskResolve: ((proceed: boolean) => void) | null = null;

  /** 「重新加载本章」进行中（阅读区显示覆盖层，禁止翻页 / 呼出菜单） */
  const [reloadingChapter, setReloadingChapter] = createSignal(false);
  /** 有重载在跑（本组件发起 / 离开阅读页后仍在跑的那次）：入口与覆盖层都据此判定 */
  const remoteReloading = createMemo(() => reloadingChapter() || onlineReloadActive(bookId()));

  /** 弹出「书签可能失效」询问，等待用户选择（仍在拉取中的重载流程等待此结果） */
  function askReloadRisk(preview: BookmarkInheritPreview): Promise<boolean> {
    reloadRiskResolve?.(false); // 上一次未决询问先按取消处理
    setReloadRisk(preview);
    return new Promise<boolean>((resolve) => {
      reloadRiskResolve = resolve;
    });
  }

  function settleReloadRisk(proceed: boolean): void {
    const resolve = reloadRiskResolve;
    reloadRiskResolve = null;
    setReloadRisk(null);
    resolve?.(proceed);
  }

  async function reloadCurrentChapter(): Promise<void> {
    const current = book();
    if (!current || !isOnlineBook(current)) return;
    if (remoteReloading()) return; // 同一章正在重载（入口已按此禁用，双保险）
    const targetIndex = chapterIdx();
    setReaderSettingsOpen(false);
    setMenuOpen(false);
    // 覆盖层出现前先记下当前进度：重载失败时正文未变，按原位置回退（分页 + 段落文字双保险）
    const from = current.chapters[targetIndex];
    const snapshot = from
      ? { cid: from.cid, char: viewOffset(), page: pageIdx() }
      : null;
    setReloadingChapter(true);
    try {
      const outcome = await reloadChapterContent(current.id, targetIndex, {
        confirmRisk: askReloadRisk,
      });
      if (outcome.cancelled) return; // 用户放弃：正文与书签均未改动
      if (!outcome.applied) {
        const error = outcome.error ?? t("common.unknownError");
        // 重载已放弃，正文仍是原来的：把视口退回重载前的位置，不让阅读进度跟着漂
        if (snapshot && chapterIdx() === targetIndex && chapter()?.cid === snapshot.cid) {
          setAtBookEnd(false);
          setPageIdx(snapshot.page);
          setViewOffset(snapshot.char);
          if (snapshot.char > 0) setResumeTarget({ cid: snapshot.cid, char: snapshot.char });
        }
        showToast(t("reader.reloadFailedBackToProgress", { error }), true);
        return;
      }
      // 重载后回到本章开头（旧正文的偏移/页码已无意义）
      if (chapterIdx() === targetIndex) {
        setResumeTarget(null);
        setAtBookEnd(false);
        setPageIdx(0);
        setViewOffset(0);
        if (scrollRef) scrollRef.scrollTop = 0;
      }
      showToast(
        t("reader.reloadedChapter", {
          title: current.chapters[targetIndex]?.title ?? t("reader.thisChapter"),
        }),
      );
    } finally {
      setReloadingChapter(false);
    }
  }

  // 离开阅读页时若有未决的「重载书签风险」询问，按取消处理，避免重载流程悬挂
  onCleanup(() => settleReloadRisk(false));

  // -------------------------------------------------------------------
  // 在线书「检查书籍更新」：重新获取书源目录并增量更新。
  // - 只有新增 / 标题 / 卷名 / 地址变化 → 直接更新并提示；
  // - 有删除或重排 → 先弹确认框，确认后仍只增删改差异章节；
  // - 目录无变化 → 仍执行一次书签修复（旧版本覆盖更新遗留的错位书签）；
  // - 拉取失败 → 提示错误，不做任何改动。
  // 用户操作优先：有章节下载在跑也能检查 —— 末尾追加不动既有章节下标，照常执行；
  // 中段增删 / 重排会让在跑的拉取下标失效，由 online 层停掉它们并作废在飞的正文回写。
  // -------------------------------------------------------------------
  const [checkingUpdate, setCheckingUpdate] = createSignal(false);
  const [updatingToc, setUpdatingToc] = createSignal(false);
  const [updateConflict, setUpdateConflict] = createSignal<{
    bookId: string;
    summary: OnlineTocSummary;
    fresh: ChapterItem[];
  } | null>(null);

  /** 目录更新完成后的提示：优先报告书签迁移数，其次按“纯追加 / 仅元信息 / 混合变更”区分。 */
  function tocUpdateToast(result: {
    summary: OnlineTocSummary;
    bookmarks: { repaired: number };
  }): string {
    const summary = result.summary;
    if (result.bookmarks.repaired > 0) {
      return t("reader.tocMergedWithBookmarks", {
        added: summary.added,
        removed: summary.removed,
        changed: summary.changed,
        bookmarks: result.bookmarks.repaired,
      });
    }
    if (
      summary.added === 0 &&
      summary.removed === 0 &&
      summary.changed === 0 &&
      !summary.reordered
    ) {
      return t("reader.tocUpToDate");
    }
    if (summary.added > 0 && summary.removed === 0 && summary.changed === 0) {
      return t("reader.tocAppended", { count: summary.added });
    }
    if (summary.added === 0 && summary.removed === 0 && summary.changed > 0) {
      return t("reader.tocMetadataUpdated");
    }
    return t("reader.tocMerged", {
      added: summary.added,
      removed: summary.removed,
      changed: summary.changed,
    });
  }

  async function applyTocUpdate(targetBookId: string, fresh: ChapterItem[]): Promise<void> {
    const result = await applyOnlineTocUpdate(targetBookId, fresh);
    setUpdateConflict(null);
    // 收掉设置面板，让用户直接看到更新后的目录/正文
    setReaderSettingsOpen(false);
    setMenuOpen(false);
    showToast(tocUpdateToast(result));
  }

  async function checkOnlineBookUpdate(): Promise<void> {
    if (checkingUpdate()) return;
    // 书库原书（含书源身份）；显示副本仅替换阅读文字，不能作为更新源
    const current = localBookById(bookId());
    if (!current || !isOnlineBook(current)) return;
    setCheckingUpdate(true);
    try {
      const fresh = await fetchOnlineBookToc(current);
      // 拉取目录期间下载可能已把正文写回书库：用最新记录比对 / 追加，避免丢刚缓存的内容
      const latest = localBookById(current.id) ?? current;
      const diff = diffOnlineBookToc(latest, fresh);
      if (diff.kind === "none") {
        // 目录没变也执行一次书签修复：旧版本整本覆盖目录留下的错位书签在下一次
        // 「检查更新」时自动归位，而不是非要等到书源再次改动目录。
        const repaired = await migrateBookmarksForToc(current.id, latest.chapters);
        if (repaired.repaired > 0) {
          log.info(
            "检查更新时修复书签",
            `book=${current.id}`,
            `repaired=${repaired.repaired}`,
            `unresolved=${repaired.unresolved}`,
          );
        }
        showToast(
          repaired.repaired > 0
            ? t("reader.bookmarksRepaired", { count: repaired.repaired })
            : t("reader.tocUpToDate"),
        );
        return;
      }
      if (diff.summary.removed > 0 || diff.summary.reordered) {
        setUpdateConflict({ bookId: current.id, summary: diff.summary, fresh: diff.fresh });
        return;
      }
      await applyTocUpdate(current.id, diff.fresh);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      showToast(t("reader.updateCheckFailed", { error: msg }), true);
    } finally {
      setCheckingUpdate(false);
    }
  }

  /** 目录变化确认框「更新目录」：只增删改有差异的章节，保留其余章节与书签。 */
  async function confirmTocUpdate(): Promise<void> {
    const pending = updateConflict();
    if (!pending || updatingToc()) return;
    if (pending.bookId !== bookId()) {
      setUpdateConflict(null);
      return;
    }
    setUpdatingToc(true);
    try {
      await applyTocUpdate(pending.bookId, pending.fresh);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      showToast(t("reader.updateFailed", { error: msg }), true);
    } finally {
      setUpdatingToc(false);
    }
  }

  /** 阅读设置 → 文本替换：打开替换抽屉的列表视图 */
  function openReplaceManager(): void {
    setMenuOpen(false);
    setTocOpen(false);
    setBmPanelOpen(false);
    setReaderSettingsOpen(false);
    setReplaceSeed(null);
    setReplaceSheetOpen(true);
  }

  /** 选区菜单「替换」：收起选区，打开替换抽屉并直接进入新建表单（预填所选文字） */
  function openReplaceFromSelection(text: string): void {
    clearVisibleSelection();
    setMenuOpen(false);
    setTocOpen(false);
    setBmPanelOpen(false);
    setBookSearchOpen(false);
    setReaderSettingsOpen(false);
    setReplaceSeed(text || null);
    setReplaceSheetOpen(true);
  }

  /** 用户在上一步停过后台预取的章节：同一章不自动重启（换章 / 手动重试后恢复），
   *  否则「停止下载」刚按下，预取就会因窗口里还有缺正文 / 缺图而立刻重新开跑 */
  let stoppedPrefetchChapter = -1;
  /** 已经把「阅读焦点」交给后台预取的章节（图片预取改中心用）：同一章只交一次 */
  let imagesFocusHandedFor = -1;

  /** 下载面板「停止下载」：用户批量下载与后台窗口预取各自独立取消 */
  function stopRemoteFetch(): void {
    // 停批量下载时窗口预取早已让位（runDownloadFetch 开头就让位），同样按「这一章不自动重启」处理
    stoppedPrefetchChapter = chapterIdx();
    if (remoteDownloading()) {
      cancelChapterDownload(bookId());
      return;
    }
    cancelBackgroundFetch(bookId());
  }

  // 进入/切换章节时：若窗口内有缺正文章节则后台预取（当前章失败过的不自动重试）；
  // 正文都已就绪但窗口内还有没取过的图片时，同样起一轮预取（正文预取完毕是前提，
  // 由 online 层保证：窗口预取先取正文，取完才过图片）。
  // 触发源用渲染窗口：只有当前章 ±1 变化（或本次拉取的状态变化）才需要重新检查；
  // 真正判断缺哪些章节由 ensureReadingWindow 读实时的书库对象，这里拿到旧对象也只是
  // 保守地多触发一次空检查，不会重复下载。
  // 拉取进行中时：正在读的这一章还没有正文就把「阅读焦点」交给在跑的任务 —— 引擎侧会把这一章
  // **插到队首**（不必排在几百章的下载队列后面），窗口预取也会在下一轮以本章为中心接着取，
  // 读到哪一章就先出哪一章。本章正文已就绪但窗口里还有没取过的图片时同样交一次焦点：
  // 正在跑的图片预取会改以本章为中心，不让它留在用户已经跳走的旧窗口。
  // 图片焦点**每章只交一次**：书库回写（图片落盘）会频繁重跑本效果，每次重申焦点会与
  // 「跟读关闭时交给朗读章」的焦点来回争抢，图片预取就会反复中断重来。
  // 注意：这里只决定「要不要新起一轮预取」，用户操作（下载 / 重载）从不因此被拦下。
  createEffect(() => {
    const current = renderBook();
    if (!current || !isOnlineBook(current)) return;
    const idx = chapterIdx();
    void current.chapters.length;
    const run = remoteRun();
    const failed = run.failed;
    const ch = current.chapters[idx];
    const bodyMissing = !!ch && !chapterHasContent(ch);
    if (remoteFetching()) {
      if (bodyMissing) {
        imagesFocusHandedFor = idx;
        void ensureReadingWindow(current.id, idx);
        return;
      }
      if (imagesFocusHandedFor !== idx && windowImagesPending(current.id, idx)) {
        imagesFocusHandedFor = idx;
        void ensureReadingWindow(current.id, idx);
      }
      return;
    }
    // 用户刚停止过这一章的后台预取：同一章不自动重启（换章 / 手动重试后恢复）
    if (run.cancelled && idx === stoppedPrefetchChapter) return;
    const needAny = current.chapters.some(
      (c, i) =>
        Math.abs(i - idx) <= LAZY_WINDOW &&
        !chapterHasContent(c) &&
        !failed.some((f) => f.index === i),
    );
    if (!needAny && !windowImagesPending(current.id, idx)) return;
    void ensureReadingWindow(current.id, idx);
  });

  // 取消跟读后视图不再随朗读章移动，引擎跨章只在内部推进、可能读出视图窗口之外。
  // 在线书：把预取焦点交给朗读所在章（已在跑的窗口预取会在下一批之后转向本章），
  // 保证引擎继续向后朗读时正文可用；视图仍在跟随或引擎未运行时无需处理。
  // ensureReadingWindow 对无缺失章节直接返回，此处无需再按距离过滤。
  createEffect(
    on(
      () => ttsSessionBookId() === bookId() ? ttsPlayer.focus()?.chapterIndex ?? -1 : -1,
      (ci) => {
        if (followEnabled() || ci < 0) return;
        const current = book();
        if (!current || !isOnlineBook(current)) return;
        void ensureReadingWindow(current.id, ci);
      },
    ),
  );

  // -------------------------------------------------------------------
  // 在线书正文图片：拉正文阶段只存图片地址，读到这一章时才下载（见 lib/chapterImages.ts）。
  // 下载成功的图片由 online 层写回章节（离线可读），未就绪的图片在正文里显示占位，
  // 失败的占位框带单张「重试」。
  // -------------------------------------------------------------------

  /** 用单张图片重试成功后的重排计数：尺寸从占位变成真实高度，需要重新排版本章 */
  const [imageLayoutTick, setImageLayoutTick] = createSignal(0);

  // 进入章节 / 本章正文变化（重新加载本章）：把本章缺的图片请求出去。
  // 非分页模式同样走这里（滚动模式没有排版等待），分页模式由排版流程 await 同一批请求。
  // 用户切走时放弃本章还没发出的请求（shouldStop）；untrack：本效果只该由「读到的这一章」
  // 驱动，书库其它章节的正文回写不该惊动它。
  createEffect(() => {
    const current = renderBook();
    const ch = chapter();
    if (!current || !ch || !isOnlineBook(current)) return;
    const cid = ch.cid;
    void untrack(() =>
      loadReadingChapterImages(current.id, chapterIdx(), () => chapterCid() !== cid),
    );
  });

  /** 阅读页单张图片「重试」：忽略冷却立即重取，成功后重排本章让图片按真实尺寸就位 */
  function retryReaderImage(url: string): void {
    const current = localBookById(bookId());
    if (!current || !isOnlineBook(current) || !url) return;
    const index = chapterIdx();
    void retryReadingImage(current.id, index, url).then((file) => {
      if (file) {
        setImageLayoutTick((tick) => tick + 1);
        return;
      }
      showToast(
        t("reader.imageReloadFailed", {
          error: chapterImageError(url) || t("common.unknownError"),
        }),
        true,
      );
    });
  }

  /** 打开正文插图预览：优先用本会话已落盘的本地副本，老数据退回内嵌 data URL */
  function openImagePreview(image: ReaderImageRef): void {
    const identity = readerImageRemote(image.src, image.remote);
    const currentLocal = (identity ? chapterImageLocal(identity) : "") || image.local || "";
    const src = readerImageSource(image.src, currentLocal, image.remote);
    if (!src) return;
    setImagePreview({
      src,
      alt: image.alt,
      local: currentLocal || undefined,
      dataUrl: image.src.startsWith("data:") ? image.src : undefined,
    });
    setImageSaving(false);
    setMenuOpen(false);
    setTocOpen(false);
  }

  /** 保存当前预览的原图（本地副本优先，旧数据 data URL 兜底） */
  async function savePreviewImage(): Promise<void> {
    const target = imagePreview();
    if (!target || imageSaving()) return;
    setImageSaving(true);
    try {
      const fileName = readerImageExportName({
        alt: target.alt,
        chapterTitle: chapter()?.title,
        bookTitle: book()?.title,
        local: target.local,
        dataUrl: target.dataUrl,
      });
      const saved = await saveReaderImageFile({
        fileName,
        local: target.local,
        dataUrl: target.dataUrl,
      });
      if (saved) {
        log.info("保存阅读图片", `book=${bookId()}`, `chapter=${chapterIdx()}`);
        showToast(t("reader.imageSaved"));
      }
    } catch (error) {
      reportFailure(t("reader.imageSaveFailed"), error);
    } finally {
      setImageSaving(false);
    }
  }

  /** 当前章正文图片的下载进度（等待覆盖层显示；图片模块按地址报告状态） */
  const imageWaitProgress = createMemo(() => {
    const current = renderBook();
    const ch = chapter();
    if (!current || !ch || !isOnlineBook(current)) return null;
    let total = 0;
    let settled = 0;
    for (const unit of chapterUnits(ch)) {
      // 整行图与段内图都要计入：段内图同样在排版前等就绪
      for (const img of unitImages(unit)) {
        const remote = readerImageRemote(img.src, img.remote);
        if (!remote) continue;
        // 已有本地副本（上次读过）或本会话已下载好的图片不算「在等」
        if (img.local || chapterImageLocal(remote)) continue;
        total++;
        const phase = chapterImagePhase(remote);
        if (phase === "ready" || phase === "failed") settled++;
      }
    }
    return total > 0 && settled < total ? { total, settled } : null;
  });

  // 阅读区几何（分页排版依赖真实尺寸；正文就绪且元素挂载后测量）。
  // 触发时机不能只看书对象身份：书已在全量缓存中（本次会话再次打开/从阅读页返回
  // 再进入）时，书对象初值即有，但此时正文字符内容还没进入「门闩后」的挂载阶段，
  // areaRef 尚未赋值；必须等 contentLoad 转 ready（阅读区 DOM 挂载后）再量一次。
  // 这里读的是渲染窗口：书库正文回写换了对象引用不再重跑（否则每次回写都会
  // setArea 一个新对象 → layout 失效 → 当前章整章重新分页 = 下载时高频闪烁）。
  //
  // 量的是**可用空间**（frameRef，外壳给阅读页的整块区域）：外壳不做限宽（顶栏 / 底栏 /
  // 状态栏与背景通栏铺满窗口），正文块自己按它决定单页/双页与列宽，再居中放进这块区域，
  // 所以不能再拿正文块（areaRef）的宽度当输入（会自相缠绕）。
  const [area, setArea] = createSignal({ w: 0, h: 0 });
  let areaRef: HTMLDivElement | undefined;
  let frameRef: HTMLDivElement | undefined;
  let desktopSearchRef: HTMLDivElement | undefined;
  // 桌面端贴边呼出用：顶栏 / 底栏 / 目录面板的矩形就是「鼠标还停在浮层上」的判定依据
  let headerRef: HTMLElement | undefined;
  let bottomBarRef: HTMLDivElement | undefined;
  let tocPanelRef: HTMLDivElement | undefined;
  let areaObserver: ResizeObserver | null = null;
  createEffect(() => {
    const searchBarShown = usesWindowPageTitle() && !!searchSession();
    const ready = contentLoad() === "ready" && !!renderBook();
    const el = frameRef;
    if (!ready || !el) return;
    // 尺寸没变就不写信号：避免下游分页因一次无意义的面积更新而整章重排
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight - (searchBarShown ? desktopSearchRef?.offsetHeight ?? 0 : 0);
      setArea((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    if (!areaObserver) {
      measure();
      areaObserver = new ResizeObserver(measure);
      areaObserver.observe(el);
      onCleanup(() => {
        areaObserver?.disconnect();
        areaObserver = null;
      });
    } else {
      measure();
    }
  });

  /**
   * 阅读页几何（单页 / 双页、列宽、正文块宽度）：只由可用宽度与上下留白决定。
   * 可用宽度先过 [`readerContentWidth`]：外壳给的是整块内容区，正文块自己限宽
   * （上限「放得下并排两页」，桌面端两侧另留余量），手机列与原先完全一致。
   * 手机列与桌面窄窗口恒为一页；桌面宽窗口并排两页，见 `lib/readerLayout.ts`。
   */
  const geometry = createMemo<ReaderGeometry | null>(() =>
    resolveReaderGeometry(
      { w: readerContentWidth(area().w, isDesktopShell()), h: area().h },
      { top: readerTopPad(), bottom: bottomPadPaged() },
    ),
  );

  /** 一屏并排的页数（宽窗口 2，其余 1） */
  const pageColumns = createMemo(() => geometry()?.columns ?? 1);

  /** 滚动模式正文宽度（始终单栏；宽窗口下不再横跨整个内容区） */
  const flowWidth = createMemo(() => geometry()?.flowWidth ?? 0);

  /** 一屏正文块宽度（双页 = 两页 + 中缝），用于居中限宽 */
  const blockWidth = createMemo(() => geometry()?.blockWidth ?? 0);

  const layout = createMemo<PaginateLayout | null>(() => {
    const geo = geometry();
    if (!geo) return null;
    return {
      textWidth: geo.columnWidth,
      pageHeight: geo.pageHeight,
      fontSize: currentFontSize(),
      paraSpacingEm: currentParaSpacing(),
      imageCapHeight: Math.max(180, Math.min(area().h * 0.5, 460)),
    };
  });

  // 当前章节稳定身份（字符串：整本对象被正文回写替换后仍不变，避免无谓失效）
  const chapterCid = createMemo(() => chapter()?.cid ?? null);

  // 当前章节内容单元。在线书逐批下载会整本替换书库对象，但多数提交并不改动
  // 当前章正文：内容逐字一致时复用同一份数组引用，避免无谓触发分页重排/滚动分片
  // 重挂载/正文 DOM 重渲（大书下载期间频繁提交正是卡顿主因之一）。
  let unitsCacheCid: string | null = null;
  let unitsCache: ReaderBlock[] | null = null;
  const units = createMemo<ReaderBlock[]>(() => {
    const ch = chapter();
    if (!ch) {
      unitsCacheCid = null;
      unitsCache = null;
      return [];
    }
    const built = chapterUnits(ch);
    if (ch.cid === unitsCacheCid && unitsCache && sameReaderUnits(unitsCache, built)) {
      return unitsCache;
    }
    unitsCacheCid = ch.cid;
    unitsCache = built;
    return built;
  });

  const rawAnnotationChapter = createMemo(() =>
    windowBook()?.chapters.find((item) => item.cid === chapterCid()),
  );
  const rawAnnotationUnits = createMemo(() => {
    const ch = rawAnnotationChapter();
    return ch ? chapterUnits(ch) : [];
  });
  function preserveTranslationPosition(): void {
    const ch = chapter();
    if (!ch || wantLastPageCid === ch.cid || resumeTarget()?.cid === ch.cid) return;
    resetPageTurn();
    const pos = captureReadingPos();
    if (!pos) return;
    setResumeTarget({ cid: ch.cid, char: pos.char, translated: pos.translated });
  }
  const translation = createReaderTranslation({
    bookId, book: rawBook, chapter: rawAnnotationChapter,
    beforeChange: preserveTranslationPosition,
    startUnit: () => unitAtGlobalOffset(mirror(), viewOffset())?.unit ?? 0,
  });
  const displayUnits = createMemo<ReaderBlock[]>(() => units().map((unit,index) => {
    const text = translation.translations()[index];
    if (unit.kind !== "p" || !text || !translation.settings().enabled || translation.settings().mode === "original" || (translation.settings().folded && translation.settings().mode === "bilingual")) return unit;
    return { ...unit, translation: { text, only: translation.settings().mode === "translated" } };
  }));
  // 设置切换在正文 DOM 更新前锁定原文坐标；异步到达沿用相同恢复通道。
  createComputed(on(() => [chapterCid(), displayUnits()] as const, ([cid], previous) => { if (previous && cid === previous[0]) preserveTranslationPosition(); }));
  createEffect(on([chapterCid, pageIdx], () => setTranslationTarget(null)));
  function openParagraphTranslation(unit: number, element: HTMLElement): void {
    const raw = rawAnnotationUnits()[unit]; if (raw?.kind !== "p") return;
    const root = areaRef; if (!root) return;
    const box = element.getBoundingClientRect(), bounds = root.getBoundingClientRect();
    setTranslationTarget({ text: raw.text, x: box.left - bounds.left + box.width / 2, geometry: { top: box.top - bounds.top, bottom: box.bottom - bounds.top, firstLineTop: box.top - bounds.top, pageTop: readerTopPad(), lineHeight: layout()!.fontSize * 1.95, handles: [] } });
  }
  function translateSelection(target: SelectionTarget): void {
    const root = areaRef; if (!root) return;
    const rect = target.range.getBoundingClientRect(), bounds = root.getBoundingClientRect();
    const geometry = target.custom?.avoid ?? { top: rect.top - bounds.top, bottom: rect.bottom - bounds.top, firstLineTop: rect.top - bounds.top, pageTop: readerTopPad(), lineHeight: layout()!.fontSize * 1.95, handles: [] };
    setTranslationTarget({ text: target.text, x: rect.left - bounds.left + rect.width / 2, geometry });
    clearVisibleSelection();
  }
  const annotationUnits = createMemo(() => {
    const map = new Map<number, string>();
    const raw = rawAnnotationUnits();
    for (const item of annotationsFor(bookId())) {
      if (item.chapterCid !== chapterCid() || !item.notes.length) continue;
      const unit = resolveAnnotationUnit(item, raw);
      if (unit !== null) map.set(unit, item.id);
    }
    return map;
  });
  function openAnnotation(unit: number, add: boolean): void {
    const anchor = paragraphAnchor(chapterCid() ?? "", rawAnnotationUnits(), unit);
    const displayed = units()[unit];
    if (!anchor || displayed?.kind !== "p") return;
    clearVisibleSelection();
    setMenuOpen(false);
    setTocOpen(false);
    setAnnotationTarget({
      anchor, paragraphId: annotationUnits().get(unit) ?? null,
      text: displayed.text, add,
    });
  }
  function annotateSelection(target: SelectionTarget): void {
    const span = spanOfSelectionTarget(target);
    const start = span ? unitAtGlobalOffset(mirror(), span[0]) : null;
    const end = span ? unitAtGlobalOffset(mirror(), span[1] - 1) : null;
    if (!start || !end || start.unit !== end.unit || units()[start.unit]?.kind !== "p") {
      showToast(t("readerChrome.annotation.singleParagraph"), true);
      return;
    }
    openAnnotation(start.unit, true);
  }
  createEffect(on(() => `${bookId()}|${chapterCid()}`, () => { setAnnotationTarget(null); setChapterEditTarget(null); }));

  // 滚动模式：正文单元分片挂载数量（0 起逐片增长）。超大章节整章一次建 DOM 会
  // 长时间卡住首屏，这里先挂一片（≥首屏），之后每帧追加一片，直到整章挂完。
  const [scrollShown, setScrollShown] = createSignal(0);
  let scrollChunkToken = 0;
  let scrollChunkRaf = 0;
  createEffect(() => {
    const pagedMode = isPaged();
    const list = units();
    if (pagedMode || !chapterCid() || list.length === 0) {
      scrollChunkToken++;
      window.cancelAnimationFrame(scrollChunkRaf);
      setScrollShown(0);
      return;
    }
    const total = list.length;
    const token = ++scrollChunkToken;
    window.cancelAnimationFrame(scrollChunkRaf);
    // 先在同一帧内挂出首片（普通章节 ≤ 首片即一次挂完，与原先行为一致）
    setScrollShown(Math.min(SCROLL_FIRST_BLOCKS, total));
    if (total <= SCROLL_FIRST_BLOCKS) return;
    const grow = (): void => {
      if (scrollChunkToken !== token) return;
      let next = 0;
      setScrollShown((cur) => {
        next = Math.min(total, cur + SCROLL_APPEND_BLOCKS);
        return next;
      });
      if (next < total) {
        scrollChunkRaf = window.requestAnimationFrame(grow);
      }
    };
    scrollChunkRaf = window.requestAnimationFrame(grow);
    onCleanup(() => {
      scrollChunkToken++;
      window.cancelAnimationFrame(scrollChunkRaf);
    });
  });

  // 章节文本镜像（单元文本按序拼接 + 单元起始偏移），书签偏移换算基准
  const mirror = createMemo(() => buildTextMirror(units()));

  /**
   * 分页输入：一个与「当前章正文」内容等价的章节视图。整本对象被逐批回写替换时，
   * 只要当前章内容没变就复用同一引用 —— 分页 effect 只依赖本视图 / 版式 / 作者，
   * 不再随无关提交（下载其它章节）重排当前章、闪「正在加载」。
   */
  const chapterAuthor = createMemo(() => renderBook()?.author ?? null);
  let pageSourceCache: {
    cid: string;
    title: string;
    units: ReaderBlock[];
    chapter: LocalBookChapter;
  } | null = null;
  const pageSource = createMemo<LocalBookChapter | null>(() => {
    const ch = chapter();
    const u = displayUnits();
    if (!ch) {
      pageSourceCache = null;
      return null;
    }
    if (
      pageSourceCache &&
      pageSourceCache.cid === ch.cid &&
      pageSourceCache.title === ch.title &&
      pageSourceCache.units === u
    ) {
      return pageSourceCache.chapter;
    }
    // 由稳定单元重建同内容的最小章节视图（blocks 保留顺序与图源，供分页引擎测量）
    const blocks: ChapterBlock[] = [];
    const paragraphs: string[] = [];
    for (const block of u) {
      if (block.kind === "p") {
        // 段内插图锚点必须带过来：分页测量与渲染都按它摆放
        blocks.push({
          kind: "p",
          text: block.text,
          ...(block.translation ? { translation: block.translation } : {}),
          ...(block.imgs?.length ? { imgs: block.imgs } : {}),
        });
        paragraphs.push(block.text);
      } else if (block.kind === "h") {
        blocks.push({ kind: "h", level: block.level, text: block.text });
      } else {
        blocks.push({
          kind: "img",
          src: block.src,
          ...(block.alt ? { alt: block.alt } : {}),
          // remote / local 必须带过来：分页按 src 取尺寸，渲染按 local 读本地文件
          ...(block.remote ? { remote: block.remote } : {}),
          ...(block.local ? { local: block.local } : {}),
        });
      }
    }
    // 需要结构化块的场合：标题块、整行图，以及**带段内插图的段落**（退回 paragraphs 会丢图）
    const hasStructured = blocks.some(
      (b) => b.kind !== "p" || (b.kind === "p" && (!!b.imgs?.length || !!b.translation)),
    );
    const chapterView: LocalBookChapter = {
      cid: ch.cid,
      title: ch.title,
      paragraphs,
      blocks: hasStructured || blocks.length === 0 ? blocks : undefined,
      url: ch.url,
    };
    pageSourceCache = { cid: ch.cid, title: ch.title, units: u, chapter: chapterView };
    return chapterView;
  });

  // 滚动模式精确恢复进度期间正文保持隐藏：若恢复目标所在分片尚未挂载，盖“正在加载”
  // （分片追加会驱动本 memo 重算；目标挂出后 applyResume 立即落位并解除隐藏）
  const scrollResumePending = createMemo(() => {
    if (isPaged()) return false;
    const target = resumeTarget();
    if (!target) return false;
    const shown = scrollShown();
    const mir = mirror();
    if (!mir || mir.text.length === 0) return true;
    const pos = unitAtGlobalOffset(mir, target.char);
    if (!pos) {
      // 存档偏移落在正文末尾边界：需等整章挂完才能滚到底
      return shown < units().length;
    }
    return pos.unit >= shown;
  });

  // 本书记签（按位置排序，响应式）
  const bookBookmarks = createMemo(() => sortedBookmarks(bookId()));

  // 当前章节内、书签覆盖的单元内字符区间（供下划线渲染）。
  // 书签区间是镜像文本全局 [charStart, charEnd)，可与多个单元（跨段落）求交；
  // 每条书签自带的线条样式与颜色一并带下去（旧记录缺省 = 直线 + 主题色）。
  const unitMarks = createMemo<UnitMark[]>(() => {
    const bms = bookBookmarks();
    const cid = chapterCid();
    const mir = mirror();
    if (!cid || bms.length === 0) return [];
    const out: UnitMark[] = [];
    for (const bm of bms) {
      if (bm.chapterCid !== cid) continue;
      const appearance = bookmarkAppearance(bm);
      for (let u = 0; u < mir.unitLength.length; u++) {
        const len = mir.unitLength[u];
        if (len <= 0) continue;
        const base = mir.unitStart[u];
        const lo = Math.max(bm.charStart, base);
        const hi = Math.min(bm.charEnd, base + len);
        if (hi <= lo) continue;
        out.push({
          unit: u,
          s: lo - base,
          e: hi - base,
          style: appearance.style,
          color: appearance.color,
        });
      }
    }
    out.sort((a, b) => a.unit - b.unit || a.s - b.s || a.e - b.e);
    return out;
  });

  function toBookDetailPage() {
    navigate(`/detail/${bookId()}`)
  }

  // -------------------------------------------------------------------
  // 听书：播放控制器（逐句合成），朗读高亮 + 跟随阅读位置
  // -------------------------------------------------------------------

  /** 当前阅读位置（镜像偏移）：分页用当前页首行，滚动用最近上报位置 */
  function ttsReadingOffset(): number | null {
    if (isPaged()) {
      const offsets = pageTopOffsets();
      const pi = pageIdx();
      if (offsets.length > 0 && pi >= 0 && pi < offsets.length) return offsets[pi];
    }
    const p = locationPending;
    if (p && p.cid === chapter()?.cid) return p.off;
    return null;
  }

  // -------------------------------------------------------------------
  // 跟读跟随：语音激活期间视图默认跟随朗读句自动翻页/滚动（避免读到屏幕外）。
  // 用户手动翻页 / 滚动 / 切章会解除跟随（语音继续朗读，页面停在手动位置），
  // 呼出菜单后可通过底栏上方的「返回跟读」把视图跳回当前朗读句并恢复跟随。
  // 播放器跨章时也依据本开关决定是否把阅读视图一并切到新章（取消跟读则不动）。
  // -------------------------------------------------------------------
  const followEnabled = ttsFollowEnabled;
  const setFollowEnabled = setTtsFollowEnabled;
  const ttsPlayer = globalTtsPlayer();
  /** 全局会话正在读的是不是当前打开的这本 */
  const ttsHere = (): boolean => ttsSessionBookId() === bookId();

  let ttsPageCache: { source: LocalBookChapter; geometry: string; result: PaginatedChapter } | null = null;
  async function ttsPageOffsets(index: number): Promise<readonly number[]> {
    if (!isPaged()) return [];
    // 当前章复用阅读器的真实分页；跨章跟读等待其排版完成。
    let result = index === chapterIdx() ? paged() : null;
    if (!result && index === chapterIdx() && paginateTask) {
      result = await paginateTask.promise;
    }
    const source = index === chapterIdx() ? pageSource() : renderBook()?.chapters[index];
    const geo = layout();
    if (!source || !geo) return [];
    const geometryKey = JSON.stringify([geo, imageLayoutTick(), chapterAuthor()]);
    if (!result && ttsPageCache?.source === source && ttsPageCache.geometry === geometryKey) {
      result = ttsPageCache.result;
    }
    if (!result) {
      const sizes = new Map<string, { w: number; h: number } | null>();
      for (const image of chapterUnits(source).flatMap(unitImages)) {
        const local = chapterImageLocal(readerImageRemote(image.src, image.remote) ?? "") || image.local || "";
        sizes.set(readerImageKey({ ...image, local }), cachedImageSize(local) ?? null);
      }
      result = await startCachedChapterPagination(source, chapterAuthor(), geo, sizes).promise;
    }
    if (!result) return [];
    ttsPageCache = { source, geometry: geometryKey, result };
    const textMirror = buildTextMirror(chapterUnits(source));
    const offsets: number[] = [];
    for (const page of result.pages) {
      for (const fragment of page) {
        if (fragment.kind !== "p" && fragment.kind !== "h") continue;
        offsets.push((textMirror.unitStart[fragment.unit] ?? 0) + fragment.cstart);
        break;
      }
    }
    return offsets;
  }
  createEffect(on(bookId, (id) => {
    attachTtsReader({
      bookId: id,
      chapterIndex: chapterIdx,
      navigateChapter: (idx) => goToChapter(idx),
      readingOffset: ttsReadingOffset,
      pageOffsets: ttsPageOffsets,
    });
    onCleanup(() => detachTtsReader(id));
  }));
  // 初始位置恢复落定后，阅读页才把当前章节交给听书会话（见 restoredBookId 注释）。
  createEffect(() => {
    if (restoredBookId() !== bookId()) return;
    confirmTtsReaderView();
  });
  const [ttsSettingsOpen, setTtsSettingsOpen] = createSignal(false);
  const [prewarmText, setPrewarmText] = createSignal<string | null>(null);

  /**
   * 本次阅读会话是否已进入听书：起播（听书按钮 / 选区「朗读」）或打开听书设置面板后置位。
   * 置位前不做任何后台合成 —— 只读书不听说时，HTTP 源不该替用户请求服务端。
   */
  let warmupArmed = false;

  /** 进入听书（起播 / 打开听书面板）时置位并顺带预热当前章；重复进入不重复触发 */
  function armTtsWarmup(): void {
    if (warmupArmed) return;
    warmupArmed = true;
    if (ttsPlayer.status() === "stopped") ttsPlayer.warmup();
  }

  /** 程序化定位引发的滚动窗口：此期间内的 scroll 事件不算用户手动滚动 */
  let suppressFollowCancelUntil = 0;

  const ttsActive = (): boolean => ttsHere() && ttsPlayer.status() !== "stopped";

  /** 用户手动翻页/滚动/切章时调用：解除“视图跟随朗读句”，语音不受影响 */
  function cancelFollowIfActive(): void {
    if (followEnabled() && ttsActive()) setFollowEnabled(false);
  }

  /** 朗读句在本视图章节分页结果中的页号（分页模式）；无正文位置 / 不在本视图章 / 未就绪 → -1 */
  function speakPageIndex(f: TtsFocus): number {
    if (!isPaged() || f.item.start < 0 || f.cid !== chapter()?.cid) return -1;
    const mir = mirror();
    const pg = paged();
    if (!mir || mir.text.length === 0 || !pg) return -1;
    return pageIndexOfChar(pg.pages, mir, f.item.start);
  }

  /** 朗读句是否正显示在当前屏 —— 分页模式下用户口中的「跟读页」（双页模式含右页） */
  function speakOnCurrentScreen(): boolean {
    // 完结页盖住正文，页码虽还停在最后一屏，视图上并不是跟读页。
    if (atBookEnd()) return false;
    const f = ttsPlayer.focus();
    if (!f) return false;
    const page = speakPageIndex(f);
    if (page < 0) return false;
    const first = snapPage(pageIdx());
    return page >= first && page < first + pageColumns();
  }

  /**
   * 挂起的「切页落点」判定：用户手动翻页 / 跳页 / 取消选中后置位。
   * 跨章翻页或整章重排时分页结果还没就绪，判定要等视图就绪（见下方 effect）再补做。
   */
  const [followPageCheckPending, setFollowPageCheckPending] = createSignal(false);

  /** 用户刚把视图切到某一处：稍后判定这一屏是不是朗读句所在屏（跟读页） */
  function armFollowPageCheck(): void {
    setFollowPageCheckPending(true);
  }

  /**
   * 判定挂起的切页是否落回「跟读页」：是则恢复跟读跟随。
   * 视图未就绪（跨章正文 / 分页结果还没到）时保持挂起，由补判 effect 在就绪后重来。
   */
  function checkFollowPage(): void {
    if (!followPageCheckPending()) return;
    if (followEnabled() || !ttsActive()) {
      setFollowPageCheckPending(false);
      return;
    }
    // 精确定位（打开书 / 返回原进度 / 模式切换）落定前页码还是旧屏，判定会误判跟读页；
    // 保持挂起，等 resumeTarget 清空后的补判再决定。
    if (resumeTarget() !== null) return;
    const f = ttsPlayer.focus();
    // 滚动模式不判定「跟读页」；朗读句不在本视图章节时当前屏也不可能是跟读页
    if (!isPaged() || !f || f.item.start < 0 || f.cid !== chapter()?.cid) {
      setFollowPageCheckPending(false);
      return;
    }
    if (selSpan() !== null) return; // 选取期间保持暂停跟随，取消选中后再判定
    if (speakPageIndex(f) < 0) return; // 分页未就绪：保持挂起
    setFollowPageCheckPending(false);
    if (speakOnCurrentScreen()) setFollowEnabled(true);
  }

  /** 「返回跟读」：恢复跟随，并把视图跳回当前正在朗读的句子。
   *  朗读已读到其它章节（用户浏览/手动翻页把视图停在了旧章）时，仅恢复跟随无效：
   *  上方跟读跟随 effect 与 ensureSpeakVisible 都要求朗读句落在“本视图章节”内，
   *  必须先把视图切到朗读所在章（用 tts focus 的 chapterIndex），否则永远无法跨章跳回。
   *  切章后新章正文/分页尚未就绪，定位交给跟读跟随的轮询在就绪后完成。 */
  function resumeFollow(): void {
    if (!ttsActive()) return;
    setFollowEnabled(true);
    const f = ttsPlayer.focus();
    if (!f) return;
    if (f.cid !== chapter()?.cid) {
      goToChapter(f.chapterIndex);
      return;
    }
    ensureSpeakVisible(f);
  }

  // 朗读停止（手动停止 / 整本读完）后复位跟随，保证下一次朗读默认从跟读开始
  createEffect(() => {
    if (ttsPlayer.status() === "stopped") setFollowEnabled(true);
  });

  // 跟读追上用户当前阅读进度时恢复跟随：分页以朗读句进入当前屏判定，
  // 滚动以朗读句越过当前视口顶部进度判定。仅进入用户所在章节不算追上，
  // 避免用户读到后面的页面时被拉回章节开头的朗读句。
  let lastSpeakCid: string | null = null;
  let lastSpeakStart = -1;
  createEffect(
    on(
      () => [ttsPlayer.focus()?.cid ?? null, ttsPlayer.focus()?.item.start ?? -1] as const,
      ([cid, start]) => {
        const previousStart = cid === lastSpeakCid ? lastSpeakStart : -1;
        lastSpeakCid = cid;
        lastSpeakStart = start;
        if (followEnabled() || !ttsActive() || cid === null || start < 0) return;
        if (cid !== chapter()?.cid) return;
        if (isPaged()) {
          if (selSpan() !== null) return;
          // 与手动翻页共用挂起判定：分页未就绪时等就绪后补判。
          armFollowPageCheck();
          checkFollowPage();
          return;
        }
        if (selSpan() !== null || resumeTarget() !== null) return;
        if (previousStart < viewOffset() && start >= viewOffset()) setFollowEnabled(true);
      },
      { defer: true },
    ),
  );

  /** 批量预热整本书（HTTP 源）：逐句合成写入按书籍的磁盘缓存 */
  async function runPrewarmBook(): Promise<void> {
    if (prewarmText() !== null) return; // 已在预热
    setPrewarmText(t("reader.prewarmPreparing"));
    const done = await ttsPlayer.warmBook((d, total) => {
      setPrewarmText(`${d} / ${total}`);
    });
    setPrewarmText(null);
    if (done > 0) showToast(t("reader.prewarmDone", { count: done }));
  }

  // 预热：仅开始听书后（起播 / 打开听书面板，见 armTtsWarmup）才做 —— HTTP 自定义源下，
  // 停止状态时把当前章节后续句子合成进按书籍的缓存，之后播放 / 下次同声源直接命中缓存。
  // 只读书不听说时不发起任何合成请求
  createEffect(() => {
    void chapter()?.cid;
    void currentTtsEngine();
    void bookId();
    if (!warmupArmed || !ttsHere()) return;
    if (ttsPlayer.status() === "stopped") {
      void ensureTtsPrefsLoaded().then(() => {
        if (warmupArmed && ttsPlayer.status() === "stopped") ttsPlayer.warmup();
      });
    }
  });

  /** 当前朗读句在“本视图章节”内的高亮区间（单元局部坐标） */
  const speakMarks = createMemo<UnitMark[]>(() => {
    const f = ttsPlayer.focus();
    const cid = chapterCid();
    if (!ttsHere() || !f || !cid || f.cid !== cid) return [];
    const item = f.item;
    const unitLen = mirror().unitLength[item.unit];
    if (item.ls < 0 || item.le <= item.ls || item.le > (unitLen ?? -1)) return [];
    return [{ unit: item.unit, s: item.ls, e: item.le, kind: "speak" }];
  });

  /** 搜索模式：当前章节内所有命中词（正文）的单元局部区间，当前查看项更醒目 */
  const searchMarks = createMemo<UnitMark[]>(() => {
    const s = searchSession();
    const cid = chapterCid();
    const mir = mirror();
    if (!s || !cid || !mir || s.hits.length === 0) return [];
    const active = s.hits[s.index];
    const out: UnitMark[] = [];
    for (const hit of s.hits) {
      if (hit.kind !== "body" || hit.chapterCid !== cid) continue;
      const kind: MarkKind = hit === active ? "searchCurrent" : "search";
      for (let u = 0; u < mir.unitLength.length; u++) {
        const len = mir.unitLength[u];
        if (len <= 0) continue;
        const base = mir.unitStart[u];
        const lo = Math.max(hit.start, base);
        const hi = Math.min(hit.end, base + len);
        if (hi <= lo) continue;
        out.push({ unit: u, s: lo - base, e: hi - base, kind });
      }
    }
    out.sort((a, b) => a.unit - b.unit || a.s - b.s || a.e - b.e);
    return out;
  });

  /** 当前正在查看的搜索命中（搜索模式菜单展示章节名用） */
  const currentSearchHit = createMemo<BookSearchHit | null>(() => {
    const s = searchSession();
    if (!s) return null;
    return s.hits[s.index] ?? null;
  });

  /** 当前命中序号（0 起） */
  const searchHitIndex = createMemo(() => searchSession()?.index ?? 0);
  /** 命中总数 */
  const searchHitTotal = createMemo(() => searchSession()?.hits.length ?? 0);

  // -------------------------------------------------------------------
  // 分页模式自绘选区（可跨页连选，原生选区在本列禁用）：
  // selSpan 保存选区在“当前章镜像文本”里的全局 [lo, hi)，与页码无关；
  // 选区高亮经 selMarks 与书签/朗读/搜索标记一起渲染。
  // -------------------------------------------------------------------
  const [selSpan, setSelSpan] = createSignal<readonly [number, number] | null>(null);
  /** 选区结束（抬起）后弹出的自定义菜单数据；无自绘选区时为 null */
  const [selMenu, setSelMenu] = createSignal<SelectionCustom | null>(null);

  /** 选区覆盖的单元内字符区间（拖选高亮渲染用） */
  const selMarks = createMemo<UnitMark[]>(() => {
    const span = selSpan();
    if (!span) return [];
    const mir = mirror();
    if (!mir || mir.text.length === 0) return [];
    const out: UnitMark[] = [];
    for (let u = 0; u < mir.unitLength.length; u++) {
      const len = mir.unitLength[u];
      if (len <= 0) continue;
      const base = mir.unitStart[u];
      const lo = Math.max(span[0], base);
      const hi = Math.min(span[1], base + len);
      if (hi <= lo) continue;
      out.push({ unit: u, s: lo - base, e: hi - base, kind: "select" });
    }
    return out;
  });

  /** 正文渲染用：书签下划线 + 朗读高亮 + 搜索命中高亮 + 拖选高亮的并集 */
  const renderMarks = createMemo<UnitMark[]>(() =>
    combineMarks(unitMarks(), selMarks(), speakMarks(), searchMarks()),
  );

  // 视图切章后向播放器通知。
  // 关键防护：朗读进行中（playing/loading）时，视图的章节 idx 一律不得“继承”
  // 给引擎——无论本次切章是否被 browse 标记覆盖，都按 browse 处理：语音继续读
  // 它自己的章节，引擎不会被视图切章重锚去新章读（杜绝 idx 继承导致的跳读）。
  // 仅停止/暂停态下的显式定点跳章（目录/书签等）允许把语音重锚到目标章。
  createEffect(() => {
    if (!ttsHere()) return;
    void chapterIdx();
    const running =
      ttsPlayer.status() === "playing" || ttsPlayer.status() === "loading";
    const browse = running || browseChapterPending;
    browseChapterPending = false;
    ttsPlayer.noteViewChapter(browse);
  });

  /** 把某朗读句滚动到可见（分页翻页 / 滚动定位），返回是否已就位 */
  function ensureSpeakVisible(f: TtsFocus): boolean {
    if (f.item.start < 0) return true; // 章节标题句没有正文位置，无需定位
    const mir = mirror();
    if (!mir || mir.text.length === 0) return false;
    if (isPaged()) {
      // 「返回跟读」即使朗读句就在底下那一屏，也要先揭开完结页。
      if (atBookEnd()) setAtBookEnd(false);
      const page = speakPageIndex(f);
      if (page < 0) return false;
      // 朗读句落在本屏（含右页）就算已可见，不翻页
      const first = snapPage(pageIdx());
      if (page < first || page >= first + pageColumns()) {
        setPageIdx(snapPage(page));
      }
      return true;
    }
    const root = scrollRef;
    if (!root) return false;
    return scrollToCharOffset(root, f.item.start);
  }

  // 听书激活期间跟随当前朗读句（自动翻页/滚动），避免读到屏幕外；
  // 用户手动翻页/滚动/切章会先取消跟随（cancelFollowIfActive），此后不再自动跳页
  let ttsFollowTimer: number | undefined;
  createEffect(() => {
    window.clearInterval(ttsFollowTimer);
    ttsFollowTimer = undefined;
    if (!followEnabled()) return;
    const f = ttsPlayer.focus();
    if (!f || ttsPlayer.status() === "stopped" || f.cid !== chapter()?.cid) return;
    const step = (): void => {
      const cur = ttsPlayer.focus();
      if (
        !cur ||
        cur.cid !== chapter()?.cid ||
        ttsPlayer.status() === "stopped" ||
        ttsPlayer.status() === "error"
      ) {
        window.clearInterval(ttsFollowTimer);
        ttsFollowTimer = undefined;
        return;
      }
      if (ensureSpeakVisible(cur)) {
        window.clearInterval(ttsFollowTimer);
        ttsFollowTimer = undefined;
      }
    };
    step();
    if (ttsFollowTimer === undefined) {
      ttsFollowTimer = window.setInterval(step, 180);
    }
  });
  onCleanup(() => {
    window.clearInterval(ttsFollowTimer);
  });
  // 回到正在听的这本书时，跟读还开着就把视图追到当前句；只在「开始处于听书中」时跳一次。
  createEffect(on(
    () => contentLoad() === "ready" && ttsHere() && ttsPlayer.status() !== "stopped",
    (active, previous) => {
      if (!active || previous) return;
      if (!followEnabled()) return;
      const f = ttsPlayer.focus();
      if (!f) return;
      if (f.cid !== chapter()?.cid) {
        goToChapter(f.chapterIndex);
        return;
      }
      ensureSpeakVisible(f);
    },
  ));

  // -------------------------------------------------------------------
  // 分页结果：图片解码后做时间分片排版，避免超大章节整章同步测量卡死页面；
  // 排版超过阈值仍未见结果时盖一层“正在加载”，替代长时间空白/无响应。
  // -------------------------------------------------------------------
  const [paged, setPaged] = createSignal<PaginatedChapter | null>(null);
  const [pagedBusy, setPagedBusy] = createSignal(false);
  let pagedBusyTimer: number | undefined;
  function armPagedBusy(): void {
    if (pagedBusyTimer !== undefined) return;
    pagedBusyTimer = window.setTimeout(() => setPagedBusy(true), PAGED_BUSY_DELAY_MS);
  }
  function disarmPagedBusy(): void {
    if (pagedBusyTimer !== undefined) {
      window.clearTimeout(pagedBusyTimer);
      pagedBusyTimer = undefined;
    }
    setPagedBusy(false);
  }
  let paginateTask: ReturnType<typeof startCachedChapterPagination> | null = null;
  createEffect(() => {
    const mode = isPaged();
    // 依赖“内容等价视图”而非整本对象：下载其它章节的正文回写不会使本引用变化，
    // 从而不会无谓地把当前章重新排版（旧实现每次提交都 setPaged(null) → 页面闪断）。
    const src = pageSource();
    const geo = layout();
    void imageLayoutTick(); // 单张图片重试成功后按新的真实尺寸重排
    paginateTask?.cancel();
    paginateTask = null;
    disarmPagedBusy();
    if (!mode || !src || !geo) {
      // 退出分页阅读：回翻末页的挂起请求不再有机会落地，就地作废
      if (!mode) wantLastPageCid = null;
      setPaged(null);
      return;
    }
    setPaged(null);
    let dropped = false;
    onCleanup(() => {
      dropped = true;
      paginateTask?.cancel();
      paginateTask = null;
      disarmPagedBusy();
    });
    const author = chapterAuthor();
    armPagedBusy();
    void (async () => {
      // 本章全部图片：整行图（img 块）与段内图（p 块锚点）一视同仁 ——
      // 段内图同样参与排版，缺尺寸就不排。
      const imageRefs = units().flatMap((unit) => unitImages(unit));
      // 在线书：图片在阅读时按需下载 —— 先把本章缺的图片取回来再排版，
      // 避免先按占位高度排一遍、图片到位后又整章重排跳动。
      // untrack：下载与落盘会替换书库对象，但那不影响本次排版输入（身份未变）。
      if (imageRefs.length > 0) {
        const cid = chapterCid();
        const images = untrack(() =>
          loadReadingChapterImages(bookId(), chapterIdx(), () => chapterCid() !== cid),
        ).catch((error: unknown) => {
          log.warn("章节图片加载失败，使用可用图片排版", error);
        });
        const ready = await settlesWithin(images, IMAGE_GATE_TIMEOUT_MS);
        if (!ready) {
          // 慢图不再干等（单张最长 60s）：先按占位排版把正文给用户，
          // 图片随后到位时再排一次（分页会等它们就绪，这次一定带上真实尺寸）
          void images.then(() => {
            if (!dropped && chapterCid() === cid) {
              setImageLayoutTick((tick) => tick + 1);
            }
          });
        }
      }
      // 图片尺寸：**不再在 WebView 里把整章图片解码一遍**（几百张图会瞬间申请巨量
      // 位图内存，直接闪退）。已下载的在线图由 Rust 读文件头给出尺寸（本次下载结果
      // 已带；老数据在这里按文件名批量补一次），只有「尺寸未知但地址可用」的图
      // （老 data URL / SVG 等）才退回解码，且限量并发。
      const sizes = await buildChapterImageSizes(units());
      if (dropped || !isPaged() || pageSource() !== src) return;
      const task = startCachedChapterPagination(src, author, geo, sizes);
      paginateTask = task;
      const result = await task.promise;
      if (paginateTask === task) paginateTask = null;
      if (dropped || !isPaged() || pageSource() !== src) return;
      disarmPagedBusy();
      if (!result) return;
      // 回翻“上一章末页”的挂起目标在此落地（无论新旧章页数是否相同）；
      // 只认当初回翻的那一章：中途改跳别章时请求即作废，不会把新章排到末页
      if (wantLastPageCid !== null) {
        const landingCid = wantLastPageCid;
        wantLastPageCid = null;
        // 此处 setPaged 还没落地（totalPages 仍是上一轮的值），屏首要按新结果自己算
        if (landingCid === src.cid) {
          setPageIdx(spreadStart(Math.max(0, result.pages.length - 1), pageColumns()));
        }
      }
      setPaged(result);
      // 打开书恢复进度：分页一就绪就立即落位，正文首次渲染即为目标页，
      // 不用等轮询 tick；(轮询仍保留，兜底排版再次重排等场景)
      if (resumeTarget() !== null) applyResume();
    })();
  });

  const totalPages = createMemo(() => paged()?.pages.length ?? 0);

  /**
   * 页下标 → 所在**屏**的第一页（双页模式屏首恒为偶数页）。
   * 翻页、进度条跳页、书签/搜索定位、朗读跟随都要先落到屏首，
   * 否则阅读视图会停在「半屏」上（左页是上一屏的右页，看着像翻页没生效）。
   */
  function snapPage(page: number): number {
    const total = totalPages();
    if (total <= 0) return 0;
    const clamped = Math.min(Math.max(0, Math.round(page)), total - 1);
    return spreadStart(clamped, pageColumns());
  }

  // -------------------------------------------------------------------
  // 相邻章节预排版（跨章翻页预加载）
  //
  // 跨章时新章要先完成整章分页才出页，大章节会短暂停留在「正在加载」。
  // 当前章分页就绪、翻页停稳后，在后台按同一版式先把下一章 / 上一章排好；
  // 走的是同一套图片尺寸与缓存（lib/readerChapterPagination），读到这一章时
  // 直接命中分页结果，不必再等排版。翻页 / 换章 / 重排会取消进行中的预排版，
  // 不让后台工作与手上的翻页争主线程。
  // -------------------------------------------------------------------
  let adjacentPreloadTimer: number | undefined;
  let adjacentPreloadTask: ReturnType<typeof startCachedChapterPagination> | null = null;
  let adjacentPreloadToken = 0;

  function cancelAdjacentPreload(): void {
    adjacentPreloadToken++;
    if (adjacentPreloadTimer !== undefined) {
      window.clearTimeout(adjacentPreloadTimer);
      adjacentPreloadTimer = undefined;
    }
    adjacentPreloadTask?.cancel();
    adjacentPreloadTask = null;
  }
  onCleanup(() => {
    cancelAdjacentPreload();
    // 分页结果含整章文本：离开阅读页就释放，不跨书常驻
    clearChapterPaginationCache();
  });

  /** 依次预排版「下一章 → 上一章」；token 变化（翻页 / 换章 / 重排）立即停止 */
  async function preloadAdjacentChapters(
    currentBook: LocalBook,
    center: number,
    geo: PaginateLayout,
    author: string | null,
    token: number,
  ): Promise<void> {
    for (const index of [center + 1, center - 1]) {
      if (token !== adjacentPreloadToken) return;
      const target = currentBook.chapters[index];
      if (!target || !chapterHasContent(target)) continue;
      const units = chapterUnits(target);
      if (units.length === 0) continue;
      const started = performance.now();
      const sizes = await buildChapterImageSizes(units);
      if (token !== adjacentPreloadToken) return;
      const task = startCachedChapterPagination(target, author, geo, sizes);
      adjacentPreloadTask = task;
      const result = await task.promise;
      if (adjacentPreloadTask === task) adjacentPreloadTask = null;
      if (token !== adjacentPreloadToken) return;
      log.debug(
        "相邻章节预排版完成",
        `book=${currentBook.id}`,
        `chapter=${index}`,
        `current=${center}`,
        `pages=${result?.pages.length ?? 0}`,
        `ms=${Math.round(performance.now() - started)}`,
      );
    }
  }

  createEffect(
    on(
      [
        contentLoad,
        isPaged,
        chapterCid,
        pageIdx,
        paged,
        layout,
        renderBook,
        imageLayoutTick,
        remoteMissing,
        remoteReloading,
      ],
      () => {
        cancelAdjacentPreload();
        if (
          contentLoad() !== "ready" ||
          !isPaged() ||
          !paged() ||
          totalPages() <= 0 ||
          remoteMissing() ||
          remoteReloading()
        ) {
          return;
        }
        const currentBook = renderBook();
        const geo = layout();
        if (!currentBook || !geo) return;
        const token = adjacentPreloadToken;
        const center = chapterIdx();
        const author = chapterAuthor();
        adjacentPreloadTimer = window.setTimeout(() => {
          adjacentPreloadTimer = undefined;
          void preloadAdjacentChapters(currentBook, center, geo, author, token);
        }, ADJACENT_PRELOAD_DELAY_MS);
      },
      { defer: true },
    ),
  );

  /** 只保留当前屏和前后相邻屏；<For> 按屏首复用整屏 DOM，预览落页不重挂图片。 */
  const mountedSpreads = createMemo(() => {
    if (!isPaged() || totalPages() === 0) return [];
    const first = snapPage(pageIdx());
    const step = pageColumns();
    // 当前屏放在最前，屏外节点不可交互，正文查询另外限定在当前屏。
    return [first, first - step, first + step].filter((index) => index >= 0 && index < totalPages());
  });

  /** 当前屏页号（1 起）：单页 from === to，双页 from–to —— 页码显示与朗读跳页共用 */
  const pageCounter = createMemo(() => {
    const total = totalPages();
    const from = total > 0 ? snapPage(pageIdx()) + 1 : 0;
    const to = Math.min(from + pageColumns() - 1, total);
    return { from, to, total, count: total, spread: to > from };
  });

  // 用户手动翻页 / 跳页 / 返回原进度落回朗读句所在屏（跟读页）→ 恢复跟读跟随。
  // 判定要等视图就绪：跨章翻页时新章正文与分页结果都还没到，先挂着由本 effect 补判；
  // 精确定位未落定（resumeTarget 未清空）时页码仍是暂态，同样等落定后补判。
  // 挂起状态自身也触发检查：翻页入口在页码更新后置位，不能只等待下一次视图变化。
  createEffect(
    on(
      [followPageCheckPending, resumeTarget, () => chapter()?.cid ?? null, isPaged, paged, pageIdx, pageColumns, selSpan],
      () => checkFollowPage(),
      { defer: true },
    ),
  );

  // 选取文本会暂时关闭跟读（见各起选处）；取消选中（轻点收起 / 拖选取消 / 切章清空）后
  // 若视图仍在朗读句所在屏，恢复跟读跟随。
  createEffect(
    on(selSpan, (span, prev) => {
      if (span === null && prev != null) {
        armFollowPageCheck();
        checkFollowPage();
      }
    }),
  );

  /** 页码文案：单页用 single，双页（一屏两页）用 range；两套 key 中英各一条 */
  function pageProgressText(single: MessageKey, range: MessageKey): string {
    const p = pageCounter();
    return p.spread
      ? t(range, { from: p.from, to: p.to, total: p.total, count: p.count })
      : t(single, { page: p.from, total: p.total, count: p.count });
  }

  /** 菜单进度条拖动提交：跳到当前章的指定页（与手动翻页一致地先解除跟读跟随） */
  function seekToPage(page: number): void {
    const total = totalPages();
    if (total <= 0 || !isPaged()) return;
    const next = snapPage(page);
    if (next === pageIdx()) {
      if (atBookEnd()) setAtBookEnd(false);
      return;
    }
    cancelFollowIfActive();
    offerJumpBack();
    setAtBookEnd(false);
    setPageIdx(next);
    armFollowPageCheck(); // 跳到的这一屏是朗读句所在屏时恢复跟读跟随
  }

  // 阅读模式 / 单双页切换：旧页码和新视图不对应，按字符偏移共用 applyResume。
  // computed 在正文 DOM 更新与进度 effect 之前置位，避免新视图先把章首 / 旧页码落库；
  // 滚动转分页还要采样旧视口，补上尚未执行的滚动帧，不能只用上次提交的 viewOffset。
  createComputed(
    on([isPaged, pageColumns], ([mode], prev) => {
      if (!prev) return; // 首次挂载由存档恢复流程定位。
      const modeChanged = mode !== prev[0];
      if (!mode && !modeChanged) return;
      if (atBookEnd()) {
        // 单双页切换仍停在完结页，只把底下的末屏夹回新的屏首。
        // 离开分页后完结页不存在，交给下面的正文位置恢复。
        if (mode && !modeChanged) {
          const next = spreadStart(pageIdx(), pageColumns());
          if (next !== pageIdx()) {
            holdBookEnd();
            setPageIdx(next);
          }
          return;
        }
        setAtBookEnd(false);
      }
      const ch = chapter();
      if (!ch) return;
      // 快速连续切换 / 打开书尚未恢复时，沿用未落定的目标，不能退回旧位置。
      const pending = resumeTarget();
      if (pending?.cid === ch.cid) return;
      const char = modeChanged && !prev[0] && scrollRef?.isConnected
        ? visibleCharAtTop(scrollRef) ?? viewOffset()
        : viewOffset();
      if (modeChanged || char > 0) {
        setResumeTarget({ cid: ch.cid, char });
        return;
      }
      // 单双页切换且在章首 / 无正文可锚定：只需把页码夹回屏首。
      const next = spreadStart(pageIdx(), pageColumns());
      if (next !== pageIdx()) setPageIdx(next);
    }),
  );

  // -------------------------------------------------------------------
  // 定点跳转后的「返回原进度」提示：目录跳章 / 菜单进度条跳页会离开当前阅读位置，
  // 跳转前记下原位置并在底部显示提示条，可一键返回；5 秒未处理自动消失，也可手动关闭。
  // -------------------------------------------------------------------
  const [jumpOrigin, setJumpOrigin] = createSignal<ReadingPos | null>(null);
  let jumpOriginTimer: number | undefined;

  /** 记录跳转前位置并亮起「返回原进度」提示；已有未决提示时不覆盖（保留最初的阅读位置） */
  function offerJumpBack(): void {
    if (jumpOrigin() !== null) return;
    const origin = captureReadingPos();
    if (!origin) return;
    setJumpOrigin(origin);
  }

  /** 收起「返回原进度」提示（超时 / 手动关闭 / 返回后） */
  function dismissJumpBack(): void {
    window.clearTimeout(jumpOriginTimer);
    jumpOriginTimer = undefined;
    setJumpOrigin(null);
  }

  /**
   * 正文尚未就绪（在线书正在获取本章正文 / 分页排版中 / 滚动精确恢复等待）：
   * 覆盖层盖住阅读区期间**只允许呼出菜单**，不翻页 —— 门闩语义由此保留。
   */
  const contentPendingGate = createMemo(() => {
    if (remoteMissing() || remoteBodyEmpty()) return true;
    // 分页未就绪立即上闩（不等 150ms 的加载提示计时）：跨章翻页后新章还没排好时，
    // 后续快速点击必须被吞掉，否则会沿着「末页 → 下一章」一路跳到好几章之后。
    if (isPaged()) return !paged() || totalPages() <= 0;
    return scrollResumePending();
  });

  /**
   * 当前章是否已经完整就绪到可以继续跨章：分页模式看分页结果，滚动模式看正文分片
   * 是否已全部挂出。上一章 / 下一章按钮与滚动模式的音量键跨章都读它 ——
   * 目标章还没出来时连点只停在当前章，不会一鼓作气跳过好几章。
   */
  const adjacentChapterReady = createMemo(() => {
    if (remoteMissing() || remoteReloading()) return false;
    return isPaged() ? !!paged() && totalPages() > 0 : scrollShown() >= units().length;
  });

  /** 提示可见条件：有未决原位置，且没有菜单/抽屉/搜索/加载等界面盖住阅读区 */
  const jumpBackHint = createMemo(() => {
    if (jumpOrigin() === null) return false;
    if (remoteReloading()) return false;
    if (
      menuOpen() ||
      tocOpen() ||
      bmPanelOpen() ||
      readerSettingsOpen() ||
      replaceSheetOpen() ||
      annotationTarget() !== null || chapterEditTarget() !== null ||
      bookSearchOpen() ||
      searchSession() !== null ||
      imagePreview() !== null ||
      downloadOpen()
    ) {
      return false;
    }
    if (remoteMissing() || remoteBodyEmpty()) return false;
    // 正文尚未就绪（分页排版中 / 滚动精确恢复等待）时不打扰
    if (
      (isPaged() && pagedBusy() && !paged()) ||
      (!isPaged() && scrollResumePending())
    ) {
      return false;
    }
    return !!chapter();
  });

  // 自动消失计时：提示真正可见才开始倒计时，被菜单/抽屉盖住期间暂停
  createEffect(() => {
    window.clearTimeout(jumpOriginTimer);
    jumpOriginTimer = undefined;
    if (jumpBackHint()) {
      jumpOriginTimer = window.setTimeout(dismissJumpBack, JUMP_BACK_MS);
    }
  });

  /** 返回原进度：跳回记录位置并收起提示（章节 + 镜像文本偏移精确定位，同搜索模式返回） */
  function restoreJumpOrigin(): void {
    const origin = jumpOrigin();
    dismissJumpBack();
    if (!origin) return;
    cancelFollowIfActive();
    setAtBookEnd(false);
    goToChapter(origin.ci);
    if (origin.char > 0) {
      const target = book()?.chapters[origin.ci];
      if (target) setResumeTarget({ cid: target.cid, char: origin.char });
    } else if (isPaged()) {
      setPageIdx(0);
    } else if (scrollRef) {
      scrollRef.scrollTop = 0;
    }
    // 与翻页 / 进度条跳页一致：落点若是朗读句所在屏就恢复跟读跟随。
    // 精确定位未落定期间 checkFollowPage 会保持挂起，等 resumeTarget 清空后补判。
    armFollowPageCheck();
  }

  // -------------------------------------------------------------------
  // 底部状态栏：章节名 + 阅读进度（百分比口径可在「阅读设置」切换）
  // 整书百分比沿用进度模块的“正文字符累计”口径（readingPercent，带缓存）
  // -------------------------------------------------------------------
  const statusShown = createMemo(
    () =>
      currentStatusBarEnabled() &&
      !!book() &&
      !!layout() &&
      !!chapter() &&
      !menuOpen() &&
      !tocOpen() &&
      !bmPanelOpen() &&
      !readerSettingsOpen() &&
      !replaceSheetOpen() && !annotationTarget() && !chapterEditTarget() &&
      !bookSearchOpen() &&
      !imagePreview() &&
      !jumpBackHint(),
  );

  /** 整本书进度百分比（按章节正文累计字符；读渲染窗口，窗口外回写不惊动状态栏） */
  const bookPercent = createMemo<number | null>(() => {
    const current = renderBook();
    if (!current || current.chapters.length === 0) return null;
    return readingPercent(current, chapterIdx(), viewOffset());
  });

  /** 状态栏显示的百分比（口径可选：整本书 / 当前章节） */
  const statusPercent = createMemo<number | null>(() => {
    if (isPaged() && totalPages() <= 0) return null; // 分页重排中，暂不显示
    let pct: number | null = null;
    if (currentProgressScope() === "book") {
      pct = bookPercent();
    } else {
      const len = mirror().text.length;
      pct = len > 0 ? (Math.min(len, viewOffset()) / len) * 100 : 0;
    }
    return pct === null ? null : Math.min(100, Math.max(0, Math.round(pct)));
  });

  /** 本次切章是否由“翻页跨章浏览”触发（浏览不应打断听书语音） */
  let browseChapterPending = false;

  // 几何/字号变化导致同章重排时，按比例保留阅读位置（双页模式落到该屏的屏首）
  createEffect(
    on(totalPages, (total, prevTotal) => {
      if (total <= 0 || prevTotal === undefined || prevTotal <= 0) return;
      if (atBookEnd()) {
        // 重排不离开完结页；底下的页码改夹到新的最后一屏，供回翻落回正文。
        const next = snapPage(total - 1);
        if (next !== pageIdx()) {
          holdBookEnd();
          setPageIdx(next);
        }
        return;
      }
      const ratio = pageIdx() / prevTotal;
      const next = snapPage(ratio * (total - 1));
      if (next !== pageIdx()) setPageIdx(next);
    }),
  );

  // 页码越界钳制（双页模式同样夹到屏首）
  createEffect(() => {
    const total = totalPages();
    const idx = pageIdx();
    if (total > 0 && idx >= total) {
      const next = snapPage(total - 1);
      if (next !== idx) {
        if (atBookEnd()) holdBookEnd();
        setPageIdx(next);
      }
    }
  });

  // 正文页码变化即离开虚拟完结页。重排夹页前先 holdBookEnd，避免字号变化把完结页打掉。
  let retainBookEnd = false;
  function holdBookEnd(): void {
    retainBookEnd = true;
  }
  createEffect(on(pageIdx, () => {
    if (retainBookEnd) {
      retainBookEnd = false;
      return;
    }
    if (atBookEnd()) setAtBookEnd(false);
  }, { defer: true }));

  // -------------------------------------------------------------------
  // 精确进度（文本定位）：阅读位置 ↔ 章节 cid + 章节正文镜像文本字符偏移
  // 不用页码记录：字号 / 窗口宽度 / 分页结果变化后，同一偏移仍指同一段文字；
  // 定位不靠“搜索一段可能重复的文字”，因此重复文本不会导致跳错位置。
  // -------------------------------------------------------------------

  // 分页模式：每页顶部对应的镜像文本偏移（页首行起始字符；整页无文本页取其后首个文本）
  const pageTopOffsets = createMemo<number[]>(() => {
    const pg = paged();
    const mir = mirror();
    if (!pg || !mir) return [];
    const out = new Array<number>(pg.pages.length);
    let cursor = 0;
    for (let pi = 0; pi < pg.pages.length; pi++) {
      const first = pg.pages[pi].find(f => f.kind === "p" || f.kind === "h");
      out[pi] = first && (first.kind === "p" || first.kind === "h") ? (mir.unitStart[first.unit] ?? 0) + first.cstart : cursor;
      for (const f of pg.pages[pi]) {
        if (f.kind !== "p" && f.kind !== "h") continue;
        const base = mir.unitStart[f.unit] ?? -1;
        if (base < 0) continue;
        const end = base + f.cstart + (f.kind === "p" ? f.sourceLength ?? f.text.length : f.text.length);
        if (end > cursor) cursor = end;
      }
    }
    return out;
  });

  // 分页模式：每页正文在镜像文本里的 [起始, 结束) 区间（仅 p/h 文本，图片不占字符）
  const pageSpans = createMemo<Array<[number, number]>>(() => {
    const pg = paged();
    const mir = mirror();
    if (!pg || !mir || mir.text.length === 0) return [];
    const spans: Array<[number, number]> = [];
    let cursor = 0;
    for (const page of pg.pages) {
      const start = cursor;
      for (const f of page) {
        if (f.kind !== "p" && f.kind !== "h") continue;
        const base = mir.unitStart[f.unit] ?? -1;
        if (base < 0) continue;
        const end = base + f.cstart + (f.kind === "p" ? f.sourceLength ?? f.text.length : f.text.length);
        if (end > cursor) cursor = end;
      }
      spans.push([start, cursor]);
    }
    return spans;
  });

  /**
   * 当前屏可见正文的镜像文本区间：单页 = 该页，双页 = 左右两页之和（两页首尾相接）。
   * 自绘选区的端点夹取、手柄显示与菜单避让都按这一屏算，不能只看左页。
   */
  const visibleSpan = createMemo<[number, number] | null>(() => {
    if (atBookEnd()) return null;
    const spans = pageSpans();
    const first = snapPage(pageIdx());
    if (spans.length === 0 || first < 0 || first >= spans.length) return null;
    const last = Math.min(first + pageColumns() - 1, spans.length - 1);
    return [spans[first][0], spans[last][1]];
  });

  /** 立即把挂起的阅读位置落库（去抖超时 / 退出阅读页 / 页面隐藏时调用） */
  function flushLocation(): void {
    window.clearTimeout(locationTimer);
    locationTimer = undefined;
    const p = locationPending;
    locationPending = null;
    const current = book();
    const ch = chapter();
    if (!p || !current || !ch || ch.cid !== p.cid) return; // 章节已切换，等待新位置提交
    updateReadingLocation(current.id, p.ci, p.cid, p.off, p.ctx);
  }

  /** 记录当前章节镜像文本 offset 处的阅读位置（去抖合并后落库） */
  function queueLocation(offset: number): void {
    const ch = chapter();
    if (!ch) return;
    const mir = mirror();
    const clamped = Math.min(Math.max(0, Math.floor(offset) || 0), mir.text.length);
    setViewOffset(clamped);
    locationPending = {
      ci: chapterIdx(),
      cid: ch.cid,
      off: clamped,
      ctx: progressContextAt(mir.text, clamped),
    };
    window.clearTimeout(locationTimer);
    locationTimer = window.setTimeout(flushLocation, 150);
  }

  /** 分页模式：翻页 / 重排落定后按“当前页首行字符”记录位置 */
  createEffect(() => {
    if (!isPaged()) return;
    const ch = chapter();
    const offsets = pageTopOffsets();
    const pi = pageIdx();
    if (!ch || offsets.length === 0 || pi < 0 || pi >= offsets.length) return;
    // 精确恢复落定前不覆盖存档位置；搜索模式浏览命中时不提交位置
    if (resumeTarget() !== null || searchSession() !== null) return;
    queueLocation(offsets[pi]);
  });

  /** 同一次视口采样同时记录原文坐标与实际命中的节点类型。 */
  function visiblePositionAtTop(root: HTMLElement): { char: number; translated: boolean } | null {
    const mir = mirror();
    if (!mir || mir.text.length === 0) return null;
    const lay = layout();
    if (!lay) return null;
    const rect = root.getBoundingClientRect();
    const lineH = READING_LINE_HEIGHT * lay.fontSize;
    const d = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null;
    };
    const probe = (x: number, y: number): { char: number; translated: boolean } | null => {
      const range = d.caretRangeFromPoint?.(x, y) ?? null;
      let node: Node | null = null;
      let off = 0;
      if (range) {
        node = range.startContainer;
        off = range.startOffset;
      } else {
        const pos = d.caretPositionFromPoint?.(x, y);
        if (pos) {
          node = pos.offsetNode;
          off = pos.offset;
        }
      }
      if (!node) return null;
      const anchor = dataAnchorOf(node);
      if (!anchor || !root.contains(anchor.el)) return null;
      const base = mir.unitStart[anchor.unit] ?? -1;
      if (base < 0) return null;
      const local = charOffsetInElement(anchor.el, node, off);
      return {
        char: Math.min(mir.text.length, base + anchor.cstart + local),
        translated: anchor.el.hasAttribute("data-translation"),
      };
    };
    // 正文列在滚动容器里居中（宽窗口下正文列不再横跨整个内容区）：探针取正文列内的三点
    const flow = flowWidth() || lay.textWidth;
    const textLeft = rect.left + (rect.width - flow) / 2;
    const xs = [
      textLeft + flow * 0.5,
      textLeft + flow * 0.16,
      textLeft + flow * 0.84,
    ];
    for (let row = 0; row < 5; row++) {
      const y = rect.top + readerTopPad() + lineH * (0.35 + row);
      for (const x of xs) {
        const g = probe(x, y);
        if (g !== null) return g;
      }
    }
    return null;
  }

  /** 视口顶部正在阅读的文本 → 原文镜像偏移。 */
  function visibleCharAtTop(root: HTMLElement): number | null {
    return visiblePositionAtTop(root)?.char ?? null;
  }

  /** 滚动模式：把镜像偏移 targetChar 滚动到视口顶部附近（精确恢复用） */
  function scrollToCharOffset(root: HTMLElement, targetChar: number, preferTranslated = false): boolean {
    const mir = mirror();
    const lay = layout();
    if (!mir || !lay || mir.text.length === 0) return false;
    const pos = unitAtGlobalOffset(mir, targetChar);
    if (!pos) {
      // 存档偏移落在正文末尾边界（无具体字符可挂靠）：滚到底部视为命中，
      // 避免正文一直保持隐藏等待定位
      if (targetChar >= mir.text.length) {
        suppressFollowCancelUntil = performance.now() + 250;
        root.scrollTop = root.scrollHeight;
        return true;
      }
      return false;
    }
    const el = (preferTranslated ? root.querySelector<HTMLElement>(`[data-translation][data-u="${pos.unit}"]`) : null) ?? root.querySelector<HTMLElement>(`[data-u="${pos.unit}"]`);
    if (!el) return false;
    const base = mir.unitStart[pos.unit] ?? -1;
    if (base < 0) return false;
    const cstart = Number(el.dataset.c ?? "0") || 0;
    const local = targetChar - base - cstart;
    if (local < 0) return false;
    const pt = charNodeAtOffset(el, local);
    if (!pt) return false;
    const lineH = READING_LINE_HEIGHT * lay.fontSize;
    const cr = root.getBoundingClientRect();
    try {
      const range = document.createRange();
      range.setStart(pt.node, pt.offset);
      range.collapse(true);
      const r = range.getBoundingClientRect();
      if (r && (r.height > 0 || r.width > 0)) {
        const targetY = cr.top + readerTopPad() + lineH * 0.35;
        suppressFollowCancelUntil = performance.now() + 250;
        root.scrollTop += r.top - targetY;
        return true;
      }
    } catch {
      /* 降级为段落对齐 */
    }
    suppressFollowCancelUntil = performance.now() + 250;
    el.scrollIntoView({ block: "start" });
    return true;
  }

  /** 精确恢复：等章节 / 排版 / 正文就绪后，把视口定位到存档文本位置（打开书、阅读模式与单双页切换） */
  function applyResume(): void {
    const target = resumeTarget();
    if (!target) return;
    const current = book();
    const ch = chapter();
    if (!current || !ch) return;
    if (ch.cid !== target.cid) {
      setResumeTarget(null); // 用户已切到其它章节，放弃自动恢复
      return;
    }
    const mir = mirror();
    if (mir.text.length === 0) {
      setResumeTarget(null);
      return;
    }
    if (isPaged()) {
      if (atBookEnd()) setAtBookEnd(false);
      const pg = paged();
      if (!pg) return; // 分页重排中，等下一个 tick
      const page = pageIndexOfChar(pg.pages, mir, target.char, target.translated);
      const next = snapPage(page < 0 ? pg.pages.length - 1 : page);
      // 先落到目标页、再解除隐藏：正文首次可见即是恢复位置，不闪章节开头
      if (next !== pageIdx()) setPageIdx(next);
      setResumeTarget(null);
      return;
    }
    const root = scrollRef;
    if (!root) return; // 正文尚未挂载，等下一个 tick
    if (scrollToCharOffset(root, target.char, target.translated)) setResumeTarget(null);
  }

  /** 滚动模式滚动事件：帧节流后按视口顶部文本提交位置；
      用户手动滚动（浏览器原生 scroll 事件）同时解除跟读跟随 */
  function onScrollBody(e: Event): void {
    setTranslationTarget(null);
    if (scrollFrame) return;
    const userScrolled = e.isTrusted === true;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (isPaged() || resumeTarget() !== null || searchSession() !== null)
        return;
      const root = scrollRef;
      if (!root) return;
      setAutoPageScrollTick((value) => value + 1);
      if (
        userScrolled &&
        followEnabled() &&
        ttsActive() &&
        performance.now() >= suppressFollowCancelUntil
      ) {
        setFollowEnabled(false);
      }
      const offset = visibleCharAtTop(root);
      if (offset !== null) queueLocation(offset);
    });
  }

  // 滚动模式：章节刚进入 / 精确恢复落定后提交当前位置（无滚动事件也要记录一次）
  createEffect(() => {
    if (isPaged()) return;
    const ch = chapter();
    const root = scrollRef;
    if (!ch || !root) return;
    if (resumeTarget() !== null || searchSession() !== null) return;
    void layout();
    queueLocation(visibleCharAtTop(root) ?? 0);
  });

  // 退出阅读页 / 页面隐藏时冲刷挂起的精确位置，避免丢最后一段进度
  onCleanup(() => {
    window.cancelAnimationFrame(scrollFrame);
    window.clearInterval(resumeTick);
    window.clearTimeout(jumpOriginTimer);
    flushLocation();
  });
  onMount(() => {
    const onHide = () => flushLocation();
    window.addEventListener("pagehide", onHide);
    window.addEventListener("beforeunload", onHide);
    onCleanup(() => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("beforeunload", onHide);
    });
  });

  const chapterCount = () => book()?.chapters.length ?? 0;

  // -------------------------------------------------------------------
  // 翻页 / 章节跳转
  // -------------------------------------------------------------------

  /** 切章。browse=true 表示翻页/相邻章节浏览，不打断听书语音 */
  function goToChapter(idx: number, browse = false): void {
    const current = book();
    if (!current) return;
    const clamped = Math.max(0, Math.min(idx, current.chapters.length - 1));
    if (clamped === chapterIdx()) {
      // 目录再次点当前章：完结页没有章节正文，回到底下那一屏。
      if (atBookEnd()) setAtBookEnd(false);
      return;
    }
    if (wantLastPageCid !== current.chapters[clamped]?.cid) wantLastPageCid = null;
    if (browse) browseChapterPending = true;
    setAtBookEnd(false);
    setChapterIdx(clamped);
    setPageIdx(0);
    setViewOffset(0);
  }

  function jumpFromToc(idx: number): void {
    if (idx !== chapterIdx()) offerJumpBack();
    goToChapter(idx);
    cancelFollowIfActive();
    setTocOpen(false);
    setMenuOpen(false);
    armFollowPageCheck(); // 跳到的章节首页若正是朗读句所在屏，恢复跟读跟随
  }

  // -------------------------------------------------------------------
  // 搜索模式：点中全书搜索结果后进入，正文高亮命中词，可逐条切换 / 返回原进度
  // -------------------------------------------------------------------

  /** 记录当前阅读位置（分页=当前页首行，滚动=视口顶部；章节号 + 章节镜像文本字符偏移） */
  function captureReadingPos(): ReadingPos | null {
    const ch = chapter();
    if (!ch) return null;
    const mir = mirror();
    let char = 0;
    let translated = false;
    if (isPaged()) {
      const offs = pageTopOffsets();
      const pi = pageIdx();
      if (pi >= 0 && pi < offs.length) char = offs[pi];
      const first = paged()?.pages[pi]?.find(fragment => fragment.kind === "p" || fragment.kind === "h");
      translated = first?.kind === "p" && !!first.translated;
    } else {
      const position = scrollRef ? visiblePositionAtTop(scrollRef) : null;
      char = position?.char ?? viewOffset() ?? 0;
      translated = position?.translated ?? false;
    }
    if (mir) char = Math.max(0, Math.min(char, mir.text.length));
    return { ci: chapterIdx(), cid: ch.cid, char, translated };
  }

  /** 打开一条搜索结果：进入搜索模式并定位（首次进入时记录原阅读位置） */
  function openSearchResult(target: BookSearchOpenTarget): void {
    const current = book();
    if (!current || target.hits.length === 0) return;
    const index = Math.max(0, Math.min(target.index, target.hits.length - 1));
    const existing = searchSession();
    const prev = existing?.prev ?? captureReadingPos();
    setBookSearchOpen(false);
    setMenuOpen(false);
    setSearchSession({ term: target.term, hits: target.hits, index, prev });
    cancelFollowIfActive();
    locateSearchHit(index);
  }

  /** 定位到当前会话中的第 index 条命中（标题命中→章首；正文命中→精确区间并闪亮） */
  function locateSearchHit(index: number): void {
    const s = searchSession();
    const current = book();
    if (!s || !current) return;
    const clamped = Math.max(0, Math.min(index, s.hits.length - 1));
    if (clamped !== s.index) setSearchSession({ ...s, index: clamped });
    setPendingFlash(null);
    const hit = s.hits[clamped];
    const target = current.chapters[hit.chapterIndex];
    if (!target) return;

    if (hit.kind !== "body") {
      // 标题命中 → 章首
      setAtBookEnd(false);
      if (hit.chapterIndex !== chapterIdx()) {
        goToChapter(hit.chapterIndex);
      } else if (isPaged()) {
        setPageIdx(0);
      } else if (scrollRef) {
        scrollRef.scrollTop = 0;
      }
      return;
    }

    setAtBookEnd(false);
    if (hit.chapterIndex !== chapterIdx()) goToChapter(hit.chapterIndex);
    const mir = buildTextMirror(chapterUnits(target));
    const pos = unitAtGlobalOffset(mir, hit.start);
    if (!pos) return;
    setPendingFlash({
      chapter: hit.chapterIndex,
      unit: pos.unit,
      charStart: hit.start,
      charEnd: Math.min(hit.end, mir.text.length),
    });
  }

  /** 切换上一个 / 下一个结果项 */
  function stepSearchHit(dir: 1 | -1): void {
    const s = searchSession();
    if (!s) return;
    const next = s.index + dir;
    if (next < 0 || next >= s.hits.length) return;
    locateSearchHit(next);
  }

  /** 从搜索模式回到搜索结果列表（自动滚动定位到当前结果卡片） */
  function returnToSearchResults(): void {
    setMenuOpen(false);
    setBookSearchOpen(true);
  }

  /** 关闭搜索模式：退出高亮与搜索菜单，停留在当前页面 */
  function exitSearchMode(): void {
    setSearchSession(null);
    setMenuOpen(false);
    setBookSearchOpen(false);
  }

  /** 返回搜索前读到的进度（退出搜索模式并精确回到原位置） */
  function restorePreSearch(): void {
    const s = searchSession();
    if (!s) return;
    const prev = s.prev;
    setSearchSession(null);
    setMenuOpen(false);
    setBookSearchOpen(false);
    if (!prev) return;
    setAtBookEnd(false);
    goToChapter(prev.ci);
    if (prev.char > 0) {
      const target = book()?.chapters[prev.ci];
      if (target) setResumeTarget({ cid: target.cid, char: prev.char });
    } else if (isPaged()) {
      setPageIdx(0);
    } else if (scrollRef) {
      scrollRef.scrollTop = 0;
    }
  }

  /** 左右翻页（含章节边界衔接与全书完结页）；双页模式一次翻一屏（两页）。返回是否发生了位移 */
  function turnPage(dir: 1 | -1): boolean {
    if (!isPaged()) return false;
    // 门闩：本章正文 / 分页未就绪时不翻页。键盘、音量键与自动翻页也必须走这道闸 ——
    // 指针手势的检查只在事件入口，挡不住「上一章还没排好又接着连点」的跨章累加。
    if (contentPendingGate() || remoteReloading()) return false;
    const total = totalPages();
    const idx = snapPage(pageIdx());
    const step = pageColumns();
    const end = stepBookEnd({
      dir,
      atEnd: atBookEnd(),
      hasNextContent: idx + step < total,
      isLastChapter: isLastChapter(),
      hasPages: total > 0,
    });
    if (end) {
      if (!end.moved) return false;
      cancelFollowIfActive();
      if (end.atEnd) {
        // 先盖上完结页，再清选区：清选区会同步做跟读页判定，必须已经不算正文屏。
        setAtBookEnd(true);
        setSelSpan(null);
        setSelMenu(null);
        setTranslationTarget(null);
        log.info("打开全书完结页");
        return true;
      }
      setAtBookEnd(false);
      return true;
    }
    if (dir > 0) {
      if (idx + step < total) {
        // 先解除跟读跟随再翻页：若翻页后才取消，朗读句的自动跟随仍可能
        // 在同一轮把页面拉回朗读句所在页，导致本次手动翻页“无效”（需翻两次）
        cancelFollowIfActive();
        setPageIdx(idx + step);
        return true;
      }
      if (!isLastChapter()) {
        // 先解除跟读跟随再翻页（同翻章内页面的处理一致）；跨章浏览不打断语音
        cancelFollowIfActive();
        goToChapter(chapterIdx() + 1, true);
        return true;
      }
      return false;
    }
    if (idx > 0) {
      cancelFollowIfActive();
      setPageIdx(idx - step);
      return true;
    }
    if (!isFirstChapter()) {
      cancelFollowIfActive();
      // 先记住要落地的目标章（而不是只置一个布尔标记），再切章
      wantLastPageCid = renderBook()?.chapters[chapterIdx() - 1]?.cid ?? null;
      goToChapter(chapterIdx() - 1, true);
      return true;
    }
    return false;
  }

  /** 点按、键盘和音量键与横滑共用纸张翻页。 */
  function userFlip(dir: 1 | -1): void {
    // 正文未就绪 / 正在重载本章：不启动新的翻页动画（键盘与自动翻页也必须经过这里）
    if (contentPendingGate() || remoteReloading()) return;
    if (pageTurn.active() && !pageTurn.interrupt()) return;
    if (beginPageDrag(dir)) {
      pageTurn.finish(true, () => {
        setPagePreviewIndex(null);
        if (turnPage(dir)) armFollowPageCheck();
      });
    } else if (turnPage(dir)) {
      armFollowPageCheck();
    }
  }

  function goBack(): void {
    if (window.history.length > 1) navigate(-1);
    else navigate("/");
  }

  // -------------------------------------------------------------------
  // 手势：点中间呼出/收起菜单；左右区域翻页；横向滑动翻页
  // -------------------------------------------------------------------

  let gestureStart: {
    x: number;
    y: number;
    t: number;
    pointerId: number;
    dir?: 1 | -1;
    lastX: number;
    lastT: number;
    velocity: number;
  } | null = null;

  function beginPageDrag(dir: 1 | -1): boolean {
    if (!pageAnimRef || !isPaged() || contentPendingGate()) return false;
    const spread = snapPage(pageIdx());
    const next = spread + dir * pageColumns();
    const target = bookEndDragTarget({
      dir,
      atEnd: atBookEnd(),
      nextSpread: next,
      totalPages: totalPages(),
      isLastChapter: isLastChapter(),
      isFirstChapter: isFirstChapter(),
    });
    if (target === "none") return false;
    if (target === "cross") {
      // 跨章也翻起当前纸张；目标正文尚未下载/排版时不拿本章内容作预览。
      // 确认翻页后才由 turnPage 切章，回弹不切章，加载门闩与上一章末页定位照旧。
      setPagePreviewIndex(null);
      return pageTurn.begin(pageAnimRef, undefined, dir);
    }
    const previewIndex = target === "end" ? BOOK_END_PREVIEW : target === "back" ? spread : next;
    setPagePreviewIndex(previewIndex);
    const preview = pageAnimRef.parentElement?.querySelector<HTMLElement>(
      target === "end" ? "[data-reader-book-end]" : `[data-reader-spread="${previewIndex}"]`,
    );
    return !!preview && pageTurn.begin(pageAnimRef, preview, dir);
  }

  function onSurfacePointerMove(e: PointerEvent): void {
    const start = gestureStart;
    if (!start || start.pointerId !== e.pointerId || e.pointerType !== "touch") return;
    if (!isPaged() || selDrag || selSpan() || hasActiveTextSelection() || menuOpen() || tocOpen() || contentPendingGate() || remoteReloading()) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!start.dir) {
      if (Math.abs(dx) < 12 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
      const dir = dx < 0 ? 1 : -1;
      if (!beginPageDrag(dir)) return;
      start.dir = dir;
      if (selPress?.longTimer !== undefined) window.clearTimeout(selPress.longTimer);
      selPress = null;
      areaRef?.setPointerCapture(e.pointerId);
    }
    const now = performance.now();
    start.velocity = (e.clientX - start.lastX) / Math.max(1, now - start.lastT);
    start.lastX = e.clientX;
    start.lastT = now;
    pageTurn.draw(Math.max(0, -dx * start.dir) / Math.max(1, pageAnimRef!.clientWidth));
  }

  function onSurfacePointerCancel(e: PointerEvent): void {
    if (gestureStart?.pointerId !== e.pointerId) return;
    gestureStart = null;
    pageTurn.finish(false, () => setPagePreviewIndex(null));
  }

  // -------------------------------------------------------------------
  // 分页模式：自绘文本选区（拖选 + 跨屏自动翻页续选）
  // 原生 text 选区在分页列被禁用（select-none），由本引擎接管：
  //   - 触屏：长按按听书分句起选（裁剪到被长按的单页），随后拖动扩选；
  //   - 鼠标/触控笔：按下后拖拽（≥6px）直接起选；
  //   - 选区端拖出正文列上/下缘 → 指针在屏缘外持续停留满判定时长后，
  //     在本章内翻一屏续选（双页模式一屏两页；每翻一屏需先回屏内再拖出），
  //     跨屏连成一段 [lo, hi) 镜像区间，交给 复制 / 书签（可跨段落）/ 朗读 使用。
  // -------------------------------------------------------------------
  const SEL_LONG_PRESS_MS = 380;
  const SEL_DRAG_SLOP = 6;
  // 拖出屏缘的翻页判定时长：指针须在屏缘外持续停留满该时长才翻页续选。
  // 判定不足的短暂越界（快速划过屏边、拖到屏缘即抬手）不会误翻整屏；
  // 且每次拖出只翻一屏，需回屏内重新拖出才会再翻，避免连续跨过多个屏面。
  const SEL_FLIP_HOLD_MS = 400;
  // 选区手柄按钮半宽（24px 触控目标 / 2）：选区菜单避让手柄时的圆形半径
  const SEL_HANDLE_R = 12;
  // 单字排版框的宽度上限（em）：比这还宽的矩形就不是「这个字」的框，而是引擎在软换行处
  // 多算进并集的一段（见 lib/textAnchor.ts 的 glyphRectOf）。全角字约 1em，余量留给字距
  // 与两端对齐的拉伸。
  const GLYPH_BOX_MAX_EM = 1.5;
  let colRef: HTMLDivElement | undefined;

  interface SelPressState {
    x: number;
    y: number;
    pointerId: number;
    pointerType: string;
    /** 按下点的镜像字符偏移；不在正文上时为 null */
    downChar: number | null;
    longTimer: number | undefined;
  }
  interface SelDragState {
    kind: "new" | "long" | "handle";
    /** 固定端镜像偏移（另一端随指针移动）；"long" 起选后待首个移动确定 */
    anchor: number | null;
    pointerId: number;
    x: number;
    y: number;
    /** 指针当前相对正文列的位置：0 屏内 / 1 下缘外 / -1 上缘外 */
    edgeDir: 0 | 1 | -1;
    /** 本次「拖出屏缘」是否已翻过屏：翻屏后须回屏内重置，才会再次判定翻屏 */
    edgeFlipped: boolean;
    /** 「拖出屏缘」翻屏判定计时器（屏缘外持续停留满 SEL_FLIP_HOLD_MS 触发） */
    edgeTimer: number | undefined;
    /** 翻屏落地等待中：此期间忽略指针输入 */
    pending: boolean;
  }
  let selPress: SelPressState | null = null;
  let selDrag: SelDragState | null = null;

  /** 选区手势当前是否可用（无弹层/工具栏/搜索/章节未就绪时不可用） */
  function selEngineUsable(): boolean {
    if (!isPaged() || !layout() || !chapter() || resumeTarget() !== null) return false;
    if (
      menuOpen() ||
      tocOpen() ||
      bmPanelOpen() ||
      readerSettingsOpen() ||
      replaceSheetOpen() ||
      annotationTarget() !== null || chapterEditTarget() !== null ||
      bookSearchOpen()
    ) {
      return false;
    }
    if (searchSession() !== null || downloadOpen()) return false;
    if (imagePreview() !== null) return false;
    if (remoteMissing() || remoteBodyEmpty()) return false;
    return !!colRef;
  }

  /** 当前页正文列矩形（判定指针是否拖出上/下缘） */
  function pageTextRect(): DOMRect | null {
    const col = colRef;
    if (!col) return null;
    const r = col.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? r : null;
  }

  /**
   * 分页自绘选区在本屏可见端点的几何（相对阅读区容器坐标）。
   * 手柄渲染与选区菜单避让共用同一份口径：
   * - lo/hi：两端手柄圆心——真实端点落在本屏内才给出（跨屏连选时起点/终点在
   *   其它屏的那端不在本屏显示，只留仍在本屏内的拖动端手柄）；
   * - top/bottom：选区在本屏可见首/末行的行盒上/下缘（越界端点夹取到屏界）。
   * 双页模式下本屏 = 并排的两页，区间取两页之和（见 `visibleSpan`）。
   */
  function pageSelLayout(): {
    lo: { x: number; y: number; top: number } | null;
    hi: { x: number; y: number; top: number } | null;
    top: number;
    bottom: number;
    firstLineTop: number;
    pageTop: number;
    lineHeight: number;
  } | null {
    const span = selSpan();
    const area = areaRef;
    const col = colRef;
    if (!span || !area || !col || !isPaged()) return null;
    const mir = mirror();
    const vis = visibleSpan();
    if (!mir || !vis) return null;
    const [ps, pe] = vis;
    const ovS = Math.max(span[0], ps);
    const ovE = Math.min(span[1], pe);
    if (ovE <= ovS) return null;
    const loOffset = Math.min(Math.max(span[0], ps), ovE);
    const hiOffset = Math.max(Math.min(span[1], pe), ovS);
    const areaRect = area.getBoundingClientRect();
    if (areaRect.width <= 0) return null;
    const pointAt = (
      off: number,
      fromStart: boolean,
    ): { x: number; y: number; top: number; bottom: number } | null => {
      const caret = caretRangeAtGlobalOffset(col, mir.unitStart, off, fromStart);
      if (!caret) return null;
      const cr = caret.getBoundingClientRect();
      if (!cr) return null;
      // 手柄落点一律锚定到「贴着边界的一个实际字符」的排版框，折叠 caret 的 rect 只当兜底：
      // caret 的 rect 在**软换行处**（段中每一行的行首）会被算到上一行的行尾去，横向拿它当
      // 落点会让手柄甩到上一行末尾（纵向因已锚定字形框、仍在正确一行，看着就是「手柄横着
      // 飞了」）；纵向语义（行盒顶 / 字形内容盒顶 / 高度甚至为 0）各引擎也不一致。字形框是
      // 实际画出来的那个字，横纵都稳：起点（lo）取首个选中字的左缘、终点（hi）取末个选中字
      // 的右缘，与 caret 在正常（非换行处）情形下的落点一致。
      //
      // 判框必须走 glyphRectOf（逐客户矩形挑），不能直接取并集：软换行处的那个位置同样会被
      // 并进 getBoundingClientRect，行首起选时并集右缘会伸到上一行行尾，终点手柄照样横着飞。
      const glyph = glyphRangeAtGlobalOffset(col, mir.unitStart, off, fromStart);
      const gr = glyph
        ? glyphRectOf(glyph, (layout()?.fontSize ?? 24) * GLYPH_BOX_MAX_EM)
        : null;
      if (gr && gr.width > 0 && gr.height > 0) {
        // 圆心贴字形框底往下挪一截：避开字又不至于坠进下一行的字
        const below = Math.max(4, Math.round((layout()?.fontSize ?? 24) * 0.3));
        return {
          x: (fromStart ? gr.left : gr.right) - areaRect.left,
          y: gr.bottom - areaRect.top + below,
          top: gr.top - areaRect.top,
          bottom: gr.bottom - areaRect.top,
        };
      }
      // 兜底（极端排版拿不到字符框）：退回折叠 caret + 行高估算
      let top = cr.top;
      let height = cr.height;
      if (cr.width <= 0 || cr.height <= 0) {
        const node = caret.startContainer;
        const el = (
          node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement
        ) as Element | null;
        const cs = el ? getComputedStyle(el) : null;
        const lh = cs ? parseFloat(cs.lineHeight) || 0 : 0;
        height = lh || Math.round(READING_LINE_HEIGHT * (layout()?.fontSize ?? 24));
        top = cr.top;
      }
      return {
        x: cr.left - areaRect.left,
        y: top - areaRect.top + height * 0.75,
        top: top - areaRect.top,
        bottom: top - areaRect.top + height,
      };
    };
    // 纵向范围（zLoP/zHiP）：越界端点先夹取到屏界，保证选区菜单的避让区间始终覆盖
    // 本屏可见的全部选中行（真实端点不在本屏也适用）。
    const zLoP = loOffset < ovE ? pointAt(loOffset, true) : null;
    const zHiP = hiOffset > ovS ? pointAt(hiOffset, false) : null;
    if (!zLoP && !zHiP) return null;
    const zTop = zLoP && zHiP ? Math.min(zLoP.top, zHiP.top) : (zLoP ?? zHiP)!.top;
    const zBottom = zLoP && zHiP ? Math.max(zLoP.bottom, zHiP.bottom) : (zLoP ?? zHiP)!.bottom;
    // 四行阈值按阅读顺序首个可见行计算；双页不能用右页更靠上的末行代替首行。
    const menuGeometry = {
      firstLineTop: (zLoP ?? zHiP)!.top,
      pageTop: col.getBoundingClientRect().top - areaRect.top,
      lineHeight: READING_LINE_HEIGHT * (layout()?.fontSize ?? 24),
    };
    // 手柄只画「真实端点就在本屏内」的那端：跨屏连选自动翻到下一屏时，起点/终点若落在
    // 其它屏，本屏不显示那端的手柄——起点在上一屏时，本屏只保留仍在屏内的拖动端手柄。
    // lo 端点含 offset 处字符（起点语义：段首选中时手柄须锚在段首，而非上一段末尾）；
    // hi 端点为排他终点（停在上一段末尾的语义不变）。
    const loP = span[0] >= ps ? pointAt(span[0], true) : null;
    const hiP = span[1] <= pe ? pointAt(span[1], false) : null;
    if (!loP && !hiP) {
      // 整屏都被选入、两端真实端点都在其它屏（跨屏连选正停留在被整屏选中的中间屏）：
      // 本屏没有可拖的手柄，仅保留整片可见选区的纵向避让范围
      return { lo: null, hi: null, top: zTop, bottom: zBottom, ...menuGeometry };
    }
    return {
      lo: loP ? { x: loP.x, y: loP.y, top: loP.top } : null,
      hi: hiP ? { x: hiP.x, y: hiP.y, top: hiP.top } : null,
      top: zTop,
      bottom: zBottom,
      ...menuGeometry,
    };
  }

  /** 客户端坐标 → 镜像文本偏移（按当前页可见正文） */
  function mirrorOffsetAtPoint(px: number, py: number): number | null {
    const mir = mirror();
    if (!mir || mir.text.length === 0) return null;
    const d = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null;
    };
    const range = d.caretRangeFromPoint?.(px, py) ?? null;
    let node: Node | null = null;
    let off = 0;
    if (range) {
      node = range.startContainer;
      off = range.startOffset;
    } else {
      const pos = d.caretPositionFromPoint?.(px, py);
      if (pos) {
        node = pos.offsetNode;
        off = pos.offset;
      }
    }
    if (!node) return null;
    const anchor = dataAnchorOf(node);
    if (!anchor) return null;
    const base = mir.unitStart[anchor.unit] ?? -1;
    if (base < 0) return null;
    const local = charOffsetInElement(anchor.el, node, off);
    return Math.min(mir.text.length, base + anchor.cstart + local);
  }

  function captureSelPointer(pointerId: number): void {
    const el = areaRef;
    if (el && el.setPointerCapture) {
      try {
        el.setPointerCapture(pointerId);
      } catch {
        /* 已释放等场景忽略 */
      }
    }
  }

  function releaseSelPointer(pointerId: number): void {
    const el = areaRef;
    if (el && el.hasPointerCapture && el.hasPointerCapture(pointerId)) {
      try {
        el.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
    }
  }

  /** 长按触发：选中当前页内的听书句段并进入可拖动扩选状态 */
  function startLongPressSelection(p: SelPressState): void {
    selPress = null;
    gestureStart = null; // 抬手不再当作点击（翻页/呼出菜单）
    const mir = mirror();
    if (p.downChar === null || !mir || p.downChar < 0 || p.downChar >= mir.text.length) return;
    if (!selEngineUsable()) return;
    const position = unitAtGlobalOffset(mir, p.downChar);
    const first = snapPage(pageIdx());
    const page = pageSpans().slice(first, first + pageColumns())
      .find(([start, end]) => p.downChar! >= start && p.downChar! < end);
    if (!position || !page) return;
    const unit = mir.units[position.unit];
    if (unit.kind !== "p" && unit.kind !== "h") return;
    const base = mir.unitStart[position.unit];
    const range = sentenceSelectionRange(unit.text, position.local, page[0] - base, page[1] - base);
    if (!range) return;
    const [s, e] = range.map((offset) => base + offset);
    cancelFollowIfActive();
    selDrag = {
      kind: "long",
      anchor: null,
      pointerId: p.pointerId,
      x: p.x,
      y: p.y,
      edgeDir: 0,
      edgeFlipped: false,
      edgeTimer: undefined,
      pending: false,
    };
    setSelSpan([s, e]);
    setSelMenu(null);
    captureSelPointer(p.pointerId);
  }

  /** 鼠标/笔拖拽开始新选区 */
  function startDragSelection(p: SelPressState, e: PointerEvent): void {
    selPress = null;
    gestureStart = null;
    if (p.downChar === null || !selEngineUsable()) return;
    cancelFollowIfActive();
    selDrag = {
      kind: "new",
      anchor: p.downChar,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      edgeDir: 0,
      edgeFlipped: false,
      edgeTimer: undefined,
      pending: false,
    };
    captureSelPointer(e.pointerId);
    selDragUpdate(e.clientX, e.clientY);
  }

  /** 选区端点（手柄）开始拖动 */
  function beginHandleDrag(side: "lo" | "hi", e: PointerEvent): void {
    const span = selSpan();
    if (!span || !selEngineUsable()) return;
    setSelMenu(null);
    cancelFollowIfActive();
    selDrag = {
      kind: "handle",
      anchor: side === "lo" ? span[1] : span[0],
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      edgeDir: 0,
      edgeFlipped: false,
      edgeTimer: undefined,
      pending: false,
    };
    captureSelPointer(e.pointerId);
  }

  /** 拖动端拖出正文列上下缘：把当前屏整屏纳入选区后翻页（仅本章内，双页模式翻一屏） */
  function selFlip(dir: 1 | -1): void {
    const cur = pageSpans();
    const pi = snapPage(pageIdx());
    const step = pageColumns();
    const drag = selDrag;
    if (!drag || cur.length === 0) return;
    const last = Math.min(pi + step - 1, cur.length - 1);
    if (dir > 0 ? last + 1 >= cur.length : pi <= 0) return; // 本章首/末屏边界
    const span = selSpan();
    if (span && cur[pi] && cur[last]) {
      setSelSpan([Math.min(span[0], cur[pi][0]), Math.max(span[1], cur[last][1])]);
    }
    drag.pending = true;
    setPageIdx(dir > 0 ? pi + step : Math.max(0, pi - step));
    // 新屏挂载后再按最近指针位置续选；若指针仍在屏缘外，因本次拖出已翻过屏
    // （edgeFlipped），需回屏内重新拖出才会进入下一次翻屏判定，不会连翻多屏
    window.requestAnimationFrame(() => {
      if (selDrag === drag) {
        drag.pending = false;
        selDragUpdate(drag.x, drag.y);
      }
    });
  }

  /** 拖动中的一次更新：指针映射为字符并扩选/缩选；屏缘触发自动翻屏 */
  function selDragUpdate(x: number, y: number): void {
    const drag = selDrag;
    if (!drag || drag.pending) return;
    const mir = mirror();
    const cur = pageSpans();
    const pi = pageIdx();
    if (!mir || mir.text.length === 0 || cur.length === 0 || pi < 0 || pi >= cur.length) return;
    const span = selSpan();
    const rect = pageTextRect();
    const below = rect ? y > rect.bottom + 8 : false;
    const above = rect ? y < rect.top - 8 : false;
    if (below || above) {
      // 长按句段阶段直接拖出屏缘：向下视为扩选终点、向上视为扩选起点
      if (drag.anchor === null && span) {
        drag.anchor = below ? span[0] : span[1];
      }
      const dir = below ? 1 : -1;
      // 拖出方向变化（含从屏内新拖出）→ 重置本次拖出的翻屏判定
      if (drag.edgeDir !== dir) {
        drag.edgeDir = dir;
        drag.edgeFlipped = false;
        if (drag.edgeTimer !== undefined) {
          window.clearTimeout(drag.edgeTimer);
          drag.edgeTimer = undefined;
        }
      }
      // 本次拖出已翻过屏：需回屏内重新拖出才再次判定，避免停留屏缘外连翻多屏
      if (drag.edgeFlipped) return;
      // 判定计时：指针须在屏缘外持续停留满 SEL_FLIP_HOLD_MS 才翻屏续选，
      // 短暂越界/未及判定就回屏内（或抬手）都不会误翻整屏
      if (drag.edgeTimer === undefined) {
        drag.edgeTimer = window.setTimeout(() => {
          drag.edgeTimer = undefined;
          // 判定期间指针回到屏内 / 手势结束 / 正在翻屏落地 → 放弃本次翻屏
          if (selDrag !== drag || drag.pending || drag.edgeDir !== dir) return;
          drag.edgeFlipped = true;
          selFlip(dir);
        }, SEL_FLIP_HOLD_MS);
      }
      return;
    }
    // 指针回到屏内：取消未决判定并重置拖出状态（下次拖出重新判定）
    if (drag.edgeDir !== 0 || drag.edgeFlipped || drag.edgeTimer !== undefined) {
      drag.edgeDir = 0;
      drag.edgeFlipped = false;
      if (drag.edgeTimer !== undefined) {
        window.clearTimeout(drag.edgeTimer);
        drag.edgeTimer = undefined;
      }
    }
    const c = mirrorOffsetAtPoint(x, y);
    if (c === null) return;
    drag.x = x;
    drag.y = y;
    if (drag.anchor === null) {
      // 长按句段起选后的首次移动：以句段的另一端为固定端
      if (!span) return;
      if (c <= span[0]) drag.anchor = span[1];
      else if (c >= span[1]) drag.anchor = span[0];
      else return; // 仍停留在句段内
    }
    const anchor = drag.anchor;
    const lo = Math.min(anchor, c);
    const hi = Math.max(anchor, c);
    if (hi <= lo) {
      setSelSpan(null); // 拖回固定端：选区收拢为空
      return;
    }
    const clampedLo = Math.max(0, lo);
    const clampedHi = Math.min(mir.text.length, hi);
    const curSpan = selSpan();
    if (curSpan && curSpan[0] === clampedLo && curSpan[1] === clampedHi) return; // 未变化
    setSelSpan([clampedLo, clampedHi]);
  }

  /** 手势结束（非取消）：按当前区间弹出选区菜单 */
  function openSelMenuForSpan(): void {
    const span = selSpan();
    const mir = mirror();
    if (!span || !mir || mir.text.length === 0) return;
    // 展示文本：跨段/跨页选取时按段落/标题之间补换行，便于复制阅读
    const parts: string[] = [];
    for (let u = 0; u < mir.units.length; u++) {
      const unit = mir.units[u];
      if (unit.kind !== "p" && unit.kind !== "h") continue;
      const us = mir.unitStart[u] ?? -1;
      const ue = us + (mir.unitLength[u] ?? 0);
      if (us < 0) continue;
      const s = Math.max(span[0], us);
      const e = Math.min(span[1], ue);
      if (e > s) parts.push(mir.text.slice(s, e));
    }
    const text = parts.join("\n");
    if (!text.trim()) {
      setSelSpan(null);
      setSelMenu(null);
      return;
    }
    const col = colRef;
    const anchor = col
      ? (caretRangeAtGlobalOffset(col, mir.unitStart, span[1]) ??
        caretRangeAtGlobalOffset(col, mir.unitStart, span[0], true))
      : null;
    if (!anchor) {
      setSelMenu(null);
      return;
    }
    // 菜单避让数据：选区在本屏的纵向范围 + 两端手柄圆心（与手柄渲染同口径）
    const geo = pageSelLayout();
    let avoid: SelectionCustom["avoid"];
    if (geo) {
      const handles: Array<{ x: number; y: number; r: number }> = [];
      if (geo.lo) handles.push({ x: geo.lo.x, y: geo.lo.y, r: SEL_HANDLE_R });
      if (geo.hi) handles.push({ x: geo.hi.x, y: geo.hi.y, r: SEL_HANDLE_R });
      avoid = {
        top: geo.top, bottom: geo.bottom, handles,
        firstLineTop: geo.firstLineTop, pageTop: geo.pageTop, lineHeight: geo.lineHeight,
      };
    }
    setSelMenu({ text, anchor, span: [span[0], span[1]], ...(avoid ? { avoid } : {}) });
  }

  // 选区手柄位置（相对阅读区容器；两端落在当前页内才显示）
  const [selHandles, setSelHandles] = createSignal<{
    lo?: { x: number; y: number; top: number };
    hi?: { x: number; y: number; top: number };
  } | null>(null);

  function refreshSelHandles(): void {
    const geo = pageSelLayout();
    if (!geo) {
      setSelHandles(null);
      return;
    }
    const out: {
      lo?: { x: number; y: number; top: number };
      hi?: { x: number; y: number; top: number };
    } = {};
    if (geo.lo) out.lo = geo.lo;
    if (geo.hi) out.hi = geo.hi;
    setSelHandles(out.lo || out.hi ? out : null);
  }

  // 页面 / 选区 / 版式变化后重算手柄位置
  createEffect(() => {
    void selSpan();
    void pageIdx();
    void paged();
    void layout();
    refreshSelHandles();
  });

  // 切章 / 切换阅读模式 / 进入或退出搜索模式后清空自绘选区
  createEffect(
    on(
      [() => isPaged(), () => chapter()?.cid ?? null, () => searchSession() !== null],
      () => {
        if (selSpan() !== null) setSelSpan(null);
        if (selMenu() !== null) setSelMenu(null);
      },
    ),
  );

  // 全局指针路由：候选按下 + 拖拽由移动/抬起驱动
  function routeSelPointerMove(e: PointerEvent): void {
    const drag = selDrag;
    if (drag && drag.pointerId === e.pointerId) {
      drag.x = e.clientX;
      drag.y = e.clientY;
      selDragUpdate(e.clientX, e.clientY);
      return;
    }
    const press = selPress;
    if (!press || press.pointerId !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (press.longTimer !== undefined) {
      // 触屏候选：位移过大取消长按（交给翻页/滚动手势）
      if (moved > 12) {
        window.clearTimeout(press.longTimer);
        press.longTimer = undefined;
        selPress = null;
      }
      return;
    }
    if (press.downChar !== null && moved >= SEL_DRAG_SLOP && e.buttons !== 0) {
      startDragSelection(press, e);
    }
  }

  function routeSelPointerEnd(e: PointerEvent, cancelled: boolean): void {
    const press = selPress;
    if (press && press.pointerId === e.pointerId) {
      if (press.longTimer !== undefined) window.clearTimeout(press.longTimer);
      selPress = null;
    }
    const drag = selDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (drag.edgeTimer !== undefined) {
      window.clearTimeout(drag.edgeTimer);
      drag.edgeTimer = undefined;
    }
    selDrag = null;
    releaseSelPointer(e.pointerId);
    if (cancelled) {
      setSelSpan(null);
      setSelMenu(null);
      return;
    }
    const span = selSpan();
    if (!span || span[1] <= span[0]) {
      setSelSpan(null);
      setSelMenu(null);
      return;
    }
    openSelMenuForSpan();
  }

  onMount(() => {
    const onMove = (e: PointerEvent) => routeSelPointerMove(e);
    const onUp = (e: PointerEvent) => routeSelPointerEnd(e, false);
    const onCancel = (e: PointerEvent) => routeSelPointerEnd(e, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    onCleanup(() => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (selPress && selPress.longTimer !== undefined) {
        window.clearTimeout(selPress.longTimer);
      }
      if (selDrag && selDrag.edgeTimer !== undefined) {
        window.clearTimeout(selDrag.edgeTimer);
      }
      selPress = null;
      selDrag = null;
    });
  });

  function isUiTarget(e: Event): boolean {
    const target = e.target as HTMLElement | null;
    return !!target?.closest?.("[data-reader-ui]");
  }

  /** 当前是否正处于文本选中状态（选区来自正文） */
  function hasActiveTextSelection(): boolean {
    const sel = window.getSelection();
    return !!sel && !sel.isCollapsed && !!sel.toString().trim();
  }

  function onSurfacePointerDown(e: PointerEvent) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!e.isPrimary || isUiTarget(e) || remoteReloading()) return;
    if (pageTurn.active() && !pageTurn.interrupt()) return;
    // 自绘选区：记录按下候选（触屏等待长按；鼠标/笔等待拖拽起选）
    if (!selDrag && selEngineUsable()) {
      const pointerType = e.pointerType;
      if (pointerType === "touch" || pointerType === "mouse" || pointerType === "pen") {
        const target = e.target as HTMLElement | null;
        const dataEl = target?.closest?.("[data-u]");
        if (dataEl && !dataEl.hasAttribute("data-translation")) {
          const downChar = mirrorOffsetAtPoint(e.clientX, e.clientY);
          selPress = {
            x: e.clientX,
            y: e.clientY,
            pointerId: e.pointerId,
            pointerType,
            downChar,
            longTimer: undefined,
          };
          if (pointerType === "touch") {
            selPress.longTimer = window.setTimeout(() => {
              if (selPress && selPress.pointerId === e.pointerId) {
                startLongPressSelection(selPress);
              }
            }, SEL_LONG_PRESS_MS);
          }
        }
      }
    }
    const now = performance.now();
    gestureStart = {
      x: e.clientX, y: e.clientY, t: now, pointerId: e.pointerId,
      lastX: e.clientX, lastT: now, velocity: 0,
    };
  }

  function onSurfacePointerUp(e: PointerEvent) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const start = gestureStart;
    if (!start || start.pointerId !== e.pointerId) return;
    gestureStart = null;
    if (start.dir) {
      const dir = start.dir;
      const distance = -(e.clientX - start.x) * dir;
      const flick = performance.now() - start.lastT < 100 && -start.velocity * dir > 0.45 && distance > 24;
      const commit = !remoteReloading() && !contentPendingGate() && (distance > Math.max(56, pageAnimRef!.clientWidth * 0.24) || flick);
      if (areaRef?.hasPointerCapture(e.pointerId)) areaRef.releasePointerCapture(e.pointerId);
      pageTurn.finish(commit, () => {
        setPagePreviewIndex(null);
        if (commit && turnPage(dir)) armFollowPageCheck();
      });
      return;
    }
    if (isUiTarget(e) || remoteReloading()) return;
    // 已有自绘选区时：这次轻点只收起选区（再点才翻页/呼菜单）
    if (selSpan() !== null) {
      setSelSpan(null);
      setSelMenu(null);
      return;
    }
    const dt = performance.now() - start.t;
    if (dt > 700) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const moved = Math.hypot(dx, dy);
    const rect = areaRef?.getBoundingClientRect();
    if (!rect) return;

    // 菜单/目录展开时：轻点正文任意处先收起，避免误翻页
    if (menuOpen() || tocOpen()) {
      if (moved < 12) {
        setMenuOpen(false);
        setTocOpen(false);
      }
      return;
    }

    // 文本正处于选中状态：本次抬手只结束选取，不翻页、不呼出菜单
    if (hasActiveTextSelection()) return;

    const contentPending = contentPendingGate();
    // 横向滑动翻页（正文尚未就绪时不翻页：当前章没内容，翻过去也只是空页）
    if (isPaged() && moved >= 56 && Math.abs(dx) > Math.abs(dy)) {
      if (!contentPending) userFlip(dx < 0 ? 1 : -1);
      return;
    }
    if (moved >= 12) return; // 纵向拖动等：不处理

    // 点按左 / 中 / 右的分区取**正文块**的矩形（分页模式下就是并排的那几页）：
    // 桌面外壳不再给阅读页限宽，宽窗口里正文块居中、两侧是大片留白，按整块阅读区
    // 分 thirds 会让点在左右页中间的那一下落进「呼出菜单」区（本该翻页）。
    // 滚动模式只有一列、点中间就是呼出菜单，照旧按整块阅读区算（留白也算中间）。
    const zone = isPaged() ? colRef?.getBoundingClientRect() : null;
    const bounds = zone && zone.width > 0 ? zone : rect;
    const x = e.clientX - bounds.left;
    const inMiddle = x >= bounds.width / 3 && x <= (bounds.width * 2) / 3;
    if (!isPaged()) {
      if (inMiddle && !usesWindowPageTitle()) setMenuOpen(true);
      return;
    }
    if (inMiddle) {
      if (!usesWindowPageTitle()) setMenuOpen(true);
    } else if (!contentPending) {
      // 左右区域翻页。正文就绪（正在获取章节正文 / 分页排版中）前不翻页 ——
      // 覆盖层不再吞手势后由这里守住原门闩语义，但仍允许点中间呼出菜单
      userFlip(x < bounds.width / 3 ? -1 : 1);
    }
  }

  let pageAnimRef: HTMLDivElement | undefined;
  const [pagePreviewIndex, setPagePreviewIndex] = createSignal<number | null>(null);
  const pageTurn = createReaderPageTurn();
  onCleanup(() => pageTurn.cancel());
  function resetPageTurn(): void {
    const pointerId = gestureStart?.pointerId;
    gestureStart = null;
    if (pointerId !== undefined && areaRef?.hasPointerCapture(pointerId)) {
      areaRef.releasePointerCapture(pointerId);
    }
    pageTurn.cancel();
    setPagePreviewIndex(null);
  }
  // 重排、跳章或弹层打断拖动时，立即撤去旧纸张快照。
  createEffect(on(
    [layout, chapterIdx, pageIdx, isPaged, menuOpen, tocOpen, remoteReloading, contentPendingGate, imagePreview],
    resetPageTurn,
    { defer: true },
  ));
  onMount(() => {
    const onVisibility = () => { if (document.hidden) resetPageTurn(); };
    window.addEventListener("blur", resetPageTurn);
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      window.removeEventListener("blur", resetPageTurn);
      document.removeEventListener("visibilitychange", onVisibility);
    });
  });

  // Android 音量键只在正文可操作时接管；卸载、后台和弹层期间恢复系统音量。
  const [volumeScrollEndCid, setVolumeScrollEndCid] = createSignal<string | null>(null);
  const [volumeKeysForeground, setVolumeKeysForeground] = createSignal(!document.hidden);
  const [volumeKeysEditing, setVolumeKeysEditing] = createSignal(false);
  const readerBodyAvailable = createMemo(() =>
    volumeKeysForeground() &&
    !!chapter() && !volumeScrollEndCid() && !resumeTarget() &&
    !contentPendingGate() && !remoteReloading() &&
    !menuOpen() && !tocOpen() && !bmPanelOpen() && !bookSearchOpen() &&
    !readerSettingsOpen() && !replaceSheetOpen() && !annotationTarget() && !chapterEditTarget() && !downloadOpen() &&
    !imagePreview() &&
    !ttsSettingsOpen() && !ttsDecodeGuideOpen() && !reloadRisk() && !updateConflict() &&
    !selSpan() && !selMenu(),
  );
  const volumeKeysActive = createMemo(() => currentVolumeKeyPaging() && !volumeKeysEditing() && readerBodyAvailable());
  const autoPage = createReaderAutoPage({
    enabled: autoPageEnabled,
    interval: currentAutoPageInterval,
    position: () => [chapterIdx(), pageIdx(), autoPageScrollTick(), layout(), isPaged()],
    ready: () => readerBodyAvailable() && !ttsActive() && searchSession() === null &&
      contentLoad() === "ready" && location.pathname === `/book/${encodeURIComponent(bookId())}` &&
      (isPaged() ? !!paged() && totalPages() > 0 : scrollShown() >= units().length),
    advance: () => {
      // 手指仍在正文上或纸张正在翻动时等待，避免打断拖动和长按。
      if (gestureStart || pageTurn.active() || hasActiveTextSelection()) return true;
      if (isPaged()) {
        // 最后一屏先翻到完结页，下一次再到书末才停止。
        if (atBookEnd()) return false;
        userFlip(1);
        return true;
      }
      const root = scrollRef;
      if (!root || root.clientHeight <= 0) return true;
      const max = Math.max(0, root.scrollHeight - root.clientHeight);
      if (root.scrollTop < max - 1) {
        root.scrollTop = Math.min(max, root.scrollTop + root.clientHeight * 0.9);
        return true;
      }
      if (isLastChapter()) return false;
      goToChapter(chapterIdx() + 1, true);
      return true;
    },
    onEnd: () => {
      setAutoPageEnabled(false);
      showToast(t("readerChrome.autoPage.ended"));
      log.info("自动翻页到达书末");
    },
  });
  function toggleAutoPage(): void {
    if (autoPageEnabled()) {
      stopAutoPage();
      return;
    }
    if (ttsHere()) ttsPlayer.stop();
    setAutoPageEnabled(true);
    setReaderSettingsOpen(false);
    setMenuOpen(false);
    setTocOpen(false);
    setBmPanelOpen(false);
    showToast(t("readerChrome.autoPage.started", { seconds: currentAutoPageInterval() }));
    log.info("开始自动翻页", { interval: currentAutoPageInterval() });
  }
  createEffect(() => {
    const cid = volumeScrollEndCid();
    if (!cid) return;
    if (chapter()?.cid !== cid || isPaged()) {
      setVolumeScrollEndCid(null);
      return;
    }
    if (remoteMissing() || remoteBodyEmpty() || scrollShown() < units().length) return;
    // 等整章正文挂载完成再滚到底，也覆盖没有文本锚点的图片章节。
    const frame = window.requestAnimationFrame(() => {
      if (volumeScrollEndCid() !== cid || chapter()?.cid !== cid || isPaged()) return;
      if (scrollRef) scrollRef.scrollTop = scrollRef.scrollHeight;
      setVolumeScrollEndCid(null);
      armFollowPageCheck();
    });
    onCleanup(() => window.cancelAnimationFrame(frame));
  });
  createEffect(() => setVolumeKeysActive(volumeKeysActive()));
  onMount(() => {
    const syncFocus = () => {
      const focused = document.activeElement;
      setVolumeKeysEditing(focused instanceof HTMLElement &&
        (focused.matches("input, textarea, select") || focused.isContentEditable));
    };
    const syncVisibility = () => setVolumeKeysForeground(!document.hidden);
    const onVolumeKey = (event: Event) => {
      if (!volumeKeysActive()) return;
      const dir = (event as CustomEvent<unknown>).detail;
      if (dir !== 1 && dir !== -1) return;
      if (isPaged()) {
        userFlip(dir);
        return;
      }
      const root = scrollRef;
      if (!root) return;
      cancelFollowIfActive();
      const max = Math.max(0, root.scrollHeight - root.clientHeight);
      if (dir > 0 && root.scrollTop >= max - 1) {
        // 本章分片还没挂完时不跨章：连续按键不会跳过尚未显示的内容
        if (adjacentChapterReady()) goToChapter(chapterIdx() + 1, true);
      } else if (dir < 0 && root.scrollTop <= 1 && !isFirstChapter()) {
        if (!adjacentChapterReady()) return;
        const previous = renderBook()?.chapters[chapterIdx() - 1];
        if (!previous) return;
        goToChapter(chapterIdx() - 1, true);
        // 上一章下载与分片挂载完成后落到章末。
        setVolumeScrollEndCid(previous.cid);
      } else {
        root.scrollTop = Math.max(0, Math.min(max, root.scrollTop + dir * root.clientHeight * 0.9));
        armFollowPageCheck();
      }
    };
    syncFocus();
    document.addEventListener("focusin", syncFocus);
    document.addEventListener("focusout", syncFocus);
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("readerx-volume-key", onVolumeKey);
    onCleanup(() => {
      document.removeEventListener("focusin", syncFocus);
      document.removeEventListener("focusout", syncFocus);
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("readerx-volume-key", onVolumeKey);
      setVolumeKeysActive(false);
    });
  });

  // 键盘左右方向键翻页（桌面便利）
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      if (
        menuOpen() ||
        tocOpen() ||
        bmPanelOpen() ||
        bookSearchOpen() ||
        readerSettingsOpen() ||
        replaceSheetOpen() ||
        annotationTarget() !== null || chapterEditTarget() !== null ||
        imagePreview() !== null ||
        downloadOpen() ||
        !isPaged()
      )
        return;
      userFlip(e.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  // 桌面端贴边呼出（鼠标操作，手机端不参与）：上 / 下边缘 → 顶栏 + 底栏一起弹出，
  // 右边缘 → 目录侧栏滑出；鼠标离开边缘与浮层后只收起「悬浮呼出」的这一份
  createEdgeHoverReveal({
    enabled: () =>
      isDesktopShell() && !autoPageEnabled() && !annotationTarget() && !chapterEditTarget() &&
      !imagePreview(),
    frameEl: () => frameRef,
    onMenuEdge: () => {
      if (usesWindowPageTitle()) return;
      if (menuOpen()) return; // 已经开着（点按呼出的也算）：不动它，也不接管收起
      setMenuByHover(true);
      setMenuOpen(true);
    },
    onTocEdge: () => {
      if (tocOpen()) return;
      setTocByHover(true);
      setTocOpen(true);
    },
    onHide: () => {
      if (menuByHover()) setMenuOpen(false);
      if (tocByHover()) setTocOpen(false);
    },
    armed: () => menuByHover() || tocByHover(),
    keepAliveEls: () => [headerRef, bottomBarRef, tocPanelRef],
  });

  // 收起后立即解除「悬浮呼出」标记：下次再开是点按还是悬浮，由当时那一次决定。
  // 用 on(...) 而不是直接读信号：呼出时先写标记、再开菜单，直接读会在两次写入之间
  // 看到「标记已置、菜单还没开」而把标记抹掉
  createEffect(
    on([menuOpen, tocOpen], ([menu, toc]) => {
      if (!menu) setMenuByHover(false);
      if (!toc) setTocByHover(false);
    }),
  );

  // -------------------------------------------------------------------
  // 选区操作：复制 / 书签（新增、重复选取则移除）/ 朗读
  // 选区区间统一换算成“本章镜像文本”的 [lo, hi)（可跨段落/跨页），
  // 原生选区与分页自绘选区共用同一套动作实现。
  // -------------------------------------------------------------------

  async function handleCopyText(text: string): Promise<void> {
    const ok = await copyPlainText(text);
    showToast(ok ? t("common.copied") : t("reader.copyFailed"), !ok);
  }

  /** 一个 Range 端点 → 镜像全局偏移；端点在章节标题等无 data-u 内容上时返回 null */
  function rangeEndpointOffset(container: Node, offsetInNode: number): number | null {
    const anchor = dataAnchorOf(container);
    const mir = mirror();
    if (!anchor || !mir) return null;
    const base = mir.unitStart[anchor.unit] ?? -1;
    if (base < 0) return null;
    const local = charOffsetInElement(anchor.el, container, offsetInNode);
    return base + anchor.cstart + local;
  }

  /** 原生 Range → 镜像区间 [lo, hi)（两端都必须落在正文单元内） */
  function spanOfRange(range: Range): [number, number] | null {
    const s = rangeEndpointOffset(range.startContainer, range.startOffset);
    const e = rangeEndpointOffset(range.endContainer, range.endOffset);
    if (s === null || e === null) return null;
    const lo = Math.min(s, e);
    const hi = Math.max(s, e);
    if (hi <= lo) return null;
    return [lo, hi];
  }

  /** 收起当前可见选区：原生选区 + 分页自绘选区（含选区菜单） */
  function clearVisibleSelection(): void {
    window.getSelection()?.removeAllRanges();
    if (selSpan() !== null) setSelSpan(null);
    if (selMenu() !== null) setSelMenu(null);
    styledSelection = null; // 选区收起：样式面板的兜底区间随之作废
  }

  /**
   * 在镜像区间 [lo, hi) 上“新增 / 再点一次则移除”书签。
   * 区间允许横跨多个段落/标题（跨段落书签）；由调用方先收起选区。
   * 不允许与已有书签部分重叠：一段文字只能属于一条书签（完全同区间=移除；
   * 相交但不同区间——含一部分已书签、或选中已有书签内的一段——拒绝新增），
   * 避免同一文字同时落在多条书签里造成下划线叠影。
   */
  function toggleBookmarkAtSpan(rawLo: number, rawHi: number): void {
    const b = book();
    const ch = chapter();
    const mir = mirror();
    if (!b || !ch || !mir || mir.text.length === 0) {
      showToast(t("reader.bookmarkNoContent"), true);
      return;
    }
    const charStart = Math.max(0, Math.min(rawLo, mir.text.length));
    const charEnd = Math.max(charStart, Math.min(rawHi, mir.text.length));
    if (charEnd <= charStart) {
      showToast(t("reader.bookmarkSelectText"), true);
      return;
    }
    const existed = bookmarkAtExactRange(b.id, ch.cid, charStart, charEnd);
    if (existed) {
      clearVisibleSelection();
      removeBookmark(existed.id);
      showToast(t("reader.bookmarkRemoved"));
      return;
    }
    if (bookmarkOverlappingRange(b.id, ch.cid, charStart, charEnd)) {
      showToast(t("reader.bookmarkOverlap"), true);
      return;
    }
    if (charEnd - charStart > BOOKMARK_MAX_LEN) {
      showToast(t("reader.bookmarkTooLong"), true);
      return;
    }
    const startUnit = unitAtGlobalOffset(mir, charStart)?.unit ?? -1;
    const bookmark = makeBookmark(
      b.id,
      ch,
      chapterIdx(),
      startUnit,
      charStart,
      charEnd,
      mir,
    );
    if (!bookmark) {
      showToast(t("reader.bookmarkFailed"), true);
      return;
    }
    clearVisibleSelection();
    addBookmark(bookmark);
    showToast(t("reader.bookmarkAdded"));
  }

  /** 原生选区「书签」入口（选区锚点因重渲染失效时按刚调整过样式的那段文字兜底） */
  function handleBookmarkRange(range: Range): void {
    const span = spanOfRange(range) ?? pinnedSpanForText(range.toString());
    if (!span) {
      showToast(t("reader.bookmarkNeedParagraph"), true);
      return;
    }
    toggleBookmarkAtSpan(span[0], span[1]);
  }

  /**
   * 样式面板正在调整的选区。
   *
   * 应用样式会重渲染正文（文字节点被包进高亮 span）：原生选区的 DOM 锚点随之失效，
   * 分页自绘选区不受影响（它按镜像偏移保存）。面板连续换样式时用这份区间继续调整，
   * 收起选区（clearVisibleSelection）后作废；文字与章节都对得上才采纳，避免误用到别处。
   */
  let styledSelection: {
    text: string;
    bookId: string;
    cid: string;
    span: [number, number];
  } | null = null;

  /** 选区 Range 已因重渲染失效时的兜底区间（仅限刚调整过样式的那段文字） */
  function pinnedSpanForText(text: string): [number, number] | null {
    const pinned = styledSelection;
    if (!pinned || !text) return null;
    if (pinned.bookId !== bookId() || pinned.cid !== chapter()?.cid) return null;
    return pinned.text === text ? pinned.span : null;
  }

  /** 选区目标 → 本章镜像区间：自定义选区直接用它保存的 span，原生选区按 Range 换算 */
  function spanOfSelectionTarget(target: SelectionTarget): [number, number] | null {
    if (target.custom) return target.custom.span;
    return spanOfRange(target.range) ?? pinnedSpanForText(target.text);
  }

  /**
   * 选区对应的目标书签：完全同区间，或选区整段落在其中（便于对已有书签改样式）。
   * 与已有书签只有部分相交（伸出书签之外）时返回 undefined —— 那种情况按“重叠”拒绝。
   */
  function bookmarkForSelectionSpan(
    bookId: string,
    chapterCid: string,
    lo: number,
    hi: number,
  ): Bookmark | undefined {
    const exact = bookmarkAtExactRange(bookId, chapterCid, lo, hi);
    if (exact) return exact;
    const overlap = bookmarkOverlappingRange(bookId, chapterCid, lo, hi);
    return overlap && overlap.charStart <= lo && hi <= overlap.charEnd ? overlap : undefined;
  }

  /** 样式面板回显：当前选区已有书签时给出它的线条样式与颜色 */
  function currentMarkForSelection(target: SelectionTarget): BookmarkAppearance | null {
    const b = book();
    const ch = chapter();
    const span = spanOfSelectionTarget(target);
    if (!b || !ch || !span) return null;
    const existed = bookmarkForSelectionSpan(b.id, ch.cid, span[0], span[1]);
    return existed ? bookmarkAppearance(existed) : null;
  }

  /**
   * 应用书签样式（选区菜单的样式面板）：选区已有书签 → 就地改样式；没有 → 按该样式新建。
   * 与「书签」按钮分开：这里只增 / 改，不删除（再点当前样式也不会把书签去掉）。
   * 不收起选区：面板可以接着换别的样式，重渲染后失效的锚点由 styledSelection 兜底。
   * 返回是否落地（false = 被重叠 / 长度等规则拒绝），供菜单决定要不要保留。
   */
  function applyBookmarkAppearance(
    target: SelectionTarget,
    mark: BookmarkAppearance,
  ): boolean {
    const b = book();
    const ch = chapter();
    const mir = mirror();
    const span = spanOfSelectionTarget(target);
    if (!b || !ch || !mir || mir.text.length === 0 || !span) {
      showToast(t("reader.bookmarkNoContent"), true);
      return false;
    }
    const charStart = Math.max(0, Math.min(span[0], mir.text.length));
    const charEnd = Math.max(charStart, Math.min(span[1], mir.text.length));
    if (charEnd <= charStart) {
      showToast(t("reader.bookmarkSelectText"), true);
      return false;
    }
    const pinned = { text: target.text, bookId: b.id, cid: ch.cid, span: [charStart, charEnd] as [number, number] };
    const existed = bookmarkForSelectionSpan(b.id, ch.cid, charStart, charEnd);
    if (existed) {
      updateBookmarkAppearance(existed.id, mark);
      styledSelection = pinned;
      return true;
    }
    if (bookmarkOverlappingRange(b.id, ch.cid, charStart, charEnd)) {
      showToast(t("reader.bookmarkOverlap"), true);
      return false;
    }
    if (charEnd - charStart > BOOKMARK_MAX_LEN) {
      showToast(t("reader.bookmarkTooLong"), true);
      return false;
    }
    const startUnit = unitAtGlobalOffset(mir, charStart)?.unit ?? -1;
    const bookmark = makeBookmark(
      b.id,
      ch,
      chapterIdx(),
      startUnit,
      charStart,
      charEnd,
      mir,
      mark,
    );
    if (!bookmark) {
      showToast(t("reader.bookmarkFailed"), true);
      return false;
    }
    addBookmark(bookmark);
    showToast(t("reader.bookmarkAdded"));
    styledSelection = pinned;
    return true;
  }

  /** 从镜像偏移处开始朗读（null/越界 → 本章开头起读） */
  function handleSpeakAtOffset(start: number | null): void {
    const ch = chapter();
    if (!ch) return;
    claimTtsBook(bookId());
    // 用户明确要听：置位预热开关（听书按钮的起播同样落到这里）
    armTtsWarmup();
    // 收起选区（同时隐藏选区菜单），交给朗读句高亮展示
    clearVisibleSelection();
    const mir = mirror();
    if (start === null || !mir || start < 0 || start >= mir.text.length) {
      ttsPlayer.startFromChar(-1);
      return;
    }
    ttsPlayer.startFromChar(start);
  }

  /** 原生选区「朗读」：从选区起点所在句子开始朗读 */
  function handleSpeakFromRange(range: Range): void {
    const span = spanOfRange(range) ?? pinnedSpanForText(range.toString());
    handleSpeakAtOffset(span ? span[0] : null);
  }

  // -------------------------------------------------------------------
  // 书签跳转：解析 → 切章/翻页 → 定位高亮
  // -------------------------------------------------------------------

  const [pendingFlash, setPendingFlash] = createSignal<PendingFlash | null>(null);
  let flashRaf = 0;

  /** 字符偏移落在哪一页（分页结果片段均带 unit/cstart） */
  function pageIndexOfChar(pages: PageFragment[][], mir: TextMirror, g: number, preferTranslated = false): number {
    for (let pi = 0; pi < pages.length; pi++) {
      const page = pages[pi];
      for (const f of page) {
        if (f.kind !== "p" && f.kind !== "h") continue;
        const base = mir.unitStart[f.unit] ?? -1;
        if (base < 0) continue;
        const s = base + f.cstart;
        if (preferTranslated && (f.kind !== "p" || !f.translated)) continue;
        if (g >= s && g < s + (f.kind === "p" ? f.sourceLength ?? f.text.length : f.text.length)) return pi;
      }
    }
    return preferTranslated ? pageIndexOfChar(pages, mir, g) : -1;
  }

  function jumpToBookmark(bookmark: Bookmark): void {
    const b = book();
    if (!b) return;
    const resolved = resolveBookmarkTarget(b, bookmark);
    if (!resolved) {
      showToast(t("reader.bookmarkNotFound"), true);
      return;
    }
    setBmPanelOpen(false);
    setMenuOpen(false);
    if (resolved.chapterIndex !== chapterIdx()) {
      goToChapter(resolved.chapterIndex);
    }
    setPendingFlash({
      chapter: resolved.chapterIndex,
      unit: resolved.unitIndex,
      charStart: resolved.charStart,
      charEnd: resolved.charEnd,
    });
  }

  // -------------------------------------------------------------------
  // 书签导出 / 导入（书签面板工具栏）：
  // - 导出：当前书全部书签 → JSON 数组（书名、章节名、章节 ID、卷名与定位字段）；
  // - 导入：按章节 ID / 章节名 + 卷名 / 正文原文重新对应到当前目录，按 id 合并更新。
  // -------------------------------------------------------------------
  async function exportBookmarksToFile(): Promise<void> {
    if (bookmarkTransferBusy()) return;
    const current = localBookById(bookId());
    if (!current) return;
    setBookmarkTransferBusy(true);
    try {
      const { contents, count } = await readBookmarksForExport(current);
      if (count === 0) {
        showToast(t("readerChrome.bookmark.exportEmpty"));
        return;
      }
      const saved = await saveBookmarkFile(bookmarkExportFileName(current.title), contents);
      if (saved) {
        log.info("书签导出完成", `book=${current.id}`, `count=${count}`);
        showToast(t("readerChrome.bookmark.exported", { count }));
      }
    } catch (error) {
      reportFailure(t("readerChrome.bookmark.exportFailed"), error);
    } finally {
      setBookmarkTransferBusy(false);
    }
  }

  async function importBookmarksFromFile(): Promise<void> {
    if (bookmarkTransferBusy()) return;
    const current = localBookById(bookId());
    if (!current) return;
    setBookmarkTransferBusy(true);
    try {
      const picked = await pickBookmarkFile();
      if (!picked) return;
      const items = parseBookmarkExport(picked.contents);
      const result = await importBookmarks(current, items);
      const applied = result.imported + result.updated;
      log.info(
        "书签导入完成",
        `book=${current.id}`,
        `imported=${result.imported}`,
        `updated=${result.updated}`,
        `skipped=${result.skipped}`,
      );
      if (result.skipped > 0) {
        showToast(
          t("readerChrome.bookmark.importedPartial", { count: applied, skipped: result.skipped }),
          applied === 0,
        );
      } else if (applied > 0) {
        showToast(t("readerChrome.bookmark.imported", { count: applied }));
      } else {
        showToast(t("readerChrome.bookmark.importEmpty"), true);
      }
    } catch (error) {
      reportFailure(t("readerChrome.bookmark.importFailed"), error);
    } finally {
      setBookmarkTransferBusy(false);
    }
  }

  // 等待章节/分页就绪后，把书签字符区间滚动到可见并短暂高亮。
  // 滚动模式下正文分片挂载：目标单元所在分片未挂出时保持等待（依赖 scrollShown
  // 在后续分片追加时重新触发本 effect），直到目标单元出现再定位。
  createEffect(() => {
    const p = pendingFlash();
    if (!p) return;
    const current = chapter();
    const mode = isPaged();
    const pg = paged();
    const pageNow = snapPage(pageIdx());
    const root = mode ? pageAnimRef : areaRef;
    if (!current || !root) return;
    if (p.chapter !== chapterIdx()) return; // 章节切换尚未落地
    const mir = mirror();
    if (mode) {
      if (atBookEnd()) setAtBookEnd(false);
      if (!pg) return; // 分页重排中
      const page = pageIndexOfChar(pg.pages, mir, p.charStart);
      if (page < 0) {
        setPendingFlash(null);
        return;
      }
      // 目标页不在本屏（双页模式右页也在本屏）时先翻到它所在的屏
      if (page < pageNow || page >= pageNow + pageColumns()) {
        setPageIdx(snapPage(page));
        return;
      }
    } else if (scrollRef && !scrollRef.querySelector(`[data-u="${p.unit}"]`)) {
      void scrollShown(); // 目标分片未挂载：等滚动分段渲染继续追加后重试
      return;
    }
    window.cancelAnimationFrame(flashRaf);
    flashRaf = window.requestAnimationFrame(() => {
      // 书签区间可能跨多个单元/段落：整段一起闪亮（只作用于当前可见 DOM）
      flashSpan(root, mir.unitStart, p.charStart, p.charEnd, { scroll: !mode });
      setPendingFlash(null);
    });
  });
  onCleanup(() => window.cancelAnimationFrame(flashRaf));

  // 首次进入时的操作提示（一次性）
  let hintShown = false;
  createEffect(() => {
    if (hintShown || !book() || usesWindowPageTitle()) return;
    hintShown = true;
    showToast(t("reader.tapCenterHint"));
  });

  // 目录抽屉打开后滚动定位当前章节。
  // 只滚目录列表本身（不能用 scrollIntoView：入场动画期间的位移会让阅读区
  // 多出可滚动溢出，被它顺手滚掉再夹回，表现为整屏抖动，见 lib/scrollWithin.ts）
  let listRef: HTMLDivElement | undefined;
  createEffect(
    on(tocOpen, (open) => {
      if (!open || !listRef) return;
      const current = listRef.querySelector<HTMLElement>('[data-current="true"]');
      if (current) centerInScroller(listRef, current);
    }),
  );

  function renderPagedSpread(first: number) {
    const live = () => first === snapPage(pageIdx()) && !atBookEnd();
    const visible = () => live() || first === pagePreviewIndex();
    const visiblePages = createMemo(() => paged()?.pages.slice(first, first + pageColumns()) ?? []);
    const visibleWidth = () => visiblePages().length * layout()!.textWidth + Math.max(0, visiblePages().length - 1) * geometry()!.gap;
    const counter = () => ({
      from: first + 1,
      to: Math.min(first + pageColumns(), totalPages()),
      total: totalPages(),
      spread: visiblePages().length > 1,
    });
    let surface!: HTMLDivElement;
    let columns!: HTMLDivElement;
    const spread = (
      <div
        ref={surface}
        data-reader-spread={first}
        class="absolute inset-0 select-none overflow-hidden bg-bg"
        aria-hidden={!live()}
        inert={!live() || resumeTarget() !== null}
        style={{
          "touch-action": "none",
          opacity: visible() && !(live() && resumeTarget() !== null) ? "1" : "0",
          // 预览纸张遮住旧正文；显式层级不依赖 keyed DOM 重排后的兄弟顺序。
          "z-index": first === pagePreviewIndex() ? "1" : "0",
          "pointer-events": live() ? "auto" : "none",
        }}
      >
        <div
          class="mx-auto flex h-full flex-col"
          style={{
            width: `${blockWidth()}px`,
            ...asCss(readingBaseStyle(layout()!)),
          }}
        >
          <div style={{ height: `${readerTopPad()}px`, "flex": "none" }} />
          <div
            ref={columns}
            class="relative flex w-full flex-none"
            style={{
              height: `${layout()!.pageHeight}px`,
              gap: `${geometry()!.gap}px`,
              // 仅让段末图标绘入横向留白，正文仍按单页高度裁切。
              "clip-path": "inset(0 -28px 0 0)",
            }}
          >
            <For each={visiblePages()}>
              {(pageFragments) => (
                <div
                  class="relative flex-none"
                  style={{ width: `${layout()!.textWidth}px` }}
                >
                  <For each={pageFragments}>
                    {(fragment) => (
                      <PagedFragment
                        fragment={fragment}
                        folded={fragment.kind === "p" && translation.canFold((rawAnnotationUnits()[fragment.unit] as { text?: string })?.text ?? "")}
                        onTranslate={openParagraphTranslation}
                        annotated={fragment.kind === "p" && annotationUnits().has(fragment.unit)}
                        onAnnotation={(unit) => openAnnotation(unit, false)}
                        layout={layout()!}
                        marks={renderMarks()}
                        onImageRetry={retryReaderImage}
                        onImagePreview={openImagePreview}
                      />
                    )}
                  </For>
                </div>
              )}
            </For>
            {/* 双页排版的中缝线（不占布局宽度）：末屏只剩一页时照样画 ——
                右页是空白页，线标出两页的边界。正文按页槽左对齐（见上），
                所以这条线永远落在中缝里，不会压在字上 */}
            <Show when={pageColumns() > 1}>
              <span
                class="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border"
                aria-hidden="true"
              />
            </Show>
          </div>
          {/* 页号按**实际显示的页**居中：末屏只剩左页时，页号落在左页下方而不是整块中间 */}
          <div
            class="relative flex flex-none"
            style={{ height: `${bottomPadPaged()}px` }}
          >
            <div class="relative" style={{ width: `${visibleWidth()}px` }}>
              <Show
                when={
                  totalPages() > 1 &&
                  !menuOpen() &&
                  !jumpBackHint() &&
                  !currentStatusBarEnabled()
                }
              >
                <span
                  class="pointer-events-none absolute bottom-0 left-1/2 -translate-x-1/2 text-[10.5px] tracking-[0.08em] text-text-3 opacity-70 tabular-nums"
                  aria-hidden="true"
                >
                  {counter().from}
                  {counter().spread ? `–${counter().to}` : ""} /{" "}
                  {counter().total}
                </span>
              </Show>
            </div>
          </div>
        </div>
      </div>
    );
    // 引用随真实当前屏同步更新，选区和翻页命中同一个已保留的正文节点。
    createRenderEffect(() => {
      if (live()) {
        pageAnimRef = surface;
        colRef = columns;
      }
    });
    onCleanup(() => {
      if (pageAnimRef === surface) pageAnimRef = undefined;
      if (colRef === columns) colRef = undefined;
    });
    return spread;
  }

  /** 最后一章分页就绪后挂上完结页，供末屏向前翻时当作预览，也供已经翻到时显示。 */
  const bookEndMounted = createMemo(() => {
    if (!isPaged() || !layout()) return false;
    // 已经翻进来时保持挂载，避免正文被隐藏后又没有这一页。
    if (atBookEnd()) return true;
    const current = chapter();
    return !!current && isLastChapter() && totalPages() > 0 && chapterHasContent(current)
      && !remoteMissing() && !remoteBodyEmpty();
  });

  function renderBookEnd() {
    const live = () => atBookEnd();
    const visible = () => live() || pagePreviewIndex() === BOOK_END_PREVIEW;
    let surface!: HTMLDivElement;
    const page = (
      <div
        ref={surface}
        data-reader-book-end=""
        class="absolute inset-0 select-none overflow-hidden bg-bg"
        aria-hidden={!live()}
        inert={!live() || resumeTarget() !== null}
        style={{
          "touch-action": "none",
          opacity: visible() && !(live() && resumeTarget() !== null) ? "1" : "0",
          "z-index": pagePreviewIndex() === BOOK_END_PREVIEW ? "1" : "0",
          "pointer-events": live() ? "auto" : "none",
        }}
      >
        <div
          class="mx-auto flex h-full flex-col"
          style={{
            width: `${blockWidth()}px`,
            ...asCss(readingBaseStyle(layout()!)),
          }}
        >
          <div style={{ height: `${readerTopPad()}px`, flex: "none" }} />
          <div
            class="flex flex-none items-center justify-center"
            style={{ height: `${layout()!.pageHeight}px` }}
          >
            <BookEndNote />
          </div>
          <div class="flex-none" style={{ height: `${bottomPadPaged()}px` }} />
        </div>
      </div>
    );
    createRenderEffect(() => {
      if (live()) pageAnimRef = surface;
    });
    onCleanup(() => {
      if (pageAnimRef === surface) pageAnimRef = undefined;
    });
    return page;
  }

  function browseAdjacentChapter(direction: -1 | 1): void {
    if (direction < 0 ? isFirstChapter() : isLastChapter()) return;
    // 当前章还在取正文 / 排版 / 挂分片：这一次跨章先不处理，连点不会继续累加章节
    if (!adjacentChapterReady()) return;
    if (isPaged()) {
      // 上一章 / 下一章始终从章首读起，末页只属于回翻。
      goToChapter(chapterIdx() + direction, true);
    } else {
      browseChapterPending = true;
      setChapterIdx((index) => index + direction);
      setViewOffset(0);
    }
    cancelFollowIfActive();
    armFollowPageCheck();
  }

  const renderReaderActions = () => (
    <div class="flex flex-none items-center gap-1">
      <Show when={isRemoteBook()}>
        <button
          class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 transition-[background-color,scale,color] duration-150 hover:bg-surface-2 hover:text-text active:scale-[0.94] active:bg-surface-2"
          aria-label={t("reader.downloadTitle")}
          onClick={() => {
            // 上一次选过的范围不带进这一次（下载进行中则保留，与进度显示一致）
            if (!remoteDownloading()) setDownloadRange(null);
            setRangePick(null);
            setDownloadOpen(true);
            setMenuOpen(false);
          }}
        >
          <DownloadIcon size={21} />
        </button>
      </Show>
      <button
        class="grid h-10 w-10 flex-none place-items-center rounded-xl transition-[background-color,scale] duration-150 hover:bg-surface-2 active:scale-[0.94] active:bg-surface-2"
        classList={{
          "text-accent": bmPanelOpen(),
          "text-text-2": !bmPanelOpen(),
        }}
        aria-label={t("reader.bookmarks")}
        aria-pressed={bmPanelOpen()}
        onClick={() => setBmPanelOpen((open) => !open)}
      >
        <BookmarkIcon
          size={21}
          filled={bmPanelOpen()}
        />
      </button>
      <button
        class="grid h-10 w-10 flex-none place-items-center rounded-xl transition-[background-color,scale] duration-150 hover:bg-surface-2 active:scale-[0.94] active:bg-surface-2"
        classList={{
          "text-accent": ttsActive(),
          "text-text-2": !ttsActive(),
        }}
        aria-label={ttsActive() ? t("reader.ttsStop") : t("reader.ttsListen")}
        aria-pressed={ttsActive()}
        onClick={() => {
          if (ttsActive()) {
            ttsPlayer.stop();
            return;
          }
          claimTtsBook(bookId());
          setMenuOpen(false);
          setTocOpen(false);
          setBmPanelOpen(false);
          ttsPlayer.start();
        }}
      >
        <HeadphonesIcon size={21} />
      </button>
      <button
        class="grid h-10 w-10 flex-none place-items-center rounded-xl transition-[background-color,scale] duration-150 hover:bg-surface-2 active:scale-[0.94] active:bg-surface-2"
        classList={{
          "text-accent": readerSettingsOpen(),
          "text-text-2": !readerSettingsOpen(),
        }}
        aria-label={t("reader.readingSettings")}
        aria-pressed={readerSettingsOpen()}
        onClick={() => setReaderSettingsOpen(true)}
      >
        <SettingsIcon size={21} />
      </button>
    </div>
  );
  const renderTtsControls = () => (
    <Show
      when={
        ttsActive() &&
        !tocOpen() &&
        !bmPanelOpen() &&
        !searchSession()
      }
    >
      <div
        class="flex items-center gap-2 px-3 pb-1.5 pt-2"
        classList={{ "mx-auto w-full max-w-[520px]": isDesktopShell() }}
      >
        <Show when={!followEnabled()}>
          <button
            data-reader-ui
            class="flex flex-none cursor-pointer items-center gap-1.5 rounded-full border border-accent/50 bg-accent-weak py-[7px] pl-3 pr-3.5 text-[12px] font-semibold text-accent transition-[scale] duration-100 active:scale-[0.96]"
            aria-label={t("reader.resumeFollow")}
            onClick={resumeFollow}
          >
            <FollowBackIcon size={15} />
            {t("reader.resumeFollow")}
          </button>
        </Show>
        <div class="flex min-w-0 flex-1 justify-end">
          <TtsBubble
            status={ttsPlayer.status}
            rate={ttsPlayer.rate}
            voiceLabel={() => ttsPlayer.voiceName()}
            error={ttsPlayer.error}
            onPrev={() => ttsPlayer.prev()}
            onNext={() => ttsPlayer.next()}
            onToggle={() => ttsPlayer.togglePlay()}
            onOpenSettings={() => {
              // 打开听书面板视同进入听书：此后按需预热
              armTtsWarmup();
              setTtsSettingsOpen(true);
            }}
          />
        </div>
      </div>
    </Show>
  );
  registerPageTitle({
    get title() { return translatedBookTitle(); },
    onBack: goBack,
    get afterTitle() {
      return <Show when={book()}>
        <button type="button" class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 hover:bg-surface-2" title={t("book.detail.title")} aria-label={t("book.detail.title")} onClick={toBookDetailPage}>
          <BookInfoIcon size={21} />
        </button>
      </Show>;
    },
    get right() {
      return <Show when={book()}>
        {renderReaderActions()}
        <button type="button" class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 hover:bg-surface-2" title={t("reader.toc")} aria-label={t("reader.toc")} aria-pressed={tocOpen()} onClick={() => setTocOpen(open => !open)}>
          <ListIcon size={21} />
        </button>
      </Show>;
    },
  });

  return (
    <div
      ref={frameRef}
      class="relative flex h-full min-h-0 flex-col overflow-hidden bg-bg"
    >
      <Show when={usesWindowPageTitle() && searchSession()}>
        <div ref={desktopSearchRef} class="flex-none">
          <ReaderDesktopSearch
            chapter={currentSearchHit()?.chapterTitle ?? ""} term={searchSession()?.term ?? ""}
            index={searchHitIndex()} total={searchHitTotal()}
            onResults={returnToSearchResults} onRestore={restorePreSearch}
            onStep={stepSearchHit} onClose={exitSearchMode}
          />
        </div>
      </Show>
      {/* 门闩：进入阅读页后按需物化当前书全文（元数据不含正文）；缺失给「不存在」页 */}
      <Show
        when={book() && contentLoad() === "ready"}
        fallback={
          contentLoad() === "missing" ? (
            <div class="flex flex-1 flex-col items-center justify-center gap-4 text-sm text-text-2">
              <p>{t("reader.bookMissing")}</p>
              <button
                class="inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-[22px] py-[11px] text-sm font-semibold text-on-accent shadow-lg shadow-accent/30 transition-[scale,opacity] duration-100 active:scale-[0.97] active:opacity-90"
                onClick={goBack}
              >
                {t("reader.backToShelf")}
              </button>
            </div>
          ) : (
            <LoadingScreen label={t("reader.loadingBook")} />
          )
        }
      >
        <Show
          when={book()}
          fallback={
            <div class="flex flex-1 flex-col items-center justify-center gap-4 text-sm text-text-2">
              <p>{t("reader.bookMissing")}</p>
              <button
                class="inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-[22px] py-[11px] text-sm font-semibold text-on-accent shadow-lg shadow-accent/30 transition-[scale,opacity] duration-100 active:scale-[0.97] active:opacity-90"
                onClick={goBack}
              >
                {t("reader.backToShelf")}
              </button>
            </div>
          }
        >
          <div
            ref={areaRef}
            class="relative min-h-0 flex-1 overflow-hidden [-webkit-touch-callout:none]"
            // 注释表单聚焦时只滚动抽屉内容，避免浏览器挪动被裁切的阅读区。
            style={{ overflow: (annotationTarget() || chapterEditTarget()) ? "clip" : undefined }}
            onPointerDown={onSurfacePointerDown}
            onPointerUp={onSurfacePointerUp}
            onPointerMove={onSurfacePointerMove}
            onPointerCancel={onSurfacePointerCancel}
            onLostPointerCapture={(e) => { if (e.target === areaRef) onSurfacePointerCancel(e); }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {/* 正文（分页 / 滚动） */}
            <Show
              when={layout() && chapter()}
              fallback={
                <LoadingScreen
                  label={isPaged() ? t("reader.typesetting") : t("reader.loadingBook")}
                />
              }
            >
              <Show
                when={!isPaged()}
                fallback={
                  /* 分页模式：左右翻页视图（select-none：由自绘选区接管文本选取）。
                     宽窗口下一屏并排两页（见 lib/readerLayout.ts）：块内按列宽排字，
                     中缝由 flex 的 gap 给出，末屏只剩一页时居中。 */
                  <>
                    <For each={mountedSpreads()}>
                      {(first) => renderPagedSpread(first)}
                    </For>
                    <Show when={bookEndMounted()}>{renderBookEnd()}</Show>
                  </>
                }
              >
                {/* 恢复期间用透明度隐藏：避免同步重挂的文字节点残留继承的 visibility:hidden。
                    滚动模式整章上下滚动，始终单栏；宽窗口下正文列居中限宽。 */}
                <div
                  ref={scrollRef}
                  onScroll={onScrollBody}
                  class="absolute inset-0 overflow-y-auto overscroll-contain scrollbar-none"
                  classList={{ "opacity-0": resumeTarget() !== null }}
                  inert={resumeTarget() !== null}
                  style={{
                    padding: `${readerTopPad()}px ${READER_PAGE_PAD_X}px ${bottomPadScroll()}px`,
                  }}
                >
                  <div
                    class="mx-auto"
                    style={{
                      width: `${flowWidth()}px`,
                      ...asCss(readingBaseStyle(layout()!)),
                    }}
                  >
                    <TitleBlock
                      layout={layout()!}
                      title={chapter()!.title}
                      author={
                        isFallbackBookAuthor(book()!.author)
                          ? null
                          : t("reader.authorSuffix", { author: book()!.author })
                      }
                    />
                    <For each={displayUnits().slice(0, scrollShown())}>
                      {(block, idx) => (
                        <ScrollBlock
                          layout={layout()!}
                          block={block}
                          folded={block.kind === "p" && translation.canFold((rawAnnotationUnits()[idx()] as { text?: string })?.text ?? "")}
                          onTranslate={openParagraphTranslation}
                          annotated={annotationUnits().has(idx())}
                          onAnnotation={(unit) => openAnnotation(unit, false)}
                          unit={idx()}
                          marks={renderMarks()}
                          onImageRetry={retryReaderImage}
                          onImagePreview={openImagePreview}
                        />
                      )}
                    </For>
                    <Show
                      when={
                        isLastChapter() &&
                        chapterHasContent(chapter()!) &&
                        scrollShown() >= displayUnits().length &&
                        !remoteMissing() &&
                        !remoteBodyEmpty()
                      }
                    >
                      {/* 贴在正文后面偏上，避免按页下滚时把句子翻出屏幕 */}
                      <div class="flex flex-col items-center px-6 pb-24 pt-[18vh] text-center">
                        <BookEndNote />
                      </div>
                    </Show>
                  </div>
                </div>
              </Show>
            </Show>

            {/* 大章节加载中：先给“正在加载”，避免长时间空白 / 页面无响应。
                分页模式 = 分片排版未就绪；滚动模式 = 精确恢复目标分片尚未挂载。
                覆盖层只盖住未就绪的正文，不吞手势：正文没就绪时自绘选区引擎本就停用
                （selEngineUsable），点按照常冒泡到阅读区，点中间即可呼出菜单 */}
            <Show
              when={
                (isPaged() && pagedBusy() && !paged()) ||
                (!isPaged() && scrollResumePending())
              }
            >
              <div class="absolute inset-0 z-[16] bg-bg">
                <LoadingScreen
                  label={
                    imageWaitProgress()
                      ? t("reader.fetchingImages", {
                          settled: imageWaitProgress()!.settled,
                          total: imageWaitProgress()!.total,
                        })
                      : t("reader.loading")
                  }
                />
              </div>
            </Show>

            {/* 在线书正文缺失：获取章节 gate（正文就绪前不翻页，但**不挡呼出菜单**：
                在线书抓正文往往要等几秒，等待期间仍需呼出菜单去看目录 / 下载 / 设置或返回） */}
            <Show when={remoteMissing()}>
              <div
                class="absolute inset-0 z-[18] grid place-items-center px-8"
                style={{ background: "var(--bg)" }}
                role="alert"
              >
                <div class="flex w-full max-w-[300px] flex-col items-center gap-3 text-center">
                  <Show
                    when={remoteGateFailed() || remoteRun().cancelled}
                    fallback={
                      <>
                        <span class="grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-accent">
                          <RefreshIcon size={22} class="animate-spin [animation-duration:1.2s]" />
                        </span>
                        <p class="text-[14px] font-semibold text-text-2">
                          {t("reader.fetchingChapter")}
                        </p>
                        <p class="text-[12px] leading-[1.6] text-text-3">
                          <Show when={remoteRun().total > 0}>
                            {remoteRun().phase === "download"
                              ? t("reader.phaseDownload")
                              : t("reader.phaseWindow")}{" "}
                            {remoteRun().done} / {remoteRun().total}
                            <br />
                          </Show>
                          {t("reader.cachedChaptersReadable")}
                        </p>
                      </>
                    }
                  >
                    <p class="text-[14px] font-semibold text-text-2">
                      {remoteRun().cancelled
                        ? t("reader.fetchCancelled")
                        : t("reader.fetchFailed")}
                    </p>
                    <p class="max-h-24 w-full overflow-y-auto break-all rounded-[10px] bg-danger-weak px-3 py-2 text-[11.5px] leading-[1.5] text-danger">
                      {remoteGateFailedText()}
                    </p>
                    <div class="mt-1 flex w-full items-center justify-center gap-3">
                      <button
                        class="rounded-xl bg-surface-2 px-4 py-2.5 text-[13px] font-semibold text-text-2 active:scale-[0.97]"
                        onClick={() => {
                          cancelOnlineRun(bookId());
                          goBack();
                        }}
                      >
                        {t("reader.backToShelf")}
                      </button>
                      <button
                        class="rounded-xl bg-accent px-4 py-2.5 text-[13px] font-semibold text-on-accent active:scale-[0.97]"
                        onClick={() => {
                          void ensureReadingWindow(bookId(), chapterIdx());
                        }}
                      >
                        {t("reader.retryFetch")}
                      </button>
                    </div>
                  </Show>
                </div>
              </div>
            </Show>

            {/* 在线书正文为空：已获取但无正文，提示并提供重新加载 / 下一章（同样不挡呼出菜单） */}
            <Show when={remoteBodyEmpty()}>
              <div
                class="absolute inset-0 z-[18] grid place-items-center px-8"
                style={{ background: "var(--bg)" }}
                role="alert"
              >
                <div class="flex w-full max-w-[300px] flex-col items-center gap-3 text-center">
                  <span class="grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-text-3">
                    <FileTextIcon size={22} />
                  </span>
                  <p class="text-[14px] font-semibold text-text-2">
                    {t("reader.chapterEmpty")}
                  </p>
                  <p class="text-[12px] leading-[1.6] text-text-3">
                    {t("reader.chapterEmptyHint")}
                  </p>
                  <div class="mt-1 flex w-full items-center justify-center gap-3">
                    <Show
                      when={!isLastChapter()}
                      fallback={
                        <button
                          class="rounded-xl bg-surface-2 px-4 py-2.5 text-[13px] font-semibold text-text-2 active:scale-[0.97]"
                          onClick={() => {
                            cancelOnlineRun(bookId());
                            goBack();
                          }}
                        >
                          {t("reader.backToShelf")}
                        </button>
                      }
                    >
                      <button
                        class="rounded-xl bg-surface-2 px-4 py-2.5 text-[13px] font-semibold text-text-2 active:scale-[0.97]"
                        onClick={() => {
                          goToChapter(chapterIdx() + 1);
                          cancelFollowIfActive();
                          armFollowPageCheck();
                        }}
                      >
                        {t("reader.nextChapter")}
                      </button>
                    </Show>
                    <button
                      class="rounded-xl bg-accent px-4 py-2.5 text-[13px] font-semibold text-on-accent active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50"
                      disabled={remoteReloading()}
                      onClick={() => {
                        void reloadCurrentChapter();
                      }}
                    >
                      {remoteReloading()
                        ? t("reader.reloadingChapter")
                        : t("reader.reloadChapter")}
                    </button>
                  </div>
                </div>
              </div>
            </Show>

            {/* 「重新加载本章」进行中：覆盖层盖住正文（旧正文已作废），禁止翻页 / 呼出菜单，
                给出进度反馈与取消入口；失败时由 reloadCurrentChapter 回退原进度并提示 */}
            <Show when={remoteReloading()}>
              <div
                data-reader-ui
                class="absolute inset-0 z-[30] flex flex-col items-center justify-center gap-4 px-8 text-center"
                style={{ background: "var(--bg)" }}
                role="status"
                aria-live="polite"
              >
                <span class="grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-accent">
                  <RefreshIcon size={22} class="animate-spin [animation-duration:1.2s]" />
                </span>
                <div class="flex flex-col gap-1.5">
                  <p class="text-[14px] font-semibold text-text-2">
                    {t("reader.reloadingChapterOverlay")}
                  </p>
                  <p class="text-[12px] leading-[1.6] text-text-3">
                    {t("reader.reloadChapterHint")}
                  </p>
                </div>
                <button
                  type="button"
                  class="rounded-xl bg-surface-2 px-4 py-2.5 text-[13px] font-semibold text-text-2 active:scale-[0.97]"
                  onClick={() => cancelChapterReload(bookId())}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </Show>

            {/* 分页自绘选区手柄：跨页连选时拖住端点继续翻页扩选 */}
            <Show when={isPaged() && selSpan() && selHandles()}>
              <div class="pointer-events-none absolute inset-0 z-[26]" aria-hidden="true">
                <Show when={selHandles()?.lo}>
                  {(p) => (
                    <button
                      type="button"
                      tabIndex={-1}
                      data-reader-ui
                      aria-label={t("reader.adjustSelectionStart")}
                      class="pointer-events-auto absolute grid h-6 w-6 cursor-pointer -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full"
                      style={{ top: `${p().y}px`, left: `${p().x}px`, "touch-action": "none" }}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        beginHandleDrag("lo", e);
                      }}
                    >
                      <span
                        class="pointer-events-none absolute bottom-1/2 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-accent"
                        style={{ height: `${Math.max(0, p().y - p().top)}px` }}
                      />
                      <span class="relative block h-4 w-4 rounded-full border-2 border-white bg-accent shadow-[0_1px_6px_rgb(0_0_0/0.35)]" />
                    </button>
                  )}
                </Show>
                <Show when={selHandles()?.hi}>
                  {(p) => (
                    <button
                      type="button"
                      tabIndex={-1}
                      data-reader-ui
                      aria-label={t("reader.adjustSelectionEnd")}
                      class="pointer-events-auto absolute grid h-6 w-6 cursor-pointer -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full"
                      style={{ top: `${p().y}px`, left: `${p().x}px`, "touch-action": "none" }}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        beginHandleDrag("hi", e);
                      }}
                    >
                      <span
                        class="pointer-events-none absolute bottom-1/2 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-accent"
                        style={{ height: `${Math.max(0, p().y - p().top)}px` }}
                      />
                      <span class="relative block h-4 w-4 rounded-full border-2 border-white bg-accent shadow-[0_1px_6px_rgb(0_0_0/0.35)]" />
                    </button>
                  )}
                </Show>
              </div>
            </Show>

            <Show when={autoPageEnabled()}>
              <div
                data-reader-ui
                class="absolute right-4 z-[25] flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-2 text-xs text-text-2 shadow-sm"
                style={{ top: `${safeInsets().top + 4}px` }}
              >
                <span role="status">
                  {autoPage.running()
                    ? t("readerChrome.autoPage.countdown", { seconds: autoPage.remainingSeconds() })
                    : t("readerChrome.autoPage.paused")}
                </span>
                <button type="button" class="text-accent" onClick={stopAutoPage}>
                  {t("readerChrome.autoPage.stop")}
                </button>
              </div>
            </Show>

            {/* 底部阅读状态栏：章节名 + 阅读进度（呼出菜单/抽屉时隐藏，避免遮挡） */}
            <Show when={statusShown()}>
              <div
                aria-hidden="true"
                class="pointer-events-none absolute inset-x-0 bottom-0 z-[15] select-none bg-gradient-to-t from-bg via-bg/45 to-transparent select-none"
              >
                <div
                  class="flex items-center justify-between gap-3 px-6 pt-2 text-[10.5px] leading-none text-text-3"
                  style={{ "padding-bottom": `${statusBarPadBottom()}px` }}
                >
                  <span class="min-w-0 flex-1 truncate">{chapter()!.title}</span>
                  <span class="flex-none whitespace-nowrap tabular-nums">
                    <Show
                      when={!atBookEnd()}
                      fallback={<span>{t("reader.bookFinished")}</span>}
                    >
                    <Show when={statusPercent() !== null}>
                      <span>{statusPercent()}%</span>
                    </Show>
                    <Show when={isPaged() && totalPages() > 1}>
                      <span>
                        {pageProgressText(
                          "reader.statusPageProgress",
                          "reader.statusPageRange",
                        )}
                      </span>
                    </Show>
                    </Show>
                  </span>
                </div>
              </div>
            </Show>

            {/* 定点跳转（目录 / 菜单进度条）后的「返回原进度」提示条：底部悬浮，5s 自动消失可关闭 */}
            <Show when={jumpBackHint()}>
              <div
                class="pointer-events-none absolute inset-x-0 z-[17] flex justify-center px-5"
                style={{ bottom: `${Math.max(safeInsets().bottom, 10) + 8}px` }}
              >
                <div
                  data-reader-ui
                  class="pointer-events-auto flex max-w-full items-center overflow-hidden rounded-full border border-border bg-surface shadow-[0_4px_18px_rgb(0_0_0/0.3)]"
                >
                  <button
                    type="button"
                    class="flex min-w-0 items-center gap-1.5 py-2 pl-4 pr-2.5 text-[13px] font-semibold text-text-2 transition-[opacity] duration-100 active:opacity-75"
                    aria-label={t("reader.restoreProgress")}
                    onClick={restoreJumpOrigin}
                  >
                    <RestoreBackIcon size={15} class="flex-none text-accent" />
                    <span class="truncate">{t("reader.restoreProgress")}</span>
                  </button>
                  <button
                    type="button"
                    class="grid h-9 w-9 flex-none place-items-center rounded-full text-text-3 transition-[background-color,color] duration-100 active:bg-surface-2 active:text-text-2"
                    aria-label={t("reader.closeRestoreHint")}
                    onClick={dismissJumpBack}
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              </div>
            </Show>

            <Show when={!usesWindowPageTitle()}>
            {/* 顶部工具栏（菜单呼出后显示） */}
            <header
              ref={headerRef}
              data-reader-ui
              class="absolute inset-x-0 top-0 z-30 select-none border-b border-border bg-topbar-bg backdrop-blur-[14px] transition-transform duration-200"
              classList={{
                "-translate-y-full": !menuOpen(),
                "translate-y-0": menuOpen(),
              }}
              style={{ "pointer-events": menuOpen() ? "auto" : "none" }}
              aria-hidden={!menuOpen()}
            >
              <div
                class="flex items-center gap-1.5 px-3 pb-2 select-none"
                style={{ "padding-top": `${topbarPadTop()}px` }}
              >
                {/* 搜索模式：顶部显示当前命中章节，点章节名返回搜索结果列表 */}
                <Show
                  when={!searchSession()}
                  fallback={
                    <>
                      <div class="h-10 w-10 flex-none" />
                      <button
                        type="button"
                        aria-label={t("reader.backToSearchResults")}
                        class="flex min-w-0 flex-1 flex-col items-center gap-[1px]"
                        onClick={returnToSearchResults}
                      >
                        <span class="max-w-full truncate text-[10.5px] text-text-3">
                          {t("reader.searchingTerm", {
                            term: searchSession()?.term ?? "",
                          })}
                        </span>
                        <span class="flex max-w-full items-center gap-1 text-[14.5px] font-semibold text-accent">
                          <span class="min-w-0 truncate">
                            {currentSearchHit()?.chapterTitle ?? ""}
                          </span>
                          <ChevronRightIcon
                            size={15}
                            class="flex-none opacity-70"
                          />
                        </span>
                      </button>
                      <div class="h-10 w-10 flex-none" />
                    </>
                  }
                >
                <button
                  class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 transition-[background-color,scale,color] duration-150 hover:bg-surface-2 hover:text-text active:scale-[0.94] active:bg-surface-2"
                  aria-label={t("common.back")}
                  onClick={goBack}
                >
                  <ChevronLeftIcon />
                </button>
                <div class="flex min-w-0 flex-1 flex-col items-center gap-[1px]">
                  <span class="max-w-full truncate text-[14.5px] font-semibold" onClick={toBookDetailPage}>
                    {translatedBookTitle()}
                  </span>
                  <span class="max-w-full truncate text-[10.5px] text-text-3">
                    {chapter() ? `${chapter()!.cid} · ${chapter()!.title}` : ""}
                  </span>
                </div>
                {renderReaderActions()}
                </Show>
              </div>

              {/* 在线书：当前章的原始网页（点地址用应用内 WebView 看，右侧按钮交给浏览器） */}
              <Show when={chapterWebUrl()}>
                <div class="flex items-center gap-1 border-t border-border px-3">
                  <button
                    type="button"
                    class="min-w-0 flex-1 truncate py-1.5 text-left text-[11px] leading-5 text-text-3 transition-colors duration-150 hover:text-text-2"
                    title={chapterWebUrl()}
                    aria-label={t("reader.chapterWebviewOpen")}
                    onClick={openChapterWebview}
                  >
                    {chapterWebUrl()}
                  </button>
                  <button
                    type="button"
                    class="grid h-8 w-8 flex-none place-items-center rounded-lg text-text-3 transition-[background-color,color] duration-150 hover:bg-surface-2 hover:text-text active:bg-surface-2"
                    aria-label={t("reader.chapterBrowserOpen")}
                    onClick={openChapterInBrowser}
                  >
                    <BrowserIcon size={17} />
                  </button>
                </div>
              </Show>
            </header>

            {/* 底部菜单栏 + 听书悬浮球（固定在菜单栏上方，随菜单一同滑入/滑出） */}
            <div
              ref={bottomBarRef}
              class="absolute inset-x-0 bottom-0 z-30 transition-transform duration-200 select-none"
              classList={{
                "translate-y-full": !menuOpen(),
                "translate-y-0": menuOpen(),
              }}
              style={{ "pointer-events": menuOpen() ? "auto" : "none" }}
              aria-hidden={!menuOpen()}
            >
              {/* 听书悬浮球 + 返回跟读：停靠在底部菜单栏上方 */}
              {renderTtsControls()}

              {/* 章节页进度条（左右翻页模式）：悬浮在底部菜单上方，听书悬浮球之下。
                  拖动跳转到本章指定页，拖动中显示 x/y页 提示；可随「阅读设置」关闭 */}
              <Show
                when={
                  isPaged() &&
                  currentMenuSliderEnabled() &&
                  totalPages() > 1 &&
                  !searchSession()
                }
              >
                {/* 桌面端限宽：进度条横跨整个阅读列会拉得过长 */}
                <div classList={{ "mx-auto w-full max-w-[520px]": isDesktopShell() }}>
                  <MenuPageSlider
                    page={pageIdx()}
                    total={totalPages()}
                    onCommit={seekToPage}
                  />
                </div>
              </Show>

              <footer
                data-reader-ui
                class="select-none border-t border-border bg-surface"
              >
                {/* 桌面端限宽居中：菜单栏横跨整个阅读列，进度条与章节按钮跟着一起拉长会很难看；
                    手机端与窄窗口不设限，照旧铺满 */}
                <div
                  class="flex items-center gap-2 px-3.5 pt-2"
                  classList={{ "mx-auto w-full max-w-[520px]": isDesktopShell() }}
                  style={{ "padding-bottom": `${menuBarPadBottom()}px` }}
                >
                {/* 搜索模式：底部显示 返回原进度 / 上一条 / x/y / 下一条 / 关闭 */}
                <Show
                  when={!searchSession()}
                  fallback={
                    <>
                      <div class="flex w-full items-center gap-1">
                        <button
                          class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 transition-[background-color,scale,color] duration-150 hover:bg-surface-2 hover:text-text active:scale-[0.94] active:bg-surface-2"
                          aria-label={t("reader.restorePreSearchPosition")}
                          onClick={restorePreSearch}
                        >
                          <RestoreBackIcon size={19} />
                        </button>
                        <div class="flex min-w-0 flex-1 items-center justify-center gap-1">
                          <button
                            class="inline-flex h-10 flex-none items-center justify-center gap-1 rounded-[10px] border border-border bg-bg px-2 text-[12.5px] text-text-2 transition-[scale,opacity] duration-100 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-30"
                            aria-label={t("reader.prevResult")}
                            disabled={searchHitIndex() <= 0}
                            onClick={() => stepSearchHit(-1)}
                          >
                            <ChevronLeftIcon size={15} />
                            {t("reader.prev")}
                          </button>
                          <span class="w-[3.6em] flex-none text-center text-[12.5px] font-semibold tabular-nums text-accent">
                            {searchHitIndex() + 1}/{searchHitTotal()}
                          </span>
                          <button
                            class="inline-flex h-10 flex-none items-center justify-center gap-1 rounded-[10px] border border-border bg-bg px-2 text-[12.5px] text-text-2 transition-[scale,opacity] duration-100 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-30"
                            aria-label={t("reader.nextResult")}
                            disabled={searchHitIndex() + 1 >= searchHitTotal()}
                            onClick={() => stepSearchHit(1)}
                          >
                            {t("reader.next")}
                            <ChevronRightIcon size={15} />
                          </button>
                        </div>
                        <button
                          class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 transition-[background-color,scale,color] duration-150 hover:bg-surface-2 hover:text-text active:scale-[0.94] active:bg-surface-2"
                          aria-label={t("reader.exitSearchMode")}
                          onClick={exitSearchMode}
                        >
                          <CloseIcon size={20} />
                        </button>
                      </div>
                    </>
                  }
                >
                <button
                  class="inline-flex flex-1 items-center justify-center gap-1.5 rounded-[10px] border border-border bg-bg px-0.5 py-[9px] text-[12.5px] text-text-2 transition-colors duration-150 hover:bg-surface-2 disabled:pointer-events-none disabled:opacity-30"
                  disabled={isFirstChapter()}
                  onClick={() => browseAdjacentChapter(-1)}
                >
                  <ChevronLeftIcon size={16} />
                  {t("reader.prevChapter")}
                </button>
                <button
                  class="inline-flex flex-[1.7] items-center justify-center gap-1.5 rounded-[10px] border border-transparent bg-accent px-0.5 py-[9px] text-[12.5px] font-semibold tabular-nums text-on-accent transition-opacity duration-150 hover:opacity-90"
                  onClick={() => setTocOpen(true)}
                >
                  <ListIcon size={17} />
                  <span class="truncate">
                    {t("reader.menuChapterProgress", {
                      index: chapterIdx() + 1,
                      total: chapterCount(),
                      count: chapterCount(),
                    })}
                    {isPaged() && totalPages() > 0 && !atBookEnd()
                      ? pageProgressText("reader.menuPageProgress", "reader.menuPageRange")
                      : ""}
                  </span>
                </button>
                <button
                  class="inline-flex flex-1 items-center justify-center gap-1.5 rounded-[10px] border border-border bg-bg px-0.5 py-[9px] text-[12.5px] text-text-2 transition-colors duration-150 hover:bg-surface-2 disabled:pointer-events-none disabled:opacity-30"
                  disabled={isLastChapter()}
                  onClick={() => browseAdjacentChapter(1)}
                >
                  {t("reader.nextChapter")}
                  <ChevronRightIcon size={16} />
                </button>
                </Show>
                </div>
              </footer>
            </div>

            </Show>
            <Show when={usesWindowPageTitle()}>
              <div class="pointer-events-none absolute bottom-8 right-3 z-30 max-w-[520px] [&>*]:pointer-events-auto">{renderTtsControls()}</div>
            </Show>

            {/* 目录：手机端是自下而上的抽屉，桌面端是贴右边缘滑出的侧栏
                （与「鼠标贴右边缘呼出目录」对应，见 lib/readerEdgeHover.ts） */}
            <Show when={tocOpen()}>
              <Drawer
                onClose={() => setTocOpen(false)}
                label={t("reader.toc")}
                position="absolute"
                layer={40}
                readerUi
                class="select-none"
                panelRef={(element) => (tocPanelRef = element)}
                placement={isDesktopShell() ? "right" : "bottom"}
              >
                <div class="flex flex-none items-center gap-2.5 border-b border-border px-4 py-3">
                  <span class="text-[15px] font-bold">{t("reader.toc")}</span>
                  <span class="flex-1 text-xs text-text-3">
                    {t("reader.chapterCount", { count: chapterCount() })}
                  </span>
                  <button
                    class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 transition-[background-color,scale,color] duration-150 hover:bg-surface-2 hover:text-text active:scale-[0.94] active:bg-surface-2"
                    aria-label={t("reader.searchBook")}
                    onClick={() => {
                      setTocOpen(false);
                      setMenuOpen(false);
                      setBookSearchOpen(true);
                    }}
                  >
                    <SearchIcon size={21} />
                  </button>
                  <button
                    class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 transition-[background-color,scale,color] duration-150 hover:bg-surface-2 hover:text-text active:scale-[0.94] active:bg-surface-2"
                    aria-label={t("reader.closeToc")}
                    onClick={() => setTocOpen(false)}
                  >
                    <CloseIcon />
                  </button>
                </div>
                <ScrollArea
                  class="min-h-0 flex-1"
                  contentClass="px-0 py-1 pb-3.5"
                  onEl={(el) => {
                    listRef = el;
                  }}
                >
                  <For each={book()!.chapters}>
                    {(item, idx) => {
                      const active = () => idx() === chapterIdx();
                      // 在线书：尚未缓存正文的章节在目录标“下载”，正在拉取的标“下载中”
                      const downloading = remotePendingSet()?.has(idx()) ?? false;
                      const needsDownload =
                        isRemoteBook() && !downloading && !chapterHasContent(item);
                      return (
                        <>
                          <Show when={item.volume && item.volume !== book()!.chapters[idx() - 1]?.volume}>
                            <div class="bg-surface-2 px-[18px] py-3 text-[13px] font-semibold text-text" role="heading" aria-level="3">
                              {item.volume}
                            </div>
                          </Show>
                          <button
                            class={`flex w-full items-center gap-3 px-[18px] py-[11px] text-left text-[13.5px] transition-colors hover:bg-surface-2 active:bg-surface-2 ${
                              active()
                                ? "bg-accent-weak font-semibold text-accent"
                                : "text-text-2"
                            }`}
                            data-current={active() ? "true" : undefined}
                            onClick={() => jumpFromToc(idx())}
                          >
                            <span
                              class={`w-12 flex-none text-[11px] tabular-nums ${
                                active() ? "text-accent" : "text-text-3"
                              }`}
                            >
                              {item.cid}
                            </span>
                            <span class="min-w-0 flex-1 truncate">{item.title}</span>
                            <span class="flex flex-none items-center gap-1.5">
                              <Show when={downloading}>
                                <span class="flex-none rounded-full border border-accent/50 px-2 py-0.5 text-[10px] text-accent">
                                  {t("reader.badgeDownloading")}
                                </span>
                              </Show>
                              <Show when={needsDownload}>
                                <span class="flex-none rounded-full bg-surface-2 px-2 py-0.5 text-[10px] text-text-3">
                                  {t("reader.badgeDownload")}
                                </span>
                              </Show>
                              <Show when={active()}>
                                <span class="rounded-full bg-accent px-2 py-0.5 text-[10px] text-on-accent">
                                  {t("reader.badgeCurrent")}
                                </span>
                              </Show>
                            </span>
                          </button>
                        </>
                      );
                    }}
                  </For>
                </ScrollArea>
                <Show when={usesWindowPageTitle()}>
                  <ReaderDesktopTocFooter
                    progress={t("reader.menuChapterProgress", { index: chapterIdx() + 1, total: chapterCount(), count: chapterCount() }) + (isPaged() && totalPages() > 0 && !atBookEnd() ? pageProgressText("reader.menuPageProgress", "reader.menuPageRange") : "")}
                    slider={isPaged() && currentMenuSliderEnabled() && totalPages() > 1 && !searchSession()}
                    page={pageIdx()} total={totalPages()} onSeek={seekToPage}
                    firstChapter={isFirstChapter()} lastChapter={isLastChapter()}
                    onPrevious={() => browseAdjacentChapter(-1)} onNext={() => browseAdjacentChapter(1)}
                    webUrl={chapterWebUrl()} onWebview={openChapterWebview} onBrowser={openChapterInBrowser}
                  />
                </Show>
              </Drawer>
            </Show>
            {/* 书签面板 */}
            <BookmarkPanel
              open={bmPanelOpen()}
              bookmarks={bookBookmarks()}
              currentCid={chapter()?.cid}
              currentIndex={chapterIdx()}
              transferBusy={bookmarkTransferBusy()}
              onClose={() => setBmPanelOpen(false)}
              onJump={jumpToBookmark}
              onDelete={(bookmark) => {
                // 面板里已经二次确认过，这里直接删，再给一条删掉的提示
                removeBookmark(bookmark.id);
                showToast(t("reader.bookmarkRemoved"));
              }}
              onExport={() => void exportBookmarksToFile()}
              onImport={() => void importBookmarksFromFile()}
            />

            <Show when={translationTarget()} keyed>{target => <TranslationPopup target={target} root={() => areaRef} insets={{ top: Math.max(safeInsets().top + 10,14), bottom: Math.max(safeInsets().bottom + 8,14) }} onClose={() => setTranslationTarget(null)} translate={signal => selectionTranslation(rawBook()!,rawAnnotationChapter()!,target.text,signal)} />}</Show>
            <Show when={translation.failure()}><button data-reader-ui class="absolute bottom-10 left-1/2 z-40 -translate-x-1/2 rounded-xl border border-border bg-surface px-4 py-2 text-[12px] text-accent shadow-md" onClick={() => translation.retry()}>{t("translation.failed")} · {t("translation.retry")}</button></Show>
            {/* 长按/拖选文本后的自定义菜单（搜索模式下让位给命中高亮） */}
            <SelectionMenu
              rootRef={() => isPaged() ? pageAnimRef : areaRef}
              insets={() => {
                const s = safeInsets();
                // 菜单条上下沿至少离屏幕边缘/刘海一个可见间距，避免贴到屏幕顶/底
                return {
                  top: Math.max(s.top + 10, 14),
                  bottom: Math.max(s.bottom + 8, 14),
                };
              }}
              active={() =>
                !!book() &&
                !!layout() &&
                !menuOpen() &&
                !tocOpen() &&
                !bmPanelOpen() &&
                !bookSearchOpen() &&
                !annotationTarget() && !chapterEditTarget() && !translationTarget() &&
                !replaceSheetOpen() &&
                !readerSettingsOpen() &&
                !imagePreview() &&
                !searchSession()
              }
              onTranslate={translation.settings().enabled ? translateSelection : undefined}
              onCopy={(text) => void handleCopyText(text)}
              onBookmark={(range) => handleBookmarkRange(range)}
              onSpeak={(range) => handleSpeakFromRange(range)}
              onBookmarkSpan={(lo, hi) => toggleBookmarkAtSpan(lo, hi)}
              onSpeakOffset={(start) => handleSpeakAtOffset(start)}
              onAnnotation={annotateSelection}
              onReplace={(text) => openReplaceFromSelection(text)}
              currentMark={(target) => currentMarkForSelection(target)}
              onApplyMark={(target, mark) => applyBookmarkAppearance(target, mark)}
              contextKey={() => `${bookId()}|${chapterCid()}`}
              custom={() => (isPaged() ? selMenu() : null)}
            />

            <Show when={annotationTarget()}>
              {(target) => <AnnotationSheet bookId={bookId()} target={target()} onClose={() => setAnnotationTarget(null)} />}
            </Show>

            {/* 听书设置（引擎 / 音色 / 自定义源 / 倍速 / 定时） */}
            <TtsSheet
              open={ttsSettingsOpen()}
              engine={ttsPlayer.engine}
              configId={ttsPlayer.configId}
              rate={ttsPlayer.rate}
              voiceId={ttsPlayer.voice}
              timerMode={ttsPlayer.timerMode}
              timerMinutes={ttsPlayer.timerMinutes}
              timerFinishChapter={ttsPlayer.timerFinishChapter}
              timerRemainSec={ttsPlayer.timerRemainSec}
              onEngine={(engine) => ttsPlayer.setEngine(engine)}
              onConfig={(configId) => ttsPlayer.setConfig(configId)}
              onRate={(rate) => ttsPlayer.setRate(rate)}
              onVoice={(voiceId) => ttsPlayer.setVoice(voiceId)}
              onTimer={(mode, minutes) => ttsPlayer.setTimer(mode, minutes)}
              onTimerFinishChapter={ttsPlayer.setTimerFinishChapter}
              prewarmText={prewarmText}
              onPrewarmBook={() => void runPrewarmBook()}
              onStop={() => ttsPlayer.stop()}
              onClose={() => setTtsSettingsOpen(false)}
            />

            {/* 阅读设置（底部状态栏显示与进度口径） */}
            <Show when={chapterEditTarget()}>
              {(target) => <ChapterEditSheet bookId={target().bookId} index={target().index} chapter={target().chapter}
                onClose={() => setChapterEditTarget(null)} onSaved={() => {
                  if (bookId() === target().bookId && chapter()?.cid === target().chapter.cid) {
                    setResumeTarget(null);
                    setAtBookEnd(false);
                    setPageIdx(0);
                    setViewOffset(0);
                    if (scrollRef) scrollRef.scrollTop = 0;
                  }
                  setChapterEditTarget(null);
                  showToast(t("readerChrome.edit.saved"));
                }} />}
            </Show>
            <ReaderSettingsSheet
              bookId={bookId()}
              open={readerSettingsOpen()}
              autoPageEnabled={autoPageEnabled()}
              onAutoPageChange={toggleAutoPage}
              onClose={() => setReaderSettingsOpen(false)}
              onOpenReplace={openReplaceManager}
              editBody={{
                disabled: contentLoad() !== "ready" || !chapter() || !chapterHasContent(chapter()!) || remoteReloading() || checkingUpdate(),
                onOpen: () => {
                  const original = localBookById(bookId())?.chapters[chapterIdx()];
                  if (!original || !chapterHasContent(original) || remoteReloading() || checkingUpdate()) return;
                  if (ttsHere()) ttsPlayer.stop();
                  setReaderSettingsOpen(false);
                  setMenuOpen(false);
                  setChapterEditTarget({ bookId: bookId(), index: chapterIdx(), chapter: original });
                },
              }}
              onlineReload={
                isRemoteBook()
                  ? {
                      disabled: remoteReloading(),
                      busy: remoteReloading(),
                      onReload: () => {
                        void reloadCurrentChapter();
                      },
                    }
                  : undefined
              }
              onlineUpdate={
                isRemoteBook()
                  ? {
                      disabled: checkingUpdate(),
                      busy: checkingUpdate(),
                      onCheck: () => {
                        void checkOnlineBookUpdate();
                      },
                    }
                  : undefined
              }
            />

            {/* 「重新加载本章」前：新正文可能使本章书签失效，询问是否继续 */}
            <Show when={reloadRisk()}>
              {(risk) => (
                <ReloadChapterRiskDialog
                  chapterTitle={chapter()?.title ?? t("reader.currentChapter")}
                  preview={risk()}
                  onCancel={() => settleReloadRisk(false)}
                  onProceed={() => settleReloadRisk(true)}
                />
              )}
            </Show>

            {/* 检查书籍更新：目录有删除 / 重排时确认，再执行增量更新 */}
            <Show when={updateConflict()}>
              {(conflict) => (
                <OnlineTocUpdateDialog
                  bookTitle={translatedBookTitle()}
                  summary={conflict().summary}
                  busy={updatingToc()}
                  onCancel={() => setUpdateConflict(null)}
                  onConfirm={() => void confirmTocUpdate()}
                />
              )}
            </Show>

            {/* 文本替换（列表 / 新建 / 编辑）。每次打开都重新挂载：
                从选区菜单进入时按 replaceSeed 直接进新建表单并预填查找框 */}
            <Show when={replaceSheetOpen()}>
              <ReplaceRulesSheet
                open
                bookId={bookId()}
                bookTitle={translatedBookTitle()}
                seedFind={replaceSeed()}
                onClose={() => {
                  setReplaceSheetOpen(false);
                  setReplaceSeed(null);
                }}
              />
            </Show>

            {/* 在线书：批量下载正文 */}
            <Show when={downloadOpen()}>
              {/* data-reader-ui：下载面板挂在阅读区内部，事件会冒泡到阅读区的
                  按下 / 抬手手势（点按分区翻页、横滑翻页）；不标记的话在面板上
                  点一下就会按点到的位置翻页 / 呼出菜单 */}
              <Drawer
                onClose={() => setDownloadOpen(false)}
                label={t("reader.downloadTitle")}
                layer={40}
                sizeClass="max-h-[70%]"
                readerUi
              >
                <div class="flex flex-none items-center gap-2.5 border-b border-border px-4 py-3">
                  <span class="text-[15px] font-bold">{t("reader.downloadTitle")}</span>
                  <span class="flex-1 text-xs text-text-3">
                    {t("reader.downloadSummary", {
                      total: book()!.chapters.length,
                      done: book()!.chapters.filter((c) => chapterHasContent(c)).length,
                      count: book()!.chapters.length,
                    })}
                  </span>
                  <button
                    class="grid h-10 w-10 flex-none place-items-center rounded-xl text-text-2 transition-[background-color,scale,color] duration-150 hover:bg-surface-2 hover:text-text active:scale-[0.94] active:bg-surface-2"
                    aria-label={t("common.close")}
                    onClick={() => setDownloadOpen(false)}
                  >
                    <CloseIcon />
                  </button>
                </div>
                <ScrollArea class="min-h-0 flex-1" contentClass="space-y-3 px-4 py-4">
                  <p class="text-[12px] leading-[1.7] text-text-3">
                    {t("reader.downloadHint", { window: LAZY_WINDOW })}{" "}
                    {t("reader.downloadConcurrencyHint")}
                  </p>
                  {/* 下载范围：默认全书，可只下第 x–y 章 */}
                  <div class="rounded-[12px] bg-surface-2 px-3.5 py-3">
                    <div class="flex items-center gap-2">
                      <span class="flex-1 text-[12px] font-semibold text-text-2">
                        {t("reader.downloadRangeLabel")}
                      </span>
                      <button
                        class="flex-none rounded-full px-2.5 py-1 text-[11.5px] transition-colors active:bg-surface disabled:opacity-40"
                        classList={{
                          "bg-accent-weak font-semibold text-accent": downloadRange() === null,
                          "text-text-3": downloadRange() !== null,
                        }}
                        disabled={remoteDownloading()}
                        onClick={() => setDownloadRange(null)}
                      >
                        {t("reader.wholeBook")}
                      </button>
                    </div>
                    <div class="mt-2 flex items-center gap-2">
                      <button
                        class="min-w-0 flex-1 rounded-[10px] bg-bg px-3 py-2 text-left transition-colors active:bg-surface disabled:opacity-50"
                        disabled={remoteDownloading()}
                        onClick={() => setRangePick("start")}
                      >
                        <span class="block text-[10.5px] text-text-3">
                          {t("reader.startChapter")}
                        </span>
                        <span class="block truncate text-[12.5px] text-text-2">
                          {endpointLabel(downloadBounds().start)}
                        </span>
                      </button>
                      <span class="flex-none text-[11px] text-text-3">
                        {t("reader.rangeTo")}
                      </span>
                      <button
                        class="min-w-0 flex-1 rounded-[10px] bg-bg px-3 py-2 text-left transition-colors active:bg-surface disabled:opacity-50"
                        disabled={remoteDownloading()}
                        onClick={() => setRangePick("end")}
                      >
                        <span class="block text-[10.5px] text-text-3">
                          {t("reader.endChapter")}
                        </span>
                        <span class="block truncate text-[12.5px] text-text-2">
                          {endpointLabel(downloadBounds().end)}
                        </span>
                      </button>
                    </div>
                    <p class="mt-2 text-[11px] text-text-3">
                      {t("reader.pendingInRange", { count: downloadPendingInRange() })}
                    </p>
                  </div>
                  <p class="text-[11.5px] leading-[1.6] text-text-3">
                    {t("reader.imageDownloadHint")}
                  </p>
                  <Show when={remoteFetching()}>
                    <div class="rounded-[12px] bg-surface-2 px-3.5 py-3">
                      <div class="flex items-center justify-between text-[12px]">
                        <span class="font-semibold text-text-2">
                          {remoteRun().phase === "window"
                            ? t("reader.phaseWindowBusy")
                            : remoteRun().phase === "images"
                              ? t("reader.phaseImages")
                              : t("reader.phaseDownloading")}
                        </span>
                        <span class="tabular-nums text-text-3">
                          {remoteRun().phase === "images"
                            ? `${remoteRun().images.done} / ${remoteRun().images.total}`
                            : `${remoteRun().done} / ${remoteRun().total}`}
                        </span>
                      </div>
                      <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-bg">
                        <div
                          class="h-full rounded-full bg-accent transition-[width] duration-150"
                          style={{
                            width: `${
                              remoteRun().phase === "images"
                                ? remoteRun().images.total > 0
                                  ? Math.min(
                                      100,
                                      (remoteRun().images.done / remoteRun().images.total) * 100,
                                    )
                                  : 0
                                : remoteRun().total > 0
                                  ? Math.min(100, (remoteRun().done / remoteRun().total) * 100)
                                  : 0
                            }%`,
                          }}
                        />
                      </div>
                      <Show when={remoteRun().failed.length > 0}>
                        <p class="mt-1.5 text-[11px] text-danger">
                          {t("reader.chaptersFailed", {
                            count: remoteRun().failed.length,
                          })}
                        </p>
                      </Show>
                      <Show when={remoteRun().images.failed > 0}>
                        <p class="mt-1.5 text-[11px] text-danger">
                          {t("reader.imagesFailedRetry", {
                            count: remoteRun().images.failed,
                          })}
                        </p>
                      </Show>
                    </div>
                  </Show>
                  <Show
                    when={
                      !remoteFetching() &&
                      (remoteRun().failed.length > 0 || remoteRun().images.failed > 0)
                    }
                  >
                    <p class="rounded-[10px] bg-danger-weak px-3 py-2 text-[11.5px] leading-[1.5] text-danger">
                      <Show when={remoteRun().failed.length > 0}>
                        {t("reader.chaptersNotDownloaded", {
                          count: remoteRun().failed.length,
                        })}
                      </Show>
                      <Show when={remoteRun().failed.length > 0 && remoteRun().images.failed > 0}>
                        {t("reader.listSeparator")}
                      </Show>
                      <Show when={remoteRun().images.failed > 0}>
                        {t("reader.imagesNotDownloaded", {
                          count: remoteRun().images.failed,
                        })}
                      </Show>
                    </p>
                  </Show>
                  <div class="flex gap-2.5 pt-0.5">
                    <Show when={remoteFetching()}>
                      <button
                        class="flex-1 rounded-xl bg-surface-2 px-4 py-2.5 text-[13.5px] font-semibold text-text-2 active:scale-[0.98]"
                        onClick={() => {
                          // 停止当前这一轮：批量下载与后台窗口预取各自独立取消
                          stopRemoteFetch();
                        }}
                      >
                        {t("reader.stopDownload")}
                      </button>
                    </Show>
                    <button
                      class="flex-1 rounded-xl bg-accent px-4 py-2.5 text-[13.5px] font-semibold text-on-accent shadow-lg shadow-accent/25 active:scale-[0.98]"
                      disabled={remoteDownloading()}
                      classList={{ "opacity-50": remoteDownloading() }}
                      onClick={() => {
                        void (async () => {
                          // 下载期间后台窗口预取会让位；这里拿到的是本轮结果（不受下一轮拉取影响）
                          const range = downloadRange() === null ? undefined : downloadBounds();
                          const summary = await downloadRemainingChapters(bookId(), range);
                          if (!summary || summary.cancelled) return;
                          const items = [
                            t("reader.textChapterCount", { count: summary.done }),
                            summary.images.total > 0
                              ? t("reader.imageCount", {
                                  count: summary.images.done - summary.images.failed,
                                })
                              : "",
                          ]
                            .filter(Boolean)
                            .join(t("reader.listSeparator"));
                          if (summary.done === 0 && summary.images.total === 0) {
                            showToast(
                              range
                                ? t("reader.downloadRangeDone", {
                                    range: chapterRangeLabel(range.start, range.end),
                                  })
                                : t("reader.downloadAllDone"),
                            );
                            return;
                          }
                          if (summary.failedChapters > 0 || summary.images.failed > 0) {
                            const failed = [
                              summary.failedChapters > 0
                                ? t("reader.chapterCountShort", {
                                    count: summary.failedChapters,
                                  })
                                : "",
                              summary.images.failed > 0
                                ? t("reader.imageCount", {
                                    count: summary.images.failed,
                                  })
                                : "",
                            ]
                              .filter(Boolean)
                              .join(t("reader.listSeparator"));
                            showToast(
                              t("reader.downloadDoneFailed", { items, failed }),
                              true,
                            );
                            return;
                          }
                          showToast(t("reader.downloadDoneCached", { items }));
                        })();
                      }}
                    >
                      {remoteDownloading()
                        ? t("reader.downloading")
                        : downloadRange() === null
                          ? t("reader.downloadRemaining")
                          : t("reader.downloadRangeButton", {
                              range: chapterRangeLabel(
                                downloadBounds().start,
                                downloadBounds().end,
                              ),
                            })}
                    </button>
                  </div>
                  <p class="pb-1 text-center text-[11px] text-text-3">
                    {t("reader.downloadStorageNote")}
                  </p>
                </ScrollArea>
              </Drawer>

              {/* 起始章 / 结束章选择（盖在下载面板之上，选完即收起） */}
              <Show when={rangePick()}>
                {(bound) => (
                  <ChapterRangeSheet
                    open
                    title={bound() === "start" ? t("reader.startChapter") : t("reader.endChapter")}
                    chapters={book()!.chapters}
                    value={bound() === "start" ? downloadBounds().start : downloadBounds().end}
                    min={bound() === "start" ? 0 : downloadBounds().start}
                    max={
                      bound() === "start"
                        ? downloadBounds().end
                        : Math.max(0, book()!.chapters.length - 1)
                    }
                    onSelect={(index) =>
                      setDownloadRange(
                        bound() === "start"
                          ? { start: index, end: downloadBounds().end }
                          : { start: downloadBounds().start, end: index },
                      )
                    }
                    onClose={() => setRangePick(null)}
                  />
                )}
              </Show>
            </Show>

            {/* 全书搜索（阅读器内抽屉，不产生路由历史；命中后进入搜索模式高亮逐条查看） */}
            <BookSearchPanel
              open={bookSearchOpen()}
              book={book()}
              activeIndex={searchSession() ? searchHitIndex() : null}
              focusInput={searchSession() ? false : undefined}
              onClose={() => setBookSearchOpen(false)}
              onOpenResult={openSearchResult}
            />

            {/* 正文插图放大预览：盖在阅读区之上，点按图片打开 */}
            <Show when={imagePreview()} keyed>
              {(target) => (
                <ReaderImagePreview
                  src={target.src}
                  alt={target.alt}
                  saving={imageSaving()}
                  onSave={() => void savePreviewImage()}
                  onClose={() => setImagePreview(null)}
                />
              )}
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}
