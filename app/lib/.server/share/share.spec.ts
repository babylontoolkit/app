/**
 * Share / publish / remix (SPEC §4.8, §5).
 *
 * These test the parts that are pure and load-bearing, because publishing is the one irreversible
 * action a user can take and the one place a private key becomes a public URL. The two failure modes
 * under test all fail SILENTLY in the wrong direction:
 *
 * - the checklist waving a SECRET through → a key on a public CDN forever;
 * - a build path escaping its prefix → one game's publish overwriting another's, or reading a private
 *   snapshot back out of storage.
 */
import { describe, expect, it } from 'vitest';
import { runPublishingChecklist } from './checklist';
import { buildObjectKey, buildPrefix, contentTypeFor, generateShareId, UnsafeBuildPathError } from './publish';
import {
  buildContentKey,
  cacheControlFor,
  isPlayServableInProduction,
  resolvePlayOrigin,
  resolvePlayRequest,
} from './serve';
import { SANDBOX_ROOTS } from '~/lib/common/sandbox-paths';
import type { SerializedFileMap } from '~/lib/binary/binary-files';

const file = (content: string, isBinary = false): SerializedFileMap[string] => ({ type: 'file', content, isBinary });

describe('the publishing checklist', () => {
  it('BLOCKS a project that carries a .env file', () => {
    const result = runPublishingChecklist({ '.env': file('KIE_API_KEY=sk-live-abcdef') });

    expect(result.ok).toBe(false);
    expect(result.findings[0].level).toBe('blocking');
    expect(result.findings[0].code).toBe('secret-file');
  });

  it.each(['.env.production', 'config/.env.staging', '.env.local', '.npmrc'])('BLOCKS the secret file %s', (path) => {
    const result = runPublishingChecklist({ [path]: file('KIE_API_KEY=sk-live-abcdef') });

    expect(result.ok).toBe(false);
    expect(result.findings[0].code).toBe('secret-file');
    expect(() => buildObjectKey('abc123', path)).toThrow(UnsafeBuildPathError);
  });

  it('BLOCKS an Anthropic-shaped key pasted into source', () => {
    const result = runPublishingChecklist({
      'src/config.ts': file('const key = "sk-ant-api03-abcdefghijklmnop1234";'),
    });

    expect(result.ok).toBe(false);
    expect(result.findings.some((f) => f.code === 'secret-in-source')).toBe(true);
  });

  it('BLOCKS a service-role key', () => {
    const result = runPublishingChecklist({ 'src/db.ts': file('SUPABASE_SERVICE_ROLE_KEY=xxx') });

    expect(result.ok).toBe(false);
  });

  it('BLOCKS a key inlined into .mcp.json', () => {
    const result = runPublishingChecklist({ '.mcp.json': file('{"env":{"KIE":"sk-ant-api03-abcdefghijklmnop1234"}}') });

    expect(result.ok).toBe(false);
    expect(result.findings[0].code).toBe('secret-in-mcp-config');
  });

  it('lets .env.example through — it is placeholders, and upstream commits it', () => {
    const result = runPublishingChecklist({ '.env.example': file('KIE_API_KEY=your-key-here') });

    expect(result.ok).toBe(true);
  });

  it('does NOT block on a Supabase anon key — shipping it is normal under RLS (§4.15)', () => {
    // A JWT-shaped anon key is public by design for a Game Backend. It must not read as a secret.
    const result = runPublishingChecklist({
      'src/backend.ts': file('const anon = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.sig";'),
    });

    expect(result.ok).toBe(true);
  });

  it('WARNS (does not block) on debug keys — the user may publish a rough game', () => {
    const result = runPublishingChecklist({ 'src/Game.ts': file('debugInfo.enableDebugKeys = true;') });

    expect(result.ok).toBe(true);
    expect(result.findings[0].level).toBe('warning');
    expect(result.findings[0].code).toBe('debug-keys');
  });

  it('finds debug tools in a minified build, where `true` is written as `!0`', () => {
    const result = runPublishingChecklist({
      'assets/index.js': file('a.enableDebugKeys=!0;b={showRenderStats:!0}'),
    });

    expect(result.findings.map(({ code }) => code)).toEqual(['debug-keys', 'debug-overlay']);
  });

  it('flags a network-capable game for solo launch rather than blocking it', () => {
    const result = runPublishingChecklist({ 'src/Net.ts': file('const room = await client.joinOrCreate("race");') });

    expect(result.ok).toBe(true);
    expect(result.soloLaunchRequired).toBe(true);
  });

  it('never scans binary dirents (their content is empty by contract)', () => {
    // A binary file's `.content` is empty (spec/binary-files.md); a rule that read it would be a bug.
    const result = runPublishingChecklist({ 'public/model.glb': file('', true) });

    expect(result.ok).toBe(true);
    expect(result.findings).toHaveLength(0);
  });
});

