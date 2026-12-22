/**
 * THE Unity Bridge dialog (SPEC §4.17, D55) — one screen, replacing Connect / Status / Jobs / Local scenes.
 *
 * Owner, 2026-09-29: "all the other elements on the Unity Bridge screen are not needed… just the INFO to
 * tell how to install the bridge service if it's not already running; if running, some status info like
 * Unity CLI ready and Blender CLI ready."
 *
 *   - Not online → ONE command with a freshly minted single-use install code built in:
 *       npx @codewrx/bolt-desktop-agent@latest bridge --install-service --pair XXXX-XXXX [--server <this origin>]
 *     `--server` is added only when this page is not the production origin the server reports — the helper
 *     defaults to production (no app URL is hardcoded here, the branding rule). The command is composed by
 *     `~/lib/bridge/install-command`. It names no folder: one line says where new projects go and that another
 *     place can be named in the chat. The code is minted when the install view shows and re-minted ~30 s before it
 *     expires; while open, the status is polled every 3 s and the dialog switches to the running view when the
 *     helper comes online.
 *   - Online → what the helper reports: Unity CLI, Unity Editor (when known), one `Unreal Engine` row per engine found (an unusable engine
 *     shows its reason as an error, a missing Wasm platform the launcher fix as a warning), Blender, computer and the
 *     open game's own companion project; one sentence saying that the AI can work in any project on the computer (no
 *     list of projects: it read as a limit, owner 2026-12-13) — and the per-computer
 *     **Allow scripts** checkbox (D58, on by default). Toggling posts `/api/bridge/devices {action:'allowScripts'}`;
 *     a failure toasts the server's sentence and the box goes back. With `--no-scripts` on the helper the box is
 *     disabled beside the muted line (that computer's own switch wins). A "Show install command" link reveals the
 *     install view (another computer, or a re-pair).
 *   - Offline (paired, not running) → the install view, prefixed with what is wrong.
 *   - Disabled → one sentence.
 *
 * It opens WITHOUT a project too (validate-desktop-client-bridge T5, plan assumption 9 — pairing comes before
 * the first project, from the creation gate's **Set up the bridge**): the status then comes from
 * `/api/bridge/devices` (`bridgeDevicesStatusStore`) instead of the per-project route. Closing the dialog re-checks the bridge readiness, so a platform the new helper can
 * build enables without a reload.
 *
 * Removed on purpose (D55): the devices list, the Jobs panel (captures open `UnityCapturePopup`), and the
 * Local scenes section (scenes are served from the Unity dev server, never copied — D60). The consent prompt is a separate dialog and is unchanged.
 */
