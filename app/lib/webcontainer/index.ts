/**
 * The WebContainer boot module: boots StackBlitz's runtime once per page and hands it to the seam.
 *
 * Only `~/lib/sandbox/index.ts` imports it (dynamically, on a `webcontainer` build), and only it and
 * `~/lib/sandbox/webcontainer-provider.ts` may name `@webcontainer/api` (`sandbox-seam.spec.ts`).
 *
 * Three rules, each from a failure on this path:
 *   - **Every boot rejection is a named failure.** A raw rejection used to reach the open path
 *     unclassified, so the boot screen cleared over an empty workbench. `bootWebContainer` turns each
 *     one into a `SandboxUnavailableError` with one cause (`classifyWebContainerBootFailure`), and a boot
 *     that never answers fails at `WEBCONTAINER_BOOT_DEADLINE_MS`.
 *   - **A failed boot is not cached.** The boot promise is cleared on failure, so the boot screen's
 *     Retry boots again instead of awaiting the same rejection.
 *   - **The inspector goes through the provider's composer** (D4), never `container.setPreviewScript`,
 *     so the agent channel installed later cannot displace it.
 */
import { auth, WebContainer } from '@webcontainer/api';
import { WORK_DIR_NAME } from '~/utils/constants';
import { cleanStackTrace } from '~/utils/stacktrace';
import { suppressesPreviewAlert } from '~/lib/agent-workspace/check-window';
import {
  bootWithinDeadline,
  classifyWebContainerBootFailure,
  setNamedPreviewScript,
} from '~/lib/sandbox/webcontainer-provider';

interface WebContainerContext {
  loaded: boolean;
}

export const webcontainerContext: WebContainerContext = import.meta.hot?.data.webcontainerContext ?? {
  loaded: false,
};

if (import.meta.hot) {
  import.meta.hot.data.webcontainerContext = webcontainerContext;
}

/** The boot in flight or done, or `undefined` before the first boot and after a failed one. */
let bootInFlight: Promise<WebContainer> | undefined = import.meta.hot?.data.webcontainer;

/**
 * Boots the container, or returns the boot already running or done.
 *
 * A rejected boot clears itself, so the next call (the boot screen's Retry) is a fresh attempt.
 *
 * @returns The booted container.
 * @throws {SandboxUnavailableError} A named cause — `browser-unsupported`, `not-isolated`,
 *   `storage-blocked`, `licence-rejected` or `boot-failed` — always retryable.
 */
export function bootWebContainer(): Promise<WebContainer> {
  if (import.meta.env.SSR) {
    return new Promise<WebContainer>(() => {
      // Nothing boots during a server render; a never-settling promise is the honest value.
    });
  }

  if (!bootInFlight) {
    const attempt = bootWithinDeadline(startBoot).catch((error: unknown) => {
      bootInFlight = undefined;
      persistForHotReload(undefined);
      throw classifyWebContainerBootFailure(error, { crossOriginIsolated: self.crossOriginIsolated });
    });

    bootInFlight = attempt;
    persistForHotReload(attempt);
  }

  return bootInFlight;
}

/**
 * The booted container, for the seam (`await boot.webcontainer`).
 *
 * A thenable rather than one stored promise, so every await asks {@link bootWebContainer} — which is
 * what makes a retry after a failed boot boot again instead of re-reading a cached rejection.
 */
export const webcontainer: PromiseLike<WebContainer> = {
  then<TResult1 = WebContainer, TResult2 = never>(
    onFulfilled?: ((value: WebContainer) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return bootWebContainer().then(onFulfilled, onRejected);
  },
};

/**
 * Keeps the boot across a Vite hot reload of this module, so an edit does not boot a second container.
 *
 * @param attempt - The boot to keep, or `undefined` after a failure.
 */
function persistForHotReload(attempt: Promise<WebContainer> | undefined): void {
  if (import.meta.hot) {
    import.meta.hot.data.webcontainer = attempt;
  }
}

/**
 * Runs the licence check (when configured), boots, and installs the preview inspector and error listener.
 *
 * @returns The booted container.
 */
async function startBoot(): Promise<WebContainer> {
  initLicence();

  const container = await WebContainer.boot({
    coep: 'credentialless',
    workdirName: WORK_DIR_NAME,
    forwardPreviewErrors: true, // Enable error forwarding from iframes
  });

  webcontainerContext.loaded = true;

  const response = await fetch('/inspector-script.js');
  await setNamedPreviewScript(container, 'inspector', await response.text());
  await listenForPreviewErrors(container);

  return container;
}

/**
 * Runs `auth.init` once before the boot when this build carries a licence client ID (D7).
 *
 * Unset = an unauthenticated boot (local development). A refused licence throws, and the boot's
 * classifier names it `licence-rejected`.
 *
 * @throws The `auth.init` failure object, or an `Error` naming `need-auth`.
 */
function initLicence(): void {
  const clientId = import.meta.env.VITE_WEBCONTAINER_CLIENT_ID;

  if (!clientId) {
    return;
  }

  const result = auth.init({ clientId, scope: import.meta.env.VITE_WEBCONTAINER_SCOPE ?? '' });

  if (result.status === 'auth-failed') {
    throw result;
  }

  if (result.status === 'need-auth') {
    throw new Error('need-auth: the WebContainer licence requires a sign-in for this site.');
  }
}

/**
 * Raises the preview error banner for uncaught exceptions and unhandled rejections in the preview.
 *
 * The agent channel (`lib/preview/install.ts`) reports the same errors to the agent; the banner
 * de-dupes on the message, so a user sees one banner per error.
 *
 * @param container - The booted container.
 */
async function listenForPreviewErrors(container: WebContainer): Promise<void> {
  const { workbenchStore } = await import('~/lib/stores/workbench');

  container.on('preview-message', (message) => {
    // Handle both uncaught exceptions and unhandled promise rejections
    if (
      (message.type === 'PREVIEW_UNCAUGHT_EXCEPTION' || message.type === 'PREVIEW_UNHANDLED_REJECTION') &&
      !suppressesPreviewAlert(Date.now()) // a game check's own navigation (`check-window.ts`)
    ) {
      const isPromise = message.type === 'PREVIEW_UNHANDLED_REJECTION';
      const title = isPromise ? 'Unhandled Promise Rejection' : 'Uncaught Exception';
      workbenchStore.actionAlert.set({
        type: 'preview',
        title,
        description: 'message' in message ? message.message : 'Unknown error',
        content: `Error occurred at ${message.pathname}${message.search}${message.hash}\nPort: ${message.port}\n\nStack trace:\n${cleanStackTrace(message.stack || '')}`,
        source: 'preview',

        /*
         * Stamped so a later successful load can retire it (`lib/stores/preview-alert.ts`).
         * Without this the alert is permanent, and a transient error — e.g. a module request
         * served the SPA fallback HTML while Vite reloaded after a git sync — leaves an
         * "Ask codewrx.ai" button (a PAID action) sitting next to a working preview.
         */
        raisedAt: Date.now(),
      });
    }
  });
}
