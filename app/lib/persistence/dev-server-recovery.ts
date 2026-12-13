/**
 * Brings the preview back after its dev server stops answering (`spec/sandbox-nodepod.md`).
 *
 * A dev server can close its port while its command keeps running: Vite does that when it restarts for
 * a changed `.env` and the restart never finishes. The terminal then looks healthy, the preview is
 * empty, and nothing started it again until the project was reopened.
 *
 * The clock, the state of the workspace and the actions are passed in, as in `ensure-runnable.ts`:
 * `useChatHistory` supplies the real ones. This module imports none of them, so the game check can use
 * it too.
 */

/** How long a stopped server may take to come back by itself. Vite's own restart takes well under a second. */
export const RECOVERY_GRACE_MS = 10_000;

/** How often a stopped server is looked at again. */
export const RECOVERY_POLL_MS = 1_000;

/** How many restarts are allowed within {@link RESTART_WINDOW_MS} before the user is asked to step in. */
export const MAX_RESTARTS = 2;

/** The period the restarts are counted over. */
export const RESTART_WINDOW_MS = 5 * 60_000;

/** What the user is told when a restart begins. */
export const RECOVERY_MESSAGE = 'The preview stopped, so we are starting it again.';

/** What the user is told, once, when the restarts are used up. */
export const RECOVERY_GAVE_UP_MESSAGE =
  'The preview keeps stopping. To start it, press Ctrl+C in the terminal and run npm run dev.';

export interface DevServerRecoveryDeps {
  /** The project that is open, or undefined when there is none. */
  openProject: () => string | undefined;

  /** Calls the listener with the ports that serve now, and again whenever one opens or closes. */
  onPortsChange: (listener: (ports: number[]) => void) => () => void;

  /** Which command is running in the project's terminal, or undefined while it waits at its prompt. */
  runningCommand: () => string | undefined;

  /** Is something else already installing, starting or replacing the project? */
  workspaceBusy: () => boolean;

  /** Installs what is missing and starts the project's dev server again. */
  restart: (projectId: string) => Promise<unknown>;

  /** Tells the user one short message. */
  announce: (message: string) => void;

  /** Calls `tick` repeatedly until the returned function is called. */
  repeat: (tick: () => void, everyMs: number) => () => void;

  now: () => number;
}

export interface DevServerRecovery {
  /**
   * Starts the stopped server at once instead of waiting for it to come back.
   * @returns True when the preview can be expected back, because a restart began or one is under way.
   */
  recoverNow: () => boolean;

  /** Ends the watch. Nothing is restarted or announced after this. */
  stop: () => void;
}

/** The dev server being watched: the first port its command opened. */
interface WatchedServer {
  projectId: string;
  command: string;
  port: number;
}

/**
 * Watches the open project's dev server and starts it again when it stops answering.
 *
 * Only the same command still running counts as a fault. A command that ended, Ctrl-C, or another
 * command started in its place are the user's or the platform's own doing and are left alone.
 * @param deps - The clock, the workspace's state and the actions.
 * @returns The running watch.
 */
export function watchDevServer(deps: DevServerRecoveryDeps): DevServerRecovery {
  let knownPorts: number[] = [];
  let server: WatchedServer | undefined;
  let stoppedAt: number | undefined;
  let stopRepeating: (() => void) | undefined;
  let restarting = false;
  let restartTimes: number[] = [];

  const endWait = () => {
    stopRepeating?.();
    stopRepeating = undefined;
    stoppedAt = undefined;
  };

  /** Whether the stopped server is still the open project's, with its command still running. */
  const isStillOurs = () =>
    server !== undefined && deps.openProject() === server.projectId && deps.runningCommand() === server.command;

  /** Starts the server again, or says so when it has been tried too often. Returns whether it started one. */
  const restartOrGiveUp = (projectId: string): boolean => {
    endWait();
    server = undefined;

    const now = deps.now();
    restartTimes = restartTimes.filter((startedAt) => now - startedAt < RESTART_WINDOW_MS);

    if (restartTimes.length >= MAX_RESTARTS) {
      deps.announce(RECOVERY_GAVE_UP_MESSAGE);
      return false;
    }

    restartTimes.push(now);
    restarting = true;
    deps.announce(RECOVERY_MESSAGE);

    // A restart that fails has already told the user why (`ensure-runnable.ts`).
    void deps
      .restart(projectId)
      .catch(() => undefined)
      .finally(() => {
        restarting = false;
      });

    return true;
  };

  const lookAgain = () => {
    if (stoppedAt === undefined || !server || !isStillOurs()) {
      endWait();
      return;
    }

    if (deps.now() - stoppedAt >= RECOVERY_GRACE_MS && !deps.workspaceBusy()) {
      restartOrGiveUp(server.projectId);
    }
  };

  const stopListening = deps.onPortsChange((ports) => {
    if (ports.length === 0 && !server) {
      knownPorts = [];
      return;
    }

    const openedPort = ports.find((port) => !knownPorts.includes(port));
    const isServing = server !== undefined && ports.includes(server.port);
    const projectId = deps.openProject();
    const command = deps.runningCommand();
    knownPorts = [...ports];

    if (projectId && command && command !== server?.command && (isServing || openedPort !== undefined)) {
      endWait();
      server = { projectId, command, port: isServing && server ? server.port : (openedPort as number) };
    } else if (isServing) {
      endWait();
    } else if (server && stoppedAt === undefined) {
      stoppedAt = deps.now();
      stopRepeating = deps.repeat(lookAgain, RECOVERY_POLL_MS);
    }
  });

  return {
    recoverNow() {
      if (restarting || deps.workspaceBusy()) {
        return true;
      }

      return server !== undefined && stoppedAt !== undefined && isStillOurs() && restartOrGiveUp(server.projectId);
    },

    stop() {
      stopListening();
      endWait();
      server = undefined;
    },
  };
}

/** The watch over the project that is open now. */
let activeRecovery: DevServerRecovery | undefined;

/**
 * Replaces the watch over the open project. Passing nothing ends it.
 * @param recovery - The new watch, or undefined when no project is open.
 */
export function setActiveRecovery(recovery: DevServerRecovery | undefined): void {
  activeRecovery?.stop();
  activeRecovery = recovery;
}

/**
 * Starts the open project's stopped dev server at once.
 * @returns True when the preview can be expected back; false when there is nothing to wait for.
 */
export function recoverPreviewNow(): boolean {
  return activeRecovery?.recoverNow() ?? false;
}

let packageCommandsRunning = 0;

/**
 * Runs a command that changes the installed packages, with {@link isPackageCommandRunning} true for
 * its duration, so a recovery does not install at the same time.
 * @param work - Runs the command.
 * @returns What `work` returned.
 */
export async function withPackageCommand<Result>(work: () => Promise<Result>): Promise<Result> {
  packageCommandsRunning += 1;

  try {
    return await work();
  } finally {
    packageCommandsRunning -= 1;
  }
}

/** Is the AI installing or removing packages right now? */
export function isPackageCommandRunning(): boolean {
  return packageCommandsRunning > 0;
}