/**
 * A published game runs on strangers' machines, so a local dev-server URL (the Unity exporter's
 * `http://localhost:8888/…`) points at THEIR computer and that part of the game is simply missing.
 * A WARNING, never a block — the author may be publishing a work-in-progress on purpose.
 */
describe('localhost-url warning', () => {
  it('src/scripts/Mode.ts containing "http://localhost:8888/scenes/x.gltf" is warned', () => {
    const result = runPublishingChecklist({
      'src/scripts/Mode.ts': file('const sceneUrl = "http://localhost:8888/scenes/x.gltf";'),
    });
    const hits = result.findings.filter((f) => f.code === 'localhost-url');

    expect(hits).toHaveLength(1);
    expect(hits[0].level).toBe('warning');
    expect(hits[0].path).toBe('src/scripts/Mode.ts');

    // The fix is the project's own public/scenes or the user's hosting (2026-12-22); there is no import tool to name.
    expect(hits[0].message).toBe(
      "Your game loads a scene from a local development server (http://localhost…), which a shared game cannot reach. Before sharing, put the exported scenes in the project's public/scenes folder, or upload them to your own hosting (for example an S3 bucket, a CDN or FTP), and point the game's sceneUrl there. Found in src/scripts/Mode.ts.",
    );
    expect(hits[0].message).not.toMatch(/import|Unity icon|→ Import/i);
  });

  it('"https://repo.babylontoolkit.com/x.gltf" is not warned (control)', () => {
    const result = runPublishingChecklist({
      'src/scripts/Mode.ts': file('const sceneUrl = "https://repo.babylontoolkit.com/x.gltf";'),
    });

    expect(result.findings.filter((f) => f.code === 'localhost-url')).toHaveLength(0);
  });

  it('"http://127.0.0.1:8877/a.glb" is warned', () => {
    const result = runPublishingChecklist({
      'src/scripts/Mode.ts': file('load("http://127.0.0.1:8877/a.glb");'),
    });

    expect(result.findings.filter((f) => f.code === 'localhost-url')).toHaveLength(1);
  });

  it("the engine's own `http://localhost/` is not a scene, a port or a path is", () => {
    const codesOf = (content: string) =>
      runPublishingChecklist({ 'assets/babylon.js': file(content) }).findings.map(({ code }) => code);

    expect(codesOf('new URL(String(e),t?.href??"http://localhost/").href')).toEqual([]);
    expect(codesOf('sceneUrl="http://localhost:8888/"')).toEqual(['localhost-url']);
    expect(codesOf('sceneUrl="http://localhost/scenes/"')).toEqual(['localhost-url']);
  });

  it('result.ok stays true with only the warning', () => {
    const result = runPublishingChecklist({
      'src/scripts/Mode.ts': file('const sceneUrl = "http://localhost:8888/scenes/x.gltf";'),
    });

    expect(result.ok).toBe(true);
  });
});

/**
 * THE CHECKLIST NORMALISES EVERY PROVIDER ROOT (T7b, SPEC §8).
 *
 * Its `relative()` helper was a `/^\/?(home\/project\/)?/` regex, so a map keyed under CodeSandbox's
 * `/project/workspace` kept its root. Today's secret rules survive that only by ACCIDENT — they anchor
 * on `(^|\/)`, so `project/workspace/.env` still matches `(^|\/)\.env$` — which is precisely why the
 * miss is invisible and why it gets a test rather than a shrug: the first root-anchored rule anyone
 * adds (`^dist/`, `^\.env`) would block on one provider and wave the key through on the other.
 *
 * The reported `path` is also asserted, because a finding is USER-FACING text (§4.8 renders it in the
 * Share dialog) and "/project/workspace/.env holds your private keys" is the same leak of provider
 * plumbing the workdir rule exists to end.
 */
