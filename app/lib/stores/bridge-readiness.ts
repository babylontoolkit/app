/**
 * Whether the Desktop Client Bridge can build companion projects right now — the App Builder's creation
 * gate (validate-desktop-client-bridge T5, SPEC §4.17, plan assumptions 6, 7 and 9).
 *
 * A Unity Engine or Unreal Engine game IS a build of a companion project on the user's computer, so creating
 * one needs the bridge: the server's bridge flag on, one of the user's paired helpers online, and that helper
 * reporting the engine (for Unity, its command-line tool and an editor). A Generic Engine game needs the bridge too (owner, 2026-12-15), the flag on and a helper
 * online, but no engine: it has no companion project. ThreeJS, BabylonJS and Phaser never need it — the bridge
 * adds Blender and Unity content, and without it their scenes are built in code (the `BridgeAlert` says so).
 *
 * The readiness comes from `GET /api/bridge/devices`, the only bridge probe that needs no project (404 when
 * the bridge is off). It is read when the landing page mounts, when the platform panel opens, when the
 * bridge dialog closes and right before a gated creation — **never polled**.
 *
 * `platformRequirement` is pure and shared with the server: `POST /api/projects` derives the same
 * `BridgeReadiness` from its own bridge store and refuses a gated create with the same sentence.
 */
import { atom } from 'nanostores';
import { COMPANION_ENGINE_BY_PLATFORM } from '~/lib/bridge/companions';
import type { BridgeDeviceView, BridgeStatusView } from '~/lib/stores/unity-bridge';
import type { GamePlatformId } from '~/types/game-registry';

/** The sentence a gated platform shows, by what is missing. The server's `409 BRIDGE_REQUIRED` uses the same. */
export const BRIDGE_REQUIREMENT_REASONS = {
  setUp: 'Requires the Desktop Client Bridge — set it up to build companion projects',
  disabled: 'The Desktop Client Bridge is turned off on this server',
  unity: "Unity isn't ready on this computer — it needs a Unity Editor and Unity's command-line tool",
  unityEditor: 'No Unity Editor on this computer — install one from the Unity Hub, with Web Build Support',
  unreal: 'No Unreal Engine 5.9+ found — install it from the Epic Games Launcher',
} as const;

/**
 * The platforms that cannot be created without the bridge: Unity Engine and Unreal Engine, whose game IS a build of
 * its companion project, and Generic Engine (owner, 2026-12-15), which has no companion and needs only a helper
 * online. ThreeJS and BabylonJS have a companion too, but their scenes can also be built in code, and Phaser has
 * none: never gated.
 */
const PLATFORMS_GATED_ON_BRIDGE: readonly GamePlatformId[] = ['unity', 'unreal', 'generic'];

/** What the bridge's helper reports about Blender — the version and whether it is usable (5.3 or newer). */
export interface BridgeBlenderReadiness {
  version: string;
  usable: boolean;
}

/** What the creation gate and the ThreeJS / BabylonJS warning read. */
export interface BridgeReadiness {
  /** False when the server's bridge flag is off (`/api/bridge/devices` is 404). */
  enabled: boolean;

  /** True when one of the user's paired helpers polled within the presence window. */
  online: boolean;

  /** True when the online helper reports a Unity CLI. */
  unityCli: boolean;

  /** True when the online helper reports a Unity CLI and no Unity Editor. Never true while the editors are unknown. */
  unityEditorMissing?: boolean;

  /** True when the online helper reports at least one usable Unreal Engine (5.9 or newer). */
  usableUnrealEngine: boolean;

  /** The online helper's Blender, or null when there is no online helper or it found none. */
  blender: BridgeBlenderReadiness | null;
}

/**
 * The narrow slice of a helper hello the readiness reads. Declared here rather than imported so a helper
 * newer than `protocol.ts` (the `blender.usable` field) reads correctly without this file depending on it.
 */
export interface BridgeReadinessHello {
  unityCli?: { version?: string } | null;
  unityEditors?: ReadonlyArray<unknown> | null;
  unrealEngines?: ReadonlyArray<{ usable?: boolean }> | null;
  blender?: { version?: string; usable?: boolean } | null;
}

