package com.zilorn.readerx

import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.content.IntentCompat

/**
 * Android「打开方式」的 intent 队列。
 *
 * 外部应用通过 `ACTION_VIEW` / `ACTION_SEND` / `ACTION_SEND_MULTIPLE` 把文件交给
 * ReaderX 时，只把 URI 入队；真正的读取由 Rust 经 fs 插件的 SAF 句柄完成。队列独立于
 * Activity，冷启动时 intent 在 WebView 的 JS 就绪之前就已到达，启动后由前端主动拉取。
 *
 * 这里**不认识书籍格式**：只收 content:// / file:// 的文件 URI，格式判定统一在前端
 * `bookFormats` 注册表，新增格式不需要改这里。
 */
object OpenWithIntents {
  private const val TAG = "ReaderXOpenWith"
  private val pending = ArrayDeque<String>()

  /** 把 intent 里的文件 URI 入队；不是打开/分享文件的 intent 返回 false。 */
  @Synchronized
  fun capture(intent: Intent?): Boolean {
    if (intent == null) return false
    val uris = when (intent.action) {
      Intent.ACTION_VIEW -> listOfNotNull(intent.data)
      Intent.ACTION_SEND -> listOfNotNull(streamUri(intent))
      Intent.ACTION_SEND_MULTIPLE -> streamUris(intent)
      else -> return false
    }
    var added = false
    for (uri in uris) {
      if (uri.scheme != "content" && uri.scheme != "file") continue
      val value = uri.toString()
      // 同一个 intent 可能同时带 clipData 与 EXTRA_STREAM，去重后再入队
      if (pending.contains(value)) continue
      pending.addLast(value)
      added = true
    }
    if (added) Log.i(TAG, "Queued files: ${pending.size}")
    return added
  }

  /** 取走全部排队 URI（队列清空）。 */
  @Synchronized
  fun drain(): List<Uri> {
    if (pending.isEmpty()) return emptyList()
    val values = pending.toList()
    pending.clear()
    return values.mapNotNull { value -> Uri.parse(value) }
  }

  private fun streamUri(intent: Intent): Uri? {
    IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
      ?.let { return it }
    val clip = intent.clipData ?: return null
    return if (clip.itemCount > 0) clip.getItemAt(0).uri else null
  }

  private fun streamUris(intent: Intent): List<Uri> {
    val fromExtra = IntentCompat.getParcelableArrayListExtra(
      intent,
      Intent.EXTRA_STREAM,
      Uri::class.java,
    )
    if (!fromExtra.isNullOrEmpty()) return fromExtra.filterNotNull()
    val clip = intent.clipData ?: return emptyList()
    return (0 until clip.itemCount).mapNotNull { index -> clip.getItemAt(index).uri }
  }
}
