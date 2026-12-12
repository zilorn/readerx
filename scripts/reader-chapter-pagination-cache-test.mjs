import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

// 分页引擎换成可控桩：只验证缓存键与命中 / 失效，不依赖真实 DOM 测量。
async function load(path, deps) {
  const code = ts.transpileModule(await readFile(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => {
    assert.ok(name in deps, `Unexpected import ${name}`);
    return deps[name];
  }, exports);
  return exports;
}

const calls = [];
let cancelled = 0;
const paginationStub = {
  chapterUnits: (chapter) =>
    chapter.blocks?.length
      ? chapter.blocks
      : chapter.paragraphs.map((text) => ({ kind: "p", text })),
  startChapterPagination: (chapter, author, layout, imageSizes) => {
    const call = { chapter, author, layout, imageSizes, resolved: null, wasCancelled: false };
    call.promise = new Promise((resolve) => {
      call.resolve = (value) => {
        call.resolved = value;
        resolve(value);
      };
    });
    call.cancel = () => {
      call.wasCancelled = true;
      cancelled += 1;
      call.resolve(null);
    };
    calls.push(call);
    return call;
  },
};
const { startCachedChapterPagination, clearChapterPaginationCache } = await load(
  "../src/lib/readerChapterPagination.ts",
  {
    "./pagination": paginationStub,
    "@noble/hashes/sha2.js": { sha256 },
    "@noble/hashes/utils.js": { bytesToHex },
  },
);

const layout = {
  textWidth: 320,
  pageHeight: 540,
  fontSize: 17,
  paraSpacingEm: 0.6,
  imageCapHeight: 320,
};
const chapter = { cid: "c0001", title: "第一章", paragraphs: ["第一段。", "第二段。"] };
const sizesOf = (entries) => new Map(entries);
const baseSizes = sizesOf();
const resultA = { pages: [[{ kind: "p", text: "第一段。" }]] };

const first = startCachedChapterPagination(chapter, "作者", layout, baseSizes);
assert.equal(calls.length, 1, "首次分页要真正执行");
calls[0].resolve(resultA);
assert.equal(await first.promise, resultA);

const again = startCachedChapterPagination(chapter, "作者", layout, sizesOf([]));
assert.equal(calls.length, 1, "正文、版式与图片尺寸一致时必须命中缓存");
assert.equal(await again.promise, resultA, "命中的是同一份页数组");

const sameContentView = { cid: chapter.cid, title: chapter.title, paragraphs: [...chapter.paragraphs] };
await startCachedChapterPagination(sameContentView, "作者", layout, baseSizes);
assert.equal(calls.length, 1, "内容相同的不同章节视图（预排版原章 → 阅读显示副本）也要命中");

const changedLayout = startCachedChapterPagination(chapter, "作者", { ...layout, fontSize: 18 }, baseSizes);
assert.equal(calls.length, 2, "字号变化必须重新分页");
calls[1].resolve({ pages: [] });
await changedLayout;

const changedContent = startCachedChapterPagination(
  { ...chapter, paragraphs: ["第一段。", "改过的第二段。"] },
  "作者",
  { ...layout, fontSize: 18 },
  baseSizes,
);
assert.equal(calls.length, 3, "正文变化必须重新分页");
calls[2].resolve({ pages: [] });
await changedContent;

const imageSizesA = sizesOf([
  ["b-image", { w: 80, h: 60 }],
  ["a-image", null],
]);
const imageSizesB = sizesOf([
  ["a-image", null],
  ["b-image", { w: 80, h: 60 }],
]);
const withImages = { ...chapter, cid: "c0002", paragraphs: ["有图。"] };
const imagesFirst = startCachedChapterPagination(withImages, "作者", layout, imageSizesA);
assert.equal(calls.length, 4, "带图片尺寸的分页必须执行");
calls[3].resolve({ pages: [] });
await imagesFirst;
await startCachedChapterPagination(withImages, "作者", layout, imageSizesB);
assert.equal(calls.length, 4, "图片尺寸 Map 的插入顺序不能影响缓存键");

const changedSize = startCachedChapterPagination(
  withImages,
  "作者",
  layout,
  sizesOf([
    ["b-image", { w: 81, h: 60 }],
    ["a-image", null],
  ]),
);
assert.equal(calls.length, 5, "图片实际尺寸变化必须重新分页");
calls[4].resolve({ pages: [] });
await changedSize;

// 取消的分页不能写缓存。
const cancelledChapter = { cid: "c0003", title: "取消", paragraphs: ["取消。"] };
const cancelledTask = startCachedChapterPagination(cancelledChapter, "作者", layout, baseSizes);
assert.equal(calls.length, 6);
const cancelledCall = calls[5];
cancelledTask.cancel();
assert.equal(cancelledCall.wasCancelled, true, "取消要透传给真实分页任务");
assert.equal(await cancelledTask.promise, null);
await startCachedChapterPagination(cancelledChapter, "作者", layout, baseSizes);
assert.equal(calls.length, 7, "被取消的分页结果不能进入缓存");

// 缓存有上限：新条目写入后最久未用的旧条目会被淘汰。
for (let i = 0; i < 7; i++) {
  const target = { cid: `c10${i}`, title: `淘汰 ${i}`, paragraphs: [`第 ${i} 章。`] };
  const task = startCachedChapterPagination(target, "作者", layout, baseSizes);
  calls.at(-1).resolve({ pages: [] });
  await task;
}
const evictedCalls = calls.length;
await startCachedChapterPagination(cancelledChapter, "作者", layout, baseSizes);
assert.equal(calls.length, evictedCalls + 1, "最久未用的缓存条目应被淘汰");

clearChapterPaginationCache();
const afterClear = startCachedChapterPagination(cancelledChapter, "作者", layout, baseSizes);
assert.equal(calls.length, evictedCalls + 2, "离开阅读页清空缓存后必须重新分页");
calls.at(-1).resolve({ pages: [] });
await afterClear;

process.stdout.write(
  `章节分页缓存通过：命中、版式/正文/图片尺寸失效、取消、上限与清空（取消 ${cancelled} 次）\n`,
);
