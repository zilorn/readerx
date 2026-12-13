#!/usr/bin/env node
/**
 * Word 二进制（.doc）解析回归：`node scripts/word-doc-test.mjs`
 *
 * 脚本自建最小的 Compound File（FAT 与 miniFAT 两条路径）与 Word 97 FIB / 片段表，
 * 验证容器读取、UTF-16 与 ANSI 片段拼接、控制字符清洗、文档属性与分章结果，并覆盖
 * 加密、Word 95 与损坏文件等失败分支。DOCX 依赖浏览器 DOM，需在应用内实测。
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

async function load(path, deps) {
  const code = ts.transpileModule(await readFile(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => {
    assert.ok(name in deps, `Unexpected import ${name}`);
    return deps[name];
  }, exports);
  return exports;
}

const messages = { t: (key, args) => `${key}${args ? JSON.stringify(args) : ""}` };
const { decodeWithLabel } = await load("../src/lib/bookBytes.ts", {});
const { splitText, chapterRuleList } = await load("../src/lib/chapterRules.ts", {
  "solid-js": { createSignal: (value) => [() => value, (next) => { value = next; }] },
  "./backend": {},
  "./dataIds": {},
  "./i18n": messages,
});
const {
  isCfb, openCfb, extractWordText, cleanWordText, wordParagraphs, parseDoc,
} = await load("../src/lib/word/doc.ts", {
  "../booksTypes": { chapterCid: (index) => `c${String(index + 1).padStart(4, "0")}` },
  "../chapterRules": { splitText, chapterRuleList },
  "../bookBytes": { decodeWithLabel },
  "../i18n": messages,
});

// ---------------------------------------------------------------------------
// Compound File 构造（仅用于测试：目录项按顺序写出，不做红黑树平衡）

const SECTOR = 512;
const MINI = 64;
const CUTOFF = 4096;
const FREE = 0xffffffff;
const END = 0xfffffffe;
const FATSECT = 0xfffffffd;

function buildCfb(streams) {
  const small = [];
  const large = [];
  for (const stream of streams) {
    (stream.data.length < CUTOFF ? small : large).push(stream);
  }

  const miniStarts = new Map();
  let miniSize = 0;
  for (const stream of small) {
    miniStarts.set(stream.name, miniSize / MINI);
    miniSize += Math.max(MINI, Math.ceil(stream.data.length / MINI) * MINI);
  }
  const miniStream = Buffer.alloc(miniSize);
  for (const stream of small) {
    miniStream.set(stream.data, miniStarts.get(stream.name) * MINI);
  }
  const miniFat = new Uint32Array(miniSize / MINI).fill(END);
  for (const stream of small) {
    const start = miniStarts.get(stream.name);
    const count = Math.max(1, Math.ceil(stream.data.length / MINI));
    for (let i = 0; i < count - 1; i += 1) miniFat[start + i] = start + i + 1;
  }

  const miniFatSectors = Math.ceil((miniFat.length * 4) / SECTOR);
  const miniStreamSectors = Math.ceil(miniSize / SECTOR);
  const dirSectors = Math.ceil(((streams.length + 1) * 128) / SECTOR);
  const largeSectors = large.reduce(
    (sum, stream) => sum + Math.max(1, Math.ceil(stream.data.length / SECTOR)),
    0,
  );

  const perFatSector = SECTOR / 4;
  let fatSectors = 1;
  for (;;) {
    const total = fatSectors + dirSectors + miniFatSectors + miniStreamSectors + largeSectors;
    const needed = Math.ceil(total / perFatSector);
    if (needed <= fatSectors) break;
    fatSectors = needed;
  }

  const dataSectors =
    fatSectors + dirSectors + miniFatSectors + miniStreamSectors + largeSectors;
  const fat = new Uint32Array(fatSectors * perFatSector).fill(FREE);
  let cursor = 0;
  const allocate = (count) => {
    const start = cursor;
    cursor += count;
    return start;
  };
  const link = (start, count) => {
    for (let i = 0; i < count; i += 1) {
      fat[start + i] = i === count - 1 ? END : start + i + 1;
    }
  };

  const fatStart = allocate(fatSectors);
  const dirStart = allocate(dirSectors);
  const miniFatStart = allocate(miniFatSectors);
  const miniStreamStart = allocate(miniStreamSectors);
  for (let i = 0; i < fatSectors; i += 1) fat[fatStart + i] = FATSECT;
  link(dirStart, dirSectors);
  link(miniFatStart, miniFatSectors);
  link(miniStreamStart, miniStreamSectors);
  const largeStarts = new Map();
  for (const stream of large) {
    const count = Math.max(1, Math.ceil(stream.data.length / SECTOR));
    const start = allocate(count);
    largeStarts.set(stream.name, start);
    link(start, count);
  }

  const file = Buffer.alloc((dataSectors + 1) * SECTOR);
  file.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  view.setUint16(0x18, 0x3e, true);
  view.setUint16(0x1a, 0x03, true);
  view.setUint16(0x1c, 0xfffe, true);
  view.setUint16(0x1e, 9, true);
  view.setUint16(0x20, 6, true);
  view.setUint32(0x2c, fatSectors, true);
  view.setUint32(0x30, dirStart, true);
  view.setUint32(0x38, CUTOFF, true);
  view.setUint32(0x3c, miniFatSectors > 0 ? miniFatStart : END, true);
  view.setUint32(0x40, miniFatSectors, true);
  view.setUint32(0x44, END, true);
  view.setUint32(0x48, 0, true);
  for (let i = 0; i < 109; i += 1) {
    view.setUint32(0x4c + i * 4, i < fatSectors ? fatStart + i : FREE, true);
  }

  const sectorOffset = (sector) => (sector + 1) * SECTOR;
  fat.forEach((value, index) => view.setUint32(sectorOffset(fatStart) + index * 4, value, true));
  miniFat.forEach((value, index) => view.setUint32(sectorOffset(miniFatStart) + index * 4, value, true));
  if (miniStream.length > 0) file.set(miniStream, sectorOffset(miniStreamStart));
  for (const stream of large) file.set(stream.data, sectorOffset(largeStarts.get(stream.name)));

  const dirOffset = sectorOffset(dirStart);
  const writeEntry = (index, entry) => {
    const base = dirOffset + index * 128;
    const nameBytes = Buffer.concat([Buffer.from(entry.name, "utf16le"), Buffer.from([0, 0])]);
    file.set(nameBytes, base);
    view.setUint16(base + 64, nameBytes.length, true);
    file[base + 66] = entry.type;
    file[base + 67] = 1;
    view.setUint32(base + 68, FREE, true);
    view.setUint32(base + 72, FREE, true);
    view.setUint32(base + 76, FREE, true);
    view.setUint32(base + 116, entry.start, true);
    view.setUint32(base + 120, entry.size, true);
  };
  writeEntry(0, {
    name: "Root Entry",
    type: 5,
    start: miniStreamSectors > 0 ? miniStreamStart : END,
    size: miniSize,
  });
  streams.forEach((stream, index) => {
    const smallStart = miniStarts.get(stream.name);
    writeEntry(index + 1, {
      name: stream.name,
      type: 2,
      start: smallStart ?? largeStarts.get(stream.name),
      size: stream.data.length,
    });
  });

  return file;
}

// ---------------------------------------------------------------------------
// Word 97 FIB + 片段表

const CHAPTER_ONE = "第一章 开始";
const BODY_ONE = "这是第一章的正文内容。".repeat(12);
const ASCII_TAIL = "ASCII tail line.";
const CHAPTER_TWO = "第二章 相遇";
const BODY_TWO = "这是第二章的正文内容。".repeat(12);
const CODEPAGE = 936;

/** 片段：`text`（按编码生成字节）或直接给 `bytes` + `chars` */
function encodePiece(piece) {
  if (piece.bytes) {
    return { ...piece, chars: piece.chars ?? piece.bytes.length };
  }
  const bytes = piece.compressed
    ? Buffer.from(piece.text, "latin1")
    : Buffer.from(piece.text, "utf16le");
  return { ...piece, bytes, chars: piece.text.length };
}

