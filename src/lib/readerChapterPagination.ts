/**
 * 阅读页的章节分页缓存：相邻章节预排版与「来回翻章」都复用同一份分页结果。
 *
 * 分页的输入只有章节正文、作者、版式与图片尺寸；把这些内容一起做指纹，
 * 任一输入变化（正文更新、字号 / 窗口变化、图片下载完成）都会得到新的键，
 * 旧结果自然失效，不会拿旧版式冒充新页。
 *
 * 这里只做「查缓存 / 算完写缓存」的薄封装，分页本身仍由 pagination.ts 的时间分片
 * 引擎执行；缓存条数有上限，避免大章节的页数组长期堆积。
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { LocalBookChapter } from "./booksTypes";
import {
  chapterUnits,
  startChapterPagination,
  type PaginateLayout,
  type PaginatedChapter,
  type PaginateTask,
} from "./pagination";

/** 最多保留最近用到的几章：当前章 + 相邻两章 + 来回翻章，足够覆盖阅读节奏 */
const PAGINATION_CACHE_LIMIT = 6;

const paginationCache = new Map<string, PaginatedChapter>();
const encoder = new TextEncoder();
const HASH_SEPARATOR = new Uint8Array([0]);

function putHash(hash: ReturnType<typeof sha256.create>, value: string | number): void {
  hash.update(encoder.encode(String(value)));
  hash.update(HASH_SEPARATOR);
}

/**
 * 章节正文指纹按章节对象记忆：书库更新会换新章节对象，同一对象的内容不会原地改写。
 * 相邻章节预排版会在每次翻页停稳后重试，没必要反复哈希整章文本。
 */
const chapterContentKeys = new WeakMap<LocalBookChapter, string>();

function chapterContentKey(chapter: LocalBookChapter): string {
  const cached = chapterContentKeys.get(chapter);
  if (cached) return cached;
  const hash = sha256.create();
  putHash(hash, chapter.cid);
  putHash(hash, chapter.title);
  for (const unit of chapterUnits(chapter)) {
    putHash(hash, unit.kind);
    if (unit.kind === "p") {
      putHash(hash, unit.text);
      const translation = unit.translation;
      putHash(hash, translation ? `${translation.only ? 1 : 0}:${translation.text}` : "\u0000none");
      for (const img of unit.imgs ?? []) {
        putHash(hash, img.at);
        putHash(hash, img.src);
        putHash(hash, img.remote ?? "");
        putHash(hash, img.local ?? "");
      }
      putHash(hash, "\u0000end-paragraph");
    } else if (unit.kind === "h") {
      putHash(hash, unit.level);
      putHash(hash, unit.text);
      putHash(hash, "\u0000end-heading");
    } else {
      putHash(hash, unit.src);
      putHash(hash, unit.alt ?? "");
      putHash(hash, unit.remote ?? "");
      putHash(hash, unit.local ?? "");
      putHash(hash, "\u0000end-image");
    }
  }
  const key = bytesToHex(hash.digest());
  chapterContentKeys.set(chapter, key);
  return key;
}

/**
 * 本章分页结果的身份：正文单元（含译文与图片锚点）、章名 / 作者、版式几何、
 * 本章图片尺寸都要一致，结果才能复用。图片按地址排序后写入，与 Map 的插入顺序无关。
 */
function paginationKey(
  chapter: LocalBookChapter,
  author: string | null,
  layout: PaginateLayout,
  imageSizes: ReadonlyMap<string, { w: number; h: number } | null>,
): string {
  const hash = sha256.create();
  putHash(hash, chapterContentKey(chapter));
  putHash(hash, author === null ? "\u0000null" : author);
  putHash(hash, layout.textWidth);
  putHash(hash, layout.pageHeight);
  putHash(hash, layout.fontSize);
  putHash(hash, layout.paraSpacingEm);
  putHash(hash, layout.imageCapHeight);
  const sizes = [...imageSizes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [key, size] of sizes) {
    putHash(hash, key);
    if (size && size.w > 0 && size.h > 0) {
      putHash(hash, size.w);
      putHash(hash, size.h);
    } else {
      putHash(hash, "\u0000missing-size");
    }
  }
  return bytesToHex(hash.digest());
}

/** 取缓存并把命中的条目挪到最近使用的位置 */
function readCache(key: string): PaginatedChapter | null {
  const cached = paginationCache.get(key);
  if (!cached) return null;
  paginationCache.delete(key);
  paginationCache.set(key, cached);
  return cached;
}

/** 写缓存并淘汰最久未使用的一章 */
function writeCache(key: string, result: PaginatedChapter): void {
  paginationCache.delete(key);
  paginationCache.set(key, result);
  while (paginationCache.size > PAGINATION_CACHE_LIMIT) {
    const oldest = paginationCache.keys().next().value;
    if (oldest === undefined) return;
    paginationCache.delete(oldest);
  }
}

/**
 * 带缓存的分页入口：
 * - 输入完全一致（当前章重新挂载、从相邻章翻回来、预排版已算好）→ 立刻返回结果，
 *   不再重建测量容器、不再逐段排版；
 * - 否则照常走 `startChapterPagination`，算完把结果写进缓存。
 *
 * 返回的任务与 `startChapterPagination` 同语义：取消后 promise 以 null 收尾，
 * 被取消的结果不写缓存。
 */
export function startCachedChapterPagination(
  chapter: LocalBookChapter,
  author: string | null,
  layout: PaginateLayout,
  imageSizes: ReadonlyMap<string, { w: number; h: number } | null>,
): PaginateTask {
  const key = paginationKey(chapter, author, layout, imageSizes);
  const cached = readCache(key);
  if (cached) {
    return {
      promise: Promise.resolve(cached),
      cancel() {},
    };
  }
  const task = startChapterPagination(chapter, author, layout, new Map(imageSizes));
  return {
    promise: task.promise.then((result) => {
      if (result) writeCache(key, result);
      return result;
    }),
    cancel() {
      task.cancel();
    },
  };
}

/** 离开阅读页时释放缓存：分页结果可能包含整章文本，不跨书 / 跨会话常驻 */
export function clearChapterPaginationCache(): void {
  paginationCache.clear();
}
