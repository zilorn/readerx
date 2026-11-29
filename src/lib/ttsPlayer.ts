/**
 * 听书播放控制器（原生 TTS / 自定义 HTTP 源 双引擎，HTTP 源走 WebAudio）。
 *
 * 职责：
 * - 以「章节镜像偏移」为单位维护当前朗读句（与书签/正文高亮同一套坐标）；
 * - 原生引擎（native）：句子逐句交给系统 TTS，靠 speech:finish 事件切下一句；
 *   暂停 = 停止当前句，继续时从当前句开头重读（系统 TTS 无暂停 API）；
 * - 自定义 HTTP 源（http）：把句子发到用户配置的接口拿音频字节，用 WebAudio
 *   decodeAudioData + AudioBufferSourceNode 播放（无 <audio> 标签）；暂停用
 *   AudioContext.suspend/resume 可精确停在句中位置；倍速用 playbackRate；
 * - 上一句/下一句、暂停/继续、倍速/音色即时生效（重读当前句）；
 *   章节播完自动切下一章（读完整本书），定时（分钟 / 本章结束）自动停止；
 *   定时不随「停止朗读」一起清掉 —— 选中文字菜单的「朗读」会先停掉旧会话再起播，
 *   分钟倒计时在停止期间冻结、重新起播接着走，本章定时留给下一次朗读，
 *   只有面板里选「关闭」或真的到点才解除；
 * - 预热：HTTP 引擎下由阅读页按需触发 —— 用户起播或打开听书面板后才预热当前章节
 *   窗口（只读书不听说时不发起合成请求）；也可 warmBook 批量把整本书逐句合成进
 *   按「书籍 + 配置 id」的磁盘缓存（同书同配置下次直接命中，不再请求）。
 * - 视图章节由外部（阅读页）驱动：跟读跟随中引擎自动跨章用 jumpChapter +
 *   navigateChapter 把视图一并切到新章；用户取消跟读后，引擎只在内部推进朗读
 *   章节、不再挪动阅读视图（阅读页可经「返回跟读」把视图追回朗读句所在章）。
 *   用户翻页跨章浏览时以 browse=true 通知，语音不被打断、继续读原章，待原章
 *   播完再自动进入下一章。
 *
 * 播放器本身不绑定页面。阅读页卸下后由全局会话继续供给章节；
 * dispose() 负责清理监听、计时器与 WebAudio 节点。
 */
import { createSignal } from "solid-js";
import type { LocalBookChapter } from "./booksTypes";
import {
  currentTtsPageSplit,
  currentTtsEngine,
  currentTtsConfigId,
  currentTtsRate,
  currentTtsVoice,
  ensureTtsPrefsLoaded,
  httpTtsConfigured,
  setTtsEngine as persistEngine,
  setActiveTtsConfig,
  setTtsRate as persistRate,
  setTtsVoice as persistVoice,
  type TtsEngine,
} from "./ttsSettings";
import {
  describeNativeError,
  ensureNativeVoiceSelected,
  isNativeTtsAvailable,
  nativeVoiceName,
  speakNativeSentence,
  stopNativeSpeech,
  subscribeNativeSpeechEvents,
} from "./ttsEngine";
import {
  httpHasRatePlaceholder,
  httpCacheFingerprint,
  synthesizeHttpAudio,
} from "./httpTts";
import {
  createSourceNode,
  decodeAudio,
  pauseAudioContext,
  resumeAudioContext,
  stopSourceNode,
} from "./webAudio";
import { isLinuxDesktop } from "./ttsDecodeGuide";
import { buildChapterSpeechItems, splitSpeechItemsAtPages, type ChapterSpeechItem } from "./ttsSegment";
import { t } from "./i18n";
import { createLogger } from "./logger";

/** 听书播放器的日志出口：只记书 / 章 / 句序号与原因，句子的文字内容绝不进日志 */
const log = createLogger("tts");

export type TtsStatus = "stopped" | "loading" | "playing" | "paused" | "error";
export type TtsTimerMode = "off" | "minutes" | "chapter";

/** 当前正在朗读的位置信息（供高亮/悬浮球展示） */
export interface TtsFocus {
  chapterIndex: number;
  cid: string;
  chapterTitle: string;
  index: number;
  total: number;
  item: ChapterSpeechItem;
}

export interface TtsPlayerCtx {
  /** 当前书籍 id（音频缓存按「书籍 + 配置 id」持久化） */
  bookId: () => string;
  /** 视图所在章节（阅读页当前章节） */
  chapterIndex: () => number;
  /** 取阅读显示副本（已应用文本替换与简繁转换），正文变化时须返回新章节对象 */
  chapterAt: (index: number) => LocalBookChapter | undefined;
  chapterCount: () => number;
  /**
   * 视图是否处于「跟读跟随」：false 时引擎跨章只在内部推进朗读章节，
   * 不得调用 navigateChapter 挪动阅读视图。缺省视为 true（跟随）。
   */
  followEnabled?: () => boolean;
  /** 让阅读页切章 */
  navigateChapter: (index: number) => void;
  /** 当前阅读位置（镜像偏移）；未知返回 null */
  readingOffset: () => number | null;
  pageOffsets?: (chapterIndex: number) => Promise<readonly number[]>;
  /** 只转换合成文本；句子高亮和跟读仍使用原文坐标。 */
  speechText?: (text: string, chapterIndex: number, signal: AbortSignal) => Promise<string>;
  /**
   * 进入章节前补齐正文（在线书离开阅读页后仍要能跨章）。
   * 未提供时切章保持同步；提供时先等这一章就绪再续播。
   */
  prepareChapter?: (index: number) => Promise<void>;
  /** 轻提示 */
  notify?: (message: string, isError?: boolean) => void;
  /**
   * 音频解码失败（HTTP 源返回的字节解不开）。**每次朗读会话只在首次失败时通知一次**
   * （成功起播、手动重试或切句后重新武装）：用于弹出「缺少解码器」修复指南，
   * 既不该在逐句跳过时反复弹，也不能因为「连续失败达上限才报错」而永远看不到。
   */
  onDecodeFailure?: () => void;
}

