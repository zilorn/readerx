/**
 * DOC（Word 97-2003 二进制格式）解析：读 Compound File 容器、FIB 与片段表，只取正文。
 *
 * 该格式的标题信息存在段落样式（PAPX）里，解析代价远高于收益，因此这里只还原
 * 正文文本与段落，再交给 TXT 的同一套分章规则（`chapterRules`）切章；书名与作者取自
 * 文档属性流（SummaryInformation）。加密文档（Workbook 口令 / 加密包）直接给出原因。
 *
 * `extractWordText` 与 `cleanWordText` 是纯函数，便于用合成字节做回归。
 */
import type { LocalBookChapter } from "../booksTypes";
import { chapterCid } from "../booksTypes";
import { splitText } from "../chapterRules";
import { decodeWithLabel } from "../bookBytes";
import { t } from "../i18n";
import type { ParsedWord } from "./types";

/** Compound File 签名（D0 CF 11 E0 A1 B1 1A E1） */
const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END_OF_CHAIN = 0xfffffffe;
const FREE_SECTOR = 0xffffffff;
/** 链式遍历的硬上限，防止损坏文件的循环链把页面卡死 */
const MAX_SECTORS = 1 << 20;
/** 文档属性流的固定名称（首字符是控制字符 0x05） */
const SUMMARY_STREAM = "\u0005SummaryInformation";
const ENCRYPTED_STREAM = "EncryptedPackage";
/** Word 97 起的 FIB 版本号下限 */
const NFIB_WORD97 = 0x00c1;

