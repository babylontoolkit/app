/**
 * The ThreeJS and BabylonJS bridge note (validate-desktop-client-bridge T5) — shown above the composer on the
 * landing page while either is the chosen platform, and in an open project on either.
 *
 * The Desktop Client Bridge adds a content tool to these platforms: Blender for ThreeJS, Unity (exported to
 * glTF) for BabylonJS. Without it a project still works — its scenes are built in code — so this is a note,
 * never a gate:
 *
 *  - bridge off on the server, unpaired or offline → "Desktop Client Bridge isn't connected — …", with
 *    **Set up** (opens the bridge dialog, no project needed) and **Dismiss**. In a game that has a companion
 *    project the note names that project instead: it cannot be changed until the computer is back;
 *  - ThreeJS, online, but its Blender is missing or too old → "Blender will be installed (or updated) by the
 *    agent when it's first needed." with **Dismiss**;
 *  - BabylonJS, online, but no Unity CLI or Editor on the computer → "Unity isn't ready on this computer — …" with
 *    **Dismiss** (Unity is the user's to install, never the bridge's).
 *
 * A dismissal lasts the browser session (`sessionStorage`, per message). The bridge is read once when the
 * note mounts (`refreshBridgeReadiness`, never polled); while the readiness is unknown nothing is shown.
 * Motion is CSS only — no frame loop.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@nanostores/react';
import { ENGINE_LABELS, type ProjectCompanion } from '~/lib/bridge/companions';
import { companionOfGame } from '~/lib/chat/game-companion';
import { projectFacts } from '~/lib/local-project';
import { bridgeReadinessStore, refreshBridgeReadiness, type BridgeReadiness } from '~/lib/stores/bridge-readiness';
import { bridgeDialogStore } from '~/lib/stores/unity-bridge';
import type { GamePlatformId } from '~/types/game-registry';
import { classNames } from '~/utils/classNames';

/**
 * What the note says, by the platform and the bridge's state: `offline` and `blender` on ThreeJS,
 * `unity-offline` and `unity-missing` on BabylonJS. Each is dismissed on its own.
 */
export type BridgeAlertKind = 'offline' | 'blender' | 'unity-offline' | 'unity-missing';

/** The note's sentence for each kind. */
export const BRIDGE_ALERT_MESSAGES: Record<BridgeAlertKind, string> = {
  offline: "Desktop Client Bridge isn't connected — Blender content creation is off; scenes will be built in code.",
  blender: "Blender will be installed (or updated) by the agent when it's first needed.",
  'unity-offline':
    "Desktop Client Bridge isn't connected — Unity content creation is off; scenes will be built in code.",
  'unity-missing':
    "Unity isn't ready on this computer — Unity content creation is off; scenes will be built in code. The bridge dialog (the cube icon) shows what is missing.",
};

/** The offline note of a game whose companion project is out of reach. */
const companionOfflineMessage = (companion: ProjectCompanion): string =>
  `Desktop Client Bridge isn't connected — this game's ${ENGINE_LABELS[companion.engine]} project "${companion.project}" can't be changed until it is.`;

/**
 * The note's sentence. A game that already has a companion project is not told its scenes will be built in code.
 * @param kind - The note.
 * @param companion - The open game's companion project, if it has one.
 * @returns The sentence.
 */
export function bridgeAlertMessage(kind: BridgeAlertKind, companion: ProjectCompanion | undefined): string {
  return companion && OFFLINE_KINDS.includes(kind) ? companionOfflineMessage(companion) : BRIDGE_ALERT_MESSAGES[kind];
}

/** The `sessionStorage` key prefix a dismissal is recorded under (one key per kind). */
export const BRIDGE_ALERT_DISMISS_KEY = 'bt_bridge_alert_dismissed';

/** The kinds that mean the bridge itself is not connected: an amber icon, and **Set up** when it can be. */
const OFFLINE_KINDS: readonly BridgeAlertKind[] = ['offline', 'unity-offline'];

const BUTTON_CLASS = 'px-2 py-1.5 rounded-md text-sm font-medium flex items-center gap-1.5 focus:outline-none';