/** 一次朗读会话的可用状态 */
export interface TtsPlayer {
  status: () => TtsStatus;
  focus: () => TtsFocus | null;
  timerMode: () => TtsTimerMode;
  timerMinutes: () => number;
  timerFinishChapter: () => boolean;
  timerRemainSec: () => number | null;
  engine: () => TtsEngine;
  /** 当前自定义源配置 id（听书面板高亮与切换用） */
  configId: () => string;
  rate: () => number;
  voice: () => string;
  /** 悬浮球等处展示的“引擎/音色”短文案 */
  voiceName: () => string;
  error: () => string | null;
  start: () => void;
  /**
   * 从当前视图章节内、镜像偏移 charOffset 所在句子开始朗读
   * （选中文字菜单的「朗读」）；若正在朗读/暂停/出错会先停旧会话再按该句起播，
   * 已设定的定时照常保留（倒计时接着走）。
   */
  startFromChar: (charOffset: number) => void;
  /** 停止朗读；已设定的定时保留（倒计时冻结，重新起播接着走） */
  stop: () => void;
  togglePlay: () => void;
  prev: () => void;
  next: () => void;
  setRate: (rate: number) => void;
  setVoice: (voiceId: string) => void;
  setEngine: (engine: TtsEngine) => void;
  /** 切换自定义源配置：清理内存音频并按新配置重读当前句 */
  setConfig: (configId: string) => void;
  /** 设定定时停止（"off" 关闭）；定时不随停止朗读清除（分钟倒计时在停止期间冻结） */
  setTimer: (mode: TtsTimerMode, minutes?: number) => void;
  /** 仅分钟定时可用；修改收尾开关不重启倒计时。 */
  setTimerFinishChapter: (enabled: boolean) => void;
  /**
   * 视图章节变化时调用（阅读页 createEffect(chapterIdx)）。
   * browse=true 表示用户翻页浏览到了其它章节：语音不被中断，继续读当前章。
   */
  noteViewChapter: (browse?: boolean) => void;
  /**
   * 停止状态下预热当前章节窗口（HTTP 源写盘缓存）。
   * 需由阅读页在用户进入听书后显式调用：不做「停着就预热」的自动触发，
   * 否则只读书不听说的用户也会被后台合成请求。
   */
  warmup: () => void;
  /**
   * 批量预热整本书（HTTP 源）：逐句合成写进当前配置的音频缓存。
   * 播放开始即中止；进度经回调上报。返回处理成功的句数（可能少于总数）。
   */
  warmBook: (onProgress?: (done: number, total: number) => void) => Promise<number>;
  refreshText: () => void;
  dispose: () => void;
}

/** HTTP 源播放预取超前句数（播放中提前合成） */
const PREFETCH_DIST = 9;
/** 批量预热并发数（用户口径：激进、不限速） */
const WARM_CONCURRENCY = 8;
/** 连续朗读失败上限：达到该次数后停止朗读并报错（此前逐句跳过继续读） */
const FAILURE_STREAK_LIMIT = 5;

/**
 * Linux 桌面端解码失败文案：这里多半不是源的问题，而是系统缺 MP3 解码器
 * （WebKitGTK 的音频解码走 GStreamer，多数发行版默认不带 mp3 插件）。
 * 说成「源要返回可解码音频」会把用户引到错误的方向上。
 */
function decodeFailedHint(): string {
  return isLinuxDesktop()
    ? t("tts.error.decodeFailedLinux")
    : t("tts.error.decodeFailedHttp");
}


interface ActiveSource {
  node: AudioBufferSourceNode;
  my: number;
}

