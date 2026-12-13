/**
 * Android「打开方式」接收：外部文件管理器 / 分享面板用 `ACTION_VIEW` / `ACTION_SEND`
 * 把文件交给 ReaderX，这里把待读文件导入书架并打开阅读页。
 *
 * 分工：
 * - Kotlin（MainActivity + OpenFilePlugin）只负责把 intent 里的 URI 排队，并在运行中
 *   再次收到 intent 时派发 `readerx-open-with` DOM 事件；
 * - Rust（src-tauri/src/open_with.rs）负责把 `content://` 读成原始字节；
 * - 这里只做「取队列 → 识别格式 → 解析 → 落库 → 导航」，**不认识任何具体格式**：
 *   格式判定与解析分发统一走 `bookFormats` 注册表，新增格式不需要改本文件。
 *
 * 冷启动时 intent 比 WebView 的 JS 更早到达，所以启动后主动拉一次队列；运行中的
 * intent 由原生事件触发同一条拉取路径。两条路径都在同一队列上幂等消费，不会重复导入。
 */
import {
  discardOpenedBookFile,
  readOpenedBookFile,
  takeOpenedBookFiles,
  type OpenedBookFile,
} from "./backend";
import {
  bookFormatExtensionList,
  formatOfFile,
} from "./bookFormats";
import {
  bookMetaList,
  ensureLocalBooksLoaded,
  importLocalDraftAsNew,
  parseBookFile,
} from "./books";
import type { BookMeta } from "./booksTypes";
import { bookSourceOf } from "./booksTypes";
import { createLogger } from "./logger";
import { isAndroidPlatform } from "./platform";
import { showToast } from "./toast";
import { t } from "./i18n";

const log = createLogger("open-with");

/** 与 MainActivity.kt 派发的 DOM 事件名保持一致 */
const OPEN_WITH_EVENT = "readerx-open-with";

/** 书架里是否已有同一文件（同名 + 同大小）的本地书；有则直接打开，不重复导入 */
function findImportedBook(file: OpenedBookFile): BookMeta | undefined {
  const candidates = bookMetaList().filter(
    (book) => bookSourceOf(book) !== "online" && book.fileName === file.fileName,
  );
  if (file.size > 0) {
    return candidates.find((book) => book.size === file.size);
  }
  return candidates[0];
}

/**
 * 安装「打开方式」导入：返回卸载函数。
 * 只在 Android Tauri 宿主内生效；其它环境（含浏览器调试）是 no-op。
 */
export function installOpenWithImport(
  navigate: (path: string) => void,
): () => void {
  if (!isAndroidPlatform()) return () => {};

  let disposed = false;
  let draining = false;
  let drainAgain = false;

  async function drain(): Promise<void> {
    if (disposed) return;
    if (draining) {
      // 同一时间只消费一个队列；期间又来的 intent 让本轮结束后再拉一次
      drainAgain = true;
      return;
    }
    draining = true;
    try {
      const files = await takeOpenedBookFiles();
      if (disposed || files.length === 0) return;
      log.info("收到外部打开文件", `count=${files.length}`);
      await ensureLocalBooksLoaded();

      let opened = 0;
      let lastBookId: string | null = null;
      for (const file of files) {
        const existing = findImportedBook(file);
        if (existing) {
          opened += 1;
          lastBookId = existing.id;
          showToast(t("shelf.import.opened", { title: existing.title }));
          continue;
        }
        const format = formatOfFile(file.fileName, file.mimeType);
        if (!format) {
          await discardOpenedBookFile(file.id).catch((err: unknown) => {
            log.debug("丢弃不支持的打开文件失败", `file=${file.fileName}`, err);
          });
          log.warn("外部打开的文件格式不支持", `file=${file.fileName}`);
          showToast(
            t("shelf.import.errorUnsupported", {
              formats: bookFormatExtensionList(),
            }),
            true,
          );
          continue;
        }
        showToast(t("shelf.import.importing"));
        try {
          const bytes = await readOpenedBookFile(file.id);
          const bookFile = new File([bytes], file.fileName, {
            type: format.mimeTypes[0],
          });
          const draft = await parseBookFile(bookFile, format.id);
          const book = await importLocalDraftAsNew(draft);
          opened += 1;
          lastBookId = book.id;
          showToast(t("shelf.import.imported", { title: book.title }));
        } catch (err) {
          // 解析器 / 后端已经记录过失败详情；这里只把原因交给用户
          showToast(
            err instanceof Error
              ? err.message
              : t("shelf.import.failedCheckFile"),
            true,
          );
        }
      }

      if (disposed || opened === 0 || !lastBookId) return;
      if (opened === 1) {
        navigate(`/book/${lastBookId}`);
      } else {
        showToast(t("shelf.import.openedMany", { count: opened }));
        navigate("/");
      }
    } catch (err) {
      log.error("处理外部打开文件失败", err);
      showToast(t("shelf.import.readFailed"), true);
    } finally {
      draining = false;
      if (!disposed && drainAgain) {
        drainAgain = false;
        void drain();
      }
    }
  }

  const onOpen = () => void drain();
  const onVisible = () => {
    if (document.visibilityState === "visible") void drain();
  };
  window.addEventListener(OPEN_WITH_EVENT, onOpen);
  document.addEventListener("visibilitychange", onVisible);
  // 冷启动：intent 在页面脚本之前就已排队，这里补一次主动拉取
  void drain();

  return () => {
    disposed = true;
    window.removeEventListener(OPEN_WITH_EVENT, onOpen);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