function u16(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.length) return 0;
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) return 0;
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function concat(parts: Uint8Array[]): Uint8Array {
  let size = 0;
  for (const part of parts) size += part.length;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** 是否是 Compound File（DOC / 加密 DOCX 都以它封装） */
export function isCfb(bytes: Uint8Array): boolean {
  if (bytes.length < CFB_SIGNATURE.length) return false;
  return CFB_SIGNATURE.every((value, index) => bytes[index] === value);
}

interface DirEntry {
  name: string;
  type: number;
  start: number;
  size: number;
}

/** 只读视图：按名读取包内流，避免把内嵌对象也整块读进内存 */
export interface CfbFile {
  /** 包内流名（不含 Root Entry） */
  names: string[];
  read(name: string): Uint8Array | undefined;
}

/**
 * 解析 Compound File 容器。只支持 v3 / v4 头（DOC 都是这两种），
 * 结构损坏时抛出可展示的原因，而不是静默返回空内容。
 */
export function openCfb(bytes: Uint8Array): CfbFile {
  if (!isCfb(bytes)) throw new Error(t("library.doc.invalid"));
  const sectorShift = u16(bytes, 0x1e);
  const miniShift = u16(bytes, 0x20);
  if (sectorShift < 7 || sectorShift > 16 || miniShift < 2 || miniShift > sectorShift) {
    throw new Error(t("library.doc.invalid"));
  }
  const sectorSize = 1 << sectorShift;
  const miniSize = 1 << miniShift;
  const miniCutoff = u32(bytes, 0x38) || 4096;
  const firstDirSector = u32(bytes, 0x30);
  const firstMiniFatSector = u32(bytes, 0x3c);
  const miniFatSectorCount = u32(bytes, 0x40);
  const firstDifatSector = u32(bytes, 0x44);
  const difatSectorCount = u32(bytes, 0x48);
  const sectorOffset = (sector: number) => (sector + 1) * sectorSize;

  // FAT 扇区列表：头部内嵌 109 项，其余经 DIFAT 链
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const sector = u32(bytes, 0x4c + i * 4);
    if (sector !== FREE_SECTOR && sector !== END_OF_CHAIN) fatSectors.push(sector);
  }
  const perDifat = sectorSize / 4 - 1;
  let difat = firstDifatSector;
  for (let i = 0; i < difatSectorCount; i += 1) {
    if (difat === END_OF_CHAIN || difat === FREE_SECTOR) break;
    const base = sectorOffset(difat);
    if (base + sectorSize > bytes.length) break;
    for (let j = 0; j < perDifat; j += 1) {
      const sector = u32(bytes, base + j * 4);
      if (sector !== FREE_SECTOR && sector !== END_OF_CHAIN) fatSectors.push(sector);
    }
    difat = u32(bytes, base + perDifat * 4);
  }

  const perSector = sectorSize / 4;
  const fat = new Uint32Array(Math.max(1, fatSectors.length * perSector));
  fatSectors.forEach((sector, index) => {
    const base = sectorOffset(sector);
    if (base + sectorSize > bytes.length) return;
    for (let i = 0; i < perSector; i += 1) {
      fat[index * perSector + i] = u32(bytes, base + i * 4);
    }
  });

  /** 沿 FAT 链拼出扇区内容；`limit` 用于截断到流的实际长度 */
  const readChain = (start: number, limit: number): Uint8Array => {
    const parts: Uint8Array[] = [];
    let sector = start;
    let remaining = limit;
    let guard = 0;
    while (
      sector !== END_OF_CHAIN &&
      sector !== FREE_SECTOR &&
      remaining > 0 &&
      guard < MAX_SECTORS
    ) {
      const base = sectorOffset(sector);
      if (base + sectorSize > bytes.length) break;
      const take = Math.min(sectorSize, remaining);
      parts.push(bytes.subarray(base, base + take));
      remaining -= take;
      sector = fat[sector] ?? END_OF_CHAIN;
      guard += 1;
    }
    return concat(parts);
  };

  // MiniFAT：小流（< 4096 字节）在 mini 流里按 mini 扇区串起来
  const miniFatBytes = readChain(
    firstMiniFatSector,
    miniFatSectorCount * sectorSize,
  );
  const miniFatCount = Math.floor(miniFatBytes.length / 4);
  const miniFat = new Uint32Array(miniFatCount);
  for (let i = 0; i < miniFatCount; i += 1) {
    miniFat[i] = u32(miniFatBytes, i * 4);
  }

  // 目录项：128 字节一项，名称是 UTF-16LE（前 64 字节）
  const dirBytes = readChain(firstDirSector, Number.MAX_SAFE_INTEGER);
  const entries: DirEntry[] = [];
  let root: DirEntry | undefined;
  for (let offset = 0; offset + 128 <= dirBytes.length; offset += 128) {
    const nameLength = u16(dirBytes, offset + 64);
    if (nameLength < 2 || nameLength > 64) continue;
    const name = new TextDecoder("utf-16le").decode(
      dirBytes.subarray(offset, offset + nameLength - 2),
    );
    const entry: DirEntry = {
      name,
      type: dirBytes[offset + 66],
      start: u32(dirBytes, offset + 116),
      size: u32(dirBytes, offset + 120),
    };
    if (entry.type === 5) root = entry;
    else if (entry.type === 2) entries.push(entry);
  }
  if (!root) throw new Error(t("library.doc.invalid"));

  const miniStream = readChain(root.start, root.size);
  const readStream = (start: number, size: number): Uint8Array => {
    if (size <= 0) return new Uint8Array(0);
    if (size >= miniCutoff) return readChain(start, size);
    const parts: Uint8Array[] = [];
    let sector = start;
    let remaining = size;
    let guard = 0;
    while (
      sector !== END_OF_CHAIN &&
      sector !== FREE_SECTOR &&
      remaining > 0 &&
      guard < MAX_SECTORS
    ) {
      const base = sector * miniSize;
      if (base + miniSize > miniStream.length) break;
      const take = Math.min(miniSize, remaining);
      parts.push(miniStream.subarray(base, base + take));
      remaining -= take;
      sector = miniFat[sector] ?? END_OF_CHAIN;
      guard += 1;
    }
    return concat(parts);
  };

  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  return {
    names: entries.map((entry) => entry.name),
    read(name: string): Uint8Array | undefined {
      const entry = byName.get(name);
      return entry ? readStream(entry.start, entry.size) : undefined;
    },
  };
}