/** The readiness when the server's bridge flag is off. */
export const BRIDGE_DISABLED_READINESS: BridgeReadiness = Object.freeze({
  enabled: false,
  online: false,
  unityCli: false,
  usableUnrealEngine: false,
  blender: null,
});

/** The `/api/bridge/devices` GET body this store reads (the route declares the same shape). */
export interface BridgeDevicesResponse {
  devices: BridgeDeviceView[];

  /** The device rule's pick (`pickBridgeDevice`): `online` names the device the agent would drive. */
  state?: BridgeStatusView['state'];
  deviceId?: string;
  productionOrigin?: string | null;
}

/** The latest readiness, or null until the first check answers (nothing is gated while it is unknown). */
export const bridgeReadinessStore = atom<BridgeReadiness | null>(null);

/**
 * The bridge status built from `/api/bridge/devices`, for the bridge dialog when no project is open (the
 * per-project `bridgeStatusStore` only fills once a project exists). Null until the first check answers.
 */
export const bridgeDevicesStatusStore = atom<BridgeStatusView | null>(null);

/** The check in flight, so a mount and a panel opening at the same moment share one request. */
let inFlightRefresh: Promise<BridgeReadiness | null> | null = null;

/**
 * Whether creating a project on this platform needs the bridge at all.
 * @param platform - The game platform.
 * @returns True for Unity Engine, Unreal Engine and Generic Engine; false for ThreeJS, BabylonJS and Phaser.
 */
export function platformNeedsBridge(platform: GamePlatformId): boolean {
  return PLATFORMS_GATED_ON_BRIDGE.includes(platform);
}

/**
 * Why a project cannot be created on a platform right now. Pure — the panel, the tour, `startProject`
 * and `POST /api/projects` all ask it.
 * @param platform - The game platform.
 * @param readiness - The bridge's readiness, or null while it is unknown (never gates).
 * @returns Null when the platform can be created on, otherwise the sentence naming what is missing.
 */
export function platformRequirement(platform: GamePlatformId, readiness: BridgeReadiness | null): string | null {
  if (!platformNeedsBridge(platform) || !readiness) {
    return null;
  }

  const engine = COMPANION_ENGINE_BY_PLATFORM[platform];

  if (!readiness.enabled) {
    return BRIDGE_REQUIREMENT_REASONS.disabled;
  }

  if (!readiness.online) {
    return BRIDGE_REQUIREMENT_REASONS.setUp;
  }

  if (engine === 'unity' && !readiness.unityCli) {
    return BRIDGE_REQUIREMENT_REASONS.unity;
  }

  if (engine === 'unity' && readiness.unityEditorMissing) {
    return BRIDGE_REQUIREMENT_REASONS.unityEditor;
  }

  if (engine === 'unreal' && !readiness.usableUnrealEngine) {
    return BRIDGE_REQUIREMENT_REASONS.unreal;
  }

  return null;
}

/**
 * The readiness of an enabled bridge, from the picked device's presence and hello.
 * @param online - Whether the picked device is online.
 * @param hello - The picked device's hello, when it has one.
 * @returns The readiness; an offline device reports no engines.
 */
export function readinessFromHello(online: boolean, hello: BridgeReadinessHello | null | undefined): BridgeReadiness {
  if (!online || !hello) {
    return { enabled: true, online, unityCli: false, usableUnrealEngine: false, blender: null };
  }

  const blenderVersion = hello.blender?.version;

  return {
    enabled: true,
    online: true,
    unityCli: Boolean(hello.unityCli?.version),
    unityEditorMissing: Boolean(hello.unityCli?.version) && hello.unityEditors?.length === 0,
    usableUnrealEngine: (hello.unrealEngines ?? []).some((engine) => engine.usable === true),
    blender: blenderVersion ? { version: blenderVersion, usable: hello.blender?.usable === true } : null,
  };
}

/**
 * The device the server picked (`pickBridgeDevice`), looked up in the devices list.
 * @param body - The devices response.
 * @returns The picked device, or undefined when the server picked none.
 */
