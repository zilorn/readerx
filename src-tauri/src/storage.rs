//! 持久化层（App 侧）：偏好 / 书架 / 分章规则等状态、听书缓存、以及应用数据根目录。
//!
//! - 分组与规则存 SQLite，书架状态是 books 元信息中的进度视图；其他状态按 key 存 JSON；
//! - **本地书籍**存入 `books.sqlite3`（见 `book_store.rs` 和 `book_store/sqlite.rs`）；
//! - **书源与书源登录态**由 `readerx-source` crate 实现（见文件末尾的转发段）。
//!
//! 全部为同步磁盘 I/O，仅对 `commands` 暴露；WebView 侧只通过 command 访问。

use crate::models::{BookSource, TtsCacheStat};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;
use tauri::{AppHandle, Manager};

/// 测试用的数据根覆盖（见 [`pin_data_root`]）。
///
/// **不用环境变量**：`std::env::set_var` 在多线程进程里与并发的 `env::var` 是未定义行为
/// （libtest 默认多线程跑用例），表现就是偶发的卡死。这里用一个带锁的进程内覆盖，
/// 并由测试自己保证「同一时刻只有一台设备在读它」。
fn data_root_override() -> &'static Mutex<Option<PathBuf>> {
    static OVERRIDE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    OVERRIDE.get_or_init(|| Mutex::new(None))
}

/// 把数据根钉到 `root`，返回的守卫销毁时还原（集成测试专用，见 `lib.rs` 的再导出）。
pub fn pin_data_root(root: Option<PathBuf>) -> DataRootPin {
    let previous = {
        let mut slot = data_root_override().lock().unwrap_or_else(|e| e.into_inner());
        std::mem::replace(&mut *slot, root)
    };
    DataRootPin { previous }
}

/// [`pin_data_root`] 的守卫：销毁时把上一个值放回去。
pub struct DataRootPin {
    previous: Option<PathBuf>,
}

impl Drop for DataRootPin {
    fn drop(&mut self) {
        let mut slot = data_root_override().lock().unwrap_or_else(|e| e.into_inner());
        *slot = self.previous.take();
    }
}

/// 当前钉住的数据根（没有钉住时为 `None`）。
fn pinned_data_root() -> Option<PathBuf> {
    data_root_override()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// 应用数据根目录（书籍 / 状态 / 听书缓存 / 书源共用的那一层）。
///
/// 测试可以把它钉到别的目录（见 [`pin_data_root`]）：一个进程里要验「第二台设备」的
/// 书库，而 `AppHandle` 只会指向本机那一份。
pub(crate) fn data_root<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    if let Some(root) = pinned_data_root() {
        return Ok(root);
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录: {e}"))?;
    Ok(dir)
}

/// 同上，但允许调用方**指定**一个数据根。
///
/// 给「一个进程里跑两台设备」用（集成测试的同步夹具）：书库读写的根必须是**这台设备**
/// 的根，而 `AppHandle` 只会指向本机那一份 —— 用环境变量在调用时切换是不可靠的
/// （引擎在任何时刻才去读对端的书库，读到哪一份取决于当时变量是什么）。
pub(crate) fn data_root_at<R: tauri::Runtime>(
    app: &AppHandle<R>,
    root: Option<&Path>,
) -> Result<PathBuf, String> {
    match root {
        Some(root) => Ok(root.to_path_buf()),
        None => data_root(app),
    }
}

pub(crate) fn ensure_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("创建目录失败: {e}"))
}

/// 状态文件目录（`state/`，不存在时创建）
pub(crate) fn state_dir<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = data_root(app)?.join("state");
    ensure_dir(&dir)?;
    Ok(dir)
}

pub(crate) fn valid_state_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 80
        && !key.contains("..")
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

pub(crate) fn valid_component(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && name.len() <= 160
        && !name.contains(['/', '\\'])
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn state_transaction() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|error| error.into_inner())
}

fn state_path<R: tauri::Runtime>(app: &AppHandle<R>, key: &str) -> Result<PathBuf, String> {
    if !valid_state_key(key) {
        return Err("非法的状态 key".to_string());
    }
    Ok(state_dir(app)?.join(format!("{key}.json")))
}

fn read_state_path(path: &Path) -> Result<Option<Value>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(path).map_err(|e| format!("读取状态失败: {e}"))?;
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| format!("解析状态失败: {e}"))
}

