import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

// 提取 Reader 的相邻章节预排版函数，用可控的图片尺寸 / 分页任务验证顺序与取消。
const source = await readFile(new URL("../src/pages/Reader.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("Reader.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let preloadSource;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "preloadAdjacentChapters") {
    preloadSource = node.getText(ast);
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(preloadSource, "Reader 必须提供 preloadAdjacentChapters");

const { outputText } = ts.transpileModule(
  [
    "let adjacentPreloadToken = 0, adjacentPreloadTask = null;",
    preloadSource,
    "return { preloadAdjacentChapters, setToken: (value) => { adjacentPreloadToken = value; },",
    " token: () => adjacentPreloadToken, task: () => adjacentPreloadTask };",
  ].join("\n"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
);

const layout = { textWidth: 320, pageHeight: 540, fontSize: 17, paraSpacingEm: 0.6, imageCapHeight: 320 };
const pages = { pages: [[{ kind: "p", text: "正文" }]] };
const chapterHasContent = (chapter) =>
  (chapter.paragraphs?.length ?? 0) > 0 || chapter.blocks !== undefined;
const chapterUnits = (chapter) =>
  chapter.blocks?.length
    ? chapter.blocks
    : chapter.paragraphs.map((text) => ({ kind: "p", text }));
const logs = [];

function createRunner({ sizesDelay = false } = {}) {
  const starts = [];
  const sizeCalls = [];
  let releaseSizes;
  const deps = {
    chapterHasContent,
    chapterUnits,
    log: { debug: (message, ...rest) => logs.push([message, ...rest]) },
    buildChapterImageSizes: async (units) => {
      sizeCalls.push(units.length);
      if (sizesDelay) await new Promise((resolve) => (releaseSizes = resolve));
      return new Map();
    },
    startCachedChapterPagination: (chapter) => {
      starts.push(chapter.cid);
      return { promise: Promise.resolve(pages), cancel() {} };
    },
  };
  const api = new Function(...Object.keys(deps), outputText)(...Object.values(deps));
  return {
    ...api,
    starts,
    sizeCalls,
    releaseSizes: () => releaseSizes?.(),
    setToken: api.setToken,
  };
}

const book = {
  chapters: [
    { cid: "c0", title: "上", paragraphs: ["上章。"] },
    { cid: "c1", title: "中", paragraphs: ["中章。"] },
    { cid: "c2", title: "下", paragraphs: ["下章。"] },
  ],
};

// 下一章优先，随后上一章；版式 / 作者原样交给分页。
{
  const runner = createRunner();
  await runner.preloadAdjacentChapters(book, 1, layout, "作者", 0);
  assert.deepEqual(runner.starts, ["c2", "c0"], "先预排下一章，再预排上一章");
  assert.deepEqual(runner.sizeCalls, [1, 1]);
  assert.equal(runner.token(), 0);
  assert.equal(runner.task(), null, "预排版结束要释放任务引用");
  assert.equal(logs.length, 2, "每章预排版完成记一条 debug");
}

// 空正文 / 缺正文的相邻章跳过，不影响另一侧。
{
  const runner = createRunner();
  const sparse = {
    chapters: [
      { cid: "c0", title: "上", paragraphs: ["上章。"] },
      { cid: "c1", title: "中", paragraphs: ["中章。"] },
      { cid: "c2", title: "下", paragraphs: [], blocks: undefined },
    ],
  };
  await runner.preloadAdjacentChapters(sparse, 1, layout, null, 0);
  assert.deepEqual(runner.starts, ["c0"], "缺正文的下一章跳过，仍预排上一章");
}

// 书末没有下一章：只预排上一章。
{
  const runner = createRunner();
  await runner.preloadAdjacentChapters(book, 2, layout, null, 0);
  assert.deepEqual(runner.starts, ["c1"], "书末只预排上一章");
}

// 取消 token 变化后不再继续下一章（正在算的那章由调用方 cancel）。
{
  const runner = createRunner({ sizesDelay: true });
  const running = runner.preloadAdjacentChapters(book, 1, layout, null, 0);
  await Promise.resolve();
  assert.deepEqual(runner.sizeCalls, [1], "先算下一章图片尺寸");
  runner.setToken(1);
  runner.releaseSizes();
  await running;
  assert.deepEqual(runner.starts, [], "取消后不得再启动后续章节的预排版");
}

process.stdout.write("相邻章节预排版通过：顺序、跳过缺正文、书末边界与取消\n");
