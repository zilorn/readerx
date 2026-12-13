/**
 * Word 文档（DOCX / DOC）导入入口：按文件头判定容器，再分发到对应解析器。
 *
 * 为什么按文件头而不是扩展名：Android「打开方式」的提供方常给出与内容不符的
 * 扩展名（`.doc` 实际是 DOCX，反之亦然），Word 自己也会这样另存。文件头判定后，
 * 两种容器都能走对解析器；两者都不像时给出「不是 Word 文档」的原因。
 *
 * 解析器与解析逻辑按需动态载入（见 `books.ts` 的 FILE_PARSERS），不进首屏。
 */
import { createLogger } from "../logger";
import { t } from "../i18n";
import { isCfb, parseDoc } from "./doc";
import { parseDocx } from "./docx";
import type { ParsedWord } from "./types";

const log = createLogger("word");

/** ZIP 本地文件头 / 中央目录头 / 中央目录结束标记（DOCX 是 ZIP 容器） */
function isZip(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07;
}

function containerName(bytes: Uint8Array): string {
  if (isZip(bytes)) return "docx";
  if (isCfb(bytes)) return "doc";
  return "unknown";
}

export async function parseWordFile(file: File): Promise<ParsedWord> {
  const started = performance.now();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = containerName(bytes);
  log.debug(
    "开始解析 Word 文档",
    `file=${file.name}`,
    `bytes=${bytes.length}`,
    `kind=${kind}`,
  );
  try {
    let parsed: ParsedWord;
    if (kind === "docx") parsed = await parseDocx(bytes);
    else if (kind === "doc") parsed = parseDoc(bytes);
    else throw new Error(t("library.doc.invalid"));
    log.info(
      "Word 文档解析完成",
      `file=${file.name}`,
      `kind=${kind}`,
      `chapters=${parsed.chapters.length}`,
      `ms=${Math.round(performance.now() - started)}`,
    );
    return parsed;
  } catch (err) {
    log.warn(
      "Word 文档解析失败",
      `file=${file.name}`,
      `kind=${kind}`,
      `bytes=${bytes.length}`,
      `ms=${Math.round(performance.now() - started)}`,
      err,
    );
    throw err;
  }
}