/// 临时文件与目标在同一目录；提交前失败保留旧状态，Unix 提交后同步目录项。
fn write_state_path(path: &Path, value: &impl serde::Serialize) -> Result<(), String> {
    // 在替换前打开目录，避免打开失败时状态已经提交。
    #[cfg(unix)]
    let directory = fs::File::open(path.parent().ok_or("状态文件缺少父目录")?)
        .map_err(|e| format!("打开状态目录失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    let result = (|| {
        let mut file = fs::File::create(&tmp).map_err(|e| format!("写入状态失败: {e}"))?;
        serde_json::to_writer_pretty(&mut file, value).map_err(|e| format!("序列化失败: {e}"))?;
        file.sync_all().map_err(|e| format!("写入状态失败: {e}"))?;
        drop(file);
        // 不先删除目标；替换失败时仍可读取旧状态。
        fs::rename(&tmp, path).map_err(|e| format!("替换状态失败: {e}"))?;
        #[cfg(unix)]
        directory
            .sync_all()
            .map_err(|e| format!("状态已替换，但同步状态目录失败: {e}"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub(crate) fn read_state<R: tauri::Runtime>(
    app: &AppHandle<R>,
    key: &str,
) -> Result<Option<Value>, String> {
    if crate::book_store::state::handles(key) {
        return crate::book_store::state::read_at(&data_root(app)?, key);
    }
    let _transaction = state_transaction();
    read_state_path(&state_path(app, key)?)
}

pub(crate) fn write_state<R: tauri::Runtime>(
    app: &AppHandle<R>,
    key: &str,
    value: &Value,
) -> Result<(), String> {
    if crate::book_store::state::handles(key) {
        crate::book_store::state::update_at(&data_root(app)?, key, |state| { *state = Some(value.clone()); Ok(()) })?;
        return Ok(());
    }
    let _transaction = state_transaction();
    write_state_path(&state_path(app, key)?, value)
}

/// 读、合并、比较和原子落盘在同一事务内；闭包不能再调用状态存储或同步引擎。
pub(crate) fn update_state<R: tauri::Runtime>(
    app: &AppHandle<R>,
    key: &str,
    update: impl FnOnce(&mut Option<Value>) -> Result<(), String>,
) -> Result<bool, String> {
    if crate::book_store::state::handles(key) {
        return crate::book_store::state::update_at(&data_root(app)?, key, update);
    }
    update_state_path(&state_path(app, key)?, update)
}

fn update_state_path(
    path: &Path,
    update: impl FnOnce(&mut Option<Value>) -> Result<(), String>,
) -> Result<bool, String> {
    let _transaction = state_transaction();
    let current = read_state_path(path)?;
    let mut next = current.clone();
    update(&mut next)?;
    if next == current {
        return Ok(false);
    }
    match next {
        Some(value) => write_state_path(path, &value)?,
        None => {
            if path.exists() {
                fs::remove_file(path).map_err(|e| format!("删除状态失败: {e}"))?;
            }
        }
    }
    Ok(true)
}

/// 书架增量：初始化仅补缺失记录，更新/删除仅影响请求指定的书。
pub(crate) fn patch_shelf(
    state: &mut Option<Value>,
    entries: &serde_json::Map<String, Value>,
    mode: &str,
) -> Result<Value, String> {
    let shelf = state.get_or_insert_with(|| serde_json::json!({}));
    let map = shelf.as_object_mut().ok_or("书架状态格式错误")?;
    match mode {
        "ensure" | "update" => {
            for (id, entry) in entries {
                if mode == "ensure" && map.contains_key(id) {
                    continue;
                }
                if entry.is_null() {
                    map.remove(id);
                } else {
                    map.insert(id.clone(), entry.clone());
                }
            }
        }
        "reset" => {
            let now = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            for (id, entry) in map.iter_mut() {
                *entry = serde_json::json!({"bookId": id, "chapter": 0, "updatedAt": now});
            }
        }
        _ => return Err("非法的书架更新模式".to_string()),
    }
    Ok(shelf.clone())
}

pub(crate) fn remove_state<R: tauri::Runtime>(app: &AppHandle<R>, key: &str) -> Result<(), String> {
    if crate::book_store::state::handles(key) {
        crate::book_store::state::update_at(&data_root(app)?, key, |state| { *state = None; Ok(()) })?;
        return Ok(());
    }
    let _transaction = state_transaction();
    let path = state_path(app, key)?;
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("删除状态失败: {e}"))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 听书音频缓存：按「书籍 + 自定义源配置 id」分目录存放（每句一个文件 + .mime 元数据）。
// WebView 不落盘：全部经 command 读写；文件数超上限时按修改时间淘汰最旧。
// 配置 id 创建后不变，改地址 / 配置名不会换目录，已合成音频继续复用。
// 上限是**每本书（所有配置合计）**的条目数，用户可在「设置 → 数据 → 听书缓存」
// 里调整（`readerx.ttsCacheLimit`，0 = 不限）。
//
// 旧版缓存平铺在 tts-audio/<book>/<旧指纹 key>。读取未命中时按调用方给的旧 key
// 再查一次，命中后搬到 tts-audio/<book>/<config>/<key>（懒迁移），升级不丢音频。
// ---------------------------------------------------------------------------

/// 每本书最多保留的音频条目数的默认值（未设置偏好时用它）
pub(crate) const TTS_CACHE_LIMIT_DEFAULT: u64 = 1500;
/// 上限：再大就没有「上限」的意义了，同时避免误配置吃掉整块磁盘
pub(crate) const TTS_CACHE_LIMIT_MAX: u64 = 200_000;
/// 用户偏好 key（与 `readerx.onlineConcurrency` 同口径：Rust 侧直接读这个文件）
const TTS_CACHE_LIMIT_KEY: &str = "readerx.ttsCacheLimit";
/// 「不限」在偏好里的取值（JSON 数字 0）；对外部传入的非法值一律回落到默认值
const TTS_CACHE_LIMIT_UNLIMITED: u64 = 0;

fn valid_audio_key(key: &str) -> bool {
    // 不含 `.`：音频文件与它的 `.mime` 元数据靠 `with_extension` 互相推导，
    // key 里出现点会让 `a.b` 的元数据被当成 `a.mime`（见 prune_tts_cache_files）。
    !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

/// 配置 id 同时是缓存目录名：沿用状态/书籍 id 的安全字符集，并拒绝点号
/// （与前端生成规则保持一致，避免 `..`/扩展名之类歧义）。
fn valid_tts_config_id(id: &str) -> bool {
    valid_component(id) && !id.contains('.')
}

/// 归一化偏好里的上限：非法 / 缺失 → 默认值；0 表示不限；其余截断到 [1, MAX]。
pub(crate) fn normalize_tts_cache_limit(raw: Option<u64>) -> u64 {
    match raw {
        None => TTS_CACHE_LIMIT_DEFAULT,
        Some(TTS_CACHE_LIMIT_UNLIMITED) => TTS_CACHE_LIMIT_UNLIMITED,
        Some(v) => v.min(TTS_CACHE_LIMIT_MAX),
    }
}

/// 生效的每本书音频条目上限（0 = 不限）。读不到偏好时用默认值。
/// 写入与「改设置后立即收敛」两处共用，保证两边的上限口径一致。
pub(crate) fn tts_cache_limit<R: tauri::Runtime>(app: &AppHandle<R>) -> u64 {
    let raw = read_state(app, TTS_CACHE_LIMIT_KEY)
        .ok()
        .flatten()
        .and_then(|v| v.as_u64());
    normalize_tts_cache_limit(raw)
}

fn tts_cache_dir<R: tauri::Runtime>(app: &AppHandle<R>, book_id: &str) -> Result<PathBuf, String> {
    if !valid_component(book_id) {
        return Err("非法的书籍 id".to_string());
    }
    Ok(data_root(app)?.join("tts-audio").join(book_id))
}

fn tts_config_dir<R: tauri::Runtime>(
    app: &AppHandle<R>,
    book_id: &str,
    config_id: &str,
) -> Result<PathBuf, String> {
    if !valid_tts_config_id(config_id) {
        return Err("非法的配置 id".to_string());
    }
    Ok(tts_cache_dir(app, book_id)?.join(config_id))
}

/// 删除某本书的听书音频缓存目录（不存在也不报错）。删书时随书一起清理。
pub(crate) fn remove_book_tts_cache<R: tauri::Runtime>(
    app: &AppHandle<R>, book_id: &str,
) -> Result<(), String> {
    let dir = tts_cache_dir(app, book_id)?;
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("清理听书缓存失败: {e}"))?;
    }
    Ok(())
}

/// 写入一句缓存音频到该配置目录；整本书条目数超限时淘汰最旧（按修改时间）。
pub(crate) fn put_tts_audio<R: tauri::Runtime>(
    app: &AppHandle<R>,
    book_id: &str,
    config_id: &str,
    key: &str,
    mime: &str,
    bytes: &[u8],
) -> Result<(), String> {
    if !valid_audio_key(key) {
        return Err("非法的音频缓存 key".to_string());
    }
    let dir = tts_config_dir(app, book_id, config_id)?;
    ensure_dir(&dir)?;
    fs::write(dir.join(key), bytes).map_err(|e| format!("写入听书缓存失败: {e}"))?;
    fs::write(dir.join(format!("{key}.mime")), mime)
        .map_err(|e| format!("写入听书缓存元数据失败: {e}"))?;
    prune_tts_cache(&tts_cache_dir(app, book_id)?, tts_cache_limit(app));
    Ok(())
}

fn read_cached_audio(dir: &Path, key: &str) -> Result<Option<(String, Vec<u8>)>, String> {
    let data_path = dir.join(key);
    if !data_path.is_file() {
        return Ok(None);
    }
    let mime = fs::read_to_string(dir.join(format!("{key}.mime")))
        .unwrap_or_else(|_| "audio/mpeg".to_string());
    let bytes = fs::read(&data_path).map_err(|e| format!("读取听书缓存失败: {e}"))?;
    Ok(Some((mime, bytes)))
}

/// 把旧版平铺的缓存文件搬到该配置目录；搬不动就保持原样等下次/淘汰。
fn migrate_legacy_audio(book_dir: &Path, dir: &Path, legacy_key: &str, key: &str) -> bool {
    let old_data = book_dir.join(legacy_key);
    if !old_data.is_file() {
        return false;
    }
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let new_data = dir.join(key);
    if new_data.exists() {
        // 上一次迁移已经写好目标，旧文件只是重复副本
        let _ = fs::remove_file(&old_data);
    } else if fs::rename(&old_data, &new_data).is_err() {
        let Ok(bytes) = fs::read(&old_data) else {
            return false;
        };
        if fs::write(&new_data, bytes).is_err() {
            return false;
        }
        let _ = fs::remove_file(&old_data);
    }
    let old_mime = book_dir.join(format!("{legacy_key}.mime"));
    let new_mime = dir.join(format!("{key}.mime"));
    if old_mime.is_file() {
        if new_mime.exists() {
            let _ = fs::remove_file(&old_mime);
        } else if let Ok(mime) = fs::read_to_string(&old_mime) {
            let _ = fs::write(&new_mime, mime);
            let _ = fs::remove_file(&old_mime);
        }
    }
    true
}

/// 读取一句缓存音频的落盘部分（便于单测）：先查配置目录，未命中再按旧 key 懒迁移。
fn read_or_migrate_audio(
    book_dir: &Path,
    dir: &Path,
    key: &str,
    legacy_keys: &[String],
) -> Result<Option<(String, Vec<u8>)>, String> {
    if let Some(hit) = read_cached_audio(dir, key)? {
        return Ok(Some(hit));
    }
    if legacy_keys.is_empty() || !book_dir.is_dir() {
        return Ok(None);
    }
    for legacy in legacy_keys {
        if legacy == key || !valid_audio_key(legacy) {
            continue;
        }
        if migrate_legacy_audio(book_dir, dir, legacy, key) {
            log::debug!("听书缓存已从旧布局迁移");
            return read_cached_audio(dir, key);
        }
    }
    Ok(None)
}

/// 读取一句缓存音频；先查该配置目录，未命中再按旧版 key 懒迁移；都不存在返回 None。
pub(crate) fn get_tts_audio<R: tauri::Runtime>(
    app: &AppHandle<R>,
    book_id: &str,
    config_id: &str,
    key: &str,
    legacy_keys: &[String],
) -> Result<Option<(String, Vec<u8>)>, String> {
    if !valid_audio_key(key) {
        return Err("非法的音频缓存 key".to_string());
    }
    let dir = tts_config_dir(app, book_id, config_id)?;
    let book_dir = tts_cache_dir(app, book_id)?;
    read_or_migrate_audio(&book_dir, &dir, key, legacy_keys)
}

/// 收集一本书下所有音频文件（书籍根目录的旧版平铺文件 + 各配置子目录），
/// 不跟随符号链接、最多下探一层，避免误删缓存目录外的东西。
fn collect_tts_audio(dir: &Path, depth: u8, out: &mut Vec<(SystemTime, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            if depth == 0 {
                collect_tts_audio(&path, 1, out);
            }
            continue;
        }
        if path.extension().and_then(|s| s.to_str()) == Some("mime") {
            continue;
        }
        out.push((meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), path));
    }
}

/// 淘汰最旧的音频文件（保留 .mime 不参与计数；删除时连同元数据一起删）。
/// `limit` 为 0 表示不限，直接返回。
fn prune_tts_cache(dir: &Path, limit: u64) {
    if limit == TTS_CACHE_LIMIT_UNLIMITED {
        return;
    }
    let mut audios: Vec<(SystemTime, PathBuf)> = Vec::new();
    collect_tts_audio(dir, 0, &mut audios);
    prune_tts_cache_files(select_tts_cache_evictions(audios, limit));
    remove_empty_tts_dirs(dir);
}

/// 淘汰后清掉空的配置目录（书籍根目录保留）。
fn remove_empty_tts_dirs(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let empty = fs::read_dir(&path).map(|mut it| it.next().is_none()).unwrap_or(false);
        if empty {
            let _ = fs::remove_dir(&path);
        }
    }
}

/// 删除淘汰出来的音频文件，并连带删除同名 `.mime` 元数据。
/// key 不含点（见 `valid_audio_key`），所以 `with_extension` 能正确指向元数据。
fn prune_tts_cache_files(evicted: Vec<PathBuf>) {
    if evicted.is_empty() {
        return;
    }
    // 「整本预热完，前面章节的音频却被静默淘汰」曾经是个查不出来的问题：
    // 淘汰必须留痕，出问题时能对上「额度 / 实际句数」
    log::debug!("听书缓存淘汰 n={}", evicted.len());
    for path in evicted {
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("mime"));
    }
}

