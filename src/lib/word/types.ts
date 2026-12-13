/** Word 文档（DOC / DOCX）解析的公共结果 */
import type { LocalBookChapter } from "../booksTypes";

/**
 * 解析出的 Word 文档草稿信息（与 `ParsedEpub` 同形，供 `books.ts` 拼 `BookDraft`）。
 * `title` / `author` 为空时由调用方按文件名与「佚名」兜底。
 */
export interface ParsedWord {
  title: string;
  author: string;
  /** 文档属性里的主题 / 备注（dc:description），没有则为 undefined */
  intro?: string;
  chapters: LocalBookChapter[];
  /** 封面缩略图（data URL）；只有 DOCX 的缩略图属性可用时才存在 */
  cover?: string;
  /** 落库展示的分章方式，如「按 Word 标题样式（12 章）」 */
  splitDesc: string;
}