describe.each(SANDBOX_ROOTS)('the publishing checklist under the %s root', (root) => {
  it('BLOCKS a .env keyed under the root, and reports the path relative', () => {
    const result = runPublishingChecklist({ [`${root}/.env`]: file('KIE_API_KEY=sk-live-abcdef') });

    expect(result.ok).toBe(false);
    expect(result.findings[0].code).toBe('secret-file');
    expect(result.findings[0].path).toBe('.env');
    expect(result.findings[0].message).toContain('.env holds your private keys');
  });

  it('BLOCKS a key pasted into source under the root, naming the project-relative file', () => {
    const result = runPublishingChecklist({
      [`${root}/src/config.ts`]: file('const key = "sk-ant-api03-abcdefghijklmnop1234";'),
    });

    expect(result.ok).toBe(false);
    expect(result.findings[0].code).toBe('secret-in-source');
    expect(result.findings[0].path).toBe('src/config.ts');
  });

  it('WARNS on a debug overlay under the root with the same relative path', () => {
    const result = runPublishingChecklist({ [`${root}/src/Game.ts`]: file('scene.showDebugLayer = true;') });

    expect(result.ok).toBe(true);
    expect(result.findings[0].level).toBe('warning');
    expect(result.findings[0].path).toBe('src/Game.ts');
  });

  it('still lets .env.example through under the root', () => {
    const result = runPublishingChecklist({ [`${root}/.env.example`]: file('KIE_API_KEY=your-key-here') });

    expect(result.ok).toBe(true);
    expect(result.findings).toHaveLength(0);
  });

  it('still flags a network-capable game for solo launch', () => {
    const result = runPublishingChecklist({
      [`${root}/src/Net.ts`]: file('const room = await client.joinOrCreate("race");'),
    });

    expect(result.soloLaunchRequired).toBe(true);
  });
});

describe('build object keys — the path-traversal wall', () => {
  it('maps a normal dist path under the share prefix', () => {
    expect(buildObjectKey('abc123', 'dist/assets/index-a1b2.js')).toBe('builds/abc123/assets/index-a1b2.js');
  });

  it('strips a home/project prefix and the dist/ root', () => {
    expect(buildObjectKey('abc123', 'home/project/dist/index.html')).toBe('builds/abc123/index.html');
  });

  it('keys the same build file identically under EVERY provider root', () => {
    /*
     * The root is a provider fact (SPEC §8): a CodeSandbox build arrives under `/project/workspace`
     * and a WebContainer build under `/home/project`. A share URL must not depend on which sandbox
     * produced the bytes, and the old `/^\/?home\/project\//` literal made it depend silently — on a
     * CodeSandbox build the prefix never matched, so the key kept the whole absolute path.
     */
    const expected = 'builds/abc123/index.html';

    expect(buildObjectKey('abc123', '/project/workspace/dist/index.html')).toBe(expected);
    expect(buildObjectKey('abc123', '/home/project/dist/index.html')).toBe(expected);
    expect(buildObjectKey('abc123', 'dist/index.html')).toBe(expected);
  });

  it.each([
    ['../../etc/passwd', 'parent traversal'],
    ['/etc/passwd', 'absolute'],
    ['/dist/index.html', 'absolute, dist-shaped — a leading slash is never stripped'],
    ['a/../../b', 'embedded traversal'],
    ['C:\\windows', 'windows drive'],
    ['a\\b', 'backslash'],
    ['a/\0/b', 'null byte'],
    ['a//b', 'empty segment'],
    ['', 'empty path'],
    ['.env', 'never-publish secret'],
    ['.env.production', 'never-publish secret, production values'],
    ['dist/.env.production', 'never-publish secret inside the build'],
    ['sub/.git/config', 'git internals'],
  ])('REJECTS %s (%s)', (badPath) => {
    /*
     * The rejections are the important half: `stripSandboxRootPrefix` was chosen over
     * `toProjectRelativePath` precisely so `/etc/passwd` still LOOKS absolute when it gets here.
     */
    expect(() => buildObjectKey('abc123', badPath)).toThrow(UnsafeBuildPathError);
  });
});

