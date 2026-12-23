/**
 * Unity Bridge tools (§4.17, D17) — argument handling only; the pipeline itself is `bridge/service.spec.ts`.
 *
 * Every parameter is optional in zod and validated in `execute`: a missing value is a sentence and the
 * pipeline is never reached (so nothing can be debited).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const runBridgeOperation = vi.fn(async (..._args: unknown[]) => 'ran');
const jobControl = vi.fn(async (..._args: unknown[]) => 'job');

vi.mock('~/lib/.server/bridge/service', () => ({
  runBridgeOperation: (...args: unknown[]) => runBridgeOperation(...args),
  jobControl: (...args: unknown[]) => jobControl(...args),
}));

const { createBridgeTools } = await import('./bridge-tools');

type Exec = { execute: (args: unknown, options: unknown) => Promise<unknown> };

const tools = createBridgeTools({
  userId: 'u1',
  projectId: 'p1',
  generationId: 'g1',
  deviceId: 'd1',
  deviceName: 'Studio Mac',
  context: {},
  emit: () => undefined,
});

const call = (name: string, args: unknown) =>
  (tools[name] as unknown as Exec).execute(args, { toolCallId: 'call_1', abortSignal: undefined });

beforeEach(() => {
  runBridgeOperation.mockClear();
  jobControl.mockClear();
});

describe('createBridgeTools', () => {
  it('offers the nineteen bridge tools (thirteen Unity/Blender, six Unreal — unreal-engine-control D-P2, validate-desktop-client-bridge T4)', () => {
    expect(Object.keys(tools).sort()).toEqual(
      [
        'blender_run_script',
        'blender_setup',
        'blender_project',
        'blender_serve',
        'bridge_job',
        'unity_capture',
        'unity_cli',
        'unity_command',
        'unity_dev_server',
        'unity_editor',
        'unity_list_commands',
        'unity_project',
        'unity_run_script',
        'unreal_project',
        'unreal_editor',
        'unreal_tools',
        'unreal_call',
        'unreal_package',
        'unreal_serve',
      ].sort(),
    );
  });

  it('the two script tools say they are refused when scripts are off and point at the dialog switch, never a command (D58)', () => {
    for (const name of ['unity_run_script', 'blender_run_script']) {
      const description = (tools[name] as unknown as { description: string }).description;

      expect(description).toContain('Refused when scripts are off for this computer');
      expect(description).toContain('turn on Allow scripts in the Desktop Client Bridge dialog');
      expect(description).toContain('never ask them to type a command');
    }
  });

  it('unity_command without a name → a sentence, and the pipeline is never called', async () => {
    expect(await call('unity_command', {})).toMatch(/^unity_command needs name — /);
    expect(runBridgeOperation).not.toHaveBeenCalled();
  });

  it('unity_command with a name → the operation with empty params and its label', async () => {
    expect(await call('unity_command', { name: 'editor save_all' })).toBe('ran');
    expect(runBridgeOperation).toHaveBeenCalledTimes(1);

    const [op, label, runCtx] = runBridgeOperation.mock.calls[0] as [unknown, string, { toolCallId: string }];
    expect(op).toEqual({ kind: 'unity.command', name: 'editor save_all', params: {} });
    expect(label).toBe('unity_command editor save_all');
    expect(runCtx.toolCallId).toBe('call_1');
  });

  it('a 0.x name the model still sends is passed on as sent: the helper normalises it', async () => {
    await call('unity_command', { name: 'save_all' });

    expect(runBridgeOperation.mock.calls[0][0]).toEqual({ kind: 'unity.command', name: 'save_all', params: {} });
  });

  it('the unity_command description shows 1.x names only: editor save_all, never a bare save_all', () => {
    const description = (tools.unity_command as unknown as { description: string }).description;

    expect(description).toContain('editor save_all');
    expect(description).toContain('gameobject create');
    expect(description).toContain('bt export_level');
    expect(description).not.toMatch(/(?<!editor )\bsave_all\b/);
    expect(description).not.toMatch(/\bbt_|create_gameobject|set_component_properties/);
    expect((tools.unity_run_script as unknown as { description: string }).description).toContain('(script run)');
  });

  it('the descriptions in bridge-tools.ts and agent-managed/tools.ts are identical', async () => {
    const { MANAGED_BRIDGE_TOOLS } = await import('~/lib/.server/agent-managed/tools');
    const managed = (name: string) => MANAGED_BRIDGE_TOOLS.find((definition) => definition.name === name)!;

    for (const name of ['unity_command', 'unity_run_script', 'unity_list_commands', 'unity_cli']) {
      const legacy = (tools[name] as unknown as { description: string }).description;

      expect(managed(name).description.startsWith(legacy)).toBe(true);
    }

    const managedProperties = managed('unity_command').input_schema.properties as Record<
      string,
      { description: string }
    >;
    const legacyParameters = (
      tools.unity_command as unknown as { parameters: { shape: Record<string, { description?: string }> } }
    ).parameters;
    const legacyNameArgument = legacyParameters.shape.name.description;

    expect(managedProperties.name.description).toBe(legacyNameArgument);
    expect(legacyNameArgument).toContain('"gameobject set_transform"');
  });

  it('tool descriptions steer the model: create does the full Toolkit setup, narrow lists carry parameters, scripts are the last resort (T24-1..3)', () => {
    const text = (name: string) => (tools[name] as unknown as { description: string }).description;

    expect(text('unity_project')).toContain('Create runs the full Babylon Toolkit setup');
    expect(text('unity_project')).toContain('Open does not add the Toolkit packages');
    expect(text('unity_project')).not.toContain('package_add afterwards');
    expect(text('unity_list_commands')).toContain("also returns each command's parameters");
    expect(text('unity_run_script')).toContain(
      'Prefer unity_command when a typed Editor command covers the change; use a script only when none does.',
    );
  });

  it.each([
    [{}, { kind: 'unreal.package' }, 'unreal_package'],
    [{ release: true }, { kind: 'unreal.package', release: true }, 'unreal_package release'],
    [{ mobile: 'true' }, { kind: 'unreal.package', mobile: true }, 'unreal_package mobile'],
    [{ release: false, mobile: 'false' }, { kind: 'unreal.package' }, 'unreal_package'],
  ])('unreal_package %o packages the kind it asks for', async (args, op, label) => {
    await call('unreal_package', args);

    expect(runBridgeOperation.mock.calls[0].slice(0, 2)).toEqual([op, label]);
  });

  it.each(['release', 'mobile'])('unreal_package answers a sentence for a %s that is not a boolean', async (option) => {
    expect(await call('unreal_package', { [option]: 'maybe' })).toBe(`unreal_package ${option} must be true or false.`);
    expect(runBridgeOperation).not.toHaveBeenCalled();
  });

  it('unity_capture defaults to the game view at 1024x576', async () => {
    await call('unity_capture', {});

    const [op, label] = runBridgeOperation.mock.calls[0] as [unknown, string];
    expect(op).toEqual({ kind: 'unity.capture', view: 'game', width: 1024, height: 576 });
    expect(label).toBe('unity_capture game 1024x576');
  });

  it('bridge_job without a jobId → a sentence, and jobControl is never called', async () => {
    expect(await call('bridge_job', { action: 'wait' })).toMatch(/^bridge_job needs jobId — /);
    expect(jobControl).not.toHaveBeenCalled();
  });

  it('bridge_job defaults to status with 60 s', async () => {
    await call('bridge_job', { jobId: 'brg_1' });
    expect(jobControl.mock.calls[0].slice(0, 3)).toEqual(['status', 'brg_1', 60]);
  });

  it('unity_cli labels are capped at 160 characters', async () => {
    await call('unity_cli', { args: ['status', 'x'.repeat(400)] });
    expect((runBridgeOperation.mock.calls[0][1] as string).length).toBe(160);
  });

  /* D17: no z.enum / bare z.number in the schemas — a model's "Game" or "800" must never kill the turn. */
  it('unity_capture view "Game" is normalised, and a numeric string width is coerced', async () => {
    await call('unity_capture', { view: 'Game', width: '800' });

    const [op, label] = runBridgeOperation.mock.calls[0] as [unknown, string];
    expect(op).toEqual({ kind: 'unity.capture', view: 'game', width: 800, height: 576 });
    expect(label).toBe('unity_capture game 800x576');
  });

  it('unity_editor action "restart" → a sentence naming the choices, and no call', async () => {
    expect(await call('unity_editor', { action: 'restart' })).toBe(
      'unity_editor action must be one of: status, open, close.',
    );
    expect(runBridgeOperation).not.toHaveBeenCalled();
  });

  it('unity_capture with a non-numeric width → a sentence, and no call', async () => {
    expect(await call('unity_capture', { width: 'wide' })).toBe('unity_capture width must be a number.');
    expect(runBridgeOperation).not.toHaveBeenCalled();
  });

  it('bridge_job action "WAIT" and maxSeconds "30" reach jobControl normalised', async () => {
    await call('bridge_job', { action: 'WAIT', jobId: 'brg_1', maxSeconds: '30' });
    expect(jobControl.mock.calls[0].slice(0, 3)).toEqual(['wait', 'brg_1', 30]);
  });

  it('unity_dev_server start with auto "true" and a string port', async () => {
    await call('unity_dev_server', { action: 'Start', port: '8888', auto: 'true' });
    expect(runBridgeOperation.mock.calls[0][0]).toEqual({ kind: 'devserver.start', port: 8888, auto: true });
  });

  it('the schemas accept the loose spellings — the SDK never rejects them before execute', () => {
    const schema = (name: string) =>
      (tools[name] as unknown as { parameters: { safeParse: (v: unknown) => { success: boolean } } }).parameters;

    expect(schema('unity_capture').safeParse({ view: 'Game', width: '1024', height: 576 }).success).toBe(true);
    expect(schema('unity_editor').safeParse({ action: 'restart' }).success).toBe(true);
    expect(schema('unity_dev_server').safeParse({ action: 'START', port: '8888', auto: 'yes' }).success).toBe(true);
    expect(schema('bridge_job').safeParse({ action: 'Wait', jobId: 'x', maxSeconds: '30' }).success).toBe(true);
    expect(schema('blender_run_script').safeParse({ source: 'x', timeoutSeconds: '600' }).success).toBe(true);
    expect(schema('unity_project').safeParse({ action: 'DELETE', name: '../x' }).success).toBe(true);
  });

  it('unity_command params as a JSON string is parsed; a non-object is a sentence', async () => {
    await call('unity_command', { name: 'gameobject set_transform', params: '{"path":"Player"}' });
    expect(runBridgeOperation.mock.calls[0][0]).toEqual({
      kind: 'unity.command',
      name: 'gameobject set_transform',
      params: { path: 'Player' },
    });

    expect(await call('unity_command', { name: 'gameobject set_transform', params: '[1,2]' })).toMatch(
      /params must be a JSON object/,
    );
    expect(runBridgeOperation).toHaveBeenCalledTimes(1);
  });

  it('unity_project defaults to list and carries no name', async () => {
    expect(await call('unity_project', {})).toBe('ran');

    const [op, label] = runBridgeOperation.mock.calls[0] as [unknown, string];
    expect(op).toEqual({ kind: 'unity.project', action: 'list' });
    expect(label).toBe('unity_project list');
  });

  it('unity_project "Create" with a name → the normalised operation and label', async () => {
    await call('unity_project', { action: 'Create', name: ' My Game ' });

    const [op, label] = runBridgeOperation.mock.calls[0] as [unknown, string];
    expect(op).toEqual({ kind: 'unity.project', action: 'create', name: 'My Game' });
    expect(label).toBe('unity_project create My Game');
  });

  it.each(['open', 'create'])('unity_project %s without a name → a sentence, and no call', async (action) => {
    expect(await call('unity_project', { action })).toMatch(/^unity_project needs name — /);
    expect(runBridgeOperation).not.toHaveBeenCalled();
  });

  it.each(['../x', '/Users/me/Game', 'A/../Kart', 'C:\\Games'])(
    'unity_project open "%s" (a path, not a name) → a sentence, and no call',
    async (name) => {
      expect(await call('unity_project', { action: 'open', name })).toMatch(/is not allowed/);
      expect(runBridgeOperation).not.toHaveBeenCalled();
    },
  );

  it('unity_project open "<folder>/<name>" picks between two projects that share a name — open only', async () => {
    expect(await call('unity_project', { action: 'open', name: 'Archive/Kart' })).toBe('ran');
    expect(runBridgeOperation.mock.calls[0][0]).toEqual({
      kind: 'unity.project',
      action: 'open',
      name: 'Archive/Kart',
    });

    expect(await call('unity_project', { action: 'create', name: 'Archive/Kart' })).toMatch(/is not allowed/);
    expect(runBridgeOperation).toHaveBeenCalledTimes(1);
  });

  it('open-anywhere: unity_project open and create forward a trimmed path', async () => {
    expect(await call('unity_project', { action: 'open', path: '  /Volumes/Games/Racer ' })).toBe('ran');
    expect(runBridgeOperation.mock.calls[0]).toEqual([
      { kind: 'unity.project', action: 'open', path: '/Volumes/Games/Racer' },
      'unity_project open /Volumes/Games/Racer',
      expect.anything(),
      {},
    ]);

    expect(await call('unity_project', { action: 'create', name: 'Racer', path: '/Volumes/Games' })).toBe('ran');
    expect(runBridgeOperation.mock.calls[1][0]).toEqual({
      kind: 'unity.project',
      action: 'create',
      name: 'Racer',
      path: '/Volumes/Games',
    });
  });

  it('open-anywhere: blender_project select by path, and create in a folder', async () => {
    expect(await call('blender_project', { action: 'select', path: '/Volumes/Art/Ship' })).toBe('ran');
    expect(runBridgeOperation.mock.calls[0][0]).toEqual({
      kind: 'blender.project',
      action: 'select',
      path: '/Volumes/Art/Ship',
    });

    expect(await call('blender_project', { action: 'create', name: 'Ship', path: '/Volumes/Art' })).toBe('ran');
    expect(runBridgeOperation.mock.calls[1][0]).toEqual({
      kind: 'blender.project',
      action: 'create',
      name: 'Ship',
      path: '/Volumes/Art',
    });
  });

  it('open-anywhere: unreal_project open by path', async () => {
    expect(await call('unreal_project', { action: 'open', path: '/Volumes/Games/Arena/Arena.uproject' })).toBe('ran');
    expect(runBridgeOperation.mock.calls[0][0]).toEqual({
      kind: 'unreal.project',
      action: 'open',
      path: '/Volumes/Games/Arena/Arena.uproject',
    });
  });

  it('unity_project action "delete" → a sentence naming the choices, and no call', async () => {
    expect(await call('unity_project', { action: 'delete', name: 'Game' })).toBe(
      'unity_project action must be one of: list, open, create.',
    );
    expect(runBridgeOperation).not.toHaveBeenCalled();
  });

  it('unity_cli args as a plain string is split into words', async () => {
    await call('unity_cli', { args: 'projects info' });
    expect(runBridgeOperation.mock.calls[0][0]).toEqual({ kind: 'unity.cli', args: ['projects', 'info'] });
  });
});

