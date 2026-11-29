/**
 * 听书偏好（引擎 / 音色 / 倍速 / 自定义源多配置）：全局共享，跨会话持久化。
 * 持久化走 Rust 后端（readerx.tts），WebView 不落盘。
 *
 * 引擎分两类：
 * - "native"：系统原生 TTS（默认），音色来自系统已安装语音（ttsEngine.ts）；
 * - "http"：自定义 HTTP 语音源，由用户提供地址/方法与 body，文本用
 *   {$TEXT} 占位注入，服务端返回音频字节由播放器播放（httpTts.ts）。
 * voice 仅在原生引擎下有意义；空串表示跟随系统默认。
 *
 * 自定义源支持多份配置，每份配置有稳定 id（创建后不再变化）。合成音频按
 * 「书籍 + 配置 id」缓存：改地址、改配置名或换 body 都继续复用同一份缓存，
 * 因此缓存目录与请求指纹都不读取地址/名称（见 httpTts.ts、tts-audio/<book>/<config>/）。
 * 需要强制重新合成时，新增一份配置或到「设置 → 听书缓存」清除即可。
 *
 * 旧版（单份自定义源）数据迁移：读取旧字段 httpMethod/httpUrl/httpBody，
 * 生成一份带稳定 id 的配置并立即回写 v2 结构；旧缓存由 Rust 在读取时按旧
 * 请求指纹懒迁移到新目录，不会因为升级丢掉已合成的音频。
 */
import { createSignal } from "solid-js";
import { readState, writeState } from "./backend";

export const TTS_KEY = "readerx.tts";

/** 支持的倍速档位（原生引擎按 1.0=正常语速解释；HTTP 源用 <audio> 播放速率实现） */
export const TTS_RATES = [1, 1.5, 2, 2.5, 3] as const;

export type TtsEngine = "native" | "http";
export type HttpTtsMethod = "GET" | "POST";

/** 配置名的长度上限（输入框与持久化共用，避免超长名字撑坏界面/文件） */
export const TTS_CONFIG_NAME_MAX = 40;

/** 一份自定义 HTTP 语音源配置 */
export interface TtsConfig {
  /** 稳定身份：创建时生成，之后不变；音频缓存按它存放 */
  id: string;
  /** 显示名，可随时修改；不参与缓存寻址 */
  name: string;
  method: HttpTtsMethod;
  url: string;
  body: string;
}

const DEFAULT_ENGINE: TtsEngine = "native";
const DEFAULT_RATE = 1;
const STORE_VERSION = 2;
/** 配置 id 同时用作缓存目录名：只允许文件系统安全的字符 */
const CONFIG_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const [engineSignal, setEngineSignal] = createSignal<TtsEngine>(DEFAULT_ENGINE);
const [voiceSignal, setVoiceSignal] = createSignal<string>("");
const [rateSignal, setRateSignal] = createSignal<number>(DEFAULT_RATE);
const [configsSignal, setConfigsSignal] = createSignal<TtsConfig[]>([]);
const [activeConfigIdSignal, setActiveConfigIdSignal] = createSignal<string>("");

const [pageSplitSignal, setPageSplitSignal] = createSignal(false);

let loaded = false;
let loadPromise: Promise<void> | null = null;

interface StoredTtsPrefs {
  /** v2 起写入；缺失或小于 2 时按 v1 迁移 */
  version?: number;
  pageSplit?: boolean;
  engine?: string;
  voice?: string;
  rate?: number;
  configs?: unknown;
  activeConfigId?: unknown;
  /** v1 的单份自定义源字段（迁移后不再写） */
  httpMethod?: string;
  httpUrl?: string;
  httpBody?: string;
}

const EMPTY_CONFIG: TtsConfig = { id: "", name: "", method: "GET", url: "", body: "" };