/**
 * 生成 WordDocument 与 1Table：默认正文片段 = UTF-16（第一章）→ ANSI（ASCII 尾行）
 * → UTF-16（第二章）；`pieces` 可换成任意片段组合。
 */
function buildWord({ encrypted = false, nFib = 0x00c1, padTo = 0, pieces } = {}) {
  const source = pieces ?? [
    { text: `${CHAPTER_ONE}\r${BODY_ONE}\r`, compressed: false },
    { text: `${ASCII_TAIL}\r`, compressed: true },
    { text: `${CHAPTER_TWO}\r${BODY_TWO}\r`, compressed: false },
  ];
  const placed = [];
  let offset = 0x400;
  const chunks = [];
  for (const raw of source) {
    const piece = encodePiece(raw);
    placed.push({ ...piece, fc: offset });
    chunks.push(piece.bytes);
    offset += piece.bytes.length;
  }
  let document = Buffer.alloc(offset, 0);
  chunks.forEach((bytes, index) => document.set(bytes, placed[index].fc));
  if (padTo > document.length) {
    const padded = Buffer.alloc(padTo, 0);
    document.copy(padded);
    document = padded;
  }

  const cps = [0];
  for (const piece of placed) cps.push(cps[cps.length - 1] + piece.chars);
  const ccpText = cps[cps.length - 1];
  const plc = Buffer.alloc(4 * cps.length + 8 * placed.length, 0);
  cps.forEach((cp, index) => plc.writeUInt32LE(cp, index * 4));
  placed.forEach((piece, index) => {
    const base = 4 * cps.length + index * 8;
    const fcRaw = piece.compressed ? ((piece.fc << 1) | 0x40000000) >>> 0 : piece.fc;
    plc.writeUInt16LE(0, base);
    plc.writeUInt32LE(fcRaw, base + 2);
    plc.writeUInt16LE(0, base + 6);
  });
  const clx = Buffer.alloc(5 + plc.length, 0);
  clx[0] = 0x02;
  clx.writeUInt32LE(plc.length, 1);
  plc.copy(clx, 5);
  let table = clx;
  if (padTo > table.length) {
    table = Buffer.alloc(padTo, 0);
    clx.copy(table);
  }

  const view = new DataView(document.buffer, document.byteOffset, document.byteLength);
  view.setUint16(0, 0xa5ec, true);
  view.setUint16(2, nFib, true);
  // fWhichTblStm（0x0200）→ 片段表在 1Table；fEncrypted（0x0100）用于加密分支
  view.setUint16(0x0a, 0x0200 | (encrypted ? 0x0100 : 0), true);
  view.setUint32(0x4c, ccpText, true);
  view.setUint32(0x1a2, 0, true);
  view.setUint32(0x1a6, clx.length, true);

  return { document, table, text: placed.map((piece) => piece.text).join("") };
}

