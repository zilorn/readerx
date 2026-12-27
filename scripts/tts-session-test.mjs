import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as solid from "../node_modules/solid-js/dist/solid.js";

// 全局听书会话的生命周期回归：这里加载真实的 ttsSession / ttsPlayer，
// 只替换书库、在线补章、翻译、日志和音频设备，验证四件事：
// 1. 模块求值（createRoot 里构造播放器）不能抛异常——否则 App 启动即白屏；
// 2. 暂停后重开同一本书，初始章节恢复完成前不得重锚朗读位置；
// 3. 在线章节还没补齐时起播，换书后旧起播不能把新书读起来；
// 4. 离开阅读页后换书 / 关闭会话，把朗读位置写回上一本的阅读记录
//    （阅读页在场时不写；朗读位置落后于已有记录时不写）。

globalThis.window = globalThis;
globalThis.addEventListener ??= () => {};

const files = new Map();
function makeBook(id, chapters) {
  return {
    id,
    title: `书 ${id}`,
    author: "",
    chapters: chapters.map((paragraphs, index) => ({
      cid: `${id}-${index}`,
      title: `第 ${index + 1} 章`,
      paragraphs,
    })),
  };
}
const books = new Map([
  ["A", makeBook("A", [["A0。"], ["A1。"], ["A2。"], ["A3。"]])],
  ["B", makeBook("B", [["B0。"], ["B1。"]])],
  ["C", makeBook("C", [["C0a。", "C0b。", "C0c。"], ["C1a。", "C1b。"]])],
]);
books.get("A").online = true;

// 阅读记录写回的落点：updateReadingLocation 的调用都记在这里
const shelfUpdates = [];
const shelfMap = {};

const logs = [];
const logger = Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [
  level, (...args) => logs.push([level, ...args]),
]));
const spoken = [];
let engine = "native";

// 分句在 tts-segment 回归里单独覆盖；这里每段一句，便于断言播放位置。
function buildChapterSpeechItems(chapter) {
  const items = [];
  let offset = 0;
  for (const [unit, text] of (chapter.paragraphs ?? []).entries()) {
    const value = String(text ?? "");
    if (value) {
      items.push({
        unit,
        ls: 0,
        le: value.length,
        start: offset,
        end: offset + value.length,
        isTitle: false,
        text: value,
      });
    }
    offset += value.length + 1;
  }
  return items;
}

// 在线补章闸门：测试 3 用它把「起播等待正文」卡在半路。
let gateEntered = false;
let releaseGate = null;
let ensureWindow = async () => {
  gateEntered = true;
  await new Promise((resolve) => { releaseGate = resolve; });
};

