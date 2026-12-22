/**
 * The XML reader the AWS SDK needs on the live server.
 *
 * The live server's bundler picks the SDK's browser files, and those read every XML answer (each S3 error, "no such
 * key" included, and each listing) with the browser's `DOMParser`. The live server (workerd) has none, so a plain
 * "this file does not exist yet" became a crash: the first model or price saved in Admin failed with a 500. Node,
 * where the tests and the development server run, uses the SDK's other files and never showed it.
 *
 * This is the part of `DOMParser` those files use, and no more. `xml-reader.spec.ts` checks it against the SDK's own
 * two parsers.
 */

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

/** The largest code point a character reference can name. */
const MAXIMUM_CODE_POINT = 0x10ffff;

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** One piece of markup: comment, CDATA, instruction, doctype, closing tag, opening tag, or text. */
const MARKUP =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/gy;

const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

interface XmlText {
  nodeType: typeof TEXT_NODE;
  nodeName: '#text';
  textContent: string;
}

interface XmlElement {
  nodeType: typeof ELEMENT_NODE;
  nodeName: string;
  attributes: Array<{ name: string; value: string }>;
  childNodes: Array<XmlElement | XmlText>;
  readonly textContent: string;
}

function decodeEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) => {
    if (name) {
      return NAMED_ENTITIES[name] ?? whole;
    }

    const codePoint = hex ? parseInt(hex, 16) : parseInt(decimal, 10);

    return codePoint <= MAXIMUM_CODE_POINT ? String.fromCodePoint(codePoint) : whole;
  });
}

function createElement(nodeName: string, attributeText: string): XmlElement {
  return {
    nodeType: ELEMENT_NODE,
    nodeName,
    attributes: [...attributeText.matchAll(ATTRIBUTE)].map(([, name, double, single]) => ({
      name,
      value: decodeEntities(double ?? single ?? ''),
    })),
    childNodes: [],
    get textContent() {
      return this.childNodes.map((child) => child.textContent).join('');
    },
  };
}

function appendText(parent: XmlElement, text: string): void {
  const last = parent.childNodes.at(-1);

  if (last?.nodeType === TEXT_NODE) {
    last.textContent += text;
  } else {
    parent.childNodes.push({ nodeType: TEXT_NODE, nodeName: '#text', textContent: text });
  }
}

/**
 * Reads an XML document.
 * @param xml - The document's text.
 * @returns The root element, or `null` when the text is not one well-formed document.
 */
function readRoot(xml: string): XmlElement | null {
  const source = xml.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const open: XmlElement[] = [];
  let root: XmlElement | null = null;
  let end = 0;

  for (const match of source.matchAll(MARKUP)) {
    const [whole, cdata, closing, opening, attributes, selfClosing, text] = match;
    const parent = open.at(-1);

    end = match.index + whole.length;

    if (opening !== undefined) {
      const element = createElement(opening, attributes ?? '');

      if (parent) {
        parent.childNodes.push(element);
      } else if (root) {
        return null;
      } else {
        root = element;
      }

      if (!selfClosing) {
        open.push(element);
      }
    } else if (closing !== undefined) {
      if (open.pop()?.nodeName !== closing) {
        return null;
      }
    } else if (cdata !== undefined || text !== undefined) {
      if (parent) {
        appendText(parent, cdata ?? decodeEntities(text));
      } else if ((cdata ?? text).trim()) {
        return null;
      }
    }
  }

  return end === source.length && open.length === 0 ? root : null;
}

/** The part of the browser's `DOMParser` the AWS SDK uses. */
export class XmlReader {
  /**
   * Reads an XML document, as `DOMParser.parseFromString` does: a broken one is reported, not thrown.
   * @param xml - The document's text.
   * @returns The document.
   */
  parseFromString(xml: string) {
    const root = readRoot(xml);

    return {
      documentElement: root ?? createElement('parsererror', ''),
      getElementsByTagName: (name: string) => (name === 'parsererror' && !root ? [name] : []),
    };
  }
}

/** The browser's `Node`, for its two constants. A class, because libraries ask `value instanceof Node` when it exists. */
class XmlNode {
  static readonly ELEMENT_NODE = ELEMENT_NODE;
  static readonly TEXT_NODE = TEXT_NODE;
}

/** Gives the AWS SDK its XML reader where the server has none. A real `DOMParser` is left alone. */
export function installXmlReader(): void {
  const scope = globalThis as unknown as Record<string, unknown>;

  scope.DOMParser ??= XmlReader;
  scope.Node ??= XmlNode;
}