/**
 * Which note applies, if any. Pure.
 * @param platform - The chosen platform (landing page) or the open project's platform; null for none.
 * @param readiness - The bridge readiness, or null while unknown.
 * @returns The note's kind, or null when nothing should be said.
 */
export function bridgeAlertKind(
  platform: GamePlatformId | null | undefined,
  readiness: BridgeReadiness | null,
): BridgeAlertKind | null {
  if (!readiness) {
    return null;
  }

  const isConnected = readiness.enabled && readiness.online;

  if (platform === 'threejs') {
    if (!isConnected) {
      return 'offline';
    }

    return readiness.blender?.usable ? null : 'blender';
  }

  if (platform === 'babylonjs') {
    if (!isConnected) {
      return 'unity-offline';
    }

    return readiness.unityCli && !readiness.unityEditorMissing ? null : 'unity-missing';
  }

  return null;
}

/**
 * The browser's `sessionStorage`, or null when there is none or it is blocked.
 * @returns The storage, or null.
 */
function sessionStore(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Whether a note was dismissed earlier in this browser session.
 * @param kind - The note.
 * @returns True when dismissed.
 */
function isDismissed(kind: BridgeAlertKind): boolean {
  try {
    return sessionStore()?.getItem(`${BRIDGE_ALERT_DISMISS_KEY}:${kind}`) === '1';
  } catch {
    return false;
  }
}

/**
 * Records a dismissal for the rest of the browser session. Storage failing keeps it for this page only.
 * @param kind - The note.
 */
function recordDismissal(kind: BridgeAlertKind): void {
  try {
    sessionStore()?.setItem(`${BRIDGE_ALERT_DISMISS_KEY}:${kind}`, '1');
  } catch {
    // Storage blocked: the dismissal still holds for this page.
  }
}

/**
 * The note.
 * @param props.platform - The chosen platform on the landing page, or the open project's platform.
 * @returns The note, or nothing.
 */
export function BridgeAlert({ platform }: { platform: GamePlatformId | null | undefined }) {
  const readiness = useStore(bridgeReadinessStore);
  const companion = companionOfGame(useStore(projectFacts));
  const [dismissed, setDismissed] = useState<BridgeAlertKind[]>([]);

  // Read once on mount (the landing page's check); never polled.
  useEffect(() => {
    void refreshBridgeReadiness();
  }, []);

  const kind = bridgeAlertKind(platform, readiness);

  if (!kind || dismissed.includes(kind) || isDismissed(kind)) {
    return null;
  }

  const dismiss = () => {
    recordDismissal(kind);
    setDismissed((current) => [...current, kind]);
  };

  const isOffline = OFFLINE_KINDS.includes(kind);
  const canSetUp = isOffline && readiness?.enabled === true;

  return (
    <div
      role="status"
      data-testid="bridge-alert"
      data-bridge-alert-kind={kind}
      className="animate-fade-in rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-3 mb-2"
    >
      <div className="flex items-start gap-3">
        <div
          className={classNames(
            'flex-shrink-0 text-xl mt-0.5',
            isOffline ? 'i-ph:plugs-duotone text-amber-500' : 'i-ph:info-duotone text-bolt-elements-textSecondary',
          )}
        />
        <p className="flex-1 text-sm text-bolt-elements-textSecondary">{bridgeAlertMessage(kind, companion)}</p>
        <div className="flex flex-shrink-0 gap-2">
          {canSetUp && (
            <button
              type="button"
              onClick={() => bridgeDialogStore.set('bridge')}
              className={classNames(
                BUTTON_CLASS,
                'bg-bolt-elements-button-primary-background hover:bg-bolt-elements-button-primary-backgroundHover text-bolt-elements-button-primary-text',
              )}
            >
              <div className="i-ph:plugs-connected" />
              Set up
            </button>
          )}
          <button
            type="button"
            onClick={dismiss}
            className={classNames(
              BUTTON_CLASS,
              'bg-bolt-elements-button-secondary-background hover:bg-bolt-elements-button-secondary-backgroundHover text-bolt-elements-button-secondary-text',
            )}
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}
