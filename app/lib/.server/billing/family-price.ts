/**
 * A PRICE FOR A CLAUDE MODEL NOBODY HAS PRICED YET (owner, 2026-12-21: *"i should only have to change the
 * models in the .env"*).
 *
 * Until this existed, naming a just-released model in `LLM_MODEL` / `PREMIUM_MODEL` / `PLATINUM_MODEL` /
 * `ENHANCE_PROMPT_MODEL` was refused until someone also added its price row. Now the model runs at once,
 * billed at the price of the CLOSEST version of the same family (Opus 5.7 → Opus 5.6's price), and a
 * warning asks the operator to confirm the real price in Admin. A real row always wins over this.
 *
 * The closest version, not the family's dearest: credits are cost-proportional, so quoting an old, dearer
 * generation would over-charge every user, while `CREDIT_MARGIN` absorbs a modest vendor price rise.
 *
 * Only a well-formed `claude-<family>-<major>[-<minor>][-<yyyymmdd>]` id in a family that already has a priced
 * model qualifies. A misspelled family or another vendor's id returns `undefined` and is still refused.
 */
const CLAUDE_MODEL_ID = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/;

/** Orders versions: 5.6 < 5.10 < 6. A minor is at most two digits, so 100 keeps the majors apart. */
const MINOR_SLOTS = 100;

interface ClaudeVersion {
  family: string;
  version: number;
}

function parseClaudeModel(model: string): ClaudeVersion | undefined {
  const match = CLAUDE_MODEL_ID.exec(model);

  if (!match) {
    return undefined;
  }

  return { family: match[1], version: Number(match[2]) * MINOR_SLOTS + Number(match[3] ?? 0) };
}

/**
 * The priced model whose price stands in for `model`: the newest version of its family at or below it,
 * else the oldest one above it.
 *
 * @param model - The unpriced model id.
 * @param pricedModels - The ids that have a price.
 * @returns The id to borrow a price from, or `undefined` when nothing honest can stand in.
 */
export function closestPricedModel(model: string, pricedModels: readonly string[]): string | undefined {
  const wanted = parseClaudeModel(model);

  if (!wanted) {
    return undefined;
  }

  const siblings = pricedModels
    .map((id) => ({ id, parsed: parseClaudeModel(id) }))
    .filter((row) => row.parsed?.family === wanted.family)
    .map((row) => ({ id: row.id, version: row.parsed!.version }))
    .sort((a, b) => a.version - b.version);

  return (siblings.filter((row) => row.version <= wanted.version).pop() ?? siblings[0])?.id;
}