const mocks = {
  "solid-js": solid,
  "./books": {
    bookMetaById: (id) => books.get(id),
    ensureLocalBookContent: async () => {},
    localBookById: (id) => books.get(id),
  },
  "./booksTypes": { isOnlineBook: (value) => !!value?.online },
  "./hanDisplay": { withHanBook: (value) => value, hanText: (value) => value },
  "./textReplacements": { withDisplayReplacements: (value) => value },
  "./online": {
    chapterHasContent: (chapter) =>
      Array.isArray(chapter?.paragraphs) && chapter.paragraphs.length > 0,
    ensureReadingWindow: (...args) => ensureWindow(...args),
    onlineChapterFailure: () => null,
    onlineRunBusy: () => true,
  },
  "./translation/engine": { selectionTranslation: async (_book, _chapter, text) => text },
  "./translation/core": { translationKey: () => "" },
  "./translation/settings": {
    effectiveTranslationSettings: () => ({ enabled: false, readingText: "original" }),
    translationBookState: () => undefined,
  },
  "./toast": { showToast: () => {} },
  "./i18n": { t: (key) => key },
  "./logger": { createLogger: () => logger },
  "./ttsSegment": { buildChapterSpeechItems, splitSpeechItemsAtPages: (items) => items },
  "./ttsSettings": {
    currentTtsPageSplit: () => false,
    currentTtsEngine: () => engine,
    currentTtsConfigId: () => "cfg-test",
    setActiveTtsConfig() {},
    currentTtsRate: () => 1,
    currentTtsVoice: () => "test-voice",
    ensureTtsPrefsLoaded: async () => {},
    httpTtsConfigured: () => false,
    setTtsEngine: (value) => { engine = value; },
    setTtsRate: () => {},
    setTtsVoice: () => {},
  },
  "./ttsEngine": {
    describeNativeError: String,
    ensureNativeVoiceSelected: async () => "test-voice",
    isNativeTtsAvailable: () => true,
    nativeVoiceName: () => "test-voice",
    speakNativeSentence: async (text) => { spoken.push(text); },
    stopNativeSpeech: async () => {},
    subscribeNativeSpeechEvents: async () => () => {},
  },
  "./httpTts": {
    httpHasRatePlaceholder: () => false,
    httpCacheFingerprint: () => "test",
    synthesizeHttpAudio: async () => { throw new Error("http engine not used"); },
  },
  "./webAudio": {
    createSourceNode: () => ({ start() {} }),
    decodeAudio: async (bytes) => bytes,
    pauseAudioContext: async () => {},
    resumeAudioContext: async () => {},
    stopSourceNode: () => {},
  },
  "./ttsDecodeGuide": { isLinuxDesktop: () => false },
  "./ttsService": { syncTtsForegroundService: () => {} },
  // 写回阅读记录用的镜像 / 定位工具：与分句桩同一套「段间 +1 字符」坐标
  "./bookmarks": {
    buildTextMirror: (units) => {
      const text = units.map((unit) => unit.text).join("\n");
      const unitStart = [];
      let offset = 0;
      for (const unit of units) {
        unitStart.push(offset);
        offset += unit.text.length + 1;
      }
      return { text, unitStart };
    },
  },
  "./pagination": {
    chapterUnits: (chapter) =>
      (chapter.paragraphs ?? []).map((text) => ({ kind: "p", text: String(text ?? "") })),
  },
  "./progress": {
    progressContextAt: (text, offset) => text.slice(offset, offset + 48),
    resolveReadingTarget: (book, loc) => {
      const chapterIndex = book.chapters.findIndex((chapter) => chapter.cid === loc.chapterCid);
      if (chapterIndex < 0) return null;
      return { chapterIndex, chapterCid: loc.chapterCid, charOffset: loc.charOffset ?? 0, certain: true };
    },
  },
  "./store": {
    shelfEntries: () => shelfMap,
    updateReadingLocation: (bookId, chapter, chapterCid, charOffset, context) => {
      shelfUpdates.push({ bookId, chapter, chapterCid, charOffset, context });
      shelfMap[bookId] = { bookId, chapter, chapterCid, charOffset, context, updatedAt: Date.now() };
    },
  },
};