/// 淘汰决策的纯函数部分（便于单测）：按修改时间从旧到新，返回需要删除的路径。
/// 调用方负责真正删盘。
fn select_tts_cache_evictions(
    mut audios: Vec<(SystemTime, PathBuf)>,
    limit: u64,
) -> Vec<PathBuf> {
    if limit == TTS_CACHE_LIMIT_UNLIMITED || audios.len() as u64 <= limit {
        return Vec::new();
    }
    audios.sort_by_key(|(t, _)| *t);
    let excess = audios.len() as u64 - limit;
    audios.into_iter().take(excess as usize).map(|(_, path)| path).collect()
}

/// 按当前偏好上限收敛**全部**书籍的听书缓存（改设置后立即生效，不必等下一次写入）。
pub(crate) fn apply_tts_cache_limit<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let limit = tts_cache_limit(app);
    let root = data_root(app)?.join("tts-audio");
    if !root.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(&root).map_err(|e| format!("读取听书缓存目录失败: {e}"))?.flatten() {
        let dir_path = entry.path();
        if dir_path.is_dir() {
            prune_tts_cache(&dir_path, limit);
        }
    }
    Ok(())
}

/// 各书籍的听书缓存统计（仅统计有缓存的书籍）
pub(crate) fn list_tts_cache<R: tauri::Runtime>(
    app: &AppHandle<R>,
) -> Result<Vec<TtsCacheStat>, String> {
    let root = data_root(app)?.join("tts-audio");
    if !root.exists() {
        return Ok(Vec::new());
    }
    let mut stats = Vec::new();
    for entry in fs::read_dir(&root).map_err(|e| format!("读取听书缓存目录失败: {e}"))?.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let (files, bytes) = tts_cache_footprint(&dir_path);
        if files > 0 {
            let book_id = entry.file_name().to_string_lossy().into_owned();
            stats.push(TtsCacheStat { book_id, files, bytes });
        }
    }
    stats.sort_by(|a, b| a.book_id.cmp(&b.book_id));
    Ok(stats)
}

