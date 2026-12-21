/**
 * The server keeps no project content (SPEC §4.5.4d): no file, name, prompt or message of a project.
 *
 * This has no error message and no failing build of its own. It goes wrong when somebody adds a well-meant
 * "back up the project" call: everything works, and we hold people's work again without anyone deciding to.
 * So every place the server stores something is listed here by hand, and a new one fails until it is added
 * with the reason it is not project content.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP_DIR = path.resolve(process.cwd(), 'app');

/**
 * Every `something.put(what, …)` in server code: file → what it may store (the first argument as written).
 * These are the object storage writes and the local JSON tables, because a project could end up in either.
 */
const ALLOWED_WRITES: Record<string, string[]> = {
  // Published builds: the one thing we host.
  'lib/.server/share/publish.ts': ['key', 'file.key'],

  // The codewrx.games bucket: publish.ts's builds, passed through with their delivery headers (T4).
  'lib/.server/share/game-host.ts': ['key'],
  'lib/.server/share/published-games.ts': ['toStored(created)', 'toStored(next)'],

  // A render on its way to the browser. Its prompt goes once the file is saved (`media/user-words.ts`).
  'lib/.server/media/store.ts': ['mediaTaskKey(record.projectId, record.id)'],

  // The platform's own documents, skills, starters and prices.
  'lib/.server/prompt/store.ts': ['key'],
  'lib/.server/prompt/build.ts': ['candidate'],
  'lib/.server/skills/store.ts': ['key'],
  'lib/.server/skills/sync.ts': ['{…}'],
  'lib/.server/templates/pin.ts': ['pinKey(pin.repo)', 'snapshotKey(repo, sha)'],
  'lib/.server/templates/last-known-good.ts': ['lastKnownGoodKey(repo)'],
  'lib/.server/sandbox/template-pin.ts': ['SANDBOX_TEMPLATE_PIN_KEY'],
  'lib/.server/billing/market-price-store.ts': ['versionKey(provider, versionId)', 'pointerKey(provider)'],

  /*
   * Admin test renders of a media model (data-driven-media-model-catalogue T3): model id, wire family,
   * pass/fail, vendor message, output URL and cost — the platform's own catalogue state, never a project.
   */
  'lib/.server/billing/model-test-store.ts': ['modelTestsKey(provider)'],

  /*
   * The daily vendor model check (data-driven-media-model-catalogue T9): a signature of each vendor's model
   * set and when it last alerted — the platform's own catalogue state, never a project.
   */
  'lib/.server/billing/vendor-model-check.ts': ['VENDOR_CHECK_KEY'],

  /*
   * An admin test render in flight (data-driven-media-model-catalogue T10): model id, gateway task id, price
   * and result — platform spend on its own catalogue, never a project.
   */
  'lib/.server/media/test-render.ts': ['testRenderKey(stored.provider, stored.taskId)'],

  // The closed-beta invite list: emails and domains of people, never a project (closed-beta-whitelist T1).
  'lib/.server/access/whitelist-store.ts': ['WHITELIST_KEY'],

  /*
   * The CODEWRX Player Services registry (codewrx-player-services T3): one row per project with its game key,
   * owner, return addresses, sign-in provider and the game name the developer typed for players to see on the
   * sign-in question — never a project's content, and nothing about a player.
   */
  'lib/.server/player-services/games.ts': ['stored'],

  // Account records: ids, states and encrypted sign-ins. `FIELDS` below checks the two about projects.
  'lib/.server/projects/store.ts': ['row'],
  'lib/.server/projects/chat-index.ts': ['created', 'updated', 'rest', '{…}'],
  'lib/.server/bridge/store.ts': ['next', 'updated', 'row', 'reportedJob(row, reportedAt)', '{…}'],
  'lib/.server/git/token-store.ts': ['{…}'],
  'lib/.server/git/resolve.ts': ['updated'],
  'lib/.server/payments/store.ts': ['saved', '{…}'],

  /*
   * game_backends, local mode: a Supabase project ref, its owner, the SHA-256 of its key and its public address
   * (Supabase URL and publishable key, codewrx-api-key D10) — never a game.
   */
  'lib/.server/game-backend/backends.ts': ['stored', '{…}'],

  /*
   * developer_api_keys, local mode (codewrx-api-key D4): an owner, the name the developer gave the key, its SHA-256,
   * its last four characters and when and where it was last used — never a project, never the key.
   */
  'lib/.server/api-keys/api-keys.ts': ['stored', '{…}'],

  // game_backend_notices, local mode: an owner and the dates of an ended plan's notice and its emails.
  'lib/.server/game-backend/notices.ts': ['{…}', 'notice'],
  'routes/api.git.callback.$provider.ts': ['{…}'],
};