function load(name) {
  if (mocks[name]) return mocks[name];
  if (files.has(name)) return files.get(name);
  const source = readFileSync(new URL(`../src/lib/${name.slice(2)}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  files.set(name, exports);
  new Function("require", "exports", outputText)(load, exports);
  return exports;
}

async function settle(check, label) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`未在预期时间内完成：${label}`);
}

// 1. 模块求值即构造会话：构造期不能读尚未赋值的播放器（App 启动白屏的根因）。
const session = load("./ttsSession");
const player = session.globalTtsPlayer();
assert.equal(player.status(), "stopped");
assert.equal(session.ttsSessionBookId(), null, "启动时不指向任何书");

let chapter = 0;
const binding = {
  bookId: "A",
  chapterIndex: () => chapter,
  navigateChapter: (index) => { chapter = index; },
  readingOffset: () => null,
  pageOffsets: async () => [],
};

// 先在 A 的第 2 章朗读，再暂停，得到「暂停在第 2 章」的会话。
session.claimTtsBook("A");
session.attachTtsReader(binding);
session.confirmTtsReaderView();
chapter = 2;
player.start();
await settle(() => player.status() === "playing" && player.focus()?.chapterIndex === 2, "A 第 2 章起播");
player.togglePlay();
await settle(() => player.status() === "paused", "暂停");

// 2. 离开阅读页后重开：挂载瞬间 chapterIdx 还是 0，恢复完成前不得重锚。
session.detachTtsReader("A");
assert.equal(player.focus()?.chapterIndex, 2, "离开阅读页保留暂停位置");
chapter = 0;
session.attachTtsReader(binding);
player.noteViewChapter(false); // 阅读页挂载时视图效果上报的暂态章节
await new Promise((resolve) => setTimeout(resolve, 60));
assert.equal(player.status(), "paused");
assert.equal(player.focus()?.chapterIndex, 2, "初始恢复完成前不能按暂态章节重锚");
player.noteViewChapter(false);
await new Promise((resolve) => setTimeout(resolve, 60));
assert.equal(player.focus()?.chapterIndex, 2, "重复上报同样不能重锚");
// 恢复落定：章节回到存档的第 2 章，此时才把视图交给会话。
chapter = 2;
session.confirmTtsReaderView();
player.noteViewChapter(false);
assert.equal(player.focus()?.chapterIndex, 2, "恢复落定后视图与朗读位置一致");
player.togglePlay();
await settle(() => player.status() === "playing", "从暂停位置继续");
assert.equal(player.focus()?.chapterIndex, 2, "继续后仍在第 2 章");
player.togglePlay();
await settle(() => player.status() === "paused", "再次暂停");
// 接管之后用户显式跳章仍要能把暂停中的朗读重锚过去。
chapter = 0;
player.noteViewChapter(false);
await settle(() => player.focus()?.chapterIndex === 0, "接管后的显式跳章正常重锚");
assert.equal(player.status(), "paused", "重锚不改变暂停状态");

// 3. 在线章节还没补齐时起播，换书后旧起播必须作废。
player.stop();
session.detachTtsReader("A");
books.get("A").chapters[0].paragraphs = [];
gateEntered = false;
releaseGate = null;
session.claimTtsBook("A");
session.attachTtsReader(binding);
session.confirmTtsReaderView();
chapter = 0;
player.start();
await settle(() => gateEntered, "等待在线章节补齐");
assert.equal(player.status(), "stopped", "补齐期间仍未起播");
// 换到 B（B 的正文已就绪），旧起播的 prepare 随后才返回。
session.claimTtsBook("B");
session.attachTtsReader({ ...binding, bookId: "B" });
session.confirmTtsReaderView();
books.get("A").chapters[0].paragraphs = ["A0。"];
releaseGate();
await new Promise((resolve) => setTimeout(resolve, 80));
assert.equal(session.ttsSessionBookId(), "B");
assert.equal(player.status(), "stopped", "旧书起播不能在换书后自己响起来");
assert.equal(player.focus(), null, "旧书起播不能把焦点落在新书");
// 新书的起播照常工作。
player.start();
await settle(() => player.status() === "playing", "B 起播");
assert.equal(player.focus()?.chapterIndex, 0);
assert.equal(spoken.at(-1), "B0。", "读的是 B 的正文");
player.stop();

// 4. 离开阅读页后换书：把上一本的朗读位置写回它的阅读记录。
session.detachTtsReader("B");
session.claimTtsBook("C");
let chapterC = 0;
session.attachTtsReader({
  bookId: "C",
  chapterIndex: () => chapterC,
  navigateChapter: (index) => { chapterC = index; },
  readingOffset: () => null,
  pageOffsets: async () => [],
});
session.confirmTtsReaderView();
player.start();
await settle(() => player.status() === "playing" && player.focus()?.chapterIndex === 0, "C 起播");
player.next();
await settle(() => player.focus()?.item.start === 5 && player.status() === "playing", "C 推进到第二句");
session.detachTtsReader("C"); // 退出阅读页，听书继续
assert.equal(player.status(), "playing", "离开阅读页后仍在朗读");
const updatesBeforeSwitch = shelfUpdates.length;
session.claimTtsBook("B"); // 在另一本里点「听书」
assert.equal(session.ttsSessionBookId(), "B");
assert.equal(shelfUpdates.length, updatesBeforeSwitch + 1, "换书只写回上一本一次");
assert.deepEqual(shelfUpdates.at(-1), {
  bookId: "C",
  chapter: 0,
  chapterCid: "C-0",
  charOffset: 5,
  context: "C0b。\nC0c。",
}, "写回的是当前朗读句的镜像位置与快照");

// 5. 阅读页不在场时关闭会话（悬浮窗关闭 / 定时到点）同样写回；阅读页在场时不写。
player.start();
await settle(() => player.status() === "playing", "B 再次起播");
player.next();
await settle(() => player.focus()?.chapterIndex === 1, "B 跨章到第 2 章");
const updatesBeforeStop = shelfUpdates.length;
player.stop();
await settle(() => shelfUpdates.length > updatesBeforeStop, "停止后写回");
assert.deepEqual(shelfUpdates.at(-1), {
  bookId: "B",
  chapter: 1,
  chapterCid: "B-1",
  charOffset: 0,
  context: "B1。",
}, "关闭会话写回朗读位置");
// 阅读页打开同一本时停止：视图位置由阅读页自己落库，会话不写。
session.attachTtsReader({ ...binding, bookId: "B" });
session.confirmTtsReaderView();
player.start();
await settle(() => player.status() === "playing", "B 阅读页在场起播");
const updatesWithReader = shelfUpdates.length;
player.stop();
await new Promise((resolve) => setTimeout(resolve, 60));
assert.equal(shelfUpdates.length, updatesWithReader, "阅读页在场时停止不写回");
session.detachTtsReader("B");

// 6. 朗读位置落后于已有阅读记录（用户曾手动读得更远）时不写，避免进度倒退。
shelfMap.C = { bookId: "C", chapter: 1, chapterCid: "C-1", charOffset: 3, updatedAt: Date.now() };
session.claimTtsBook("C");
session.attachTtsReader({
  bookId: "C",
  chapterIndex: () => chapterC,
  navigateChapter: (index) => { chapterC = index; },
  readingOffset: () => null,
  pageOffsets: async () => [],
});
session.confirmTtsReaderView();
chapterC = 0;
player.start();
await settle(() => player.status() === "playing" && player.focus()?.chapterIndex === 0, "C 重新起播");
session.detachTtsReader("C");
const updatesBehind = shelfUpdates.length;
session.claimTtsBook("B");
assert.equal(shelfUpdates.length, updatesBehind, "落后的朗读位置不覆盖更远的阅读记录");

// 6b. 朗读位置领先于已有记录时照常写回。
shelfMap.C = { bookId: "C", chapter: 0, chapterCid: "C-0", charOffset: 5, updatedAt: Date.now() };
session.claimTtsBook("C");
session.attachTtsReader({
  bookId: "C",
  chapterIndex: () => chapterC,
  navigateChapter: (index) => { chapterC = index; },
  readingOffset: () => null,
  pageOffsets: async () => [],
});
session.confirmTtsReaderView();
chapterC = 0;
player.start();
await settle(() => player.status() === "playing" && player.focus()?.chapterIndex === 0, "C 第三次起播");
player.next();
await settle(() => player.focus()?.item.start === 5, "C 第二句");
player.next();
await settle(() => player.focus()?.item.start === 10, "C 第三句");
player.next();
await settle(() => player.focus()?.chapterIndex === 1, "C 朗读推进到第 2 章");
session.detachTtsReader("C");
const updatesAhead = shelfUpdates.length;
session.claimTtsBook("B");
assert.equal(shelfUpdates.length, updatesAhead + 1, "领先的朗读位置写回");
assert.equal(shelfUpdates.at(-1).chapterCid, "C-1");
assert.equal(shelfUpdates.at(-1).charOffset, 0);
player.stop();

// 7. 取消跟读后，朗读跨章进入用户所在章节时，会话层不切视图、不自动恢复跟读
//    （是否追上用户进度由阅读页按当前屏 / 视口判定）。
session.claimTtsBook("C");
let viewChapter = 0;
const navigations = [];
session.attachTtsReader({
  bookId: "C",
  chapterIndex: () => viewChapter,
  navigateChapter: (index) => {
    navigations.push(index);
    viewChapter = index;
  },
  readingOffset: () => null,
  pageOffsets: async () => [],
});
session.confirmTtsReaderView();
player.start();
await settle(() => player.status() === "playing" && player.focus()?.chapterIndex === 0, "C 起播");
// 用户手动读到下一章，取消跟读；朗读还在上一章继续。
viewChapter = 1;
session.setTtsFollowEnabled(false);
player.noteViewChapter(true);
player.next();
await settle(() => player.focus()?.item.start === 5, "C 推进到第二句");
player.next();
await settle(() => player.focus()?.item.start === 10, "C 推进到第三句");
player.next();
await settle(() => player.focus()?.chapterIndex === 1, "C 朗读追上阅读视图所在章");
assert.equal(viewChapter, 1, "朗读进入用户所在章不挪动阅读视图");
assert.deepEqual(navigations, [], "取消跟读后跨章不调用阅读页跳章");
assert.equal(session.ttsFollowEnabled(), false, "仅进入用户所在章不由会话层恢复跟读");
player.stop();
session.detachTtsReader("C");

process.stdout.write("TTS 会话生命周期回归通过：启动构造、暂停重开、换书起播、取消跟读跨章与阅读记录写回\n");