function newConfigId(): string {
  // 与书签/注释同样的本地身份生成方式，兼容没有 randomUUID 的 WebView。
  return `cfg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 从旧地址推一个可读的名字；解析失败保持空名（界面显示「未命名配置」）。 */
function nameFromUrl(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  try {
    const host = new URL(value).host;
    return host ? host.slice(0, TTS_CONFIG_NAME_MAX) : "";
  } catch {
    return "";
  }
}

function normalizeConfig(raw: unknown): TtsConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const id = typeof value.id === "string" ? value.id : "";
  if (!CONFIG_ID_PATTERN.test(id)) return null;
  return {
    id,
    name: typeof value.name === "string" ? value.name.slice(0, TTS_CONFIG_NAME_MAX) : "",
    method: value.method === "POST" ? "POST" : "GET",
    url: typeof value.url === "string" ? value.url : "",
    body: typeof value.body === "string" ? value.body : "",
  };
}

/** v1 单份配置 → v2 配置；id 新建后立即回写，保证后续缓存作用域稳定。 */
function configFromLegacy(stored: StoredTtsPrefs): TtsConfig {
  const url = typeof stored.httpUrl === "string" ? stored.httpUrl : "";
  return {
    id: newConfigId(),
    name: nameFromUrl(url),
    method: stored.httpMethod === "POST" ? "POST" : "GET",
    url,
    body: typeof stored.httpBody === "string" ? stored.httpBody : "",
  };
}

function freshConfig(): TtsConfig {
  return { id: newConfigId(), name: "", method: "GET", url: "", body: "" };
}

function dedupeConfigs(list: TtsConfig[]): TtsConfig[] {
  const seen = new Set<string>();
  const out: TtsConfig[] = [];
  for (const config of list) {
    if (seen.has(config.id)) continue;
    seen.add(config.id);
    out.push(config);
  }
  return out;
}

function snapshot(): StoredTtsPrefs {
  return {
    version: STORE_VERSION,
    pageSplit: pageSplitSignal(),
    engine: engineSignal(),
    voice: voiceSignal(),
    rate: rateSignal(),
    configs: configsSignal(),
    activeConfigId: activeConfigIdSignal(),
  };
}

let writeQueue: Promise<void> = Promise.resolve();
function persist(): Promise<void> {
  const prefs = snapshot();
  writeQueue = writeQueue.then(() => writeState(TTS_KEY, prefs));
  return writeQueue;
}

/** 从后端载入一次听书偏好（旧数据在这里迁移并回写） */
export function ensureTtsPrefsLoaded(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    let migrated = false;
    try {
      const stored = await readState<StoredTtsPrefs>(TTS_KEY);
      if (stored && typeof stored === "object") {
        if (typeof stored.pageSplit === "boolean") setPageSplitSignal(stored.pageSplit);
        if (stored.engine === "native" || stored.engine === "http") {
          setEngineSignal(stored.engine);
        }
        if (typeof stored.voice === "string") {
          setVoiceSignal(stored.voice);
        }
        const r = stored.rate;
        if (typeof r === "number" && (TTS_RATES as readonly number[]).includes(r)) {
          setRateSignal(r);
        }

        let configs: TtsConfig[];
        if (Array.isArray(stored.configs)) {
          configs = dedupeConfigs(
            stored.configs
              .map(normalizeConfig)
              .filter((config): config is TtsConfig => config !== null),
          );
          // 结构损坏（如手改状态文件）时退回一份空配置，仍稳定回写
          if (configs.length === 0) {
            configs = [freshConfig()];
            migrated = true;
          }
        } else {
          // v1：单份自定义源 → 多配置列表
          configs = [configFromLegacy(stored)];
          migrated = true;
        }

        const wanted = typeof stored.activeConfigId === "string" ? stored.activeConfigId : "";
        const active = configs.some((config) => config.id === wanted)
          ? wanted
          : configs[0].id;
        if (active !== wanted) migrated = true;

        setConfigsSignal(configs);
        setActiveConfigIdSignal(active);
        if (stored.version !== STORE_VERSION) migrated = true;
      } else {
        // 没有存储：内存里先给一份空配置，用户真正修改时才落盘。
        setConfigsSignal([freshConfig()]);
      }

      if (migrated) await persist();
    } catch {
      /* 后端不可用保持默认 */
      if (configsSignal().length === 0) setConfigsSignal([freshConfig()]);
    }
  })().finally(() => {
    loadPromise = null;
    loaded = true;
  });
  return loadPromise;
}

/** 当前生效的配置（列表为空时返回空配置，避免调用方处理 null） */
export function currentTtsConfig(): TtsConfig {
  const id = activeConfigIdSignal();
  return configsSignal().find((config) => config.id === id) ?? configsSignal()[0] ?? EMPTY_CONFIG;
}

/** 当前配置的稳定 id（音频缓存作用域；空串表示还没有可用配置） */
export function currentTtsConfigId(): string {
  return currentTtsConfig().id;
}

/** 响应式：全部自定义源配置 */
export function ttsConfigs(): TtsConfig[] {
  return configsSignal();
}

/** 响应式：当前选中的配置 id */
export function ttsActiveConfigId(): string {
  return activeConfigIdSignal();
}

export function currentTtsEngine(): TtsEngine {
  return engineSignal();
}

export function setTtsEngine(engine: TtsEngine): void {
  if (engine === engineSignal()) return;
  setEngineSignal(engine);
  persist();
}

export function currentTtsVoice(): string {
  return voiceSignal();
}

export function currentTtsRate(): number {
  return rateSignal();
}

export function setTtsVoice(id: string): void {
  if (id === voiceSignal()) return;
  setVoiceSignal(id);
  persist();
}

export function setTtsRate(rate: number): void {
  if (!(TTS_RATES as readonly number[]).includes(rate)) return;
  if (rate === rateSignal()) return;
  setRateSignal(rate);
  persist();
}

// ---------------------------------------------------------------------------
// 自定义源多配置
// ---------------------------------------------------------------------------

/** 选中一份配置（调用方负责让播放器按新配置重读当前句） */
export function setActiveTtsConfig(id: string): void {
  if (id === activeConfigIdSignal()) return;
  if (!configsSignal().some((config) => config.id === id)) return;
  setActiveConfigIdSignal(id);
  persist();
}

/** 新增一份空配置并选中；返回新配置 id */
export function addTtsConfig(): string {
  const config = freshConfig();
  setConfigsSignal([...configsSignal(), config]);
  setActiveConfigIdSignal(config.id);
  persist();
  return config.id;
}

/** 重命名配置；名称不参与缓存寻址，可随时修改 */
export function renameTtsConfig(id: string, name: string): void {
  const next = name.slice(0, TTS_CONFIG_NAME_MAX);
  const current = configsSignal().find((config) => config.id === id);
  if (!current || current.name === next) return;
  setConfigsSignal(
    configsSignal().map((config) => (config.id === id ? { ...config, name: next } : config)),
  );
  persist();
}

/**
 * 删除配置（至少保留一份）。删除当前配置时自动选中相邻的一份。
 * 返回被删除后生效的配置 id；未删除时返回 null。
 * 调用方负责清理该配置的磁盘缓存（audioCache.clearTtsConfigAudioCache）。
 */
export function removeTtsConfig(id: string): string | null {
  const list = configsSignal();
  if (list.length <= 1) return null;
  const index = list.findIndex((config) => config.id === id);
  if (index < 0) return null;
  const next = list.filter((config) => config.id !== id);
  setConfigsSignal(next);
  if (activeConfigIdSignal() === id) {
    setActiveConfigIdSignal(next[Math.min(index, next.length - 1)].id);
  }
  persist();
  return activeConfigIdSignal();
}

/** 修改当前配置的 HTTP 方法/地址/body（缓存不因这些字段变化而失效） */
function patchCurrentConfig(patch: Partial<Pick<TtsConfig, "method" | "url" | "body">>): void {
  const id = currentTtsConfig().id;
  if (!id) return;
  setConfigsSignal(
    configsSignal().map((config) => (config.id === id ? { ...config, ...patch } : config)),
  );
  persist();
}

export function httpTtsMethod(): HttpTtsMethod {
  return currentTtsConfig().method;
}

export function httpTtsUrl(): string {
  return currentTtsConfig().url;
}

export function httpTtsBody(): string {
  return currentTtsConfig().body;
}

export function httpTtsConfigured(): boolean {
  return httpTtsUrl().trim().length > 0;
}

export function setHttpTtsMethod(method: HttpTtsMethod): void {
  if (method === httpTtsMethod()) return;
  patchCurrentConfig({ method });
}

export function setHttpTtsUrl(url: string): void {
  if (url === httpTtsUrl()) return;
  patchCurrentConfig({ url });
}

export function setHttpTtsBody(body: string): void {
  if (body === httpTtsBody()) return;
  patchCurrentConfig({ body });
}

export const currentTtsPageSplit = pageSplitSignal;

export function setTtsPageSplit(enabled: boolean): void {
  if (enabled === pageSplitSignal()) return;
  setPageSplitSignal(enabled);
  persist();
}