// ---------------------------------------------------------------------------
// 正文片段表

interface TextPiece {
  cpStart: number;
  cpEnd: number;
  /** 正文在 WordDocument 流里的字节偏移 */
  fc: number;
  /** 8 位（ANSI）片段；否则是该代码页的 UTF-16LE */
  compressed: boolean;
}

/** PlcPcd：CP 数组 + 每个片段的 PCD（fc 带 fCompressed 位） */
function readPlcPcd(table: Uint8Array, start: number, stop: number): TextPiece[] {
  const length = stop - start;
  if (length < 12) return [];
  const count = Math.floor((length - 4) / 12);
  const pieces: TextPiece[] = [];
  for (let i = 0; i < count; i += 1) {
    const cpStart = u32(table, start + i * 4);
    const cpEnd = u32(table, start + (i + 1) * 4);
    const pcd = start + 4 * (count + 1) + i * 8;
    if (pcd + 8 > table.length) break;
    const fcRaw = u32(table, pcd + 2);
    const compressed = (fcRaw & 0x40000000) !== 0;
    const fc = compressed ? (fcRaw & 0x3fffffff) >>> 1 : fcRaw & 0x3fffffff;
    if (cpEnd <= cpStart) continue;
    pieces.push({ cpStart, cpEnd, fc, compressed });
  }
  return pieces;
}

/** CLX：若干 Prc（格式修正）后跟一个 Pcdt（片段表） */
function readClx(table: Uint8Array, fcClx: number, lcbClx: number): TextPiece[] {
  const end = Math.min(table.length, fcClx + lcbClx);
  let pos = fcClx;
  while (pos < end) {
    const kind = table[pos];
    if (kind === 0x01) {
      // Prc：2 字节 grpprl 长度
      if (pos + 3 > end) break;
      pos += 3 + u16(table, pos + 1);
      continue;
    }
    if (kind === 0x02) {
      if (pos + 5 > end) break;
      const lcb = u32(table, pos + 1);
      const start = pos + 5;
      return readPlcPcd(table, start, Math.min(end, start + lcb));
    }
    break;
  }
  return [];
}

/** 8 位片段按文档代码页解码（中文 DOC 的 ANSI 片段是 GBK） */
function codePageLabel(codePage: number): string {
  switch (codePage) {
    case 936:
      return "gbk";
    case 950:
      return "big5";
    case 932:
      return "shift_jis";
    case 949:
      return "euc-kr";
    case 1200:
      return "utf-16le";
    case 65001:
      return "utf-8";
    default:
      return "windows-1252";
  }
}

/** 把片段表按 CP 顺序拼回正文（只取主文档 ccpText 范围内的字符） */
function assemblePieces(
  wordDocument: Uint8Array,
  pieces: TextPiece[],
  ccpText: number,
  codePage: number,
): string {
  const utf16 = new TextDecoder("utf-16le");
  let text = "";
  for (const piece of pieces) {
    if (piece.cpStart >= ccpText) break;
    const count = Math.min(piece.cpEnd, ccpText) - piece.cpStart;
    if (count <= 0) continue;
    const length = piece.compressed ? count : count * 2;
    const chunk = wordDocument.subarray(piece.fc, piece.fc + length);
    text += piece.compressed
      ? decodeWithLabel(chunk, codePageLabel(codePage))
      : utf16.decode(chunk);
  }
  return text;
}

/**
 * 从 WordDocument 流取正文：
 * - 复杂文档（fComplex）走 CLX 片段表，跨片段的文字按 CP 顺序拼接；
 * - Word 97 起的 FIB 不再记录 fcMin，片段表缺失说明文件不完整，直接报错。
 */
