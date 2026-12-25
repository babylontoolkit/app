/**
 * The codewrx Game Backend kit as the App Builder ships it (D30, D33, D34): the SQL files setup runs in a
 * developer's Supabase, in order, and the source files of the `codewrx` Edge Function it deploys.
 *
 * Everything is bundled with `?raw` imports, so the kit travels inside the App Builder's build and setup
 * never reads a file at runtime.
 *
 * How a later kit task extends it: add its SQL file BEFORE `090_schedule.sql` (the schedule is always last),
 * add its function files to `KIT_FUNCTION_FILES`, and raise `KIT_VERSION` by one.
 */
/* eslint-disable no-restricted-imports -- the kit lives beside `app/`, out of reach of the `~/` alias */
import extensionsSql from '../../../../game-backend-kit/sql/000_extensions.sql?raw';
import coreSql from '../../../../game-backend-kit/sql/010_core.sql?raw';
import accessSql from '../../../../game-backend-kit/sql/020_access.sql?raw';
import savesSql from '../../../../game-backend-kit/sql/030_saves.sql?raw';
import leaderboardsSql from '../../../../game-backend-kit/sql/040_leaderboards.sql?raw';
import shopSql from '../../../../game-backend-kit/sql/050_shop.sql?raw';
import shopAdminSql from '../../../../game-backend-kit/sql/055_shop_admin.sql?raw';
import importSql from '../../../../game-backend-kit/sql/060_import.sql?raw';
import codewrxSignInSql from '../../../../game-backend-kit/sql/070_codewrx_sign_in.sql?raw';
import scheduleSql from '../../../../game-backend-kit/sql/090_schedule.sql?raw';
import accountSource from '../../../../game-backend-kit/functions/codewrx/account.ts?raw';
import adminImportSource from '../../../../game-backend-kit/functions/codewrx/admin-import.ts?raw';
import adminOrdersSource from '../../../../game-backend-kit/functions/codewrx/admin-orders.ts?raw';
import adminProductsSource from '../../../../game-backend-kit/functions/codewrx/admin-products.ts?raw';
import activitySignInSource from '../../../../game-backend-kit/functions/codewrx/activity-sign-in.ts?raw';
import answersSource from '../../../../game-backend-kit/functions/codewrx/answers.ts?raw';
import authAdminSource from '../../../../game-backend-kit/functions/codewrx/auth-admin.ts?raw';
import codewrxSignInSource from '../../../../game-backend-kit/functions/codewrx/codewrx-sign-in.ts?raw';
import discordAccountsSource from '../../../../game-backend-kit/functions/codewrx/discord-accounts.ts?raw';
import environmentSource from '../../../../game-backend-kit/functions/codewrx/environment.ts?raw';
import indexSource from '../../../../game-backend-kit/functions/codewrx/index.ts?raw';
import passSource from '../../../../game-backend-kit/functions/codewrx/pass.ts?raw';
import postgrestSource from '../../../../game-backend-kit/functions/codewrx/postgrest.ts?raw';
import routerSource from '../../../../game-backend-kit/functions/codewrx/router.ts?raw';
import scoresSource from '../../../../game-backend-kit/functions/codewrx/scores.ts?raw';
import shopSource from '../../../../game-backend-kit/functions/codewrx/shop.ts?raw';
import xsollaGatewaySource from '../../../../game-backend-kit/functions/codewrx/xsolla-gateway.ts?raw';
import xsollaMessagesSource from '../../../../game-backend-kit/functions/codewrx/xsolla-messages.ts?raw';
import xsollaSignatureSource from '../../../../game-backend-kit/functions/codewrx/xsolla-signature.ts?raw';
/* eslint-enable no-restricted-imports */

/**
 * The kit's version. Setup records it in `codewrx_private.kit_info`; a backend behind it shows "update available".
 * Kit 8: `POST /scores/relay` also takes a 3.0 game server's codewrx pass (codewrx-api-key D14).
 * Kit 9: `POST /sign-in/codewrx` signs a player in from a statement CODEWRX signed (codewrx-player-services D21).
 * Kit 10: the score keys of game servers older than 3.0 are dropped; `POST /scores/relay` takes only a codewrx pass.
 */
