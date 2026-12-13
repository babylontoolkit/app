/**
 * The client half of the WebContainer session count (webcontainers-all-templates T3, decision D5).
 *
 * StackBlitz licenses WebContainers per session. The seam (`./index.ts`) calls the recorder every
 * time a project opens; the recorder posts `{ projectId }` to `/api/sandbox/webcontainer-session`
 * once per (boot, project) — a boot serves one project at a time, so opening a second project in the
 * same tab is a second session, and reopening the same one is not.
 *
 * **Fire-and-forget, always.** The recording is bookkeeping on the path a user is waiting on, so it
 * never throws, never blocks the boot and never shows anything: a failure is logged and forgotten.
 * **A no-op on every other runtime** — a Nodepod or CodeSandbox build records nothing.
 */
import type { SandboxProviderId } from '~/lib/common/sandbox-runtime';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('webcontainer-session');

/** The route the recorder posts to. */
export const WEBCONTAINER_SESSION_ROUTE = '/api/sandbox/webcontainer-session';

/** The subset of `fetch` the recorder uses, so a test can route the call without a network. */
export type SessionFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What a recorder needs to know about the build it runs in. */
export interface WebContainerSessionRecorderOptions {
  /** This build's sandbox runtime. Anything but `webcontainer` makes the recorder a no-op. */
  providerId: SandboxProviderId;

  /** The transport. Defaults to the browser's `fetch`. */
  fetchImpl?: SessionFetch;
}

/**
 * Records that `projectId` opened on `boot`. Resolves once the attempt is over; never rejects.
 *
 * @param boot - The booted runtime object; one object is one boot.
 * @param projectId - The project the boot now serves.
 */
export type WebContainerSessionRecorder = (boot: object, projectId: string) => Promise<void>;

/**
 * Builds the recorder for one build.
 *
 * @param options - The build's runtime and, for tests, the transport.
 * @returns A recorder that posts at most once per (boot, project) and never throws.
 */
export function createWebContainerSessionRecorder(
  options: WebContainerSessionRecorderOptions,
): WebContainerSessionRecorder {
  /* Keyed weakly by the boot, so a boot that is replaced takes its project set with it. */
  const recordedProjectsByBoot = new WeakMap<object, Set<string>>();

  return async (boot: object, projectId: string): Promise<void> => {
    if (options.providerId !== 'webcontainer' || !projectId) {
      return;
    }

    let recordedProjects = recordedProjectsByBoot.get(boot);

    if (!recordedProjects) {
      recordedProjects = new Set<string>();
      recordedProjectsByBoot.set(boot, recordedProjects);
    }

    if (recordedProjects.has(projectId)) {
      return;
    }

    // Claimed before the request, so two opens of the same project racing each other post once.
    recordedProjects.add(projectId);

    try {
      const send: SessionFetch = options.fetchImpl ?? ((url, init) => fetch(url, init));
      const response = await send(WEBCONTAINER_SESSION_ROUTE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      // Released so the next open of this project in this boot tries again.
      recordedProjects.delete(projectId);
      logger.warn(`Could not record the WebContainer session for ${projectId}: ${(error as Error)?.message}`);
    }
  };
}
