/**
 * 本地书格式注册表：**格式支持的唯一事实来源**。
 *
 * 每引入一种新格式，只需在这里补一条 `BookFormatSpec`（解析器按需动态载入），
 * 以下入口都会自动跟上，不因新增格式再改：
 * - 本地文件 / WebDAV / 桌面文件选择器 / Android「打开方式」的格式判定；
 * - `<input type=file>` 的 accept 与桌面选择器的扩展名过滤；
 * - 解析分发按格式 id 查 `books.ts` 的解析表（本模块不 import 解析器，避免模块环）。
 *
 * Android 的 intent-filter 是系统清单里的静态声明（见 AndroidManifest.xml），
 * 新增格式若带来全新的 MIME 类型，需要在该清单补一条 `<data android:mimeType=…>`；
 * 但接收文件、读取字节与导入流程本身与格式无关，不需要随格式改动。
 *
 * 本模块只描述「格式是什么」，不含解析实现；解析器注册在 `books.ts` 的解析表里，
 * 重解析器本身仍按需动态载入，不进首屏。
 */
import type { BookFormat } from "./booksTypes";

/** 本地书格式（在线书 `online` 不属于本地文件） */
export type LocalBookFormat = Exclude<BookFormat, "online">;

export interface BookFormatSpec {
  /** 稳定格式 id，与 `BookDraft.format` / 落库格式一致 */
  id: LocalBookFormat;
  /** 可识别的扩展名（小写、不带点）；第一个作为该格式的展示名 */
  extensions: readonly string[];
  /** 当扩展名缺失时用于识别的 MIME 类型（构造 File 时也取第一个） */
  mimeTypes: readonly string[];
}

/**
 * 支持的格式。顺序只影响展示，不影响识别（各格式扩展名互不重叠）。
 * `equb` 沿用 EPUB 解析器，与既有导入行为保持一致。
 */
export const BOOK_FORMATS: readonly BookFormatSpec[] = [
  {
    id: "txt",
    extensions: ["txt"],
    mimeTypes: ["text/plain"],
  },
  {
    id: "epub",
    extensions: ["epub", "equb"],
    mimeTypes: ["application/epub+zip"],
  },
  {
    id: "mobi",
    extensions: ["mobi"],
    mimeTypes: ["application/x-mobipocket-ebook"],
  },
  {
    // Word 两代容器共用一个逻辑格式：解析器按文件头区分 OOXML 与 97-2003 二进制
    id: "doc",
    extensions: ["doc", "docx"],
    mimeTypes: [
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      // WPS Office 在部分中文安卓设备上注册的私有类型，文件管理器会原样上报
      "application/wps-office.doc",
      "application/wps-office.docx",
    ],
  },
  {
    id: "pdf",
    extensions: ["pdf"],
    mimeTypes: ["application/pdf"],
  },
];

/** 文件名中的扩展名（小写、不带点）；没有扩展名返回 null */
function extensionOf(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0 || dot === fileName.length - 1) return null;
  return fileName.slice(dot + 1).toLowerCase();
}

/** 按文件名识别格式；未知格式返回 null */
export function formatOfFileName(fileName: string): BookFormatSpec | null {
  const extension = extensionOf(fileName);
  if (!extension) return null;
  return BOOK_FORMATS.find((spec) => spec.extensions.includes(extension)) ?? null;
}

/**
 * 先按文件名、再按 MIME 识别格式。
 * Android 的 `content://` 提供方偶尔不返回带扩展名的显示名，此时用 intent / provider
 * 给出的 MIME 兜底；通用 MIME（如 application/octet-stream）不会匹配任何格式。
 */
export function formatOfFile(
  fileName: string,
  mimeType?: string | null,
): BookFormatSpec | null {
  const byName = formatOfFileName(fileName);
  if (byName) return byName;
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase();
  if (!mime) return null;
  return (
    BOOK_FORMATS.find((spec) =>
      spec.mimeTypes.some((candidate) => candidate === mime),
    ) ?? null
  );
}

/** 文件名 → 格式 id；未知格式返回 null */
export function detectBookFormat(fileName: string): LocalBookFormat | null {
  return formatOfFileName(fileName)?.id ?? null;
}

/** 去掉受支持的扩展名（书名推断用）；未知扩展名原样保留 */
export function stripBookFileExtension(fileName: string): string {
  const extension = extensionOf(fileName);
  if (!extension) return fileName;
  const known = BOOK_FORMATS.some((spec) => spec.extensions.includes(extension));
  return known ? fileName.slice(0, fileName.length - extension.length - 1) : fileName;
}

/** 桌面文件选择器要过滤的扩展名（不带点） */
export function supportedBookExtensions(): string[] {
  return BOOK_FORMATS.flatMap((spec) => [...spec.extensions]);
}

/** `<input type=file>` 的 accept：扩展名 + MIME 都给出，兼顾不同文件管理器 */
export const BOOK_FILE_ACCEPT: string = [
  ...new Set([
    ...BOOK_FORMATS.flatMap((spec) => spec.extensions.map((ext) => `.${ext}`)),
    ...BOOK_FORMATS.flatMap((spec) => [...spec.mimeTypes]),
  ]),
].join(",");

/** 展示用格式名，如 `TXT / EPUB / MOBI / PDF` */
export function bookFormatNameList(): string {
  return BOOK_FORMATS.map((spec) => spec.extensions[0].toUpperCase()).join(" / ");
}

/** 展示用扩展名，如 `.txt / .epub / .mobi / .pdf` */
export function bookFormatExtensionList(): string {
  return BOOK_FORMATS.map((spec) => `.${spec.extensions[0]}`).join(" / ");
}
