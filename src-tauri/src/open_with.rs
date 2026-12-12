//! Android「打开方式」接收：外部应用用 `ACTION_VIEW` / `ACTION_SEND` 把文件交给
//! ReaderX 时，Kotlin 侧只把 `content://` URI 排队，这里负责取队列、把 URI 读成原始
//! 字节并通过 Raw IPC 交给前端。
//!
//! 为什么要绕到 Rust 读文件：Android 的 `content://` 不能当普通路径打开，WebView 更
//! 读不了；`tauri-plugin-fs` 的移动端实现能按 SAF 句柄打开它（与备份 / 书签导入同一套，
//! 见 `data_transfer::archive::open_source`）。字节走 Raw IPC 而不是 base64，避免大文件
//! 在 Kotlin → Rust → JS 的链路上多份字符串拷贝。
//!
//! 本模块**不认识任何书籍格式**：格式判定与解析分发在前端 `bookFormats` 注册表，
//! 新增格式不需要改这里的打开方式代码。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::AtomicU64;
use std::sync::Mutex;
use tauri::{plugin::TauriPlugin, Runtime};

// 与 `commands::readerx_pick_book_file` 共用单文件导入上限。
use crate::commands::MAX_IMPORT_BYTES;

/// 待读文件在 Rust 侧的句柄（Kotlin 队列取走后就只认这个 id）。
struct PendingFile {
    uri: String,
    file_name: String,
}

/// 一次「打开方式」收到的文件：元信息给前端，URI 留在 Rust 侧。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedBookFile {
    pub id: String,
    pub file_name: String,
    pub size: u64,
    pub mime_type: Option<String>,
}

/// Kotlin `takePending` 的返回结构。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
#[derive(Debug, Default, Deserialize)]
struct OpenedFilesPayload {
    #[serde(default)]
    files: Vec<OpenedUri>,
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenedUri {
    uri: String,
    #[serde(default)]
    file_name: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    mime_type: Option<String>,
}

/// 前端已取走、尚未读取的文件队列。
#[derive(Default)]
struct PendingFiles {
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    next_id: AtomicU64,
    files: Mutex<HashMap<String, PendingFile>>,
}

#[cfg(target_os = "android")]
struct OpenFilePlugin<R: Runtime>(tauri::plugin::PluginHandle<R>);

/// 注册 Android 原生插件；桌面端只注册状态，命令返回空队列（没有外部打开方式入口）。
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("readerx-open-with")
        .setup(|app, _api| {
            use tauri::Manager;
            app.manage(PendingFiles::default());
            #[cfg(target_os = "android")]
            {
                let handle =
                    _api.register_android_plugin("com.zilorn.readerx", "OpenFilePlugin")?;
                app.manage(OpenFilePlugin(handle));
            }
            Ok(())
        })
        .build()
}

/// URI 末段兜底文件名（Kotlin 通常会给出 provider 的 DISPLAY_NAME）。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn fallback_file_name(uri: &str) -> String {
    let path = uri.split(['?', '#']).next().unwrap_or(uri);
    let last = path.rsplit('/').next().unwrap_or("");
    if last.is_empty() {
        "未命名文件".to_string()
    } else {
        last.to_string()
    }
}

/// 取走 Android 侧排队的外部文件；没有时返回空数组。
#[tauri::command]
pub async fn readerx_open_with_take(
    app: tauri::AppHandle,
) -> Result<Vec<OpenedBookFile>, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let payload: OpenedFilesPayload = app
            .state::<OpenFilePlugin<tauri::Wry>>()
            .0
            .run_mobile_plugin_async("takePending", serde_json::json!({}))
            .await
            .map_err(|error| format!("读取外部打开的文件失败: {error}"))?;

        let state = app.state::<PendingFiles>();
        let mut pending = state
            .files
            .lock()
            .map_err(|_| "打开文件队列不可用".to_string())?;
        let mut opened = Vec::new();
        for file in payload.files {
            if file.uri.trim().is_empty() {
                continue;
            }
            let id = format!(
                "open-{}",
                state.next_id.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            );
            let file_name = if file.file_name.trim().is_empty() {
                fallback_file_name(&file.uri)
            } else {
                file.file_name
            };
            pending.insert(
                id.clone(),
                PendingFile {
                    uri: file.uri,
                    file_name: file_name.clone(),
                },
            );
            opened.push(OpenedBookFile {
                id,
                file_name,
                size: file.size,
                mime_type: file.mime_type,
            });
        }
        if !opened.is_empty() {
            log::info!("接收外部打开文件 count={}", opened.len());
        }
        Ok(opened)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

