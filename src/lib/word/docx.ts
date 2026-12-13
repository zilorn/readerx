/**
 * DOCX（Office Open XML）解析：解压 ZIP，把 `word/document.xml` 还原成阅读块。
 *
 * 与 EPUB 同一套口径：段落 / 标题 / 表格 / 图片先转成等价 HTML，再交给
 * `ebookHtml` 的 `renderBlocks` 与 `buildDocumentChapters`，因此分段、长段切分、
 * 标题去重与章节边界都与电子书一致，阅读页不需要新增格式分支。
 *
 * 章节边界取 Word 的标题样式（Heading 1/2、大纲级别 0/1）：Heading 3 及以下作为
 * 章内副标题。整篇没有标题样式时退回 TXT 的分章规则（`chapterRules`），避免长文档
 * 变成单独一章；含插图的文档不做该回退，否则整篇重新分章会丢掉图片位置。
 *
 * 书内图片按 `word/_rels/document.xml.rels` 换成 data URL 内联，不加载外部链接；
 * 文档属性（`docProps/core.xml`）提供书名、作者与简介，缩略图属性用作封面。
 */
import { unzipSync } from "fflate";
import type { ChapterBlock, LocalBookChapter } from "../booksTypes";
import { chapterCid } from "../booksTypes";
import { bytesToBase64, decodeText, mimeFromPath } from "../bookBytes";
import { splitText } from "../chapterRules";
import { makeCoverThumb } from "../coverImage";
import { renderBlocks } from "../ebookHtml";
import { t } from "../i18n";
import { createLogger } from "../logger";
import {
  childEl,
  childEls,
  childElements,
  escapeHtml,
  firstElOf,
  nameOf,
  parseXml,
  relAttr,
  textOfLocal,
  wAttr,
} from "./xml";
import type { ParsedWord } from "./types";

const log = createLogger("docx");

/** 解压后的包内文件：键统一小写，容忍个别生成器的路径大小写差异 */
type ZipEntries = Map<string, Uint8Array>;

/** 文档关系（rId → 包内相对路径） */
type Relations = Map<string, string>;

/** 单次解析的上下文：样式表与图片解析由各层共用 */
interface DocxContext {
  styles: Map<string, number>;
  getImage: (relId: string) => string | null;
}

/** 解压 DOCX；失败时给出「不是有效 ZIP」的明确原因 */
function unzipDocx(bytes: Uint8Array): ZipEntries {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error(t("library.docx.unzipFailed"));
  }
  const zip: ZipEntries = new Map();
  for (const [name, data] of Object.entries(entries)) {
    zip.set(name.toLowerCase(), data);
  }
  return zip;
}