function vtBuffer(type, length, payload) {
  const header = Buffer.alloc(8, 0);
  header.writeUInt32LE(type, 0);
  header.writeUInt32LE(length, 4);
  return Buffer.concat([header, payload]);
}

/** SummaryInformation：代码页 936、标题（UTF-16）、作者（GBK 字节） */
function buildSummary(title, authorGbk) {
  const codepage = Buffer.alloc(6, 0);
  codepage.writeUInt32LE(2, 0);
  codepage.writeInt16LE(CODEPAGE, 4);
  const values = [
    { pid: 1, bytes: codepage },
    { pid: 2, bytes: vtBuffer(31, title.length + 1, Buffer.from(`${title}\u0000`, "utf16le")) },
    { pid: 4, bytes: Buffer.concat([Buffer.alloc(4, 0), Buffer.alloc(4, 0), authorGbk, Buffer.from([0])]) },
  ];
  // PID 4 的 VT_LPSTR 头单独写，方便复用 vtBuffer 的布局
  values[2].bytes.writeUInt32LE(30, 0);
  values[2].bytes.writeUInt32LE(authorGbk.length + 1, 4);

  const headerSize = 48;
  const entriesSize = 8 * values.length;
  let dataOffset = 8 + entriesSize;
  const offsets = [];
  for (const value of values) {
    offsets.push(dataOffset);
    dataOffset += value.bytes.length;
  }
  const section = Buffer.alloc(dataOffset, 0);
  section.writeUInt32LE(dataOffset, 0);
  section.writeUInt32LE(values.length, 4);
  values.forEach((value, index) => {
    section.writeUInt32LE(value.pid, 8 + index * 8);
    section.writeUInt32LE(offsets[index], 8 + index * 8 + 4);
    value.bytes.copy(section, offsets[index]);
  });
  const header = Buffer.alloc(headerSize, 0);
  header.writeUInt16LE(0xfffe, 0);
  header.writeUInt32LE(1, 24);
  header.writeUInt32LE(headerSize, 44);
  return Buffer.concat([header, section]);
}

