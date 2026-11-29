/**
 * 听书音频缓存（Rust 后端磁盘缓存）前端桥。
 *
 * 缓存的是一句一句合成好的音频字节，按「书籍 + 配置 id + 句子」存放：
 * Rust 写到应用数据目录 tts-audio/<bookId>/<configId>/ 下，书籍删除/手动清理
 * 时移除。配置 id 创建后不变，所以改地址或配置名仍命中同一份缓存。
 *
 * 升级兼容：旧版把音频平铺在 tts-audio/<bookId>/<旧指纹 key>；读取未命中时
 * 额外传旧 key，Rust 命中后会把文件搬到该配置目录（懒迁移），不必整盘重命名。
 *
 * 纯浏览器 dev（非 Tauri）时全部 no-op，避免打断播放。
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { createLogger } from "./logger";

const log = createLogger("tts-cache");

export interface CachedAudioHit {
  data: string; // base64
  mime: string;
}

export interface TtsCacheStat {
  bookId: string;
  files: number;
  bytes: number;
}

/** 听书缓存总览：各书籍统计 + 当前生效的每本书条目上限（0 = 不限） */
export interface TtsCacheOverview {
  limit: number;
  books: TtsCacheStat[];
}

const tauri = isTauri();

/**
 * 读取一句缓存音频（未命中或不可用返回 null）。
 * @param legacyKeys 旧版指纹 key（升级懒迁移用）；Rust 按顺序在书籍根目录查找，
 *                   命中后搬到 <book>/<configId>/<key>，随后按新 key 命中。
 */
export async function readTtsAudioCache(
  bookId: string,
  configId: string,
  key: string,
  legacyKeys: readonly string[] = [],
): Promise<CachedAudioHit | null> {
  if (!tauri || !bookId || !configId || !key) return null;
  try {
    const hit = await invoke<CachedAudioHit | null>("readerx_tts_cache_get", {
      bookId,
      configId,
      key,
      legacyKeys,
    });
    return hit ?? null;
  } catch (err) {
    // 降级：读不到就当没缓存，重新合成这一句（不记音频数据）
    log.warn(
      "读取听书缓存失败，按未命中处理",
      `bookId=${bookId}`,
      `configId=${configId}`,
      `key=${key}`,
      err,
    );
    return null;
  }
}

/** 写入一句缓存音频（失败只记日志，不影响朗读） */
export async function writeTtsAudioCache(
  bookId: string,
  configId: string,
  key: string,
  data: string,
  mime: string,
): Promise<void> {
  if (!tauri || !bookId || !configId || !key) return;
  try {
    await invoke("readerx_tts_cache_put", { bookId, configId, key, data, mime });
  } catch (err) {
    // 降级：这次没存下来，下次播放这句还得重新合成（不记音频数据）
    log.warn(
      "写入听书缓存失败",
      `bookId=${bookId}`,
      `configId=${configId}`,
      `key=${key}`,
      err,
    );
  }
}

/** 听书缓存统计 + 当前生效上限（设置页展示） */
export async function loadTtsAudioCaches(): Promise<TtsCacheOverview> {
  if (!tauri) return { limit: 0, books: [] };
  try {
    return await invoke<TtsCacheOverview>("readerx_tts_cache_stats");
  } catch (err) {
    // 降级：设置页显示空统计，不影响缓存本身
    log.warn("读取听书缓存统计失败，返回空统计", err);
    return { limit: 0, books: [] };
  }
}

/**
 * 按当前上限立即收敛全部书籍的缓存（调用前须先把新额度写进 `readerx.ttsCacheLimit`）。
 * 下调额度时用它马上释放磁盘，而不是等下一次写缓存才顺带淘汰。
 */
export async function applyTtsAudioCacheLimit(): Promise<void> {
  if (!tauri) return;
  try {
    await invoke("readerx_tts_cache_apply_limit");
  } catch (err) {
    // 降级：额度已写入偏好，本次没立即释放磁盘，下次写缓存时会顺带淘汰
    log.warn("收敛听书缓存额度失败", err);
  }
}

/** 清除缓存：bookId 省略时清空全部 */
export async function clearTtsAudioCache(bookId?: string): Promise<void> {
  if (!tauri) return;
  try {
    await invoke("readerx_tts_cache_clear", { bookId: bookId ?? null });
  } catch (err) {
    // 降级：缓存文件留在磁盘上，用户可再点一次清理
    log.warn(
      "清理听书缓存失败",
      bookId ? `bookId=${bookId}` : "范围=全部书籍",
      err,
    );
  }
}

/** 清除某份自定义源配置在所有书籍下的音频（删除配置时调用） */
export async function clearTtsConfigAudioCache(configId: string): Promise<void> {
  if (!tauri || !configId) return;
  try {
    await invoke("readerx_tts_cache_clear_config", { configId });
  } catch (err) {
    // 降级：配置已删除，残留文件会在额度收敛或清空缓存时被处理
    log.warn("清理配置听书缓存失败", `configId=${configId}`, err);
  }
}