/** 包内相对路径解析（`../media/x.png` 与绝对路径都按 ZIP 根目录处理） */
function resolveZipPath(baseDir: string, target: string): string {
  const clean = target.replace(/\\/g, "/");
  const parts = clean.startsWith("/")
    ? clean.replace(/^\/+/, "").split("/")
    : baseDir.split("/").concat(clean.split("/"));
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

/** 读 `word/_rels/document.xml.rels`：外部链接（TargetMode="External"）一律丢弃 */
function buildRelations(bytes: Uint8Array | undefined): Relations {
  const relations: Relations = new Map();
  if (!bytes) return relations;
  const doc = parseXml(decodeText(bytes));
  for (const el of Array.from(doc.getElementsByTagName("*"))) {
    if (nameOf(el) !== "Relationship") continue;
    const id = el.getAttribute("Id");
    const target = el.getAttribute("Target");
    if (!id || !target) continue;
    if ((el.getAttribute("TargetMode") ?? "").toLowerCase() === "external") continue;
    relations.set(id, target);
  }
  return relations;
}

/** 样式名 → 章节级别：`heading 1` / `标题 1`；`Title` 当作一级标题 */
function headingLevelFromName(name: string): number | null {
  const value = name.trim().toLowerCase();
  if (!value) return null;
  const match = /^(?:heading|标题)\s*([1-6])$/.exec(value);
  if (match) return Number(match[1]);
  if (value === "title") return 1;
  return null;
}

/** 段落属性里的大纲级别（0-8，9 为正文）；6 级以上按 6 级标题处理 */
function outlineLevel(pPr: Element | null): number | null {
  if (!pPr) return null;
  const outline = childEl(pPr, "outlineLvl");
  const value = outline ? wAttr(outline, "val") : null;
  if (!value || !/^\d+$/.test(value)) return null;
  const level = Number(value) + 1;
  return level >= 1 && level <= 9 ? Math.min(level, 6) : null;
}

/** 样式表：styleId → 标题级别（只收段落样式） */
function buildStyleIndex(bytes: Uint8Array | undefined): Map<string, number> {
  const styles = new Map<string, number>();
  if (!bytes) return styles;
  const doc = parseXml(decodeText(bytes));
  for (const el of Array.from(doc.getElementsByTagName("*"))) {
    if (nameOf(el) !== "style") continue;
    const type = wAttr(el, "type");
    if (type && type !== "paragraph") continue;
    const id = wAttr(el, "styleId");
    if (!id) continue;
    const nameEl = childEl(el, "name");
    const level =
      headingLevelFromName(nameEl ? wAttr(nameEl, "val") ?? "" : "") ??
      outlineLevel(childEl(el, "pPr"));
    if (level) styles.set(id, level);
  }
  return styles;
}

/** 段落自身的标题级别：优先段内样式，其次大纲级别；普通正文返回 null */
function paragraphLevel(p: Element, styles: Map<string, number>): number | null {
  const pPr = childEl(p, "pPr");
  if (!pPr) return null;
  const styleEl = childEl(pPr, "pStyle");
  const styleId = styleEl ? wAttr(styleEl, "val") : null;
  if (styleId) {
    const known = styles.get(styleId);
    if (known) return known;
    // 样式表缺失（个别生成器省略 styles.xml）时，按样式 id 本身兜底
    const byName = headingLevelFromName(styleId);
    if (byName) return byName;
  }
  return outlineLevel(pPr);
}

/** 段落里的首个图片引用：`a:blip` 用于 DrawingML，`v:imagedata` 用于 VML / OLE 预览 */
function imageHtml(el: Element, ctx: DocxContext): string {
  for (const node of [el, ...Array.from(el.querySelectorAll("*"))]) {
    const name = nameOf(node);
    if (name !== "blip" && name !== "svgBlip" && name !== "imagedata") continue;
    const relId =
      relAttr(node, "embed") ?? relAttr(node, "id") ?? relAttr(node, "link");
    if (!relId) continue;
    const src = ctx.getImage(relId);
    if (src) return `<img src="${src}" alt="" />`;
  }
  return "";
}

/** 段落内联内容 → HTML：只保留文字、制表符与图片 */
function inlineHtml(node: Node, ctx: DocxContext): string {
  let html = "";
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      html += escapeHtml(child.nodeValue ?? "");
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    const name = nameOf(el);
    switch (name) {
      // 属性容器与已删除 / 域代码 / 批注锚点：没有正文，跳过
      case "pPr":
      case "rPr":
      case "sectPr":
      case "tblPr":
      case "trPr":
      case "tcPr":
      case "del":
      case "moveFrom":
      case "delText":
      case "instrText":
      case "commentRangeStart":
      case "commentRangeEnd":
      case "commentReference":
      case "footnoteReference":
      case "endnoteReference":
        continue;
      case "t":
        html += escapeHtml(el.textContent ?? "");
        continue;
      case "tab":
        html += "\t";
        continue;
      case "br":
      case "cr":
        html += " ";
        continue;
      case "noBreakHyphen":
        html += "-";
        continue;
      case "softHyphen":
        continue;
      // 图片：drawing / 旧式 VML / OLE 预览对象，以及两者的兼容封装
      case "drawing":
      case "pict":
      case "object":
      case "AlternateContent":
        html += imageHtml(el, ctx);
        continue;
      default:
        html += inlineHtml(el, ctx);
    }
  }
  return html;
}