export function extractWordText(
  wordDocument: Uint8Array,
  table: Uint8Array | undefined,
  codePage = 1252,
): string {
  if (wordDocument.length < 0x20 || u16(wordDocument, 0) !== 0xa5ec) {
    throw new Error(t("library.doc.invalid"));
  }
  const nFib = u16(wordDocument, 2);
  if (nFib < NFIB_WORD97) throw new Error(t("library.doc.legacy"));
  const flags = u16(wordDocument, 0x0a);
  if (flags & 0x0100) throw new Error(t("library.doc.encrypted"));
  const ccpText = u32(wordDocument, 0x4c);
  if (ccpText <= 0) throw new Error(t("library.doc.noContent"));

  const fcClx = u32(wordDocument, 0x1a2);
  const lcbClx = u32(wordDocument, 0x1a6);
  if (table && lcbClx > 0 && fcClx + lcbClx <= table.length) {
    const pieces = readClx(table, fcClx, lcbClx);
    if (pieces.length > 0) {
      return assemblePieces(wordDocument, pieces, ccpText, codePage);
    }
  }
  // Word 97 之后的 FIB 用片段表定位正文，没有 fcMin 可以回退
  throw new Error(t("library.doc.invalid"));
}

/** 段落标记之外的 Word 控制字符：域代码、域结果、单元格与换行 */
const DROPPED_CHARS = new Set([
  0x01, 0x02, 0x03, 0x04, 0x05, 0x08, 0x16, 0x17, 0x18, 0x19, 0x1a,
]);

/**
 * 清洗 Word 正文控制字符：
 * - `\r` / `\x0b` / `\x0c`（段落、手动换行、分页）→ 换行；
 * - `\x07`（单元格 / 行结束）→ 空格，让表格文字留在同一行；
 * - 域（`\x13` 指令 `\x14` 结果 `\x15`）只保留结果，丢弃指令；
 * - 图片占位、脚注标记等不可见字符丢弃。
 */
export function cleanWordText(raw: string): string {
  let out = "";
  let fieldDepth = 0;
  let inInstruction = false;
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code === 0x13) {
      fieldDepth += 1;
      inInstruction = true;
      continue;
    }
    if (code === 0x14) {
      inInstruction = false;
      continue;
    }
    if (code === 0x15) {
      fieldDepth = Math.max(0, fieldDepth - 1);
      if (fieldDepth === 0) inInstruction = false;
      continue;
    }
    if (inInstruction) continue;
    if (code === 0x0d || code === 0x0b || code === 0x0c) {
      out += "\n";
      continue;
    }
    if (code === 0x07) {
      out += " ";
      continue;
    }
    if (code === 0x1e) {
      out += "-";
      continue;
    }
    if (code === 0x1f || code === 0x00 || DROPPED_CHARS.has(code)) continue;
    out += ch;
  }
  return out;
}

/** 正文 → 自然段（压缩行内空白，丢弃空行） */
export function wordParagraphs(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/[\u00a0\t ]+/g, " ").trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// 文档属性（SummaryInformation）

interface SummaryInfo {
  title: string;
  author: string;
  codePage: number;
}

interface RawProp {
  type: number;
  text?: string;
  bytes?: Uint8Array;
}

const PID_CODEPAGE = 1;
const PID_TITLE = 2;
const PID_AUTHOR = 4;

