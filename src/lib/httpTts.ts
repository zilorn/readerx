/**
 * 自定义 HTTP 语音源（用户可配置的 GET/POST 接口）。
 *
 * 约定：
 * - 请求地址/body 里的 `{$TEXT}` 占位会被替换成当前要朗读的句子文本；
 * - 默认对该文本做一次 URL 编码（encodeURIComponent）；
 *   可在占位里带参数关闭或叠加：`{$TEXT?URLencoding=0}` 不编码、
 *   `{$TEXT?URLencoding=2}` 编码两次，数字可任意（N=编码 N 次）；
 * - `{$RATE}` 占位会被替换成当前倍速数值，由服务端自行实现「变速不变调」；
 *   声明了 {$RATE} 的缓存指纹含倍速（不同倍速缓存不同的音频），客户端原速播放；
 * - 地址与 body 中都可使用占位，按各自出现的占位规则独立替换；
 * - 服务端应直接返回音频字节（mp3/wav 等）；POST 的 body 内容类型按
 *   模板启发式判断：以 `{` 或 `[` 开头视为 JSON，其余按表单编码。
 *
 * 预热与缓存：
 * - 合成结果按「书籍 + 配置 id + 句子」持久化（audioCache.ts → Rust 磁盘），
 *   同书同配置下次直接读缓存，不再请求服务端；配置 id 稳定，改地址 / 改配置名
 *   都不会让缓存失效（需要重新合成时新增配置或清除缓存）；
 * - 旧版按「方法|地址|body」指纹存的缓存，在读取未命中时用旧指纹再查一次，
 *   命中后由 Rust 搬到该配置的目录，升级不丢已合成音频；
 * - 播放/预取都会走这里，播放时天然把后续句子预热进缓存（ttsPlayer.ts）。
 *
 * 本模块只负责“文本 → 音频字节”，WebAudio 解码/播放由 ttsPlayer/webAudio 处理。
 */
import { isTauri } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import {
  currentTtsRate,
  currentTtsConfigId,
  httpTtsBody,
  httpTtsMethod,
  httpTtsUrl,
  type HttpTtsMethod,
} from "./ttsSettings";
import { readTtsAudioCache, writeTtsAudioCache } from "./audioCache";
import { describeError } from "./errorReport";
import { t } from "./i18n";
import { createLogger } from "./logger";

/** 自定义源合成细节用 debug 记（失败原因由调用方 ttsPlayer 带书 / 章 / 句序号记 warn） */
const log = createLogger("httpTts");

const MARKER = /\{\$(TEXT|RATE)(?:\?\s*URLencoding=(\d+))?\}/g;
// 先识别完整 JSON 字符串，避免把插入的原文当成 JSON 结构或新的占位符。
const JSON_TOKEN = /"(?:\\.|[^"\\])*"|\{\$(TEXT|RATE)(?:\?\s*URLencoding=(\d+))?\}/g;
/** 非全局副本用于探测占位是否存在（避免 /g 的 lastIndex 状态） */
const HAS_RATE = /\{\$RATE(?:\?\s*URLencoding=\d+)?\}/;

export interface SynthesizedAudio {
  /** 音频 MIME（audio/mpeg / audio/wav / audio/ogg …） */
  mime: string;
  /** 音频原始字节 */
  bytes: Uint8Array;
}

/** Tauri 内走 Rust 侧请求（无 CORS 限制），纯浏览器回退 window.fetch */
function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  if (isTauri()) return tauriFetch(url, init);
  return fetch(url, init);
}

/** 按占位规则对文本编码：无参数 → 一次；0 → 原样；N → N 次 */
function encodeText(text: string, times: number | undefined): string {
  if (times === undefined) return encodeURIComponent(text);
  if (times <= 0) return text;
  let out = text;
  for (let i = 0; i < times; i++) out = encodeURIComponent(out);
  return out;
}