function paragraphHtml(p: Element, ctx: DocxContext): string {
  const level = paragraphLevel(p, ctx.styles);
  const inner = inlineHtml(p, ctx);
  const tag = level ? `h${level}` : "p";
  return `<${tag}>${inner}</${tag}>`;
}

/**
 * 块级元素 → HTML。表格按单元格展开成段落（阅读页不渲染表格样式），
 * 结构化文档标签（sdt）下钻到内容，节属性（sectPr）忽略。
 */
function blockHtml(el: Element, ctx: DocxContext): string {
  switch (nameOf(el)) {
    case "p":
      return paragraphHtml(el, ctx);
    case "tbl": {
      let html = "";
      for (const row of childEls(el, "tr")) {
        for (const cell of childEls(row, "tc")) {
          html += blockChildrenHtml(cell, ctx);
        }
      }
      return html;
    }
    case "sdt": {
      const content = childEl(el, "sdtContent");
      return content ? blockChildrenHtml(content, ctx) : "";
    }
    case "AlternateContent":
      return imageHtml(el, ctx);
    case "sectPr":
      return "";
    default:
      return blockChildrenHtml(el, ctx);
  }
}

function blockChildrenHtml(node: Element, ctx: DocxContext): string {
  let html = "";
  for (const child of childElements(node)) {
    html += blockHtml(child, ctx);
  }
  return html;
}

/** 正文块里是否出现过标题（用于决定是否退回分章规则） */
function hasHeadingBlocks(blocks: ChapterBlock[]): boolean {
  return blocks.some((block) => block.kind === "h");
}

function hasImageBlocks(blocks: ChapterBlock[]): boolean {
  return blocks.some(
    (block) => block.kind === "img" || (block.kind === "p" && !!block.imgs?.length),
  );
}

/** 无标题样式的文档：按分章规则切章（与 TXT 导入同一套规则） */
function chaptersByRules(blocks: ChapterBlock[]): {
  chapters: LocalBookChapter[];
  desc: string;
} {
  const text = blocks
    .map((block) => (block.kind === "img" ? "" : block.text))
    .filter(Boolean)
    .join("\n\n");
  const result = splitText(text);
  const chapters = result.chapters.map((chapter, index) => ({
    cid: chapterCid(index),
    title: chapter.title,
    ...(chapter.volume ? { volume: chapter.volume } : {}),
    paragraphs: chapter.paragraphs,
  }));
  const desc =
    result.mode === "regex"
      ? `按分章规则「${result.ruleName}」（${chapters.length} 章）`
      : `按字数分章（${chapters.length} 章）`;
  return { chapters, desc };
}

/**
 * 按标题样式切章：一级 / 二级标题开新章，三级及以下留作章内副标题。
 * 首个标题之前的内容单独成章（以文档标题命名），标题文本不再重复进正文。
 *
 * 不复用 `ebookHtml` 的 `buildDocumentChapters`：那里把「章首出现的任意级标题」
 * 当作章名（EPUB 的 XHTML 常把章名单独放一个文件），Word 文档却会因此把紧随
 * 章名的三级小标题顶掉章名。
 */
function chaptersByHeadings(
  blocks: ChapterBlock[],
  docTitle: string,
  fallbackTitle: string,
): LocalBookChapter[] {
  const chapters: LocalBookChapter[] = [];
  let current: { title: string; paragraphs: string[]; body: ChapterBlock[] } | null = null;
  const commit = () => {
    const chapter = current;
    current = null;
    if (!chapter || chapter.body.length === 0) return;
    chapters.push({
      cid: chapterCid(chapters.length),
      title: chapter.title || docTitle || fallbackTitle,
      paragraphs: chapter.paragraphs,
      blocks: chapter.body,
    });
  };
  for (const block of blocks) {
    if (block.kind === "h" && block.level <= 2) {
      commit();
      current = { title: block.text, paragraphs: [], body: [] };
      continue;
    }
    if (!current) current = { title: "", paragraphs: [], body: [] };
    current.body.push(block);
    if (block.kind === "p") current.paragraphs.push(block.text);
  }
  commit();
  return chapters;
}