import { useEffect, useRef, useState } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { Dialog, DialogButton, DialogClose, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { installCommand, serverOriginFor } from '~/lib/bridge/install-command';
import type { BridgeBlenderInfo } from '~/lib/bridge/protocol';
import { describeUnity } from '~/lib/bridge/unity-editors';
import { bridgeDevicesStatusStore, refreshBridgeReadiness } from '~/lib/stores/bridge-readiness';
import {
  bridgeDialogStore,
  bridgeStatusStore,
  describeUnrealEngines,
  mintInstallCode,
  refreshBridgeStatus,
  setBridgeAllowScripts,
  type BridgeStatusView,
  type UnrealStatusRow,
} from '~/lib/stores/unity-bridge';
import { projectFacts } from '~/lib/local-project';
import { LEGACY_GAME_PLATFORM } from '~/lib/registry/platforms';
import { ANY_PROJECT_SENTENCE, describeGameCompanion, newProjectsSentence, oldToolkitWarning } from './project-lines';

/** How often the open dialog re-reads the status (to notice the helper coming online). */
export const DIALOG_STATUS_POLL_MS = 3_000;

/** A code is replaced this long before it expires, so a copied command is never seconds from dead. */
export const REMINT_BEFORE_EXPIRY_MS = 30_000;

const SMALL_BUTTON =
  'shrink-0 px-2.5 py-1 rounded-md text-xs border border-bolt-elements-borderColor bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary hover:bg-bolt-elements-item-backgroundActive disabled:opacity-50';

const LINK_BUTTON = 'text-xs text-bolt-elements-textSecondary underline hover:text-bolt-elements-textPrimary';

const pageOrigin = () => (typeof window === 'undefined' ? '' : window.location.origin);

type Invite = { code: string; expiresAt: string } | { error: string } | null;

function InstallView({
  status,
  active,
  offlineName,
}: {
  status: BridgeStatusView | null;
  active: boolean;
  offlineName?: string;
}) {
  const [invite, setInvite] = useState<Invite>(null);
  const [attempt, setAttempt] = useState(0);

  // Mint when the view shows, and again whenever a retry is asked for.
  useEffect(() => {
    if (!active) {
      return undefined;
    }

    let cancelled = false;

    setInvite(null);
    void mintInstallCode().then((result) => {
      if (!cancelled) {
        setInvite(result.ok ? { code: result.code, expiresAt: result.expiresAt } : { error: result.message });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [active, attempt]);

  // Re-mint ~30 s before the code expires.
  useEffect(() => {
    if (!active || !invite || !('code' in invite)) {
      return undefined;
    }

    const due = Date.parse(invite.expiresAt) - REMINT_BEFORE_EXPIRY_MS - Date.now();
    const timer = setTimeout(() => setAttempt((n) => n + 1), Math.max(0, Number.isFinite(due) ? due : 0));

    return () => clearTimeout(timer);
  }, [active, invite]);

  // A code that was just claimed (unpaired → paired) is spent: mint a fresh one for the next computer.
  const lastState = useRef(status?.state);

  useEffect(() => {
    const previous = lastState.current;
    lastState.current = status?.state;

    if (active && previous === 'unpaired' && status?.state === 'offline') {
      setAttempt((n) => n + 1);
    }
  }, [active, status?.state]);

  const serverOrigin = serverOriginFor(pageOrigin(), status?.productionOrigin ?? null);
  const command = invite && 'code' in invite ? installCommand({ code: invite.code, serverOrigin }) : null;

  const copyCommand = async () => {
    if (!command) {
      return;
    }

    try {
      await navigator.clipboard.writeText(command);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy — select the command and copy it by hand.');
    }
  };

  return (
    <div className="space-y-3">
      {offlineName !== undefined && (
        <p className="text-sm text-bolt-elements-textPrimary" data-testid="bridge-offline-line">
          {`"${offlineName}" is paired but the helper isn't running. Start it again with the command below (it also re-installs the service).`}
        </p>
      )}
      <p className="text-sm text-bolt-elements-textSecondary">
        Run this once in a terminal on the computer that has Unity, Unreal or Blender. It installs a small helper that
        starts with your computer, so the AI can work in your projects there, wherever they are.
      </p>
      <p className="text-xs text-bolt-elements-textTertiary" data-testid="bridge-new-projects-line">
        {newProjectsSentence()}
      </p>

      {invite && 'error' in invite ? (
        <div className="flex gap-2 items-start">
          <div className="flex-1 text-xs text-bolt-elements-icon-error" data-testid="bridge-invite-error">
            {invite.error}
          </div>
          <button type="button" className={SMALL_BUTTON} onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : (
        <div className="flex gap-2 items-start">
          <pre
            data-testid="bridge-install-command"
            className="flex-1 text-xs bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary rounded-md p-3 overflow-x-auto whitespace-pre-wrap break-all"
          >
            {command ?? 'Creating your install command…'}
          </pre>
          <button type="button" className={SMALL_BUTTON} disabled={!command} onClick={() => void copyCommand()}>
            Copy
          </button>
        </div>
      )}
    </div>
  );
}

/** How a status row reads at a glance: ready, usable with something to fix, or missing / unusable. */
type StatusTone = UnrealStatusRow['tone'];

/** The icon class for each tone — the warning tone reuses the dialog's amber warning colour. */
const STATUS_ICON: Record<StatusTone, string> = {
  ready: 'i-ph:check-circle text-green-500 mt-0.5',
  warning: 'i-ph:warning-circle text-amber-600 mt-0.5',
  missing: 'i-ph:x-circle text-bolt-elements-icon-error mt-0.5',
};

/** The Blender row: the bridge installs Blender itself, so a missing one is never the user's to fix. */
function blenderText(blender: BridgeBlenderInfo | undefined): string {
  if (!blender) {
    return 'not installed — the AI installs it when it is first needed, or when you ask';
  }

  return blender.usable === false
    ? `${blender.version} — ${blender.reason ?? 'too old'}; ask the AI to update it`
    : blender.version;
}

/**
 * One line of the online status list. `warning` and `error` add a sentence under the value, in the dialog's
 * existing warning and muted error styles.
 */
function StatusRow({
  label,
  value,
  ok,
  tone = ok ? 'ready' : 'missing',
  warning,
  error,
}: {
  label: string;
  value: string;
  ok: boolean;
  tone?: StatusTone;
  warning?: string;
  error?: string;
}) {
  return (
    <li className="flex items-start gap-2 text-sm" data-testid="bridge-status-row">
      <span aria-label={tone} className={STATUS_ICON[tone]} />
      <span className="w-[120px] shrink-0 text-bolt-elements-textTertiary">{label}</span>
      <span className="flex-1 min-w-0 break-words text-bolt-elements-textPrimary">
        {value}
        {warning && (
          <span
            className="block mt-1 text-xs px-3 py-2 rounded-md bg-amber-500/10 text-amber-600"
            data-testid="bridge-status-warning"
          >
            {warning}
          </span>
        )}
        {error && (
          <span className="block mt-0.5 text-xs text-bolt-elements-icon-error" data-testid="bridge-status-error">
            {error}
          </span>
        )}
      </span>
    </li>
  );
}

/**
 * The per-computer Allow scripts switch (D58). The box shows the user's choice at once; a refusal from the
 * server puts it back and toasts the server's own sentence.
 */
function AllowScriptsToggle({
  refresh,
  deviceId,
  allowScripts,
  disabledLocally,
}: {
  refresh: () => void;
  deviceId: string;
  allowScripts: boolean;
  disabledLocally: boolean;
}) {
  const [pending, setPending] = useState<boolean | null>(null);
  const checked = pending ?? allowScripts;

  const change = async (value: boolean) => {
    setPending(value);

    const result = await setBridgeAllowScripts(deviceId, value);

    if (result.ok) {
      // Show the saved value now; the refresh then confirms it from the server.
      const current = bridgeStatusStore.get();

      if (current?.device?.id === deviceId) {
        bridgeStatusStore.set({ ...current, device: { ...current.device, allowScripts: value } });
      }

      refresh();
    } else {
      toast.error(result.message ?? 'Could not change Allow scripts.');
    }

    setPending(null);
  };

  return (
    <label className="flex items-start gap-2 text-sm text-bolt-elements-textPrimary">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={checked}
        disabled={disabledLocally || pending !== null}
        onChange={(event) => void change(event.target.checked)}
      />
      <span>
        Allow scripts
        <span className="block text-xs text-bolt-elements-textTertiary">
          Lets the AI run C# in Unity and Python in Blender on this computer.
        </span>
      </span>
    </label>
  );
}

/**
 * The connected computer: what it runs, the open game's companion project, and the Allow scripts switch.
 * @param props.status - The online bridge status.
 * @param props.refresh - Re-reads the status after the switch changed.
 * @returns The view.
 */
function OnlineView({ status, refresh }: { status: BridgeStatusView; refresh: () => void }) {
  const device = status.device;
  const hello = device?.hello;
  const game = useStore(projectFacts);
  const gameCompanion = game && describeGameCompanion(game.companion, game.platform ?? LEGACY_GAME_PLATFORM, hello);
  const toolkitWarning = oldToolkitWarning(hello);

  return (
    <div className="space-y-3">
      <ul className="space-y-1.5" aria-label="Desktop Client Bridge status">
        {describeUnity(hello).map((row) => (
          <StatusRow
            key={row.label}
            label={row.label}
            value={row.value}
            ok={row.tone !== 'missing'}
            tone={row.tone}
            warning={row.warning}
          />
        ))}
        {describeUnrealEngines(hello).map((row) => (
          <StatusRow
            key={row.key}
            label={row.label}
            value={row.value}
            ok={row.tone !== 'missing'}
            tone={row.tone}
            warning={row.warning}
            error={row.error}
          />
        ))}
        <StatusRow
          label="Blender"
          value={blenderText(hello?.blender)}
          ok={Boolean(hello?.blender) && hello?.blender?.usable !== false}
        />
        <StatusRow label="Computer" value={device?.name ?? '—'} ok={Boolean(device?.name)} />
        {gameCompanion && (
          <StatusRow
            label="This game"
            value={gameCompanion.text}
            ok={!gameCompanion.warning}
            tone={gameCompanion.warning ? 'warning' : 'ready'}
            warning={gameCompanion.warning}
          />
        )}
      </ul>

      <div className="space-y-2 pt-3 border-t border-bolt-elements-borderColor">
        <p className="text-sm text-bolt-elements-textSecondary">{ANY_PROJECT_SENTENCE}</p>
        <p className="text-xs text-bolt-elements-textTertiary" data-testid="bridge-new-projects-line">
          {newProjectsSentence(hello?.projectsDir)}
        </p>
      </div>

      {toolkitWarning && (
        <div className="text-xs px-3 py-2 rounded-md bg-amber-500/10 text-amber-600">{toolkitWarning}</div>
      )}

      {device?.id && (
        <AllowScriptsToggle
          refresh={refresh}
          deviceId={device.id}
          allowScripts={device.allowScripts !== false}
          disabledLocally={hello?.scriptsDisabledLocally === true}
        />
      )}

      {hello?.scriptsDisabledLocally && (
        <p className="text-xs text-bolt-elements-textTertiary">Scripts are disabled on this computer (--no-scripts).</p>
      )}
    </div>
  );
}

/**
 * The dialog. With a project it reads that project's bridge status; without one (pairing before the first
 * project) it reads `/api/bridge/devices`.
 * @param props.projectId - The open project, or null on the landing page.
 * @returns The dialog root (closed unless `bridgeDialogStore` is `bridge`).
 */
export function UnityBridgeDialog({ projectId }: { projectId: string | null }) {
  const dialog = useStore(bridgeDialogStore);
  const projectStatus = useStore(bridgeStatusStore);
  const devicesStatus = useStore(bridgeDevicesStatusStore);
  const status = projectId ? projectStatus : devicesStatus;
  const [showInstall, setShowInstall] = useState(false);

  const open = dialog === 'bridge';
  const enabled = status?.enabled ?? true;
  const online = enabled && status?.state === 'online';
  const offline = enabled && status?.state === 'offline';
  const installVisible = open && enabled && (!online || showInstall);

  /** Re-reads the status this dialog shows: the project's, or the devices list when there is no project. */
  const refresh = () => {
    void (projectId ? refreshBridgeStatus(projectId) : refreshBridgeReadiness());
  };

  // While open, poll the status so the dialog notices the helper coming online.
  useEffect(() => {
    if (!open || !enabled) {
      return undefined;
    }

    const timer = setInterval(refresh, DIALOG_STATUS_POLL_MS);

    return () => clearInterval(timer);
  }, [open, enabled, projectId]);

  // Opened with no project: nothing else has read the status yet. Closed: re-check the creation gate.
  const wasOpen = useRef(open);

  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;

    if (open && !projectId) {
      refresh();
    }

    if (closed) {
      void refreshBridgeReadiness();
    }
  }, [open, projectId]);

  // The helper just came online while the user was looking at the install command.
  const waitingForHelper = useRef(false);

  useEffect(() => {
    if (!open) {
      waitingForHelper.current = false;
      return;
    }

    if (!online) {
      waitingForHelper.current = true;
      return;
    }

    if (waitingForHelper.current) {
      waitingForHelper.current = false;
      setShowInstall(false);
      toast.success('Desktop Client Bridge connected');
    }
  }, [open, online]);

  // Each opening starts on its own view.
  useEffect(() => {
    if (!open) {
      setShowInstall(false);
    }
  }, [open]);

  const title = dialogTitle(enabled, online);

  return (
    <DialogRoot open={open} onOpenChange={(next) => !next && bridgeDialogStore.set(null)}>
      <Dialog className="max-w-[560px] p-6 max-h-[85vh] overflow-y-auto">
        <DialogTitle>{title}</DialogTitle>

        <div className="space-y-4 mt-4">
          {!enabled ? (
            <p className="text-sm text-bolt-elements-textSecondary">
              The Desktop Client Bridge is turned off on this server.
            </p>
          ) : (
            <>
              {online && status && <OnlineView status={status} refresh={refresh} />}

              {online && !showInstall && (
                <button type="button" className={LINK_BUTTON} onClick={() => setShowInstall(true)}>
                  Show install command
                </button>
              )}

              {(!online || showInstall) && (
                <InstallView
                  status={status}
                  active={installVisible}
                  offlineName={offline ? (status?.device?.name ?? 'Your computer') : undefined}
                />
              )}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 mt-6">
          <DialogClose asChild>
            <DialogButton type="secondary">Close</DialogButton>
          </DialogClose>
        </div>
      </Dialog>
    </DialogRoot>
  );
}

/**
 * The dialog's title for the bridge's current state.
 * @param enabled - Whether the bridge is turned on on this server.
 * @param online - Whether a paired computer is online.
 * @returns The title shown at the top of the dialog.
 */
function dialogTitle(enabled: boolean, online: boolean): string {
  if (!enabled) {
    return 'Desktop Client Bridge';
  }

  if (online) {
    return 'Desktop Client Bridge connected';
  }

  return 'Connect Unity, Unreal and Blender';
}
