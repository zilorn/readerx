package com.zilorn.readerx

import android.app.Activity
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File

/**
 * 把 [OpenWithIntents] 里排队的 URI 交给 Rust。
 *
 * Rust 收到 URI 后经 tauri-plugin-fs 的 SAF 句柄读取字节，所以这里只返回元信息
 * （URI / 文件名 / 大小 / MIME），不读文件内容，也不在主线程查询 provider。
 * 格式判定与导入由前端注册表完成，新增格式不需要改这里。
 */
@TauriPlugin
class OpenFilePlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun takePending(invoke: Invoke) {
    val uris = OpenWithIntents.drain()
    if (uris.isEmpty()) {
      invoke.resolveObject(mapOf("files" to emptyList<Map<String, Any?>>()))
      return
    }
    // ContentResolver 的查询可能跨进程；放到后台线程，查完回主线程回应 invoke。
    Thread({
      val files = uris.mapNotNull { describe(it) }
      activity.runOnUiThread {
        invoke.resolveObject(mapOf("files" to files))
      }
    }, "readerx-open-with").start()
  }

  private fun describe(uri: Uri): Map<String, Any?>? {
    if (uri.scheme != "content" && uri.scheme != "file") return null
    var name: String? = null
    var size = 0L
    try {
      if (uri.scheme == "content") {
        activity.contentResolver.query(
          uri,
          arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
          null,
          null,
          null,
        )?.use { cursor ->
          if (cursor.moveToFirst()) {
            val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
              name = cursor.getString(nameIndex)
            }
            val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
              size = cursor.getLong(sizeIndex)
            }
          }
        }
      } else {
        val path = uri.path
        if (!path.isNullOrEmpty()) {
          val local = File(path)
          name = local.name
          size = local.length()
        }
      }
    } catch (error: Exception) {
      // 查询失败不阻断导入：文件名回落到 URI 末段，读取时再报具体失败
      Log.w(TAG, "读取文件信息失败: ${error.javaClass.simpleName}")
    }
    val fallback = uri.lastPathSegment
      ?.let { Uri.decode(it).substringAfterLast('/').substringAfterLast('\\') }
    val fileName = name?.trim()?.takeIf { it.isNotEmpty() } ?: fallback ?: return null
    val mimeType = try {
      activity.contentResolver.getType(uri)
    } catch (error: Exception) {
      null
    }
    return mapOf(
      "uri" to uri.toString(),
      "fileName" to fileName,
      "size" to size,
      "mimeType" to mimeType,
    )
  }

  companion object {
    private const val TAG = "ReaderXOpenFile"
  }
}
