package com.zilorn.readerx

import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  internal var volumeKeys: VolumeKeysPlugin? = null

  private var mainWebView: WebView? = null
  private var hasWindowFocus = false
  private var requestedInitialPaint = false

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    mainWebView = webView
    TtsForegroundService.dispatch = { control ->
      webView.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('readerx-tts-control', {detail: '$control'}));",
        null,
      )
    }
    Log.i(TAG, "WebView created")
    requestInitialPaintIfReady()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    hasWindowFocus = hasFocus
    if (hasFocus) requestInitialPaintIfReady()
  }

  // Focus and WebView creation may arrive in either order on Android 14+.
  private fun requestInitialPaintIfReady() {
    val webView = mainWebView ?: return
    if (!hasWindowFocus || requestedInitialPaint) return
    requestedInitialPaint = true
    webView.post {
      if (!isFinishing && !isDestroyed && webView === mainWebView) {
        webView.invalidate()
        Log.i(TAG, "Requested initial WebView repaint")
      }
    }
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (volumeKeys?.dispatchKeyEvent(event) == true) return true
    return super.dispatchKeyEvent(event)
  }

  override fun onPause() {
    volumeKeys?.clearPresses()
    super.onPause()
    // 听书切后台时 WebView 会暂停 JS 定时器，逐句推进依赖它；朗读中保持运行。
    if (TtsForegroundService.running) mainWebView?.resumeTimers()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    Log.i(TAG, "Activity created (savedState=${savedInstanceState != null})")
    // 冷启动的「打开方式」intent：入队后 WebView 就绪时前端会主动拉取。
    // Activity 重建 / 进程重启后可能再次拿到同一个 VIEW intent，前端按文件名 + 大小
    // 找到已导入的书时只会打开它，不会重复入架，所以这里不需要额外的去重状态。
    OpenWithIntents.capture(intent)
    // Tauri manages its own WebView hierarchy. Android's saved Activity state
    // may reference an obsolete view tree after an APK replacement; restoring
    // it can leave a blank surface instead of attaching the new WebView.
    super.onCreate(null)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    // 运行中的「打开方式」：只通知 JS 拉队列，文件内容仍由 Rust 读取。
    // 通知丢失也不会丢文件：前端在页面重新可见时会再拉一次。
    if (OpenWithIntents.capture(intent)) {
      mainWebView?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('readerx-open-with'));",
        null,
      )
    }
  }

  override fun onDestroy() {
    Log.i(TAG, "Activity destroyed (webViewCreated=${mainWebView != null})")
    mainWebView = null
    TtsForegroundService.dispatch = null
    super.onDestroy()
  }

  companion object {
    private const val TAG = "ReaderXActivity"
  }
}
