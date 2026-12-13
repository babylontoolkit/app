/**
 * Which files a repository's own `.gitattributes` hands to Git LFS.
 *
 * A pointer file proves LFS by itself (`findLfsPointers`), but a provider may put the REAL file in an
 * archive, where no pointer is left to find. The rule is then the only trace. It only counts when it
 * applies to a file that is there: most game starters carry a stock `.gitattributes` full of LFS rules
 * for file types they do not have.
 *
 * The patterns come from a stranger's repository, so they are never turned into one regular expression
 * (`*a*a*a*b` would hang the server): the matcher below steps back only to the last wildcard.
 */
import type { SerializedFileMap } from '~/lib/binary/binary-files';

const ATTRIBUTES_FILE = '.gitattributes';

/** Beyond this many filter rules the repository is plainly tracking files with LFS one by one. */
const MAX_FILTER_RULES = 500;

/** Git ignores a longer line too. */
const MAX_LINE_LENGTH = 2048;

/** `*` inside a name, or `**` between folders. */
const WILDCARD = Symbol('wildcard');

type SegmentToken = typeof WILDCARD | ((character: string) => boolean);
type PathToken = typeof WILDCARD | SegmentToken[];

interface FilterRule {
  /** The folder the `.gitattributes` sits in, as `''` or `folder/`. */
  folder: string;

  /** A pattern without a slash matches the file's name at any depth, like `.gitignore`. */
  matchesNameOnly: boolean;
  pattern: PathToken[];
  usesLfs: boolean;
}

/**
 * Find the files an LFS rule applies to.
 *
 * @param files - The repository's files, keyed by path from its root.
 * @returns Their paths. Empty when there is no rule, or no rule that fits a file that is there.
 */
export function findLfsAttributePaths(files: SerializedFileMap): string[] {
  const rules = readFilterRules(files);

  if (!rules.some((rule) => rule.usesLfs)) {
    return [];
  }

  if (rules.length > MAX_FILTER_RULES) {
    return [ATTRIBUTES_FILE];
  }

  /* Git LFS leaves an empty file as it is, so `.gitkeep` inside a tracked folder is not an LFS file. */
  return Object.entries(files)
    .filter(([path, dirent]) => dirent?.type === 'file' && dirent.size !== 0 && usesLfs(path, rules))
    .map(([path]) => path);
}

/** The last rule that matches wins, and a deeper `.gitattributes` comes after a shallower one. */
function usesLfs(path: string, rules: FilterRule[]): boolean {
  const segments = path.split('/').map((segment) => [...segment]);

  return rules.findLast((rule) => path.startsWith(rule.folder) && ruleMatches(rule, segments))?.usesLfs ?? false;
}

/** @param segments - The file's whole path, one list of characters per folder or file name. */
function ruleMatches(rule: FilterRule, segments: string[][]): boolean {
  const firstSegment = rule.matchesNameOnly ? segments.length - 1 : rule.folder.split('/').length - 1;

  return matchesSequence(rule.pattern, segments.slice(firstSegment), (token, characters) =>
    matchesSequence(token, characters, (matchesCharacter, character) => matchesCharacter(character)),
  );
}

/** Every rule that sets or clears the `filter` attribute, weakest first. */
function readFilterRules(files: SerializedFileMap): FilterRule[] {
  const depthOf = (path: string) => path.split('/').length;
  const attributeFiles = Object.keys(files)
    .filter((path) => path === ATTRIBUTES_FILE || path.endsWith(`/${ATTRIBUTES_FILE}`))
    .sort((shallower, deeper) => depthOf(shallower) - depthOf(deeper));

  /* A macro is a named bundle of attributes: `[attr]lfs filter=lfs diff=lfs merge=lfs -text`. */
  const macros = new Map<string, boolean>();
  const rules: FilterRule[] = [];

  for (const path of attributeFiles) {
    const dirent = files[path];

    if (dirent?.type !== 'file' || dirent.isBinary) {
      continue;
    }

    const folder = path.slice(0, -ATTRIBUTES_FILE.length);

    for (const line of dirent.content.split(/\r?\n/)) {
      const parsed = line.length < MAX_LINE_LENGTH && /^\s*(?:"((?:[^"\\]|\\.)*)"|([^\s"#]\S*))\s+(\S.*)$/.exec(line);

      if (!parsed) {
        continue;
      }

      const pattern = parsed[1] ?? parsed[2];
      const filterIsLfs = readFilterAttribute(parsed[3].split(/\s+/), macros);

      if (filterIsLfs === undefined) {
        continue;
      }

      if (pattern.startsWith('[attr]')) {
        macros.set(pattern.slice('[attr]'.length), filterIsLfs);
        continue;
      }

      rules.push({
        folder,
        matchesNameOnly: !pattern.includes('/'),
        pattern: pattern.replace(/^\//, '').split('/').map(parsePathToken),
        usesLfs: filterIsLfs,
      });
    }
  }

  return rules;
}