function buildDoc(options = {}) {
  const { document, table } = buildWord(options);
  const streams = [
    { name: "WordDocument", data: document },
    { name: "1Table", data: table },
    { name: "\u0005SummaryInformation", data: buildSummary("测试书名", Buffer.from([0xb2, 0xe2, 0xca, 0xd4])) },
  ];
  if (options.encryptedPackage) streams.push({ name: "EncryptedPackage", data: Buffer.from([0x50, 0x4b]) });
  const pad = options.pad ?? 0;
  return buildCfb(streams.map((stream) => ({
    ...stream,
    data: pad > 0 ? Buffer.concat([stream.data, Buffer.alloc(pad, 0)]) : stream.data,
  })));
}

// ---------------------------------------------------------------------------
// 断言

// 1. miniFAT（流都 < 4096）与 FAT（流都 >= 4096）两条读取路径
for (const pad of [0, 8192]) {
  const label = pad > 0 ? "FAT" : "miniFAT";
  const file = buildDoc({ pad });
  assert.ok(isCfb(file), `${label}：容器签名`);

  const cfb = openCfb(file);
  assert.deepEqual(
    [...cfb.names].sort(),
    ["\u0005SummaryInformation", "1Table", "WordDocument"],
    `${label}：流名`,
  );
  assert.equal(
    cleanWordText(extractWordText(cfb.read("WordDocument"), cfb.read("1Table"), CODEPAGE)),
    cleanWordText(buildWord().text),
    `${label}：按片段顺序拼回正文`,
  );

  const parsed = parseDoc(file);
  assert.equal(parsed.title, "测试书名", `${label}：标题`);
  assert.equal(parsed.author, "测试", `${label}：GBK 作者`);
  assert.equal(parsed.chapters.length, 2, `${label}：按章节标题分章`);
  assert.equal(parsed.chapters[0].title, CHAPTER_ONE);
  assert.equal(parsed.chapters[1].title, CHAPTER_TWO);
  assert.ok(
    parsed.chapters[0].paragraphs.includes(ASCII_TAIL),
    `${label}：ANSI 片段成为独立段落`,
  );
  assert.ok(
    parsed.chapters.every((chapter) => chapter.paragraphs.every((p) => !p.includes("\r"))),
    `${label}：控制字符已清洗`,
  );
  assert.match(parsed.splitDesc, /按分章规则/, `${label}：记录分章方式`);
}

// 2. 8 位片段按文档代码页解码（GBK 正文，1252 会解成乱码）
{
  const gbkBody = Buffer.from([0xb2, 0xe2, 0xca, 0xd4, 0xd5, 0xfd, 0xce, 0xc4, 0xa1, 0xa3]);
  const file = buildDoc({
    pieces: [
      { text: `${CHAPTER_ONE}\r`, compressed: false },
      { bytes: gbkBody, compressed: true },
    ],
  });
  const cfb = openCfb(file);
  const text = extractWordText(cfb.read("WordDocument"), cfb.read("1Table"), CODEPAGE);
  assert.equal(
    cleanWordText(text),
    `${CHAPTER_ONE}\n${new TextDecoder("gbk").decode(gbkBody)}`,
    "ANSI 片段按文档代码页解码",
  );
}

// 3. 控制字符：域只保留结果、单元格转空格、手动换行与分页转换行
assert.equal(cleanWordText('a\u0013HYPERLINK "x"\u0014链接文字\u0015b'), "a链接文字b");
assert.equal(cleanWordText("a\u0007b"), "a b");
assert.equal(cleanWordText("a\u000bb\u000cc"), "a\nb\nc");
assert.equal(cleanWordText("a\u001eb\u001fc"), "a-bc");
assert.deepEqual(wordParagraphs("  a  b  \n\n c \u00a0d "), ["a b", "c d"]);

// 4. 失败分支
assert.throws(() => openCfb(Buffer.from([1, 2, 3])), /library\.doc\.invalid/, "非 CFB 文件");
assert.throws(() => parseDoc(buildDoc({ encrypted: true })), /library\.doc\.encrypted/, "FIB 加密标记");
assert.throws(() => parseDoc(buildDoc({ encryptedPackage: true })), /library\.doc\.encrypted/, "加密包容器");
assert.throws(() => parseDoc(buildDoc({ nFib: 0x0065 })), /library\.doc\.legacy/, "Word 95 及更早");
assert.throws(
  () => parseDoc(buildCfb([{ name: "1Table", data: buildWord().table }])),
  /library\.doc\.invalid/,
  "缺少 WordDocument 流",
);

process.stdout.write(
  "Word（DOC）解析回归通过：FAT / miniFAT 容器、UTF-16 与 ANSI 片段、控制字符、文档属性与分章\n",
);