export function createTtsPlayer(ctx: TtsPlayerCtx): TtsPlayer {
  const [status, setStatus] = createSignal<TtsStatus>("stopped");
  const [focus, setFocus] = createSignal<TtsFocus | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [timerMode, setTimerMode] = createSignal<TtsTimerMode>("off");
  const [timerMinutes, setTimerMinutes] = createSignal<number>(0);
  const [timerFinishChapter, setTimerFinishChapterEnabled] = createSignal(false);
  const [timerRemainSec, setTimerRemainSec] = createSignal<number | null>(null);

  // ---- 内部可变状态（不走响应式） ----
  let seq = 0;
  let items: ChapterSpeechItem[] = [];
  let itemsChapter: LocalBookChapter | undefined;
  let itemsLayoutKey: string | null = null;
  let chapterIdxEngine = ctx.chapterIndex();
  let pendingAutoNav = -1;
  let autoStartPref: "first" | "last" = "first";
  let pausedRequested = false;
  let timerHandle: number | undefined;
  let timerDeadline = 0;
  /** 停止朗读时冻结的剩余毫秒（minutes 模式：停止期间不计时，重新起播接着走） */
  let timerFrozenMs = 0;
  /** 分钟到点后进入“读完当前章再停”的收尾阶段；此时定时模式已复位为 off。 */
  let finishChapterAfterTimer = false;
  let disposed = false;
  /** 起播代际：停止、重复起播或换书后，等待正文的旧起播作废 */
  let startToken = 0;
  let speechController = new AbortController();
  function cancelSpeechText(): void {
    speechController.abort();
    speechController = new AbortController();
  }
  const speechText = async (text: string, chapterIndex: number, signal: AbortSignal) => {
    signal.throwIfAborted();
    const result = ctx.speechText ? await ctx.speechText(text, chapterIndex, signal) : text;
    signal.throwIfAborted();
    return result;
  };
  // ---- 原生引擎（native）状态 ----
  /** 正在等当前句的 speech:finish / speech:error（等待期间不响应其它事件） */
  let nativeWaiting = false;
  /** 防卡死看门狗：引擎漏发结束事件时也能继续往下读 */
  let watchdogHandle: number | undefined;
  let listenersReady = false;
  let unlistenEvents: (() => void) | undefined;
  // ---- HTTP 源（WebAudio）状态 ----
  let activeSource: ActiveSource | null = null;
  /** 已取回的音频字节（一句一份，切章/停止时清空） */
  let audioBytesCache = new Map<string, { mime: string; bytes: Uint8Array }>();
  /** 最近一次失败的真实原因（供 UI 透出，便于无日志环境排查） */
  let lastSynthError: string | null = null;
  /** 连续朗读失败的句数（成功出声或手动操作后清零） */
  let failureStreak = 0;
  /** 本次重试尝试是否已就「解码失败」通知过界面（每次重新起播/重试只弹一次指南） */
  let decodeHelpShown = false;

  const isNativeMode = (): boolean => currentTtsEngine() === "native";
  const bump = (): number => ++seq;

  // ------------------------------------------------------------------
  // 原生引擎辅助
  // ------------------------------------------------------------------

  /** 结束对当前句结束事件的等待（事件与看门狗都清理） */
  function clearNativeWait(): void {
    nativeWaiting = false;
    if (watchdogHandle !== undefined) {
      window.clearTimeout(watchdogHandle);
      watchdogHandle = undefined;
    }
  }

  async function ensureNativeListeners(): Promise<boolean> {
    if (listenersReady) return true;
    try {
      unlistenEvents = await subscribeNativeSpeechEvents((ev) => {
        if (disposed) return;
        if (ev.type === "finish") {
          if (!nativeWaiting) return;
          clearNativeWait();
          advanceFromCurrent();
          return;
        }
        if (ev.type === "error") {
          if (!nativeWaiting) return;
          clearNativeWait();
          const msg = ev.error
            ? t("tts.error.speech", { reason: ev.error })
            : t("tts.error.speechGeneric");
          onSentenceFailure(msg);
          return;
        }
        // cancel / interrupted / backgroundPause / start：不打断逐句流程，
        // 引擎自行停掉的情况由看门狗兜底，避免整本书卡死。
      });
      listenersReady = true;
      return true;
    } catch {
      return false;
    }
  }

  /** 读完超时兜底：按句长估算 + 裕量，仍无结束事件则当作读完继续 */
  function armWatchdog(text: string): void {
    const rate = Math.max(0.25, currentTtsRate());
    const dur = Math.min(180_000, Math.max(6_000, (text.length / 3 / rate) * 1000 + 4_000));
    watchdogHandle = window.setTimeout(() => {
      watchdogHandle = undefined;
      if (disposed || !nativeWaiting) return;
      clearNativeWait();
      advanceFromCurrent();
    }, dur);
  }

  // ------------------------------------------------------------------
  // HTTP 源（WebAudio）辅助
  // ------------------------------------------------------------------

  /** 缓存键包含实际显示句子，等长替换后不能复用同坐标的旧音频。键不写入日志。 */
  function httpCacheKey(item: ChapterSpeechItem): string {
    return JSON.stringify([httpCacheFingerprint(), item.text]);
  }

  /** 停掉当前 WebAudio 节点（停止/换句前调用） */
  function stopActiveSource(): void {
    if (activeSource) {
      stopSourceNode(activeSource.node);
      activeSource = null;
    }
  }

  async function ensureAudioBytes(
    item: ChapterSpeechItem,
    my: number,
  ): Promise<{ mime: string; bytes: Uint8Array } | null> {
    const signal = speechController.signal;
    const chapterIndex = chapterIdxEngine;
    const started = performance.now();
    let audio: { mime: string; bytes: Uint8Array } | null = null;
    try {
      const text = await speechText(item.text, chapterIndex, signal);
      if (disposed || (my !== 0 && my !== seq)) return null;
      const spoken = { ...item, text };
      const key = httpCacheKey(spoken);
      const hit = audioBytesCache.get(key);
      if (hit) return hit;
      audio = await synthesizeHttpAudio(text, ctx.bookId());
      if (!signal.aborted && !disposed && (my === seq || my === 0) && httpCacheKey(spoken) === key) {
        audioBytesCache.set(key, audio);
      }
    } catch (err) {
      if (signal.aborted || disposed) return null;
      lastSynthError = err instanceof Error ? err.message : String(err);
      // my === 0 表示后台预取路径（播放预取 / 章节窗口预热）：失败按 debug 记，
      // 免得源不可用时后台每句一条 warn；真正朗读失败才 warn（用户当场可感知）
      const detail = [
        `book=${ctx.bookId()}`,
        `chapter=${chapterIdxEngine}`,
        `unit=${item.unit}`,
        `ls=${item.ls}`,
        `le=${item.le}`,
        `ms=${Math.round(performance.now() - started)}`,
        lastSynthError,
      ];
      if (my === 0) log.debug("预热句子合成失败", ...detail);
      else log.warn("朗读句子合成失败", ...detail);
    }
    if (audio === null) return null;
    return audio;
  }

  // ------------------------------------------------------------------
  // 公共朗读流程
  // ------------------------------------------------------------------

  function loadItems(chapterIndex: number): void {
    cancelSpeechText();
    chapterIdxEngine = chapterIndex;
    const ch = ctx.chapterAt(chapterIndex);
    itemsChapter = ch;
    items = ch ? buildChapterSpeechItems(ch) : [];
    itemsLayoutKey = null;
    audioBytesCache.clear();
  }

  function nearestIndexFor(offset: number | null): number {
    if (offset === null || offset === undefined || offset <= 0) return 0;
    for (let k = 0; k < items.length; k++) {
      if (items[k].end > offset) return k;
    }
    return Math.max(0, items.length - 1);
  }

  /** 从 from 起沿 dir（1/-1）找第一个有可读句子的章节；找不到返回 -1 */
  function contentChapter(from: number, dir: 1 | -1): number {
    let i = from;
    while (i >= 0 && i < ctx.chapterCount()) {
      const ch = ctx.chapterAt(i);
      if (ch && buildChapterSpeechItems(ch).length > 0) return i;
      i += dir;
    }
    return -1;
  }

  function activate(idxItem: number): void {
    const ch = ctx.chapterAt(chapterIdxEngine);
    const item = items[idxItem];
    if (!ch || !item) return;
    setFocus({
      chapterIndex: chapterIdxEngine,
      cid: ch.cid,
      chapterTitle: ch.title,
      index: idxItem,
      total: items.length,
      item,
    });
  }

  function reportError(msg: string): void {
    pausedRequested = false;
    clearNativeWait();
    stopActiveSource();
    void resumeAudioContext().catch(() => {});
    setStatus("error");
    setError(msg);
    ctx.notify?.(msg, true);
  }

  /** 某句真正开始出声（视为成功），连续失败计数清零 */
  function markSentenceStarted(): void {
    failureStreak = 0;
  }

  /** 用户手动起播/重试/切句时清零计数，让新尝试从第 1 次失败重新累计 */
  function resetFailureStreak(): void {
    failureStreak = 0;
    decodeHelpShown = false;
  }

  /**
   * 句级失败统一处理：未达连续失败上限 → 跳过本句继续朗读；
   * 连续失败达到上限 → 停止朗读并报出最近一次失败的真实原因。
   */
  function onSentenceFailure(msg: string): void {
    failureStreak += 1;
    if (failureStreak >= FAILURE_STREAK_LIMIT) {
      failureStreak = 0;
      reportError(msg);
      return;
    }
    // 确保引擎没有残留旧句在出声，再跳到下一句
    void stopNativeSpeech();
    advanceFromCurrent();
  }

  /** 当前句读完 → 下一句 / 下一章 / 定时结束 / 全书完 */
  function advanceFromCurrent(): void {
    const f = focus();
    if (!f) return;
    if (f.index + 1 < items.length) {
      void playFrom(f.index + 1);
      return;
    }
    // 当前章播完。分钟到点后的收尾若恰好位于全书最后一章，沿用“本书已朗读完毕”路径。
    if (finishChapterAfterTimer && chapterIdxEngine + 1 >= ctx.chapterCount()) {
      finishChapterAfterTimer = false;
      ctx.notify?.(t("tts.notify.bookFinished"));
      stop();
      return;
    }
    if (timerMode() === "chapter" || finishChapterAfterTimer) {
      const timedFinish = finishChapterAfterTimer;
      finishChapterAfterTimer = false;
      setTimerMode("off");
      setTimerRemainSec(null);
      ctx.notify?.(t(timedFinish ? "tts.notify.timerChapterEnd" : "tts.notify.chapterTimerEnd"));
      stop();
      return;
    }
    if (chapterIdxEngine + 1 >= ctx.chapterCount()) {
      ctx.notify?.(t("tts.notify.bookFinished"));
      stop();
      return;
    }
    const target = contentChapter(chapterIdxEngine + 1, 1);
    if (target < 0) {
      ctx.notify?.(t("tts.notify.bookFinished"));
      stop();
      return;
    }
    jumpChapter(target, "first");
  }

  /** 逐句播放入口：按当前引擎分发到原生 / HTTP 两种路径 */
  async function playFrom(idxItem: number, stayPaused = false, position?: number | null): Promise<void> {
    if (disposed) return;
    // 停止期间冻结的倒计时在重新起播时接着走（定时不随停止被清掉）
    if (!stayPaused && status() === "stopped") resumeMinuteTimer();
    const my = bump();
    pausedRequested = stayPaused;
    clearNativeWait();
    lastSynthError = null;
    if (idxItem < 0 || idxItem >= items.length) return;
    // 每次切句重新取页面边界，字号、窗口和开关变化无需重启播放器。
    const anchor = items[idxItem];
    const chapterIndex = chapterIdxEngine;
    const splitAtPages = currentTtsPageSplit() && !!ctx.pageOffsets;
    if (splitAtPages && !stayPaused) setStatus("loading");
    const cuts = splitAtPages ? await ctx.pageOffsets!(chapterIndex) : [];
    if (my !== seq || disposed) return;
    const chapter = ctx.chapterAt(chapterIndex);
    const layoutKey = `${chapterIndex}:${cuts.join(",")}`;
    // 替换规则变化不一定改变分页边界；分句必须同时按显示副本身份失效。
    if (itemsChapter !== chapter || itemsLayoutKey !== layoutKey) {
      items = chapter ? splitSpeechItemsAtPages(buildChapterSpeechItems(chapter), cuts) : [];
      itemsChapter = chapter;
      itemsLayoutKey = layoutKey;
      const offset = splitAtPages ? position ?? anchor.start : anchor.start;
      idxItem = anchor.isTitle ? 0 : Math.max(0, items.findIndex((item) => !item.isTitle && item.end > offset));
    }
    if (items.length === 0) {
      advanceFromCurrent();
      return;
    }
    activate(idxItem);
    setError(null);
    if (stayPaused) {
      // 暂停状态下翻章/切设置只更新高亮与焦点，不真正出声
      setStatus("paused");
      return;
    }
    if (isNativeMode()) {
      await nativePlayFrom(my);
    } else {
      await httpPlayFrom(my);
    }
  }

  /** 原生引擎：loading(接入) → playing，等 speech:finish 切下一句 */
  async function nativePlayFrom(my: number): Promise<void> {
    const item = items[focus()?.index ?? -1];
    if (!item) return;
    if (!isNativeTtsAvailable()) {
      reportError(t("tts.error.nativeUnavailable"));
      return;
    }
    setStatus("loading");
    if (!(await ensureNativeListeners())) {
      reportError(t("tts.error.nativePlugin"));
      return;
    }
    if (disposed || my !== seq) return;
    let voice: string;
    try {
      voice = await ensureNativeVoiceSelected();
    } catch {
      voice = currentTtsVoice(); // 拉取语音失败时沿用当前值，交给引擎兜底
    }
    if (disposed || my !== seq) return;
    const ch = ctx.chapterAt(chapterIdxEngine);
    const cur = focus();
    if (!ch || !cur || cur.cid !== ch.cid) return;
    const signal = speechController.signal;
    let text: string;
    try {
      text = await speechText(item.text, chapterIdxEngine, signal);
      if (disposed || my !== seq) return;
    } catch (err) {
      if (!signal.aborted && !disposed && my === seq)
        reportError(err instanceof Error ? err.message : t("translation.failed"));
      return;
    }
    try {
      await speakNativeSentence(text, voice, currentTtsRate());
    } catch (err) {
      onSentenceFailure(describeNativeError(err));
      return;
    }
    if (disposed || my !== seq) return;
    if (pausedRequested) {
      setStatus("paused");
      return;
    }
    nativeWaiting = true;
    setStatus("playing");
    markSentenceStarted();
    armWatchdog(text);
  }

  /** HTTP 源：loading(请求/解码) → playing（WebAudio 播完触发 onended 切下一句） */
  async function httpPlayFrom(my: number): Promise<void> {
    const item = items[focus()?.index ?? -1];
    if (!item) return;
    setStatus("loading");
    const audio = await ensureAudioBytes(item, my);
    if (disposed || my !== seq) return;
    if (!audio) {
      onSentenceFailure(lastSynthError ?? t("tts.error.synthFallback"));
      return;
    }
    if (pausedRequested) {
      setStatus("paused");
      return;
    }
    let buffer: AudioBuffer;
    try {
      buffer = await decodeAudio(audio.bytes);
    } catch {
      // 解码失败大多是系统缺解码器（Linux 缺 MP3 插件），当场把修复指南弹给用户：
      // 等「连续失败达上限」再报错的话，用户要先看四句无声跳过，才知道出了什么事
      if (!decodeHelpShown) {
        decodeHelpShown = true;
        ctx.onDecodeFailure?.();
      }
      onSentenceFailure(decodeFailedHint());
      return;
    }
    if (disposed || my !== seq) return;
    if (pausedRequested) {
      setStatus("paused");
      return;
    }
    const ch = ctx.chapterAt(chapterIdxEngine);
    const cur = focus();
    if (!ch || !cur || cur.cid !== ch.cid) return;
    // 变速不变调交给服务端：地址/body 用了 {$RATE} 时音频已按倍速合成，
    // 客户端原速播放；未声明 {$RATE} 则退回客户端变速（会有轻微变调）
    const rate = currentTtsRate();
    const playRate = httpHasRatePlaceholder() ? 1 : rate;
    if (disposed || my !== seq) return;
    stopActiveSource();
    await resumeAudioContext().catch(() => {});
    if (disposed || my !== seq) return;
    const node = createSourceNode(buffer, playRate);
    activeSource = { node, my };
    node.onended = () => {
      if (activeSource?.node === node && activeSource.my === my && my === seq) {
        activeSource = null;
        advanceFromCurrent();
      }
    };
    try {
      node.start();
    } catch {
      stopActiveSource();
      onSentenceFailure(t("tts.error.playFailed"));
      return;
    }
    setStatus("playing");
    markSentenceStarted();
    prefetchAhead(my);
  }

  /** 为后续句子预取音频（限超前句数，分批并发，避免一次性压垮服务端） */
  async function prefetchAhead(my: number): Promise<void> {
    const limit = Math.min(items.length, (focus()?.index ?? 0) + 1 + PREFETCH_DIST);
    let k = (focus()?.index ?? 0) + 1;
    while (!disposed && k < limit && my === seq && status() === "playing") {
      const batch: Promise<unknown>[] = [];
      for (let n = 0; n < 3 && k < limit && my === seq; n++, k++) {
        batch.push(ensureAudioBytes(items[k], 0).catch(() => null));
      }
      if (batch.length > 0) await Promise.all(batch);
    }
  }

  /**
   * 有章节准备回调时先停掉当前句并等正文，再执行原来的同步切章。
   * 没有回调时保持同步，避免阅读页内的跟读时序多一次让出。
   */
  function runPrepared(index: number, run: () => void): void {
    const prepare = ctx.prepareChapter;
    if (!prepare) {
      run();
      return;
    }
    const my = bump();
    clearNativeWait();
    stopActiveSource();
    void stopNativeSpeech();
    void prepare(index).then(() => {
      if (!disposed && my === seq) run();
    }, () => {
      log.warn("听书章节准备失败", `book=${ctx.bookId()}`, `chapter=${index}`);
      if (!disposed && my === seq) run();
    });
  }

  /**
   * 跨章跳转（引擎主动切章，如本章播完 / 上一句下一句跨章）。
   * - 跟读跟随中：先经 navigateChapter 把阅读视图切到目标章，再由
   *   noteViewChapter 的 auto 分支在“视图==目标章”下重锚续播；
   * - 取消跟读：视图必须留在用户手动阅读的位置，引擎在内部直接切到目标章续播
   *   （不能走 noteViewChapter：它的 auto 分支要求“视图==目标章”才会消费
   *   pendingAutoNav，否则该值残留，会污染后续视图通知的 auto 判定）。
   *   视图本就在目标章时两种情况都无需挪动视图，统一走 noteViewChapter。
   */
  function jumpChapter(target: number, pref: "first" | "last"): void {
    if (target < 0 || target >= ctx.chapterCount()) return;
    runPrepared(target, () => jumpChapterNow(target, pref));
  }

  function jumpChapterNow(target: number, pref: "first" | "last"): void {
    if (target < 0 || target >= ctx.chapterCount()) return;
    pendingAutoNav = target;
    autoStartPref = pref;
    void bump();
    pausedRequested = false;
    clearNativeWait();
    stopActiveSource();
    void stopNativeSpeech();
    const viewIdx = ctx.chapterIndex();
    const following = ctx.followEnabled ? ctx.followEnabled() : true;
    if (viewIdx === target) {
      // 视图本就在目标章（跟随已同步 / 取消跟读后手动翻到了引擎所在章）
      noteViewChapter();
      return;
    }
    if (following) {
      ctx.navigateChapter(target);
      // 阅读页 chapterIdx 已同步到目标章；重复调用会被 noteViewChapter 幂等拦截
      noteViewChapter();
      return;
    }
    // 取消跟读且视图不在目标章：引擎内部切章续播，视图原地不动
    pendingAutoNav = -1;
    loadItems(target);
    if (items.length === 0) {
      const next = contentChapter(target + 1, 1);
      if (next > target) {
        jumpChapter(next, pref);
      } else {
        ctx.notify?.(t("tts.notify.noMoreContent"), true);
        stop();
      }
      return;
    }
    const stayPaused = status() === "paused";
    void playFrom(pref === "last" ? items.length - 1 : 0, stayPaused,
      pref === "last" ? items[items.length - 1]?.end - 1 : undefined);
  }

  /**
   * 视图章节变化：引擎跟随。
   * - 引擎自动跨章（pendingAutoNav）→ 在新章从头/末尾续播；
   * - browse=true：用户浏览（翻页跨章）所致，不打断语音、继续读原章，
   *   等原章播完再由 jumpChapter 自动进入下一章；
   * - 其它手动翻章（目录/书签/上一章下一章按钮）→ 从目标章阅读位置续播。
   */
  function noteViewChapter(browse = false): void {
    if (disposed || status() === "stopped") return;
    if (browse) return; // 用户翻页浏览到其它章节：播放不受影响
    const vi = ctx.chapterIndex();
    const auto = pendingAutoNav === vi;
    if (auto) {
      pendingAutoNav = -1;
    }
    if (vi === chapterIdxEngine && items.length > 0) return; // 视图未变
    runPrepared(vi, () => noteViewChapterNow(vi, auto));
  }

  function noteViewChapterNow(vi: number, auto: boolean): void {
    if (disposed || status() === "stopped") return;
    // 先停掉旧章节仍在读的句子，避免新章开始前的空窗继续出声
    if (nativeWaiting || status() === "playing" || status() === "loading") {
      clearNativeWait();
      stopActiveSource();
      void resumeAudioContext().catch(() => {});
      void stopNativeSpeech();
    }
    loadItems(vi);
    if (items.length === 0) {
      const target = contentChapter(vi, 1);
      if (target > vi) {
        jumpChapter(target, "first");
      } else {
        const ch = ctx.chapterAt(vi);
        ctx.notify?.(
          auto
            ? t("tts.notify.laterNoText")
            : ch
              ? t("tts.notify.chapterNoTextTitle", { title: ch.title })
              : t("tts.notify.chapterNoText"),
          true,
        );
        stop();
      }
      return;
    }
    const stayPaused = status() === "paused";
    const idx = auto
      ? autoStartPref === "last"
        ? items.length - 1
        : 0
      : nearestIndexFor(ctx.readingOffset?.() ?? null);
    void playFrom(idx, stayPaused, auto
      ? autoStartPref === "last" ? items[idx]?.end - 1 : undefined
      : ctx.readingOffset());
  }

  /**
   * 起播当前视图章节：从 offset() 所在句子开始（null/不可用回退章首）。仅停止态可用。
   * 补齐在线正文期间会话可能已经换了书（或用户停止、再次起播）：起播带代际，
   * 只有代际未变且仍是同一本书时才落地，避免拿着旧书的章节下标去读新书。
   */
  function startFrom(offset: () => number | null): void {
    if (disposed) return;
    if (status() !== "stopped") return;
    const vi = ctx.chapterIndex();
    if (!ctx.chapterAt(vi)) return;
    const bookId = ctx.bookId();
    const token = ++startToken;
    const stillWanted = (): boolean =>
      !disposed && token === startToken && status() === "stopped" && ctx.bookId() === bookId;
    void ensureTtsPrefsLoaded().then(() => {
      if (!stillWanted()) return;
      const begin = (): void => {
        if (!stillWanted()) return;
        loadItems(vi);
        if (items.length === 0) {
          const target = contentChapter(vi, 1);
          if (target > vi) {
            pendingAutoNav = target;
            autoStartPref = "first";
            ctx.navigateChapter(target);
            noteViewChapter();
          } else {
            ctx.notify?.(t("tts.notify.chapterNoText"), true);
          }
          return;
        }
        const position = offset();
        const idx = nearestIndexFor(position);
        pausedRequested = false;
        resetFailureStreak();
        void playFrom(idx, false, position);
      };
      const prepare = ctx.prepareChapter;
      if (!prepare) {
        begin();
        return;
      }
      void prepare(vi).then(begin, () => {
        log.warn("听书章节准备失败", `book=${bookId}`, `chapter=${vi}`);
        begin();
      });
    });
  }

  /** 从头（阅读位置附近）开始 / 状态为 error 时重新开始 */
  function startFromView(): void {
    startFrom(() => ctx.readingOffset?.() ?? null);
  }

  /** 选中文字菜单「朗读」：从当前视图章节内 charOffset 所在句子起播 */
  function startFromChar(charOffset: number): void {
    if (disposed) return;
    if (status() !== "stopped") stop();
    startFrom(() => charOffset);
  }

  function stop(): void {
    if (disposed) return;
    // 还在等在线正文的起播一并作废：停止后再补上正文不该自己响起来
    startToken += 1;
    cancelSpeechText();
    void bump();
    pausedRequested = false;
    clearNativeWait();
    stopActiveSource();
    void resumeAudioContext().catch(() => {});
    void stopNativeSpeech();
    audioBytesCache.clear();
    items = [];
    itemsChapter = undefined;
    chapterIdxEngine = ctx.chapterIndex();
    pendingAutoNav = -1;
    // 到点后的“读完本章再停”只属于当前会话；手动停止后不得带到下一次起播。
    finishChapterAfterTimer = false;
    // 定时不随停止清掉：分钟模式冻结剩余时间、本章模式留给下一次朗读，
    // 选中文字菜单「朗读」这种“停旧会话再起播”的路径因此不会丢定时
    freezeMinuteTimer();
    setFocus(null);
    setError(null);
    setStatus("stopped");
  }

  function togglePlay(): void {
    if (status() === "stopped") {
      startFromView();
      return;
    }
    if (status() === "paused" || status() === "error") {
      const f = focus();
      if (!f) {
        startFromView();
        return;
      }
      if (status() === "paused" && !isNativeMode() && activeSource) {
        // HTTP 源：WebAudio suspend 暂停，可直接从句中位置续播
        pausedRequested = false;
        setError(null);
        void resumeAudioContext()
          .then(() => setStatus("playing"))
          .catch(() => setStatus("paused"));
        return;
      }
      // 原生引擎（无暂停）或暂停发生在解码前：从当前句开头重读
      setError(null);
      resetFailureStreak();
      void playFrom(f.index);
      return;
    }
    // playing / loading → 暂停
    pausedRequested = true;
    if (isNativeMode()) {
      void bump(); // 旧句的结束事件一律作废，避免暂停后误切句
      clearNativeWait();
      void stopNativeSpeech();
    } else {
      void pauseAudioContext();
    }
    setStatus("paused");
  }

  function prev(): void {
    if (status() === "stopped") return;
    resetFailureStreak();
    const f = focus();
    if (!f) return;
    const ni = f.index - 1;
    if (ni >= 0) {
      void playFrom(ni);
      return;
    }
    if (chapterIdxEngine <= 0) {
      void playFrom(0); // 已在全书开头：重播第一句
      return;
    }
    const target = contentChapter(chapterIdxEngine - 1, -1);
    if (target < 0) {
      void playFrom(0);
      return;
    }
    jumpChapter(target, "last");
  }

  function next(): void {
    if (status() === "stopped") return;
    resetFailureStreak();
    const f = focus();
    if (!f) return;
    const ni = f.index + 1;
    if (ni < items.length) {
      void playFrom(ni);
      return;
    }
    if (chapterIdxEngine + 1 >= ctx.chapterCount()) return; // 已在书末
    const target = contentChapter(chapterIdxEngine + 1, 1);
    if (target < 0) return;
    jumpChapter(target, "first");
  }

  /** 设置变更（引擎/倍速/音色/接口配置变化由缓存键失效覆盖）：重读当前句 */
  function applySettingChange(): void {
    if (disposed || status() === "stopped") return;
    const stayPaused = status() === "paused";
    void bump(); // 让正在进行的旧朗读作废
    pausedRequested = stayPaused;
    clearNativeWait();
    stopActiveSource();
    void resumeAudioContext().catch(() => {});
    void stopNativeSpeech();
    setError(null);
    resetFailureStreak();
    const f = focus();
    if (!f) return;
    void playFrom(f.index, stayPaused);
  }

  function refreshText(): void {
    cancelSpeechText();
    audioBytesCache.clear();
    applySettingChange();
  }

  function setRate(rate: number): void {
    if (rate === currentTtsRate()) return;
    persistRate(rate);
    applySettingChange();
  }

  function setVoice(voiceId: string): void {
    if (voiceId === currentTtsVoice()) return;
    persistVoice(voiceId);
    applySettingChange();
  }

  function setEngine(engine: TtsEngine): void {
    if (engine === currentTtsEngine()) return;
    persistEngine(engine);
    audioBytesCache.clear(); // http 接口产物只属于 http 引擎
    applySettingChange();
  }

  function setConfig(configId: string): void {
    if (configId === currentTtsConfigId()) return;
    setActiveTtsConfig(configId);
    audioBytesCache.clear(); // 每份配置的合成产物互相独立
    applySettingChange();
  }

  function clearTimerHandle(): void {
    if (timerHandle !== undefined) {
      window.clearInterval(timerHandle);
      timerHandle = undefined;
    }
  }

  /** 跑分钟倒计时：每秒刷新剩余时间；普通分钟到点立即停，收尾模式到点后读完当前章再停。 */
  function armMinuteTimer(remainMs: number): void {
    timerFrozenMs = remainMs;
    timerDeadline = Date.now() + remainMs;
    const tick = (): void => {
      const left = Math.max(0, timerDeadline - Date.now());
      timerFrozenMs = left;
      setTimerRemainSec(Math.round(left / 1000));
      if (left <= 0) {
        clearTimerHandle();
        const finishChapter = timerFinishChapter();
        setTimerMode("off");
        setTimerMinutes(0);
        setTimerFinishChapterEnabled(false);
        setTimerRemainSec(null);
        if (finishChapter && status() !== "stopped") {
          finishChapterAfterTimer = true;
          ctx.notify?.(t("tts.notify.timerFinishChapter"));
          return;
        }
        ctx.notify?.(t("tts.notify.timerEnd"));
        stop();
      }
    };
    tick();
    timerHandle = window.setInterval(tick, 1000);
  }

  /** 停止朗读：冻结倒计时（定时留给下一次起播，不随停止被清掉） */
  function freezeMinuteTimer(): void {
    if (timerHandle === undefined) return;
    clearTimerHandle();
    const left = Math.max(0, timerDeadline - Date.now());
    if (left <= 0) {
      // 恰好走到 0 的边界：按到点处理，不留一个永远不走的定时
      timerFrozenMs = 0;
      setTimerMode("off");
      setTimerMinutes(0);
      setTimerFinishChapterEnabled(false);
      setTimerRemainSec(null);
      return;
    }
    timerFrozenMs = left;
    setTimerRemainSec(Math.round(left / 1000));
  }

  /** 重新起播：接着走上次停止时冻结的剩余时间 */
  function resumeMinuteTimer(): void {
    if (timerMode() !== "minutes" || timerHandle !== undefined) return;
    if (timerFrozenMs <= 0) return;
    armMinuteTimer(timerFrozenMs);
  }

  function setTimer(mode: TtsTimerMode, minutes = 0): void {
    clearTimerHandle();
    timerFrozenMs = 0;
    finishChapterAfterTimer = false;
    const minuteTimer = mode === "minutes" && Number.isFinite(minutes) && minutes > 0;
    setTimerMode(mode === "minutes" && !minuteTimer ? "off" : mode);
    setTimerMinutes(minuteTimer ? minutes : 0);
    if (!minuteTimer) setTimerFinishChapterEnabled(false);
    if (minuteTimer) {
      armMinuteTimer(minutes * 60_000);
    } else {
      setTimerRemainSec(null);
    }
  }

  function setTimerFinishChapter(enabled: boolean): void {
    setTimerFinishChapterEnabled(timerMode() === "minutes" && enabled);
  }

  // ------------------------------------------------------------------
  // 预热
  // ------------------------------------------------------------------

  /** 预热当前章节窗口（阅读页在用户进入听书后调用）：停止状态下把阅读位置往后的若干句合成为音频并写进缓存 */
  function warmup(): void {
    if (disposed || status() !== "stopped") return;
    if (currentTtsEngine() !== "http" || !httpTtsConfigured()) return;
    const vi = ctx.chapterIndex();
    if (!ctx.chapterAt(vi)) return;
    loadItems(vi);
    if (items.length === 0) return;
    const start = nearestIndexFor(ctx.readingOffset?.() ?? null);
    const end = Math.min(items.length, start + 14);
    let k = start;
    const started = performance.now();
    log.info(
      "章节窗口预热开始",
      `book=${ctx.bookId()}`,
      `chapter=${vi}`,
      `n=${end - start}`,
    );
    void (async () => {
      while (!disposed && k < end && status() === "stopped") {
        const group: Promise<unknown>[] = [];
        for (let n = 0; n < 3 && k < end && status() === "stopped"; n++, k++) {
          group.push(ensureAudioBytes(items[k], 0).catch(() => null));
        }
        if (group.length > 0) await Promise.all(group);
      }
      log.info(
        "章节窗口预热结束",
        `book=${ctx.bookId()}`,
        `chapter=${vi}`,
        `n=${k - start}`,
        `ms=${Math.round(performance.now() - started)}`,
      );
    })();
  }

  /**
   * 批量预热整本书：从第 0 章到最后一章逐句合成写进当前配置的音频缓存。
   * 仅 HTTP 源可用；一旦开始播放立即中止。返回成功处理（含命中缓存）的句数。
   */
  async function warmBook(onProgress?: (done: number, total: number) => void): Promise<number> {
    if (disposed || currentTtsEngine() !== "http" || !httpTtsConfigured()) return 0;
    const bookId = ctx.bookId();
    const chapterCount = ctx.chapterCount();
    const started = performance.now();
    // 预扫描总句数（同时校验无内容章节的边界）
    let total = 0;
    const plan: Array<{ text: string; chapterIndex: number }> = [];
    const signal = speechController.signal;
    for (let ci = 0; ci < chapterCount; ci++) {
      const ch = ctx.chapterAt(ci);
      if (!ch) continue;
      const cuts = currentTtsPageSplit() && ctx.pageOffsets ? await ctx.pageOffsets(ci) : [];
      if (disposed) return 0;
      const itemsIn = splitSpeechItemsAtPages(buildChapterSpeechItems(ch), cuts);
      for (const s of itemsIn) {
        if (s.text.trim()) {
          plan.push({ text: s.text, chapterIndex: ci });
        }
      }
    }
    total = plan.length;
    if (total === 0) return 0;
    log.info("整本预热开始", `book=${bookId}`, `chapters=${chapterCount}`, `n=${total}`);
    onProgress?.(0, total);

    let done = 0;
    let failed = 0;
    const CHUNK = WARM_CONCURRENCY;
    const queue = [...plan];
    // 一个句子一把：synthesizeHttpAudio 内部先查磁盘缓存，命中即瞬间返回
    const worker = async (): Promise<void> => {
      while (!disposed && !signal.aborted && queue.length > 0 && status() === "stopped") {
        const item = queue.shift();
        if (!item) return;
        const synthStarted = performance.now();
        try {
          const text = await speechText(item.text, item.chapterIndex, signal);
          if (disposed || signal.aborted || status() !== "stopped") return;
          await synthesizeHttpAudio(text, bookId);
        } catch (err) {
          if (signal.aborted) return;
          /* 单句失败不中断整本预热 */
          failed += 1;
          // 逐句失败按 debug 记（整本预热可能成百上千句，汇总在结束时记一条 warn）；
          // 只记序号与原因，句子文本绝不进日志
          log.debug(
            "整本预热单句合成失败",
            `book=${bookId}`,
            `n=${done + 1}/${total}`,
            `ms=${Math.round(performance.now() - synthStarted)}`,
            err,
          );
        }
        done += 1;
        onProgress?.(done, total);
      }
    };
    const workers: Promise<void>[] = [];
    for (let i = 0; i < CHUNK && status() === "stopped"; i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
    const ms = Math.round(performance.now() - started);
    log.info(
      "整本预热结束",
      `book=${bookId}`,
      `done=${done}`,
      `n=${total}`,
      `failed=${failed}`,
      `stopped=${status() !== "stopped"}`,
      `ms=${ms}`,
    );
    // 失败集中在一条汇总里（逐句失败已在上面按 debug 记）
    if (failed > 0) {
      log.warn("整本预热有句子合成失败", `book=${bookId}`, `failed=${failed}`, `n=${total}`);
    }
    return done;
  }

  function dispose(): void {
    disposed = true;
    startToken += 1;
    speechController.abort();
    clearTimerHandle();
    clearNativeWait();
    stopActiveSource();
    void resumeAudioContext().catch(() => {});
    void stopNativeSpeech();
    audioBytesCache.clear();
    itemsChapter = undefined;
    unlistenEvents?.();
    unlistenEvents = undefined;
  }

  function voiceNameForEngine(): string {
    if (isNativeMode()) {
      return nativeVoiceName(currentTtsVoice());
    }
    return t("tts.engine.http");
  }

  return {
    status,
    focus,
    timerMode,
    timerMinutes,
    timerFinishChapter,
    timerRemainSec,
    engine: currentTtsEngine,
    configId: currentTtsConfigId,
    rate: currentTtsRate,
    voice: currentTtsVoice,
    voiceName: voiceNameForEngine,
    error,
    start: startFromView,
    startFromChar,
    stop,
    togglePlay,
    prev,
    next,
    setRate,
    setVoice,
    setEngine,
    setConfig,
    setTimer,
    setTimerFinishChapter,
    noteViewChapter,
    warmup,
    warmBook,
    refreshText,
    dispose,
  };
}
