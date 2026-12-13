# Word 文档导入

书架的导入按钮（Android 文件选择 / 桌面原生文件选择）、WebDAV 与 Android「打开方式」均接受 `.doc` / `.docx`，扩展名不区分大小写。导入后沿用本地书的阅读、搜索、书签、重新导入、备份与同步流程；`format` 字段的新值 `doc` 表示 Word 文档，两种容器共用一个格式 id，阅读页没有按格式分支的逻辑。

## 容器判定

入口 `src/lib/word/index.ts` 按**文件头**而不是扩展名分派：ZIP 头走 DOCX 解析器，Compound File 签名走 DOC 解析器，两者都不像时提示「不是 Word 文档」。文件管理器或「打开方式」提供方给出的扩展名与真实内容不符（`.doc` 其实是 DOCX，或反之）时仍能正确解析。

## DOCX

`src/lib/word/docx.ts` 解压 ZIP 后读取 `word/document.xml`，把段落、标题、表格与图片转成等价 HTML，再交给 `ebookHtml.ts` 的 `renderBlocks` 处理，因此分段、长段按句读切分、段内插图都与 EPUB 一致。

- 分章：一级 / 二级标题（`Heading 1/2` 样式名、`Title` 或 `outlineLvl` 0/1）开新章，三级及以下留作章内副标题；首个标题之前的内容单独成章并以文档标题命名。这里不复用 `buildDocumentChapters`，因为它把章首出现的任意级标题当作章名，会把紧跟章名的三级小标题顶掉章名。
- 整篇没有标题样式时退回 TXT 的分章规则（`chapterRules.ts`），避免长文档变成单独一章；含插图的文档不做该回退，否则整篇重排会丢掉图片位置。
- 书名、作者、简介取自 `docProps/core.xml`；`docProps/thumbnail.*` 存在时作为封面缩略图。
- 表格按单元格展开成段落；内容控件（`w:sdt`）下钻到 `sdtContent`；`mc:AlternateContent` 只取一张图（Choice 与 Fallback 各有一份）；修订删除（`w:del` / `w:moveFrom`）与域代码不进入正文。
- 图片经 `word/_rels/document.xml.rels` 换成 data URL 内联，外部链接与外部图片一律不加载。

## DOC（Word 97-2003 二进制）

`src/lib/word/doc.ts` 解析 Compound File 容器（FAT 与 miniFAT 两条读取路径）、Word 97 起的 FIB、`0Table` / `1Table` 里的 CLX 片段表，按 CP 顺序拼回主文档（`ccpText` 范围）正文。

- 片段表里 UTF-16 与 8 位片段可以混排；8 位片段按文档代码页解码（代码页取自 SummaryInformation，中文文档通常是 936 / GBK）。
- 标题信息存在段落样式（PAPX）里，解析代价远高于收益：这里只还原正文与段落，再交给 TXT 的分章规则切章，书名与作者取自 SummaryInformation。
- 清洗 Word 控制字符：段落 / 手动换行 / 分页转换行，单元格与行结束转空格，域只保留结果，图片占位与脚注标记丢弃。
- 加密（FIB `fEncrypted`、`EncryptedPackage` 容器）、Word 95 及更早的 FIB、缺少 `WordDocument` 流、没有正文都给出可展示原因，不会保存为乱码书籍。

## 平台

- Android「打开方式」的格式清单是系统清单里的静态声明（`src-tauri/gen/android/app/src/main/AndroidManifest.xml`）：新增格式带来新的 MIME 时补一条 `<data android:mimeType="…" />`。Word 使用 `application/msword` 与 `application/vnd.openxmlformats-officedocument.wordprocessingml.document`，另加 WPS Office 在部分中文机型注册的 `application/wps-office.doc` / `.docx`；`application/octet-stream` 覆盖提供方未识别扩展名时的兜底。接收文件、读取字节与导入流程本身与格式无关（`src/lib/openWith.ts` + `src-tauri/src/open_with.rs`）。
- 扩展名、MIME 与解析分发的唯一注册表是 `src/lib/bookFormats.ts`；`books.ts` 的 `FILE_PARSERS` 按格式 id 查表，导入按钮的 accept、桌面选择器扩展名与 WebDAV 都从注册表派生。

## 回归

- `node scripts/word-doc-test.mjs`：脚本自建最小 Compound File（FAT 与 miniFAT）、FIB 与片段表，覆盖 UTF-16 / ANSI 片段混排、GBK 代码页、控制字符清洗、文档属性、分章结果，以及加密、Word 95、缺流等失败分支。
- DOCX 依赖浏览器 DOM，解析层可在浏览器中直接调用 `parseDocx` 做临时冒烟（标题分章、无标题回退、表格、段内插图、内容控件、兼容封装、非良构 XML）；写入书库仍需要应用内实测：启动应用后导入一份带标题、表格与插图的 DOCX，并分别用文件管理器「打开方式」打开 `.doc` 与 `.docx`，覆盖冷启动、应用在后台、应用在前台三种情况。
