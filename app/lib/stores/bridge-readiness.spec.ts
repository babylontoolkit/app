/** The creation gate's Unity rule: the command-line tool and an editor, and an unknown list never blocks. */
import { describe, expect, it } from 'vitest';
import { bridgeAlertKind } from '~/components/chat/BridgeAlert';
import { BRIDGE_REQUIREMENT_REASONS, platformRequirement, readinessFromHello } from './bridge-readiness';

const unityCli = { version: '1.4.0' };

describe('Unity readiness', () => {
  it('no Unity Editor → Unity Engine is gated with the fix', () => {
    const readiness = readinessFromHello(true, { unityCli, unityEditors: [] });

    expect(platformRequirement('unity', readiness)).toBe(BRIDGE_REQUIREMENT_REASONS.unityEditor);
    expect(platformRequirement('babylonjs', readiness)).toBeNull();
    expect(bridgeAlertKind('babylonjs', readiness)).toBe('unity-missing');
  });

  it('an editor, or a helper that does not report editors → not gated', () => {
    for (const hello of [{ unityCli }, { unityCli, unityEditors: [{ version: '6000.7.1f1', web: true }] }]) {
      const readiness = readinessFromHello(true, hello);

      expect(platformRequirement('unity', readiness)).toBeNull();
      expect(bridgeAlertKind('babylonjs', readiness)).toBeNull();
    }
  });

  it('no command-line tool → the general Unity reason', () => {
    expect(platformRequirement('unity', readinessFromHello(true, { unityEditors: [] }))).toBe(
      BRIDGE_REQUIREMENT_REASONS.unity,
    );
  });
});