export const KIT_VERSION = 10;

/** One SQL file of the kit. */
export interface KitSqlFile {
  /** The file name, e.g. `010_core.sql`. */
  name: string;

  /** The file's SQL. Never logged. */
  sql: string;

  /** `true` when it needs an extension only Supabase has (pg_cron, pg_net, Vault), so a plain Postgres skips it. */
  supabaseOnly: boolean;
}

/** One source file of the `codewrx` Edge Function. */
export interface KitFunctionFile {
  /** The path inside the function, e.g. `router.ts`. */
  name: string;

  /** The file's source, with its relative imports spelled the way Deno needs them (`./router.ts`). */
  content: string;
}

/** Every kit SQL file, in the order setup runs them. `090_schedule.sql` is always last. */
export const KIT_SQL_FILES: readonly KitSqlFile[] = [
  { name: '000_extensions.sql', sql: extensionsSql, supabaseOnly: true },
  { name: '010_core.sql', sql: coreSql, supabaseOnly: false },
  { name: '020_access.sql', sql: accessSql, supabaseOnly: false },
  { name: '030_saves.sql', sql: savesSql, supabaseOnly: false },
  { name: '040_leaderboards.sql', sql: leaderboardsSql, supabaseOnly: false },
  { name: '050_shop.sql', sql: shopSql, supabaseOnly: false },
  { name: '055_shop_admin.sql', sql: shopAdminSql, supabaseOnly: false },
  { name: '060_import.sql', sql: importSql, supabaseOnly: false },
  { name: '070_codewrx_sign_in.sql', sql: codewrxSignInSql, supabaseOnly: false },
  { name: '090_schedule.sql', sql: scheduleSql, supabaseOnly: true },
];

/**
 * A relative import whose specifier has no file extension: `from './router'`, `import type … from '../x'`.
 * Group 1 is everything up to the specifier, group 2 the specifier, group 3 the closing quote.
 */
const EXTENSIONLESS_RELATIVE_IMPORT = /(\bfrom\s+['"])(\.{1,2}\/[^'"]*?)(['"])/g;

/**
 * Spells a function file's relative imports with their `.ts` extension.
 *
 * The function sources are type-checked by the App Builder's own `tsc`, which refuses `.ts` in an import
 * path; Deno, which runs the deployed function, needs it. So the sources import without it, and the
 * shipped copy gets it here.
 *
 * @param source - A function file's source.
 * @returns The same source with `.ts` added to every relative import that has no extension.
 */
export function withDenoImportExtensions(source: string): string {
  return source.replace(EXTENSIONLESS_RELATIVE_IMPORT, (match, opening: string, specifier: string, closing: string) =>
    specifier.endsWith('.ts') ? match : `${opening}${specifier}.ts${closing}`,
  );
}

/** Every source file of the `codewrx` Edge Function, ready to deploy. `index.ts` is the entry point. */
export const KIT_FUNCTION_FILES: readonly KitFunctionFile[] = [
  { name: 'index.ts', content: indexSource },
  { name: 'router.ts', content: routerSource },
  { name: 'answers.ts', content: answersSource },
  { name: 'environment.ts', content: environmentSource },
  { name: 'postgrest.ts', content: postgrestSource },
  { name: 'auth-admin.ts', content: authAdminSource },
  { name: 'pass.ts', content: passSource },
  { name: 'discord-accounts.ts', content: discordAccountsSource },
  { name: 'activity-sign-in.ts', content: activitySignInSource },
  { name: 'codewrx-sign-in.ts', content: codewrxSignInSource },
  { name: 'account.ts', content: accountSource },
  { name: 'scores.ts', content: scoresSource },
  { name: 'xsolla-signature.ts', content: xsollaSignatureSource },
  { name: 'xsolla-gateway.ts', content: xsollaGatewaySource },
  { name: 'xsolla-messages.ts', content: xsollaMessagesSource },
  { name: 'shop.ts', content: shopSource },
  { name: 'admin-products.ts', content: adminProductsSource },
  { name: 'admin-orders.ts', content: adminOrdersSource },
  { name: 'admin-import.ts', content: adminImportSource },
].map((file) => ({ name: file.name, content: withDenoImportExtensions(file.content) }));