/** 读属性集：每个属性按 VT 类型取值，文本留原始字节待按代码页解码 */
function readPropertySet(bytes: Uint8Array): Map<number, RawProp> {
  const props = new Map<number, RawProp>();
  if (bytes.length < 48) return props;
  const setCount = Math.min(u32(bytes, 24), 8);
  for (let setIndex = 0; setIndex < setCount; setIndex += 1) {
    const sectionOffset = u32(bytes, 28 + setIndex * 20 + 16);
    if (sectionOffset + 8 > bytes.length) continue;
    const propCount = Math.min(u32(bytes, sectionOffset + 4), 256);
    for (let i = 0; i < propCount; i += 1) {
      const entry = sectionOffset + 8 + i * 8;
      const pid = u32(bytes, entry);
      const valueOffset = u32(bytes, entry + 4);
      const valueStart = sectionOffset + valueOffset;
      if (valueStart + 4 > bytes.length) continue;
      const type = u32(bytes, valueStart);
      const dataStart = valueStart + 4;
      if (type === 2) {
        props.set(pid, { type, text: String(u16(bytes, dataStart)) });
        continue;
      }
      if (type === 3) {
        props.set(pid, { type, text: String(u32(bytes, dataStart)) });
        continue;
      }
      if (type === 30) {
        const length = u32(bytes, dataStart);
        const start = dataStart + 4;
        const end = Math.min(bytes.length, start + Math.max(0, length - 1));
        props.set(pid, { type, bytes: bytes.subarray(start, end) });
        continue;
      }
      if (type === 31) {
        const chars = u32(bytes, dataStart);
        const start = dataStart + 4;
        const end = Math.min(bytes.length, start + Math.max(0, chars - 1) * 2);
        props.set(pid, {
          type,
          text: new TextDecoder("utf-16le").decode(bytes.subarray(start, end)),
        });
      }
    }
  }
  return props;
}

function propText(prop: RawProp | undefined, codePage: number): string {
  if (!prop) return "";
  const raw = prop.text ?? (prop.bytes ? decodeWithLabel(prop.bytes, codePageLabel(codePage)) : "");
  return raw.replace(/\u0000+$/g, "").replace(/\s+/g, " ").trim();
}

function readSummary(stream: Uint8Array | undefined): SummaryInfo {
  if (!stream) return { title: "", author: "", codePage: 1252 };
  const props = readPropertySet(stream);
  const codePage = Number(props.get(PID_CODEPAGE)?.text ?? 1252) || 1252;
  return {
    title: propText(props.get(PID_TITLE), codePage),
    author: propText(props.get(PID_AUTHOR), codePage),
    codePage,
  };
}

// ---------------------------------------------------------------------------
// 入口

/** 解析 DOC 字节：正文 → 段落 → 分章规则 */
export function parseDoc(bytes: Uint8Array): ParsedWord {
  const container = openCfb(bytes);
  if (container.names.includes(ENCRYPTED_STREAM)) {
    throw new Error(t("library.doc.encrypted"));
  }
  const summary = readSummary(container.read(SUMMARY_STREAM));
  const wordDocument = container.read("WordDocument");
  if (!wordDocument) throw new Error(t("library.doc.invalid"));
  // fWhichTblStm（0x0200）决定片段表在 1Table 还是 0Table；个别文件两处都有，按标记优先
  const tableName = u16(wordDocument, 0x0a) & 0x0200 ? "1Table" : "0Table";
  const table =
    container.read(tableName) ??
    container.read(tableName === "1Table" ? "0Table" : "1Table");
  const text = cleanWordText(
    extractWordText(wordDocument, table, summary.codePage),
  );
  const paragraphs = wordParagraphs(text);
  if (paragraphs.length === 0) throw new Error(t("library.doc.noContent"));

  const result = splitText(paragraphs.join("\n\n"));
  const chapters: LocalBookChapter[] = result.chapters.map((chapter, index) => ({
    cid: chapterCid(index),
    title: chapter.title,
    ...(chapter.volume ? { volume: chapter.volume } : {}),
    paragraphs: chapter.paragraphs,
  }));
  const splitDesc =
    result.mode === "regex"
      ? `按分章规则「${result.ruleName}」（${chapters.length} 章）`
      : `按字数分章（${chapters.length} 章）`;
  return {
    title: summary.title,
    author: summary.author,
    chapters,
    splitDesc,
  };
}