/** Whether these attributes send a file to LFS, or undefined when they say nothing about a filter. */
function readFilterAttribute(attributes: string[], macros: Map<string, boolean>): boolean | undefined {
  let filterIsLfs: boolean | undefined;

  for (const attribute of attributes) {
    if (/^[-!]?filter(?:=|$)/.test(attribute)) {
      filterIsLfs = attribute === 'filter=lfs';
    } else {
      filterIsLfs = macros.get(attribute) ?? filterIsLfs;
    }
  }

  return filterIsLfs;
}

function parsePathToken(segment: string): PathToken {
  return segment === '**' ? WILDCARD : parseSegment(segment);
}

/** The named character groups a pattern may use; `git lfs track` writes a space as `[[:space:]]`. */
const CHARACTER_GROUPS: Record<string, string> = {
  space: '\\s',
  digit: '0-9',
  alpha: 'a-zA-Z',
  alnum: 'a-zA-Z0-9',
  upper: 'A-Z',
  lower: 'a-z',
};

/** Break one folder or file name of a pattern into steps that each match a single character. */
function parseSegment(segment: string): SegmentToken[] {
  const pieces = segment.match(/\[[!^]?\]?(?:\[:\w+:\]|[^\]])*\]|\\.|[\s\S]/gu) ?? [];

  return pieces.map((piece): SegmentToken => {
    if (piece === '*') {
      return WILDCARD;
    }

    if (piece === '?') {
      return () => true;
    }

    if (piece.length > 2 && piece.startsWith('[')) {
      return parseCharacterGroup(piece);
    }

    const literal = piece.length > 1 && piece.startsWith('\\') ? piece.slice(1) : piece;

    return (character) => character === literal;
  });
}

function parseCharacterGroup(piece: string): (character: string) => boolean {
  const isNegated = /^\[[!^]/.test(piece);
  const members = piece
    .slice(isNegated ? 2 : 1, -1)
    .replace(/\[(?!:\w+:\])|^\]/g, '\\$&')
    .replace(/\[:(\w+):\]/g, (_match, name: string) => CHARACTER_GROUPS[name] ?? '');

  try {
    const group = new RegExp(`^[${isNegated ? '^' : ''}${members}]$`, 'u');

    return (character) => group.test(character);
  } catch {
    // Not a group Git would accept either: it matches nothing.
    return () => false;
  }
}

/**
 * Match a list of items against tokens, where a wildcard takes any number of items.
 *
 * Used twice: folder names against a path pattern, and characters against a name pattern. On a mismatch
 * only the LAST wildcard is widened, which is enough to be exact and keeps the work bounded.
 */
function matchesSequence<Token, Item>(
  tokens: ReadonlyArray<Token | typeof WILDCARD>,
  items: readonly Item[],
  matchesItem: (token: Token, item: Item) => boolean,
): boolean {
  let tokenIndex = 0;
  let itemIndex = 0;
  let lastWildcard = -1;
  let resumeAt = 0;

  while (itemIndex < items.length) {
    const token = tokens[tokenIndex];

    if (token === WILDCARD) {
      lastWildcard = tokenIndex++;
      resumeAt = itemIndex;
    } else if (tokenIndex < tokens.length && matchesItem(token as Token, items[itemIndex])) {
      tokenIndex++;
      itemIndex++;
    } else if (lastWildcard >= 0) {
      tokenIndex = lastWildcard + 1;
      itemIndex = ++resumeAt;
    } else {
      return false;
    }
  }

  return tokens.slice(tokenIndex).every((token) => token === WILDCARD);
}