/** 在 url / body 中逐个替换 {$TEXT...} 与 {$RATE...} 占位 */
function applyPlaceholders(template: string, text: string, rate: number): string {
  return template.replace(MARKER, (_full, kind: string, timesRaw?: string) => {
    const times = timesRaw === undefined ? undefined : Number(timesRaw);
    return encodeText(kind === "TEXT" ? text : String(rate), times);
  });
}

function applyJsonPlaceholders(template: string, text: string, rate: number): string {
  try {
    const body = template.replace(JSON_TOKEN, (token, kind?: string, timesRaw?: string) => {
      if (token.startsWith('"')) {
        return JSON.stringify(applyPlaceholders(JSON.parse(token), text, rate));
      }
      const times = timesRaw === undefined ? undefined : Number(timesRaw);
      const value = encodeText(kind === "TEXT" ? text : String(rate), times);
      // JSON 字符串经序列化转义；未加引号的倍速保留数字类型。
      return kind === "TEXT" ? JSON.stringify(value) : value;
    });
    JSON.parse(body);
    return body;
  } catch {
    // JSON.parse 的原始错误可能含正文或接口凭据，只返回固定文案。
    throw new Error(t("tts.error.invalidJsonBody"));
  }
}

/** POST body 的内容类型：JSON 模板与表单模板都能工作 */
function guessContentType(bodyTemplate: string): string {
  const trimmed = bodyTemplate.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "application/json; charset=UTF-8";
  return "application/x-www-form-urlencoded; charset=UTF-8";
}

/** 是否在地址/body 里声明了 {$RATE}（有则倍速由服务端负责，客户端原速播放） */
export function httpHasRatePlaceholder(): boolean {
  return HAS_RATE.test(httpTtsUrl()) || HAS_RATE.test(httpTtsBody());
}

/**
 * 缓存指纹：只认配置 id，不读地址 / 配置名 / body —— 同一份配置里改这些字段
 * 仍复用已合成音频（这是多配置的核心约定）。声明了 {$RATE} 时，倍速不同 →
 * 服务端音频不同，故把倍速并入指纹；未声明时倍速只影响客户端播放，合成产物相同。
 */
export function httpCacheFingerprint(): string {
  const scope = `config:${currentTtsConfigId()}`;
  return httpHasRatePlaceholder() ? `${scope}\u0000rate=${currentTtsRate()}` : scope;
}