/**
 * D60 — exported scenes are NEVER copied into the web project (they can be gigabytes); they are served from
 * the Unity Exporter dev server while developing and from the user's own hosting once published. The
 * `import_local_scene` tool, its `local-scene-call` relay and the client import were DELETED, not hidden —
 * dead code that copies gigabytes into a repo is how it comes back.
 */
describe('import_local_scene is gone (D60)', () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

  it('the tool set never contains import_local_scene', () => {
    expect(Object.keys(tools)).not.toContain('import_local_scene');

    const proxy = read('app/lib/.server/agent/proxy.ts');

    // Control: the scan reads the real tool assembly.
    expect(proxy).toContain('...bridgeTools,');
    expect(proxy).not.toMatch(/import_local_scene|local-scene-tools|LocalScene/);
    expect(read('app/routes/api.agent.ts')).not.toContain('local-scene-call');
    expect(read('app/components/chat/Chat.client.tsx')).not.toMatch(/local-scene-call|local-scenes\/import/);
  });

  it('the tool and the client import are deleted, while the explainer and dev-server check stay', () => {
    for (const gone of [
      'app/lib/.server/agent/local-scene-tools.ts',
      'app/lib/local-scenes/import.ts',
      'app/lib/local-scenes/plan.ts',
    ]) {
      expect(existsSync(join(process.cwd(), gone)), gone).toBe(false);
    }

    // Control: the kept local-scene modules are still there.
    for (const kept of ['app/lib/local-scenes/explainer.ts', 'app/lib/local-scenes/devserver.ts']) {
      expect(existsSync(join(process.cwd(), kept)), kept).toBe(true);
    }
  });
});