/** Everything the server may know about a project and a chat. A name, prompt, repository or message is content. */
const ALLOWED_FIELDS = [
  {
    file: 'lib/.server/projects/types.ts',
    type: 'Project',
    fields: [
      'createdAt',
      'creationHandoff',
      'gameBackendRef',
      'id',
      'origin',
      'platform',
      'sandboxId',
      'templateId',
      'updatedAt',
      'userId',
    ],
  },
  { file: 'lib/.server/projects/types.ts', type: 'CreationHandoff', fields: ['blankCanvas', 'plan'] },
  {
    file: 'lib/.server/projects/chat-index.ts',
    type: 'ChatIndexRow',
    fields: ['createdAt', 'id', 'managedSessionId', 'managedSettledAt', 'projectId', 'updatedAt'],
  },
];

/** The doors that took project content, which must stay gone. A Remix route exists as soon as its file does. */
const REMOVED_FILES = [
  'routes/api.chats.ts',
  'routes/api.projects.$projectId.checklist.ts',
  'routes/api.projects.$projectId.messages.ts',
  'routes/api.projects.$projectId.messages.$chatId.ts',
  'routes/api.projects.$projectId.seed.ts',
  'routes/api.projects.$projectId.snapshots.ts',
  'routes/api.projects.$projectId.snapshots.$snapshotId.ts',
  'routes/api.projects.$projectId.working.ts',
  'lib/.server/projects/message-store.ts',
  'lib/.server/projects/working-copy.ts',
  'lib/.server/share/remix-seed.ts',
  'lib/.server/share/seed-store.ts',
];

/** An address that would send project content to us, however it is put together. */
const REMOVED_ADDRESS = /\/api\/(?:chats\b|projects\/.{0,40}?\/(?:checklist|messages|seed|snapshots|working)\b)/;

/**
 * Every route that may be handed files by the browser, and why. Each one passes them on and keeps none.
 *
 * ⚠️ This reads names, so it has a limit: it sees a file map type, or a field called `files`, `sourceFiles` or
 * `dist`. A route that takes the same thing as `unknown` under a new name is not seen here. It is still caught
 * above if it stores what it was given.
 */
const ALLOWED_FILE_ROUTES: Record<string, string> = {
  'routes/api.agent.ts': 'the files the AI reads for this one turn',
  'routes/api.chat.ts': "the original app's chat route, which refuses every request in the hosted app",
  'routes/api.netlify-deploy.ts': "the build, on its way to the user's own Netlify account",
  'routes/api.vercel-deploy.ts': "the build, on its way to the user's own Vercel account",
  'routes/api.projects.$projectId.github.ts': "a save to the user's own repository",
  'routes/api.published-games.ts': 'the finished build of a game being published',
};

/* ------------------------------------------------------------------------------------ scanning */

function parse(file: string, code: string): ts.SourceFile {
  return ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function visit(node: ts.Node, look: (node: ts.Node) => void): void {
  look(node);
  node.forEachChild((child) => visit(child, look));
}

/** What one source file stores: the first argument of every `.put(…)`, plus any direct S3 upload. */
function writesIn(file: string, code: string): string[] {
  const writes: string[] = [];

  visit(parse(file, code), (node) => {
    if (ts.isNewExpression(node) && /PutObjectCommand|\bUpload$/.test(node.expression.getText())) {
      writes.push(node.expression.getText());
    }

    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
      return;
    }

    if (node.expression.name.text === 'put') {
      const [what] = node.arguments;
      writes.push(what && ts.isObjectLiteralExpression(what) ? '{…}' : (what?.getText() ?? ''));
    }
  });

  return writes;
}

/** The fields an interface declares. */
function fieldsOf(file: string, code: string, type: string): string[] {
  const fields: string[] = [];

  visit(parse(file, code), (node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === type) {
      fields.push(...node.members.map((member) => member.name?.getText() ?? ''));
    }
  });

  return fields.sort();
}

/** Every address written in a file. Comments are not code, so a note about a removed route is fine. */
function removedAddressesIn(file: string, code: string): string[] {
  const found: string[] = [];

  visit(parse(file, code), (node) => {
    const isAddress = ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || ts.isBinaryExpression(node);
    const text = isAddress ? node.getText() : '';

    if (REMOVED_ADDRESS.test(text)) {
      found.push(text);
    }
  });

  return found;
}

/** The signs that a route handles a map of files: the type by name, or a field a request body calls one by. */
function fileMapsIn(file: string, code: string): string[] {
  const found = new Set<string>();

  visit(parse(file, code), (node) => {
    if (ts.isTypeReferenceNode(node) && /FileMap$|^DeployFile$/.test(node.typeName.getText())) {
      found.add(node.typeName.getText());
    }

    const named =
      ts.isPropertySignature(node) || ts.isPropertyAccessExpression(node) || ts.isBindingElement(node)
        ? node.name.getText()
        : '';

    if (/^(?:files|sourceFiles|dist)$/.test(named)) {
      found.add(named);
    }
  });

  return [...found].sort();
}