describe('content keys — the same wall on the read side', () => {
  it('defaults a bare share request to index.html', () => {
    expect(buildContentKey('abc', '')).toBe(`${buildPrefix('abc')}/index.html`);
  });

  it.each(['../../snapshots/x.json', '/etc/passwd', 'a/../../b', 'a\\b'])('REJECTS %s', (badPath) => {
    expect(() => buildContentKey('abc', badPath)).toThrow();
  });

  it('serves fingerprinted assets as immutable and the entry HTML as must-revalidate', () => {
    expect(cacheControlFor('builds/abc/assets/index-a1b2c3d4.js')).toContain('immutable');
    expect(cacheControlFor('builds/abc/index.html')).toContain('must-revalidate');
  });
});

describe('share origin isolation (§5)', () => {
  it('reports NOT isolated when SHARE_DOMAIN is unset (local dev is not the security boundary)', () => {
    expect(resolvePlayOrigin({}).isolated).toBe(false);
  });

  it('reports isolated once SHARE_DOMAIN names a domain', () => {
    const origin = resolvePlayOrigin({ cloudflare: { env: { SHARE_DOMAIN: 'codewrx.app' } } });

    expect(origin).toEqual({ origin: 'https://codewrx.app', isolated: true });
  });

  it('serves in local dev even without SHARE_DOMAIN (dev is not the boundary)', () => {
    expect(isPlayServableInProduction({ cloudflare: { env: { NODE_ENV: 'development' } } })).toBe(true);
  });

  it('REFUSES to serve in production when the app sits on the share domain (fail closed)', () => {
    const env = { NODE_ENV: 'production', APP_URL: 'https://play.codewrx.app', SHARE_DOMAIN: 'codewrx.app' };
    expect(isPlayServableInProduction({ cloudflare: { env } })).toBe(false);
  });

  it('serves in production once SHARE_DOMAIN names a separate domain', () => {
    const context = { cloudflare: { env: { NODE_ENV: 'production', SHARE_DOMAIN: 'codewrx.app' } } };
    expect(isPlayServableInProduction(context)).toBe(true);
  });
});

describe('resolvePlayRequest — a build file or the game itself', () => {
  it('serves a path with an extension as an asset', () => {
    expect(resolvePlayRequest('assets/index-a1b2.js')).toBe('asset');
    expect(resolvePlayRequest('havok.wasm')).toBe('asset');
  });

  it('serves index.html as an asset — an extension always wins', () => {
    expect(resolvePlayRequest('index.html')).toBe('asset');
  });

  /**
   * The game opens as itself, and it is a single-page app: its address, its `/play` page and any deeper
   * client-side route all start from its own index.html, so a refresh inside the game opens it again.
   */
  it('serves the game itself for every extensionless path', () => {
    expect(resolvePlayRequest('')).toBe('game-document');
    expect(resolvePlayRequest('play')).toBe('game-document');
    expect(resolvePlayRequest('levels/2')).toBe('game-document');
  });
});

describe('share ids', () => {
  it('are 12 chars of an unambiguous alphabet', () => {
    const id = generateShareId();

    expect(id).toHaveLength(12);
    expect(id).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]+$/);
    expect(id).not.toMatch(/[l1o0]/); // the glyphs deliberately excluded
  });

  it('does not collide across a run of ids', () => {
    const ids = new Set(Array.from({ length: 500 }, () => generateShareId()));

    expect(ids.size).toBe(500);
  });
});

describe('content types', () => {
  it('serves .wasm and .glb correctly (Babylon refuses a mistyped wasm)', () => {
    expect(contentTypeFor('havok.wasm')).toBe('application/wasm');
    expect(contentTypeFor('car.glb')).toBe('model/gltf-binary');
  });

  it('falls back to a byte stream for the unknown', () => {
    expect(contentTypeFor('weird.xyz')).toBe('application/octet-stream');
  });
});
