import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installXmlReader, XmlReader } from './xml-reader';

type ParseXml = (xml: string) => unknown;

/** The SDK's own parser file, found the way the SDK finds it: client-s3 → core → xml-builder. */
async function loadSdkParser(file: string): Promise<ParseXml> {
  const s3 = createRequire(createRequire(import.meta.url).resolve('@aws-sdk/client-s3'));
  const core = createRequire(s3.resolve('@aws-sdk/core'));
  const packageRoot = dirname(dirname(core.resolve('@aws-sdk/xml-builder')));
  const parser = await import(/* @vite-ignore */ pathToFileURL(join(packageRoot, 'dist-es', file)).href);

  return parser.parseXML;
}

const ANSWERS: Record<string, string> = {
  'no such key':
    '<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message><Key>a/b.json</Key></Error>',
  listing:
    '<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Prefix/><IsTruncated>false</IsTruncated><Contents><Key>a&amp;b &#x41;&#66;.json</Key><Size>12</Size></Contents><Contents><Key>c.json</Key><Size>3</Size></Contents></ListBucketResult>',
  'indented CloudFront answer':
    '<Invalidation>\n  <Id>I1</Id>\n  <!-- note -->\n  <Paths>\n    <Quantity>1</Quantity>\n    <Items><Path>/*</Path></Items>\n  </Paths>\n</Invalidation>',
  'CDATA and an empty element': '<A><B><![CDATA[1 < 2]]></B><C></C><D /></A>',
};

describe('the XML reader the AWS SDK uses on the live server', () => {
  beforeEach(() => {
    vi.stubGlobal('DOMParser', undefined);
    vi.stubGlobal('Node', undefined);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('makes the SDK’s browser parser answer what its Node parser answers', async () => {
    const browser = await loadSdkParser('xml-parser.browser.js');
    const node = await loadSdkParser('xml-parser.js');

    expect(() => browser(ANSWERS['no such key'])).toThrow(/DOMParser/);
    installXmlReader();

    for (const [name, xml] of Object.entries(ANSWERS)) {
      expect(browser(xml), name).toEqual(node(xml));
    }
  });

  it.each(['', 'not xml', '<A><B></A>', '<A>', '<A/><B/>', '<A', '<A/>tail'])('reports %j as broken', (xml) => {
    expect(new XmlReader().parseFromString(xml).getElementsByTagName('parsererror')).toHaveLength(1);
  });

  it('leaves `instanceof Node` working for every other library', () => {
    installXmlReader();
    expect({} instanceof (globalThis as unknown as { Node: new () => object }).Node).toBe(false);
  });

  it('leaves a real DOMParser alone', () => {
    class RealParser {}

    vi.stubGlobal('DOMParser', RealParser);
    installXmlReader();
    expect(globalThis.DOMParser).toBe(RealParser);
  });
});