const read = (file: string) => readFileSync(path.join(APP_DIR, file), 'utf8');

const sourceFiles = readdirSync(APP_DIR, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(path.sep).join('/'))
  .filter((file) => /\.tsx?$/.test(file) && !/\.(?:spec|test|d)\.tsx?$/.test(file));

/** Code that runs on the server. `storage/store.ts` is the storage itself, so its own upload is not a use of it. */
const serverFiles = sourceFiles.filter(
  (file) => /^(?:lib\/\.server|routes)\//.test(file) && file !== 'lib/.server/storage/store.ts',
);

const routeFiles = serverFiles.filter((file) => file.startsWith('routes/'));

/* --------------------------------------------------------------------------------------- tests */

describe('the server stores no project content', () => {
  it('stores only what is listed, each thing at a key somebody has looked at', () => {
    const unlisted = serverFiles.flatMap((file) =>
      writesIn(file, read(file))
        .filter((what) => !ALLOWED_WRITES[file]?.includes(what))
        .map((what) => `${file}: put(${what})`),
    );

    expect(unlisted).toEqual([]);
  });

  it('the list has nothing in it that is no longer true', () => {
    const stale = Object.entries(ALLOWED_WRITES).flatMap(([file, allowed]) => {
      const writes = existsSync(path.join(APP_DIR, file)) ? writesIn(file, read(file)) : [];

      return allowed.filter((what) => !writes.includes(what)).map((what) => `${file}: put(${what})`);
    });

    expect(stale).toEqual([]);
  });

  it.each(ALLOWED_FIELDS)('$type has no field for a name, prompt, repository or message', ({ file, type, fields }) => {
    expect(fieldsOf(file, read(file), type)).toEqual(fields);
  });

  it('the routes and stores that took content are gone, and nothing asks for them', () => {
    expect(REMOVED_FILES.filter((file) => existsSync(path.join(APP_DIR, file)))).toEqual([]);
    expect(
      sourceFiles.flatMap((file) => removedAddressesIn(file, read(file)).map((text) => `${file}: ${text}`)),
    ).toEqual([]);
  });

  it('only the listed routes are handed files by the browser', () => {
    const taking = routeFiles.filter((file) => fileMapsIn(file, read(file)).length > 0);

    expect(taking.sort()).toEqual(Object.keys(ALLOWED_FILE_ROUTES).sort());
  });
});

/** A scan that finds nothing because it is broken would report a clean server forever. */
describe('CONTROL: the scan can fail', () => {
  const backup = `
    // await store.put(commented, bytes) is not code
    export async function backUp(project: Project) {
      await getObjectStore().put(\`working/\${project.id}.json\`, bytes);
      await table.put({ ...project, name });
      await client.send(new sdk.PutObjectCommand({ Key: 'x' }));
    }`;

  it('finds a write to object storage, to a local table and straight to S3', () => {
    expect(writesIn('backup.ts', backup)).toEqual(['`working/${project.id}.json`', '{…}', 'sdk.PutObjectCommand']);
  });

  it('really reads the server: the publish route’s own writes are found', () => {
    expect(serverFiles.length).toBeGreaterThan(200);
    expect(writesIn('publish.ts', read('lib/.server/share/publish.ts'))).toContain('file.key');
  });

  it('finds a content field added to a record', () => {
    const code = 'export interface Project { id: string; /** note */ name?: string; linkedRepo?: string }';

    expect(fieldsOf('types.ts', code, 'Project')).toEqual(['id', 'linkedRepo', 'name']);
  });

  it('finds a route that takes a project, by the type or by the field', () => {
    const bodies = [
      'const body = await request.json<{ everything?: SerializedFileMap }>();',
      'const body = await request.json<{ files?: unknown }>();',
      'const { files } = (await request.json()) as any;',
      'save(body.dist as object);',
    ];

    expect(bodies.filter((code) => fileMapsIn('route.ts', code).length === 0)).toEqual([]);
    expect(fileMapsIn('route.ts', '/* files */ const body = await request.json<{ platform?: string }>();')).toEqual([]);
  });

  it('finds a removed address however it is put together', () => {
    const asked = [
      'fetch(`/api/projects/${id}/working`)',
      "fetch('/api/projects/' + id + '/messages')",
      "fetch('/api/chats')",
    ];

    expect(asked.filter((code) => removedAddressesIn('x.ts', code).length === 0)).toEqual([]);
    expect(removedAddressesIn('x.ts', '/* /api/chats */ fetch(`/api/projects/${id}/chats/${chatId}`)')).toEqual([]);
  });
});