/// 读取一个待读文件的原始字节；Raw IPC 直接返回 ArrayBuffer，不经过 base64。
#[tauri::command]
pub async fn readerx_open_with_read(
    app: tauri::AppHandle,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    use tauri::Manager;
    let pending = {
        let state = app.state::<PendingFiles>();
        let mut files = state
            .files
            .lock()
            .map_err(|_| "打开文件队列不可用".to_string())?;
        files.remove(&id)
    }
    .ok_or_else(|| "文件已过期，请重新打开".to_string())?;

    let file_name = pending.file_name.clone();
    let uri = pending.uri;
    let bytes = crate::commands::blocking("外部文件读取", move || {
        use std::io::Read;
        let file = crate::data_transfer::archive::open_source(&app, &uri)
            // 不把 content:// 地址或 provider 的底层错误写进用户提示 / 日志
            .map_err(|_| "无法读取该文件".to_string())?;
        if let Ok(meta) = file.metadata() {
            if meta.len() > MAX_IMPORT_BYTES {
                return Err(format!(
                    "文件过大（{} MB），超过 {} MB 上限",
                    meta.len() / (1024 * 1024),
                    MAX_IMPORT_BYTES / (1024 * 1024)
                ));
            }
        }
        let mut bytes = Vec::new();
        file.take(MAX_IMPORT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "无法读取该文件".to_string())?;
        if bytes.len() as u64 > MAX_IMPORT_BYTES {
            return Err(format!(
                "文件过大，超过 {} MB 上限",
                MAX_IMPORT_BYTES / (1024 * 1024)
            ));
        }
        Ok(bytes)
    })
    .await?;

    log::info!("外部打开文件读取完成 file={file_name} bytes={}", bytes.len());
    Ok(tauri::ipc::Response::new(bytes))
}

/// 丢弃一个不打算导入的待读文件（格式不支持时用），避免队列里留下无法回收的 URI。
#[tauri::command]
pub fn readerx_open_with_discard(app: tauri::AppHandle, id: String) -> Result<(), String> {
    use tauri::Manager;
    let state = app.state::<PendingFiles>();
    let mut files = state
        .files
        .lock()
        .map_err(|_| "打开文件队列不可用".to_string())?;
    files.remove(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{fallback_file_name, OpenedBookFile};

    #[test]
    fn fallback_name_uses_last_uri_segment() {
        assert_eq!(
            fallback_file_name("content://com.example.documents/document/books%2Fdemo.txt"),
            "books%2Fdemo.txt"
        );
        assert_eq!(
            fallback_file_name("file:///sdcard/Download/demo.txt"),
            "demo.txt"
        );
        assert_eq!(fallback_file_name("content://provider/"), "未命名文件");
    }

    /// 前端按 `fileName` / `mimeType` 取值，字段名一旦漂回下划线，Android 导入会拿到
    /// undefined（与 `PickedBookFile` 的 IPC 约定一致，见 commands.rs 的同名测试）。
    #[test]
    fn opened_file_wire_format_is_camel_case() {
        let value = serde_json::to_value(OpenedBookFile {
            id: "open-1".to_string(),
            file_name: "book.txt".to_string(),
            size: 12,
            mime_type: Some("text/plain".to_string()),
        })
        .expect("序列化 OpenedBookFile 失败");
        assert_eq!(value["fileName"], "book.txt");
        assert_eq!(value["mimeType"], "text/plain");
        assert_eq!(value["id"], "open-1");
    }
}