async function digestKey(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 16; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/** 句子缓存 key：配置指纹 + 句子文本的 SHA-256 摘要（128 位 hex 前缀） */
export async function sentenceCacheKey(text: string): Promise<string> {
  return digestKey(`${httpCacheFingerprint()}\u0000${text}`);
}

/**
 * 旧版（升级前）的缓存 key：方法|地址|body [+ 倍速] + 句子文本。
 * 仅用于升级后的懒迁移；旧 key 无法反解，只能在读取时用旧指纹重算一次。
 */
export async function legacySentenceCacheKeys(text: string): Promise<string[]> {
  const signature = `${httpTtsMethod()}|${httpTtsUrl()}|${httpTtsBody()}`;
  const keys: string[] = [];
  if (httpHasRatePlaceholder()) {
    keys.push(await digestKey(`${signature}\u0000rate=${currentTtsRate()}\u0000${text}`));
  }
  keys.push(await digestKey(`${signature}\u0000${text}`));
  return keys;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * 请求一次自定义源（优先读本机缓存），把当前句文本合成为音频字节。
 * @param text   当前朗读句
 * @param bookId 书籍 id（缓存按「书籍 + 配置 id」存放；空串/纯浏览器环境跳过磁盘缓存）
 */
export async function synthesizeHttpAudio(text: string, bookId?: string): Promise<SynthesizedAudio> {
  const method: HttpTtsMethod = httpTtsMethod();
  const urlTemplate = httpTtsUrl();
  if (!urlTemplate.trim()) {
    throw new Error(t("tts.error.noUrl"));
  }
  if (!text.trim()) throw new Error(t("tts.error.noText"));

  const started = performance.now();
  // 1) 磁盘缓存命中 → 直接用缓存字节，不再请求服务端
  const book = bookId ?? "";
  const configId = currentTtsConfigId();
  let key = "";
  if (book && configId) {
    key = await sentenceCacheKey(text);
    const legacyKeys = (await legacySentenceCacheKeys(text)).filter((k) => k !== key);
    const hit = await readTtsAudioCache(book, configId, key, legacyKeys);
    if (hit && hit.data) {
      log.debug(
        "自定义源合成命中磁盘缓存",
        `book=${book}`,
        `config=${configId}`,
        `chars=${text.length}`,
        `ms=${Math.round(performance.now() - started)}`,
      );
      return { mime: hit.mime || "audio/mpeg", bytes: base64ToBytes(hit.data) };
    }
  }
  // 句子文本绝不进日志：只记书籍、方法、句长
  log.debug(
    "自定义源合成请求开始",
    `book=${book || "（无）"}`,
    `method=${method}`,
    `chars=${text.length}`,
  );

  // 2) 请求服务端合成
  const rate = currentTtsRate();
  const url = applyPlaceholders(urlTemplate, text, rate);
  const bodyTemplate = httpTtsBody();
  const contentType = guessContentType(bodyTemplate);
  const body = method === "POST" && contentType.startsWith("application/json")
    ? applyJsonPlaceholders(bodyTemplate, text, rate)
    : applyPlaceholders(bodyTemplate, text, rate);

  let res: Response;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const init: RequestInit = { method, signal: controller.signal };
      if (method === "POST" && bodyTemplate.length > 0) {
        init.headers = { "Content-Type": contentType };
        init.body = body;
      }
      res = await httpFetch(url, init);
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      log.debug("自定义源请求超时", `book=${book || "（无）"}`, `ms=${Math.round(performance.now() - started)}`);
      throw new Error(t("tts.error.timeout"));
    }
    log.debug(
      "自定义源请求异常",
      `book=${book || "（无）"}`,
      `ms=${Math.round(performance.now() - started)}`,
      err,
    );
    throw new Error(t("tts.error.requestFailed", { reason: describeError(err) }));
  }

  if (!res.ok) {
    log.debug(
      "自定义源返回非 2xx",
      `book=${book || "（无）"}`,
      `status=${res.status}`,
      `ms=${Math.round(performance.now() - started)}`,
    );
    throw new Error(t("tts.error.httpStatus", { status: res.status }));
  }
  const ct = res.headers.get("content-type") ?? "";
  if (ct && !ct.toLowerCase().startsWith("audio/")) {
    log.debug(
      "自定义源未返回音频",
      `book=${book || "（无）"}`,
      `contentType=${ct || "未知"}`,
      `ms=${Math.round(performance.now() - started)}`,
    );
    throw new Error(
      t("tts.error.notAudio", { contentType: ct || t("common.unknown") }),
    );
  }
  const buf = await res.arrayBuffer();
  if (!buf || buf.byteLength === 0) {
    log.debug("自定义源返回了空音频", `book=${book || "（无）"}`);
    throw new Error(t("tts.error.emptyAudio"));
  }
  const mime = ct || "audio/mpeg";
  const bytes = new Uint8Array(buf);

  // 3) 写盘预热（失败不影响本次播放，等下一句自然覆盖）
  if (book && configId && key) {
    const data64 = bytesToBase64(bytes);
    void writeTtsAudioCache(book, configId, key, data64, mime);
  }

  log.debug(
    "自定义源合成完成",
    `book=${book || "（无）"}`,
    `mime=${mime}`,
    `bytes=${bytes.byteLength}`,
    `ms=${Math.round(performance.now() - started)}`,
  );
  return { mime, bytes };
}