function pickedDevice(body: BridgeDevicesResponse): BridgeDeviceView | undefined {
  if (!body.deviceId) {
    return undefined;
  }

  return body.devices.find((device) => device.id === body.deviceId);
}

/**
 * The readiness a `/api/bridge/devices` body describes.
 * @param body - The devices response of an enabled bridge.
 * @returns The readiness of the picked device.
 */
export function readinessFromDevices(body: BridgeDevicesResponse): BridgeReadiness {
  const online = body.state === 'online';

  return readinessFromHello(online, pickedDevice(body)?.hello);
}

/**
 * The bridge dialog's status view a `/api/bridge/devices` body describes, for when no project is open.
 * @param body - The devices response of an enabled bridge.
 * @returns The status view: the server's pick, its device and the production origin.
 */
export function statusViewFromDevices(body: BridgeDevicesResponse): BridgeStatusView {
  return {
    enabled: true,
    state: body.state ?? 'unpaired',
    device: pickedDevice(body),
    productionOrigin: body.productionOrigin ?? null,
  };
}

/**
 * Records what the bridge looks like when its flag is off on the server.
 * @returns The disabled readiness.
 */
function recordBridgeDisabled(): BridgeReadiness {
  bridgeReadinessStore.set(BRIDGE_DISABLED_READINESS);
  bridgeDevicesStatusStore.set({ enabled: false, state: 'unpaired', productionOrigin: null });

  return BRIDGE_DISABLED_READINESS;
}

/**
 * Reads `/api/bridge/devices` once and records the readiness and the no-project status view. A failed read
 * (signed out, offline) or a body that is not a devices list keeps the last known readiness.
 * @returns The readiness now held, or null when it is still unknown.
 */
async function fetchBridgeReadiness(): Promise<BridgeReadiness | null> {
  try {
    const response = await fetch('/api/bridge/devices', { cache: 'no-store' });

    if (response.status === 404) {
      return recordBridgeDisabled();
    }

    if (!response.ok) {
      return bridgeReadinessStore.get();
    }

    const body = (await response.json()) as Partial<BridgeDevicesResponse> | null;

    // A body that is not a devices list (an older server, a proxy page) says nothing: keep what is known.
    if (!body || !Array.isArray(body.devices)) {
      return bridgeReadinessStore.get();
    }

    const devicesBody = body as BridgeDevicesResponse;
    const readiness = readinessFromDevices(devicesBody);

    bridgeReadinessStore.set(readiness);
    bridgeDevicesStatusStore.set(statusViewFromDevices(devicesBody));

    return readiness;
  } catch {
    return bridgeReadinessStore.get();
  }
}

/**
 * Checks the bridge now. Called on the landing page's mount, when the platform panel opens, when the bridge
 * dialog closes (and, while the dialog is open with no project, by its own status poll). Never on a timer
 * of its own.
 * @returns The readiness now held, or null when it is still unknown.
 */
export function refreshBridgeReadiness(): Promise<BridgeReadiness | null> {
  if (!inFlightRefresh) {
    inFlightRefresh = fetchBridgeReadiness().finally(() => {
      inFlightRefresh = null;
    });
  }

  return inFlightRefresh;
}

/**
 * The creation guard `startProject` runs before any write. The last known readiness decides; a refusal is
 * confirmed against a fresh read first, so a helper that came online since the last check is never refused.
 * An allowed (or still unknown) readiness goes ahead without a request — the server's `409 BRIDGE_REQUIRED`
 * backs it up if the helper has gone away since.
 * @param platform - The platform about to be created on.
 * @returns Null when creation may go ahead, otherwise the sentence to show.
 */
export async function bridgeCreationRefusal(platform: GamePlatformId): Promise<string | null> {
  if (platformRequirement(platform, bridgeReadinessStore.get()) === null) {
    return null;
  }

  return platformRequirement(platform, await refreshBridgeReadiness());
}

/** Clears both stores — test isolation only. */
export function resetBridgeReadinessForTests(): void {
  bridgeReadinessStore.set(null);
  bridgeDevicesStatusStore.set(null);
  inFlightRefresh = null;
}
