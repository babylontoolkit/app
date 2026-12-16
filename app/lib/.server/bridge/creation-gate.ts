/**
 * The server half of the Desktop Client Bridge creation gate (SPEC §4.4a; validate-desktop-client-bridge T5,
 * bridge-consent-import-gate T3).
 *
 * A project on a platform gated on the bridge — one whose game is a build of a companion project (Unity Engine →
 * Unity, Unreal Engine → Unreal), or Generic Engine (owner, 2026-12-15) — cannot be built while the bridge cannot
 * serve it. Two routes ask the same question:
 * `POST /api/projects` before it creates a starter project, and `PATCH /api/projects/:id` before it relabels a
 * starter project to such a platform. One module answers it, so the two can never drift apart.
 */
import { json } from '@remix-run/cloudflare';
import { isBridgeEnabled } from '~/lib/.server/bridge/auth';
import { deviceHello } from '~/lib/.server/bridge/relay';
import { pickBridgeDevice } from '~/lib/.server/bridge/service';
import { getBridgeStore } from '~/lib/.server/bridge/store';
import {
  BRIDGE_DISABLED_READINESS,
  platformNeedsBridge,
  platformRequirement,
  readinessFromHello,
  type BridgeReadiness,
} from '~/lib/stores/bridge-readiness';
import type { GamePlatformId } from '~/types/game-registry';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('bridge.creation-gate');

/** The error code of a create or relabel the Desktop Client Bridge cannot serve yet. */
export const BRIDGE_REQUIRED_CODE = 'BRIDGE_REQUIRED';

/** The HTTP status of a gate refusal: the request is valid, but conflicts with the bridge's current state. */
const BRIDGE_REQUIRED_STATUS = 409;

/**
 * The user's bridge readiness, read from the same server bridge store and device rule the devices route and
 * the agent turn use (`pickBridgeDevice` — the most recently seen present device, never re-derived).
 * @param userId - The signed-in user.
 * @param context - The Remix load context.
 * @returns The readiness; a disabled bridge reads as `enabled: false`, and a store that cannot be read as no
 *   online helper (the gate fails closed — the user can retry, a project that cannot build cannot be undone).
 */
async function serverBridgeReadiness(userId: string, context: unknown): Promise<BridgeReadiness> {
  if (!isBridgeEnabled(context)) {
    return BRIDGE_DISABLED_READINESS;
  }

  let picked: ReturnType<typeof pickBridgeDevice>;

  try {
    picked = pickBridgeDevice(await getBridgeStore(context).listDevices(userId), userId);
  } catch (error) {
    logger.warn(`Could not read the bridge devices for the creation gate: ${(error as Error)?.message}`);
    return readinessFromHello(false, null);
  }

  if (picked.state !== 'online') {
    return readinessFromHello(false, null);
  }

  return readinessFromHello(true, deviceHello(picked.device.id) ?? picked.device.capabilities);
}

/**
 * Why the bridge cannot serve a project on this platform, or null when it can (or the platform never needs it).
 * A platform that never needs the bridge (ThreeJS, BabylonJS, Phaser) returns null without reading the bridge store.
 * @param platform - The platform the create or relabel names.
 * @param userId - The signed-in user.
 * @param context - The Remix load context.
 * @returns The reason sentence, or null.
 */
export async function bridgePlatformRefusal(
  platform: GamePlatformId,
  userId: string,
  context: unknown,
): Promise<string | null> {
  if (!platformNeedsBridge(platform)) {
    return null;
  }

  return platformRequirement(platform, await serverBridgeReadiness(userId, context));
}

/**
 * The refusal both routes send: `409 {code: 'BRIDGE_REQUIRED', reason}`. `message` carries the same sentence
 * so the client's generic error path shows it.
 * @param reason - The sentence `bridgePlatformRefusal` returned.
 * @returns The 409 response.
 */
export function bridgeRequiredResponse(reason: string): Response {
  return json(
    {
      error: true,
      code: BRIDGE_REQUIRED_CODE,
      reason,
      message: reason,
      statusCode: BRIDGE_REQUIRED_STATUS,
      isRetryable: false,
    },
    { status: BRIDGE_REQUIRED_STATUS },
  );
}
