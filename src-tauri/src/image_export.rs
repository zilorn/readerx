//! 阅读器插图保存：系统保存框 + 原图字节写入。
//!
//! 阅读页里的插图已经落成图片文件（`book_images`），老数据也可能是 data URL。
//! 这里按「本地副本优先、data URL 兜底」取原图字节：桌面端直接把字节复制到用户
//! 选择的普通路径，Android 的 `content://` 目标复用 `archive::open_destination` 的
//! SAF 文件句柄，不经过前端中转。保存的是原图，不是预览里缩放后的显示副本。

use crate::book_images;
use crate::data_transfer::archive;
use std::fs::File;
use std::io::{self, Write};
use std::path::PathBuf;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::FilePath;

/// 建议文件名的字符上限：书名 / 章节标题可能很长，保存框里只需保留可辨认的一段。
const MAX_NAME_CHARS: usize = 60;

/// 原生选择器给出的路径（桌面端是普通路径，Android 是 `content://` 地址）。
fn path_to_string(path: FilePath) -> String {
    match path {
        FilePath::Url(url) => url.to_string(),
        FilePath::Path(path) => path.to_string_lossy().into_owned(),
    }
}

/// 从选择器返回值里取文件名；Android 的 `content://` 末段是文档 id，回落到建议名。
fn file_name_of(raw: &str, fallback: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    if raw.starts_with("content://")
        || last.is_empty()
        || last.contains(':')
        || last == "."
        || last == ".."
    {
        fallback.to_string()
    } else {
        last.to_string()
    }
}

/// 清理用户数据生成的文件名主体：去掉路径分隔符等非法字符、控制字符，限制长度。
fn sanitize_stem(raw: &str) -> String {
    let mut out = String::new();
    let mut chars = 0;
    for ch in raw.trim().chars() {
        if chars >= MAX_NAME_CHARS {
            break;
        }
        if ch.is_control() {
            continue;
        }
        let invalid = matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|');
        out.push(if invalid { '_' } else { ch });
        chars += 1;
    }
    let trimmed = out.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        return "image".to_string();
    }
    // Windows 的 DOS 设备名不能作为文件名主体（带扩展名也一样会被拒绝）。
    let upper = trimmed.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || upper
            .strip_prefix("COM")
            .is_some_and(|rest| rest.len() == 1 && rest.as_bytes()[0].is_ascii_digit())
        || upper
            .strip_prefix("LPT")
            .is_some_and(|rest| rest.len() == 1 && rest.as_bytes()[0].is_ascii_digit());
    if reserved {
        format!("{trimmed}-image")
    } else {
        trimmed.to_string()
    }
}

/// 建议文件名已带实际扩展名时保持不变，否则补上，避免保存框里出现无扩展名文件。
fn suggested_file_name(raw: &str, extension: &str) -> String {
    let stem = sanitize_stem(raw);
    let suffix = format!(".{}", extension.to_ascii_lowercase());
    if stem.to_ascii_lowercase().ends_with(&suffix) {
        stem
    } else {
        format!("{stem}{suffix}")
    }
}

enum ImageSource {
    Local { path: PathBuf, extension: String },
    Data { bytes: Vec<u8>, extension: String },
}

impl ImageSource {
    fn extension(&self) -> &str {
        match self {
            Self::Local { extension, .. } | Self::Data { extension, .. } => extension,
        }
    }

    fn write_to(&self, target: &mut File) -> Result<(), String> {
        match self {
            Self::Local { path, .. } => {
                let mut source = File::open(path).map_err(|e| format!("打开图片失败: {e}"))?;
                io::copy(&mut source, target)
                    .map(|_| ())
                    .map_err(|e| format!("写入图片失败: {e}"))
            }
            Self::Data { bytes, .. } => target
                .write_all(bytes)
                .map_err(|e| format!("写入图片失败: {e}")),
        }
    }
}

fn prepare_source(
    app: &AppHandle,
    local: Option<String>,
    data_url: Option<String>,
) -> Result<ImageSource, String> {
    if let Some(local) = local.filter(|value| !value.trim().is_empty()) {
        let root = book_images::images_root(app)?;
        let path = book_images::resolve(&root, &local)?;
        if !path.is_file() {
            return Err("图片文件不存在".to_string());
        }
        let extension = local
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .unwrap_or_else(|| "bin".to_string());
        return Ok(ImageSource::Local { path, extension });
    }
    if let Some(data_url) = data_url.filter(|value| !value.trim().is_empty()) {
        let (mime, bytes) = book_images::image_data_url_bytes(&data_url)
            .ok_or_else(|| "图片数据无效".to_string())?;
        if bytes.is_empty() {
            return Err("图片数据为空".to_string());
        }
        return Ok(ImageSource::Data {
            bytes,
            extension: book_images::ext_for_mime(&mime).to_string(),
        });
    }
    Err("缺少图片数据".to_string())
}

/// 保存一张阅读器插图：弹保存框并写入原图。用户取消返回 `Ok(None)`。
#[tauri::command]
pub async fn readerx_book_image_export(
    app: AppHandle,
    file_name: String,
    local: Option<String>,
    data_url: Option<String>,
) -> Result<Option<String>, String> {
    let source = prepare_source(&app, local, data_url)?;
    let extension = source.extension().to_string();
    let suggested = suggested_file_name(&file_name, &extension);
    let picked = app
        .dialog()
        .file()
        .set_file_name(&suggested)
        .add_filter("图片", &[extension.as_str()])
        .blocking_save_file();
    let Some(picked) = picked else {
        log::debug!("用户取消了图片保存");
        return Ok(None);
    };
    let raw = path_to_string(picked);
    let mut file = archive::open_destination(&app, &raw)?;
    source.write_to(&mut file)?;
    file.flush().map_err(|e| format!("写入图片失败: {e}"))?;
    Ok(Some(file_name_of(&raw, &suggested)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggested_name_cleans_user_data_and_keeps_extension() {
        assert_eq!(suggested_file_name("封面.png", "png"), "封面.png");
        assert_eq!(suggested_file_name("a/b:c", "jpg"), "a_b_c.jpg");
        assert_eq!(suggested_file_name("  ...  ", "png"), "image.png");
        assert_eq!(suggested_file_name("CON", "png"), "CON-image.png");
        assert_eq!(suggested_file_name(&"长".repeat(100), "webp").chars().count(), 65);
    }

    #[test]
    fn picked_file_name_prefers_visible_name() {
        assert_eq!(file_name_of("/tmp/cover.png", "fallback.png"), "cover.png");
        assert_eq!(
            file_name_of("content://doc/primary%3Acover", "fallback.png"),
            "fallback.png"
        );
    }
}