/** 文档属性与缩略图（封面）：两者都只是尽力而为，缺失不影响导入 */
function readMetadata(
  zip: ZipEntries,
): { title: string; author: string; intro: string } {
  const coreBytes = zip.get("docprops/core.xml");
  if (!coreBytes) return { title: "", author: "", intro: "" };
  const core = parseXml(decodeText(coreBytes));
  return {
    title: textOfLocal(core, "title"),
    author: textOfLocal(core, "creator"),
    intro: textOfLocal(core, "description"),
  };
}

async function readCover(zip: ZipEntries): Promise<string | undefined> {
  const key = [
    "docprops/thumbnail.jpeg",
    "docprops/thumbnail.jpg",
    "docprops/thumbnail.png",
    "docprops/thumbnail.webp",
  ].find((candidate) => zip.has(candidate));
  if (!key) return undefined;
  const bytes = zip.get(key);
  if (!bytes) return undefined;
  const mime = mimeFromPath(key);
  if (!mime.startsWith("image/")) return undefined;
  return makeCoverThumb(`data:${mime};base64,${bytesToBase64(bytes)}`);
}

/** 解析 DOCX 字节；调用方已完成 ZIP / CFB 判定 */
export async function parseDocx(bytes: Uint8Array): Promise<ParsedWord> {
  const zip = unzipDocx(bytes);
  const documentBytes = zip.get("word/document.xml");
  if (!documentBytes) throw new Error(t("library.docx.noDocument"));
  const documentDoc = parseXml(decodeText(documentBytes));
  const body = firstElOf(documentDoc, "body");
  if (!body) throw new Error(t("library.docx.noDocument"));

  const styles = buildStyleIndex(zip.get("word/styles.xml"));
  const relations = buildRelations(zip.get("word/_rels/document.xml.rels"));
  const getImage = (relId: string): string | null => {
    const target = relations.get(relId);
    if (!target) return null;
    const path = resolveZipPath("word", target);
    const data = zip.get(path.toLowerCase());
    if (!data) return null;
    const mime = mimeFromPath(path);
    if (!mime.startsWith("image/")) return null;
    return `data:${mime};base64,${bytesToBase64(data)}`;
  };

  const html = blockChildrenHtml(body, { styles, getImage });
  const dom = new DOMParser().parseFromString(
    `<!doctype html><html><body>${html}</body></html>`,
    "text/html",
  );
  const blocks = renderBlocks(dom.body, (el) => el.getAttribute("src"));
  if (blocks.length === 0) throw new Error(t("library.doc.noContent"));

  const { title, author, intro } = readMetadata(zip);
  let chapters: LocalBookChapter[];
  let splitDesc: string;
  if (!hasHeadingBlocks(blocks) && !hasImageBlocks(blocks)) {
    const byRules = chaptersByRules(blocks);
    chapters = byRules.chapters;
    splitDesc = byRules.desc;
  } else {
    chapters = chaptersByHeadings(blocks, title, t("library.doc.sectionFallback", { index: 1 }));
    splitDesc = `按 Word 标题样式（${chapters.length} 章）`;
  }
  if (chapters.length === 0) throw new Error(t("library.doc.noContent"));

  const cover = await readCover(zip);
  log.debug(
    "DOCX 解析完成",
    `chapters=${chapters.length}`,
    `blocks=${blocks.length}`,
    `images=${hasImageBlocks(blocks) ? "yes" : "no"}`,
  );
  return {
    title,
    author,
    ...(intro ? { intro } : {}),
    chapters,
    ...(cover ? { cover } : {}),
    splitDesc,
  };
}
