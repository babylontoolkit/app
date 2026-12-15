/**
 * Reads and writes the remix repository setting of a game made from a codewrx starter template.
 *
 * Each template keeps it in `src/config/codewrx.ts` as exactly one line of this form:
 *
 * ```ts
 * export const REMIX_REPOSITORY_URL: string = "https://github.com/name/my-game";
 * ```
 *
 * Share fills it in before it builds, so the game's own badge offers the same remix as our Gallery.
 * Pure text in, text out: safe for the browser and the server alike.
 */

/** Where the setting lives inside a project made from a starter template. */
export const REMIX_SETTING_FILE_PATH: string = 'src/config/codewrx.ts';

/**
 * Matches the one setting line. Group 1 is everything before the value, group 2 the quoted value
 * (a JSON string literal) and group 3 the semicolon with anything after it on that line.
 */
const REMIX_SETTING_LINE: RegExp = /^(\s*export const REMIX_REPOSITORY_URL: string = )("(?:[^"\\\r\n]|\\.)*")(;.*)$/m;

/**
 * Reads the repository address written in a settings file.
 * @param source - The text of `src/config/codewrx.ts`.
 * @returns The address (possibly empty), or `undefined` when the file has no such line or its value cannot be read.
 */
export function readRemixRepository(source: string): string | undefined {
  const match: RegExpMatchArray | null = source.match(REMIX_SETTING_LINE);

  if (!match) {
    return undefined;
  }

  try {
    const value: unknown = JSON.parse(match[2]);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes a repository address into a settings file and changes nothing else.
 * The address is written with `JSON.stringify`, so a quote or a line break in it cannot leave the string.
 * @param source - The text of `src/config/codewrx.ts`.
 * @param repositoryUrl - The address to write; an empty string clears the setting.
 * @returns The new text, or `undefined` when the file has no such line.
 */
export function writeRemixRepository(source: string, repositoryUrl: string): string | undefined {
  const match: RegExpMatchArray | null = source.match(REMIX_SETTING_LINE);

  if (!match || match.index === undefined) {
    return undefined;
  }

  const newLine: string = `${match[1]}${JSON.stringify(repositoryUrl)}${match[3]}`;
  const lineEnd: number = match.index + match[0].length;

  return source.slice(0, match.index) + newLine + source.slice(lineEnd);
}