/// 统计一本书的音频条目数与字节数（旧版平铺 + 各配置目录）。
fn tts_cache_footprint(dir: &Path) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    let mut add = |path: &Path| {
        if path.extension().and_then(|s| s.to_str()) == Some("mime") {
            return;
        }
        let Ok(meta) = fs::symlink_metadata(path) else {
            return;
        };
        if !meta.is_file() {
            return;
        }
        files += 1;
        bytes += meta.len();
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            if let Ok(sub) = fs::read_dir(&path) {
                for file in sub.flatten() {
                    add(&file.path());
                }
            }
        } else {
            add(&path);
        }
    }
    (files, bytes)
}

/// 清除某份配置在全部书籍下的缓存（删除配置时调用）。
pub(crate) fn clear_tts_config_cache<R: tauri::Runtime>(
    app: &AppHandle<R>,
    config_id: &str,
) -> Result<(), String> {
    if !valid_tts_config_id(config_id) {
        return Err("非法的配置 id".to_string());
    }
    let root = data_root(app)?.join("tts-audio");
    if !root.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(&root).map_err(|e| format!("读取听书缓存目录失败: {e}"))?.flatten() {
        let book_dir = entry.path();
        if !book_dir.is_dir() {
            continue;
        }
        let dir = book_dir.join(config_id);
        if dir.is_dir() {
            fs::remove_dir_all(&dir).map_err(|e| format!("清除配置听书缓存失败: {e}"))?;
        }
    }
    // 旧版平铺文件无法反推属于哪份配置，留给额度淘汰/清空缓存处理。
    log::info!("已清除配置听书缓存 config={config_id}");
    Ok(())
}

