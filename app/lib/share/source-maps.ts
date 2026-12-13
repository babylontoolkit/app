/**
 * Keeps source code out of a published build (SPEC §4.8).
 *
 * A source map carries the project's own files, word for word. A published game is its production build
 * and nothing else, so maps are left out: the browser never uploads them and the server never stores them,
 * whatever it is sent.
 */

/** The maps build tools write beside the file they describe. */
const MAP_BESIDE_OUTPUT = /\.(?:[cm]?js|css|wasm)\.map$/i;
const MAP_FILE = /\.map$/i;

/** A map under any other name: `.map` alone may also be a game's own level file. */
const MAP_CONTENT = /"mappings"\s*:/;

/** Text files in which a map can be named or embedded. */
const CODE_FILE = /\.(?:[cm]?js|css|html?)$/i;

/** `//# sourceMappingURL=…` on a line of its own. */
const LINE_REFERENCE = /^[ \t]*\/\/[#@][ \t]*sourceMappingURL=[^\s'"`]+[ \t]*$/gm;

/** A whole map embedded at the end of a line of code. The closing `$` keeps it out of string literals. */
const EMBEDDED_MAP = /\/\/[#@][ \t]*sourceMappingURL=data:[^\s'"`]+[ \t]*$/gm;

/** The same comment in the block form CSS uses. */
const BLOCK_REFERENCE = /\/\*[#@][ \t]*sourceMappingURL=[^*\s'"`]+[ \t]*\*\//g;

/**
 * Whether a build file is a source map.
 * @param path - The file's path in the build.
 * @param text - Its text, when it has been read as text.
 */
export function isSourceMap(path: string, text?: string): boolean {
  return MAP_BESIDE_OUTPUT.test(path) || (MAP_FILE.test(path) && text !== undefined && MAP_CONTENT.test(text));
}

/** Whether a file is code that may name or embed a source map. */
export function mayReferenceSourceMap(path: string): boolean {
  return CODE_FILE.test(path);
}

/** The same code without embedded source maps and without links to maps that are not published. */
export function withoutSourceMapReferences(code: string): string {
  if (!code.includes('sourceMappingURL=')) {
    return code;
  }

  return code.replace(LINE_REFERENCE, '').replace(EMBEDDED_MAP, '').replace(BLOCK_REFERENCE, '');
}
