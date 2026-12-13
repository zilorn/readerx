/**
 * Office Open XML（DOCX 等）解析用的小工具：命名空间宽松的遍历与属性读取。
 *
 * Word 生成的 XML 良构时按命名空间读属性；个别文件非良构，解析退回 HTML 模式后
 * 属性名会带前缀（`w:val`），所以读取时同时兼容两种形式。元素名统一按本地名比较，
 * 不受前缀（`w:` / `mc:`）影响。
 */
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** 先按 XML 解析，非良构时退回宽松的 HTML 解析（本地名比较仍可用） */
export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (!doc.querySelector("parsererror")) return doc;
  return new DOMParser().parseFromString(text, "text/html");
}

/** 元素的本地名（去掉 `w:` 之类前缀） */
export function nameOf(el: Element): string {
  const name = el.localName ?? el.tagName.toLowerCase();
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

/** 读 `w:` 命名空间下的属性（styleId / val / type 等） */
export function wAttr(el: Element, name: string): string | null {
  const namespaced = el.getAttributeNS(W_NS, name);
  if (namespaced != null) return namespaced;
  return el.getAttribute(`w:${name}`) ?? el.getAttribute(name);
}

/**
 * 读关系 id 属性（`r:embed` / `r:id` / `r:link`）。
 * 退回扫描时按本地名或 `前缀:名字` 匹配，避免把 `w:id` 之类属性误当成关系。
 */
export function relAttr(el: Element, name: string): string | null {
  const namespaced = el.getAttributeNS(REL_NS, name);
  if (namespaced != null) return namespaced;
  for (const attr of Array.from(el.attributes)) {
    const key = attr.localName ?? attr.name;
    if (key === name || key.endsWith(`:${name}`)) return attr.value;
  }
  return null;
}

export function childElements(node: Element): Element[] {
  return Array.from(node.childNodes).filter(
    (child): child is Element => child.nodeType === 1,
  ) as Element[];
}

export function childEl(node: Element, name: string): Element | null {
  for (const child of childElements(node)) {
    if (nameOf(child) === name) return child;
  }
  return null;
}

export function childEls(node: Element, name: string): Element[] {
  return childElements(node).filter((child) => nameOf(child) === name);
}

/** 文档里第一个本地名匹配的元素（`dc:title` / `w:body` 等） */
export function firstElOf(node: Document | Element, name: string): Element | null {
  for (const el of Array.from(node.getElementsByTagName("*"))) {
    if (nameOf(el) === name) return el;
  }
  return null;
}

/** 文档里第一个本地名匹配元素的文本（压缩空白） */
export function textOfLocal(node: Document | Element, name: string): string {
  return (firstElOf(node, name)?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** 文本 → HTML 文本节点（只转义会破坏结构的四个字符） */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (ch) =>
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : "&quot;",
  );
}