/// 清除听书缓存：book_id 为 None 清空全部书籍
pub(crate) fn clear_tts_cache<R: tauri::Runtime>(
    app: &AppHandle<R>, book_id: Option<&str>,
) -> Result<(), String> {
    match book_id {
        Some(id) => {
            let dir = tts_cache_dir(app, id)?;
            if dir.exists() {
                fs::remove_dir_all(&dir).map_err(|e| format!("清除听书缓存失败: {e}"))?;
            }
        }
        None => {
            let root = data_root(app)?.join("tts-audio");
            if root.exists() {
                fs::remove_dir_all(&root).map_err(|e| format!("清除听书缓存失败: {e}"))?;
            }
        }
    }
    match book_id {
        Some(id) => log::info!("已清除听书缓存 book={id}"),
        None => log::info!("已清除全部听书缓存"),
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 书源 / 书源登录态：实现在书源引擎 crate（readerx-source::store）
// ---------------------------------------------------------------------------
//
// 目录与文件格式由核心 crate 定义，App 与独立二进制（readerx-source CLI）共用同一份：
//   <appData>/book_sources/<id>.json      书源定义（BookSource）
//   <appData>/source_sessions/<id>.json   { url, cookie, updated_at }
//
// 这里只做一层薄转发：命令层签名不变，书源读写的唯一实现在核心 crate，
// 避免 App 与 CLI 各写一套格式而互相读不懂。

/// 读取单个书源；不存在返回 Ok(None)
pub(crate) fn get_book_source<R: tauri::Runtime>(
    _app: &AppHandle<R>, id: &str,
) -> Result<Option<BookSource>, String> {
    readerx_source::store::get_source(id)
}

/// 列出全部书源（含 js，供引擎使用）；调用方需要摘要时再裁剪
pub(crate) fn list_book_sources<R: tauri::Runtime>(
    _app: &AppHandle<R>,
) -> Result<Vec<BookSource>, String> {
    readerx_source::store::list_sources()
}

pub(crate) fn delete_book_source<R: tauri::Runtime>(
    app: &AppHandle<R>, id: &str,
) -> Result<(), String> {
    if !valid_component(id) {
        return Err("非法的书源 id".to_string());
    }
    readerx_source::store::delete_source(id)?;
    // 顺带清掉该书源保存的网页登录 Cookie（独立文件，见 webview_login.rs）
    remove_source_login_cookie(app, id)?;
    Ok(())
}

/// 清除全部书源上指向该分组的归属（书源分组被删除时调用），返回被改写的书源。
/// 组清单存在前端偏好里，源文件里的 `groupId` 必须在删组时一并清掉，
/// 否则会留下指向已删分组的悬空引用。整批改写都在 Rust 侧完成，不走 IPC 往返；
/// 返回改写的书源是让调用方把它们重新发布给同步（归属变了，对端也要跟着变）。
pub(crate) fn clear_book_source_group<R: tauri::Runtime>(
    _app: &AppHandle<R>, group_id: &str,
) -> Result<Vec<BookSource>, String> {
    let mut cleared = Vec::new();
    for mut source in readerx_source::store::list_sources()? {
        if source.group_id.as_deref() != Some(group_id) {
            continue;
        }
        source.group_id = None;
        readerx_source::store::put_source(&source)?;
        cleared.push(source);
    }
    Ok(cleared)
}

/// 读取书源已保存的网页登录 Cookie；没有返回 Ok(None)。
pub(crate) fn read_source_login_cookie<R: tauri::Runtime>(
    _app: &AppHandle<R>,
    id: &str,
) -> Result<Option<String>, String> {
    readerx_source::store::read_login_cookie(id)
}

/// 覆盖式保存书源最近一次网页登录捕获到的 Cookie。
/// 覆盖式写入某书源的登录 Cookie（独立文件，与书源 JSON 分离）。
/// 当前写入由 `readerx_source::auth::persist_login_outcome` 统一完成（App 与 CLI 共用），
/// 这里保留同一入口供后续需要直接落盘的调用方使用，避免两处各写一套格式。
#[allow(dead_code)]
pub(crate) fn write_source_login_cookie<R: tauri::Runtime>(
    _app: &AppHandle<R>,
    id: &str,
    url: &str,
    cookie: &str,
) -> Result<(), String> {
    readerx_source::store::write_login_cookie(id, url, cookie)
}

/// 删除书源保存的登录态（Cookie + 存储快照一并清掉；存在与否均 Ok）。
pub(crate) fn remove_source_login_cookie<R: tauri::Runtime>(
    _app: &AppHandle<R>, id: &str,
) -> Result<(), String> {
    readerx_source::store::remove_login_cookie(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    struct InterruptedState;

    impl serde::Serialize for InterruptedState {
        fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            use serde::ser::SerializeMap;
            let mut map = serializer.serialize_map(Some(2))?;
            map.serialize_entry("chapter", &42)?;
            Err(serde::ser::Error::custom("模拟写入中断"))
        }
    }

    #[test]
    fn interrupted_state_write_preserves_old_json_and_cleans_temp() {
        let dir = std::env::temp_dir()
            .join(format!("readerx-state-interrupted-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("shelf.json");
        let old = serde_json::json!({"chapter": 7, "group": "reading", "theme": "dark"});
        write_state_path(&path, &old).unwrap();
        let original = fs::read(&path).unwrap();
        assert!(write_state_path(&path, &InterruptedState).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(read_state_path(&path).unwrap(), Some(old));
        assert!(!path.with_extension("json.tmp").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn state_write_replaces_existing_json_and_ignores_crash_leftover() {
        let dir = std::env::temp_dir()
            .join(format!("readerx-state-replace-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("preferences.json");
        let old = serde_json::json!({"theme": "dark", "extra": "old data"});
        write_state_path(&path, &old).unwrap();
        fs::write(path.with_extension("json.tmp"), b"{\"theme\":").unwrap();
        assert_eq!(read_state_path(&path).unwrap(), Some(old));
        let new = serde_json::json!({"theme": "light"});
        write_state_path(&path, &new).unwrap();
        assert_eq!(read_state_path(&path).unwrap(), Some(new));
        assert!(!path.with_extension("json.tmp").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_state_replace_preserves_target_and_cleans_temp() {
        let dir = std::env::temp_dir()
            .join(format!("readerx-state-rename-failure-{}", std::process::id()));
        let path = dir.join("groups.json");
        // 目录充当不可替换的目标，稳定触发 rename 失败。
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("marker"), b"keep").unwrap();
        assert!(write_state_path(&path, &serde_json::json!([])).is_err());
        assert_eq!(fs::read(path.join("marker")).unwrap(), b"keep");
        assert!(!path.with_extension("json.tmp").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn concurrent_state_updates_preserve_every_entry() {
        let dir =
            std::env::temp_dir().join(format!("readerx-state-transaction-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("shelf.json");
        write_state_path(&path, &serde_json::json!({})).unwrap();
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            for i in 0..8 {
                let start = &start;
                let path = &path;
                scope.spawn(move || {
                    start.wait();
                    update_state_path(path, |state| {
                        let map = state.as_mut().unwrap().as_object_mut().unwrap();
                        std::thread::yield_now();
                        map.insert(i.to_string(), serde_json::json!({"chapter": i}));
                        Ok(())
                    })
                    .unwrap();
                });
            }
        });
        assert_eq!(
            read_state_path(&path)
                .unwrap()
                .unwrap()
                .as_object()
                .unwrap()
                .len(),
            8
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn shelf_delta_preserves_remote_progress_and_ensure_does_not_reset_it() {
        let mut state = Some(serde_json::json!({"remote": {"chapter": 7}, "local": {"chapter": 2}}));
        let ensure = serde_json::json!({"remote": {"chapter": 0}});
        patch_shelf(&mut state, ensure.as_object().unwrap(), "ensure").unwrap();
        assert_eq!(state.as_ref().unwrap()["remote"]["chapter"], 7);
        let update = serde_json::json!({"local": {"chapter": 3}});
        patch_shelf(&mut state, update.as_object().unwrap(), "update").unwrap();
        assert_eq!(state.as_ref().unwrap()["remote"]["chapter"], 7);
        assert_eq!(state.as_ref().unwrap()["local"]["chapter"], 3);
        let delete = serde_json::json!({"local": null});
        patch_shelf(&mut state, delete.as_object().unwrap(), "update").unwrap();
        assert!(state.as_ref().unwrap().get("local").is_none());
        patch_shelf(&mut state, &serde_json::Map::new(), "reset").unwrap();
        assert_eq!(state.as_ref().unwrap()["remote"]["chapter"], 0);
    }

    /// 造 n 个条目，修改时间从旧到新递增（下标越大越新）
    fn audios(n: usize) -> Vec<(SystemTime, PathBuf)> {
        let base = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        (0..n)
            .map(|i| {
                (
                    base + Duration::from_secs(i as u64),
                    PathBuf::from(format!("/tmp/tts-audio/book/{i:04}")),
                )
            })
            .collect()
    }

    fn evicted_names(n: usize, limit: u64) -> Vec<String> {
        select_tts_cache_evictions(audios(n), limit)
            .into_iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn keeps_everything_under_limit() {
        assert!(evicted_names(10, 1500).is_empty());
        assert!(evicted_names(10, 10).is_empty());
    }

    #[test]
    fn evicts_oldest_first_and_only_the_excess() {
        // 12 条、上限 10 → 只淘汰最旧的 2 条，且顺序是从旧到新
        assert_eq!(
            evicted_names(12, 10),
            vec!["0000".to_string(), "0001".to_string()]
        );
    }

    #[test]
    fn limit_zero_means_unlimited() {
        assert!(evicted_names(5_000, TTS_CACHE_LIMIT_UNLIMITED).is_empty());
    }

    #[test]
    fn eviction_targets_the_mime_metadata_when_deleting() {
        // `with_extension` 必须落在 `<key>.mime` 上（前提：key 本身不含点）
        let audio = PathBuf::from("/tmp/tts-audio/book/00ab12cd");
        assert_eq!(
            audio.with_extension("mime"),
            PathBuf::from("/tmp/tts-audio/book/00ab12cd.mime")
        );
    }

    #[test]
    fn normalize_falls_back_to_default_and_clamps() {
        assert_eq!(normalize_tts_cache_limit(None), TTS_CACHE_LIMIT_DEFAULT);
        assert_eq!(normalize_tts_cache_limit(Some(3000)), 3000);
        assert_eq!(normalize_tts_cache_limit(Some(0)), TTS_CACHE_LIMIT_UNLIMITED);
        assert_eq!(
            normalize_tts_cache_limit(Some(TTS_CACHE_LIMIT_MAX + 1)),
            TTS_CACHE_LIMIT_MAX
        );
    }

    #[test]
    fn audio_key_rejects_dots() {
        // 含点的 key 会破坏 `.mime` 的推导，必须拒绝
        assert!(valid_audio_key("00ab12cd"));
        assert!(valid_audio_key("a-b_c9"));
        assert!(!valid_audio_key("a.b"));
        assert!(!valid_audio_key(""));
    }

    #[test]
    fn config_id_must_be_a_safe_directory_name() {
        assert!(valid_tts_config_id("cfg-abc_123"));
        assert!(!valid_tts_config_id(""));
        assert!(!valid_tts_config_id(".."));
        assert!(!valid_tts_config_id("a/b"));
        assert!(!valid_tts_config_id("cfg.a"));
    }

    fn temp_cache_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "readerx-tts-{tag}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn cache_footprint_counts_legacy_and_config_files() {
        // 旧版平铺文件与配置子目录都要计入，`.mime` 元数据不计
        let dir = temp_cache_dir("footprint");
        fs::create_dir_all(dir.join("cfg-a")).unwrap();
        fs::write(dir.join("legacy"), b"old").unwrap();
        fs::write(dir.join("legacy.mime"), "audio/mpeg").unwrap();
        fs::write(dir.join("cfg-a/abc"), b"12345").unwrap();
        fs::write(dir.join("cfg-a/abc.mime"), "audio/wav").unwrap();
        assert_eq!(tts_cache_footprint(&dir), (2, 8));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn migrates_legacy_file_into_config_dir() {
        // 懒迁移：把书籍根目录的旧 key 搬到配置目录的新 key，并带走 .mime
        let dir = temp_cache_dir("migrate");
        let config_dir = dir.join("cfg-a");
        fs::create_dir_all(&config_dir).unwrap();
        fs::write(dir.join("oldkey"), b"audio").unwrap();
        fs::write(dir.join("oldkey.mime"), "audio/wav").unwrap();
        assert!(migrate_legacy_audio(&dir, &config_dir, "oldkey", "newkey"));
        assert!(!dir.join("oldkey").exists());
        assert!(!dir.join("oldkey.mime").exists());
        assert_eq!(fs::read(config_dir.join("newkey")).unwrap(), b"audio");
        assert_eq!(
            fs::read_to_string(config_dir.join("newkey.mime")).unwrap(),
            "audio/wav"
        );
        assert!(!migrate_legacy_audio(&dir, &config_dir, "missing", "newkey"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_and_migrates_legacy_audio_on_first_lookup() {
        // 完整读取路径：首次按旧 key 命中并搬进配置目录，之后直接按新 key 命中
        let dir = temp_cache_dir("read-migrate");
        let config_dir = dir.join("cfg-a");
        fs::write(dir.join("oldkey"), b"audio").unwrap();
        fs::write(dir.join("oldkey.mime"), "audio/wav").unwrap();
        let legacy = vec!["oldkey".to_string()];
        let hit = read_or_migrate_audio(&dir, &config_dir, "newkey", &legacy)
            .unwrap()
            .unwrap();
        assert_eq!(hit.0, "audio/wav");
        assert_eq!(hit.1, b"audio");
        assert!(!dir.join("oldkey").exists(), "迁移后旧文件应删除");
        let again = read_or_migrate_audio(&dir, &config_dir, "newkey", &[])
            .unwrap()
            .unwrap();
        assert_eq!(again.0, "audio/wav");
        assert!(read_or_migrate_audio(&dir, &config_dir, "missing", &["nope".to_string()])
            .unwrap()
            .is_none());
        fs::remove_dir_all(&dir).unwrap();
    }
}
