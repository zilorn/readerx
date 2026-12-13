/**
 * 本地书解析共用的字节工具。
 *
 * EPUB / DOCX / DOC 都要把压缩包或二进制容器里的字节转成文本与 data URL；
 * 这些转换与具体格式无关，集中在这里，避免每个解析器各写一份。
 */

/** 字节 → base64：分块拼接，避免超长参数把调用栈撑爆 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 按扩展名猜 MIME（书内图片资源与包内文件共用） */
export function mimeFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "bmp":
      return "image/bmp";
    case "tif":
    case "tiff":
      return "image/tiff";
    case "svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

/** 文本字节解码：识别 UTF-16 / UTF-8 BOM，其余按 UTF-8 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  let text = new TextDecoder("utf-8").decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

/**
 * 按指定编码解码字节；编码名不被运行时支持时退回 UTF-8。
 * 旧 DOC / 属性集的 ANSI 文本常用 GBK、Big5 等本地代码页。
 */
export function decodeWithLabel(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
