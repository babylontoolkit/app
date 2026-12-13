/**
 * GitHub Sync — the header entry point and dialog (SPEC §4.13). AVAILABLE TO ALL USERS.
 *
 * A sync bridge, not a git client: one linked repo+branch per project, push/pull, and — when the
 * remote has moved — the two-button divergence choice (never a merge). All the git work happens on the
 * server via the Git Data API; this UI just drives it and mounts what a pull returns.
 *
 * Which repository the project lives in is read from its folder (`projectFacts`). Every request goes through
 * `persistence/projects.ts`, which sends that link and writes back the one the server answers with.
 *
 * 🔴 **The client no longer holds or sends the token (§4.5.4b).** This dialog used to read a raw PAT
 * out of the inherited `githubConnectionStore` (localStorage) and put it in the request body on every
 * op. The server now resolves the token itself from its encrypted per-user store, so the browser never
 * sees it. When the server says `reconnect`, we send the user through the platform's OAuth flow rather
 * than asking them to paste a token anywhere.
 *
 * Before a push we take a fresh checkpoint of the current WebContainer files, so what lands in the repo
 * is what is on screen — not whatever the last auto-snapshot happened to capture.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { Dialog, DialogRoot, DialogTitle, DialogDescription, DialogButton } from '~/components/ui/Dialog';
import { projectFacts } from '~/lib/local-project';
import { projectId as projectIdStore } from '~/lib/persistence';
import { db } from '~/lib/persistence/useChatHistory';
import {
  linkProjectToRepo,
  pullFromRepo,
  resolveDivergence,
  saveProjectToRepo,
  type DivergenceChoice,
  type GitOutcomeBase,
} from '~/lib/persistence/projects';
import { workbenchStore } from '~/lib/stores/workbench';
import { applyBranchTree } from '~/lib/persistence/apply-branch-tree';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import { PROVIDER_LABEL, type GitProvider } from '~/lib/persistence/useSaveProject';

/**
 * Hand the user to the platform's OAuth flow, returning them to this exact page afterwards.
 *
 * The connect path is now IN this dialog. Sending the user to "Settings → Connections" to paste a
 * personal access token was the old token model's UI, and that token no longer exists (§4.5.4b) — one
 * button, standard OAuth, back where they started.
 *
 * The dialog also distinguishes three states the old one collapsed into one: still loading (never flash
 * "connect first" at a connected user), the OPERATOR has no OAuth app configured ("not set up on this
 * server" — nothing the user can do), and the USER has not connected (actionable).
 */
function startConnect(provider: GitProvider) {
  const returnTo = `${window.location.pathname}${window.location.search}`;
  window.location.href = `/api/git/connect/${provider}?returnTo=${encodeURIComponent(returnTo)}`;
}

/**
 * ⚠️ **No longer in the header — the dialog is now opened from `GitStatusChip`.**
 *
 * This button was labelled "Sync" to stop it competing with the button then called "Save"; §4.5.4c
 * renamed Save to Sync and handed it that exact word, so the header showed two adjacent buttons with
 * one label and two different verbs. The fix was not a third name — it was noticing that the badge, the
 * provider picker, the push button and this dialog are four controls for ONE question ("where does my
 * game live?"), and giving them one parent. See `GitStatusChip`.
 *
 * Kept exported (hide-don't-delete) so nothing that still imports it breaks; it renders correctly if
 * mounted. Prefer the chip.
 */
export function GitHubSyncButton() {
  const [open, setOpen] = useState(false);
  const activeProjectId = useStore(projectIdStore);

  if (!activeProjectId) {
    return null;
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md border border-bolt-elements-borderColor text-bolt-elements-textPrimary hover:bg-bolt-elements-background-depth-2"
        title="Sync a repository — pull changes, resolve divergence, or link an existing repo"
      >
        <div className="i-ph:git-branch" />
        <span>Repository</span>
      </button>
      {open && <GitHubSyncDialog projectId={activeProjectId} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * 🔴 **`provider` is a REQUIRED-BY-DEFAULT prop, not an assumption (fixed 2026-08-02).**
 *
 * This dialog hardcoded GitHub in three places at once: it posted `op: 'link'` with no `provider` (so
 * the route's legacy `github` default stood), it asked `connections.some(c => c.provider === 'github')`,
 * and it sent a lapsed connection to `startConnect('github')`. That was survivable while the dialog
 * had its own button, and stopped being so when `GitStatusChip` became the only way in: the chip
 * carries a provider radio group that can be set to GitLab and did not pass the choice down. So a user
 * with both providers connected could link a **GitLab** repo, have `github` recorded on the row, and
 * then have every later push resolve the wrong token against the wrong host — silently, since the link
 * itself succeeds.
 *
 * The check that looked like a guard was not one: `c.provider === 'github'` proves the user has a
 * GitHub CONNECTION, not that the repository they typed is on GitHub.
 */
export function GitHubSyncDialog({
  projectId,
  provider = 'github',
  onClose,
}: {
  projectId: string;
  provider?: GitProvider;
  onClose: () => void;
}) {
  const providerLabel = PROVIDER_LABEL[provider];
  const [busy, setBusy] = useState(false);
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [diverged, setDiverged] = useState(false);

  // Only the open project has a Sync button, so its facts are the ones already loaded.
  const facts = useStore(projectFacts);
  const isFolderOpen = facts?.projectId === projectId;
  const gitLink = isFolderOpen ? facts.gitLink : undefined;

  /**
   * Connection state comes from the SERVER now (§4.5.4b), not from `githubConnectionStore` in
   * localStorage — the browser no longer holds the token, so it is no longer the authority on whether
   * one exists. `undefined` = still loading; we must not flash "connect first" at an already-connected
   * user.
   */
  const [connected, setConnected] = useState<boolean | undefined>();
  const [configured, setConfigured] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const connections = await fetch('/api/git/connections')
        .then((r) =>
          r.ok ? (r.json() as Promise<{ configured: string[]; connections: Array<{ provider: string }> }>) : null,
        )
        .catch(() => null);

      if (cancelled) {
        return;
      }

      if (connections) {
        setConfigured(connections.configured.includes(provider));
        setConnected(connections.connections.some((c) => c.provider === provider));
      } else {
        setConnected(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [provider]);

  /** Every failure path funnels through here, so none of them can end in silence. */
  const reportFailure = (result: GitOutcomeBase, fallback: string) => {
    if (result.reconnect) {
      toast.error(`Your ${providerLabel} connection expired. Reconnecting…`);
      startConnect(provider);

      return;
    }

    toast.error(result.message ?? fallback);
  };

  const link = async () => {
    if (!repo.includes('/')) {
      toast.error('Enter the repo as owner/name.');
      return;
    }

    setBusy(true);

    try {
      // `provider` is always said: a GitLab repo recorded as GitHub pushes to the wrong host.
      const result = await linkProjectToRepo(projectId, { repo, branch, provider });

      if (result.ok) {
        toast.success('Linked. You can now push and pull.');
      } else {
        reportFailure(result, 'Could not link the repository.');
      }
    } finally {
      setBusy(false);
    }
  };

  /** Push what is on screen. The files travel in the request body: the browser holds the only copy. */
  const push = async () => {
    setBusy(true);

    try {
      const files = await workbenchStore.serializeFiles();
      const result = await saveProjectToRepo(projectId, { files, provider });

      if (result.ok) {
        toast.success(`Saved to ${providerLabel}.`);
        setDiverged(false);
      } else if (result.divergence) {
        setDiverged(true);
      } else {
        reportFailure(result, `Could not sync to ${providerLabel}.`);
      }
    } finally {
      setBusy(false);
    }
  };

  /**
   * Put the repository's files in the project, through the one apply path every tree replacement uses (§4.13a
   * T18): strict checkpoint first, then the restore, the reinstall and the narration.
   *
   * 🔴 CLOSE THE DIALOG FIRST, OR THE NARRATION NARRATES TO NOBODY. This dialog's overlay is far above
   * `WorkspaceSplash`, which tells the user what those 30 seconds are for. Nothing is left to decide here: the
   * server has already returned the tree.
   */
  const applyPulledFiles = async (files: SerializedFileMap) => {
    onClose();

    const applied = await applyBranchTree({
      projectId,
      files,
      branch: gitLink?.branch ?? 'the linked branch',
      operation: 'pull',
      db,
    });

    if (!applied.ok) {
      // The dialog is gone, so this toast is the whole report. It names the operation and stays.
      toast.error(applied.reason, { autoClose: false });

      return;
    }

    toast.success(`Updated from ${providerLabel}.`);
  };

  /** Bring the repository's version down. */
  const pull = async () => {
    setBusy(true);

    try {
      const result = await pullFromRepo(projectId);

      if (result.ok && result.files) {
        await applyPulledFiles(result.files);
      } else {
        reportFailure(result, `Could not sync with ${providerLabel}.`);
      }
    } finally {
      setBusy(false);
    }
  };

  /** Answer a divergence. Pushing to a new branch sends the local work; pulling sends nothing. */
  const resolve = async (choice: DivergenceChoice) => {
    setBusy(true);

    try {
      const files = choice === 'push-to-new-branch' ? await workbenchStore.serializeFiles() : undefined;
      const result = await resolveDivergence(projectId, choice, { files });

      if (result.ok && result.files) {
        await applyPulledFiles(result.files);
      } else if (result.ok && result.branch) {
        toast.success(`Saved your changes to a new branch: ${result.branch}`);
        setDiverged(false);
      } else {
        reportFailure(result, `Could not sync with ${providerLabel}.`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogRoot open onOpenChange={(o) => !o && onClose()}>
      <Dialog className="!max-w-lg !w-[90vw]" onClose={onClose}>
        <div className="p-6 flex flex-col gap-4">
          <div>
            <DialogTitle>{providerLabel} Sync</DialogTitle>
            <DialogDescription>
              Keep this project in a {providerLabel} repo. Push your changes up, or pull changes you made locally.
            </DialogDescription>
          </div>

          {connected === undefined ? (
            <div className="rounded-lg border border-bolt-elements-borderColor p-3 text-sm text-bolt-elements-textSecondary">
              Checking your {providerLabel} connection…
            </div>
          ) : !configured ? (
            <div className="rounded-lg border border-bolt-elements-borderColor p-3 text-sm text-bolt-elements-textSecondary">
              Saving to {providerLabel} is not set up on this server yet.
            </div>
          ) : !connected ? (
            <div className="flex flex-col gap-3">
              <div className="rounded-lg border border-bolt-elements-borderColor p-3 text-sm text-bolt-elements-textSecondary">
                Connect your {providerLabel} account to keep this project safe in your own repository. You stay the
                owner — we only ever write to the repo you choose.
              </div>
              {/*
               * 🔴 `provider`, never a literal. This button was `startConnect('github')` while the copy
               * above it and the reconnect path both followed the chosen provider — so a user in GitLab
               * mode with no GitLab connection was sent to authorise GITHUB, came back still
               * unconnected, and was shown the same screen again. A loop with no error anywhere.
               */}
              <DialogButton type="primary" onClick={() => startConnect(provider)}>
                Connect {providerLabel}
              </DialogButton>
            </div>
          ) : !isFolderOpen ? (
            <div className="rounded-lg border border-bolt-elements-borderColor p-3 text-sm text-bolt-elements-textSecondary">
              Your project folder is not open, so where this project is saved could not be read. Connect your projects
              folder and try again.
            </div>
          ) : !gitLink ? (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-sm text-bolt-elements-textSecondary">
                Repository (owner/name)
                <input
                  className="px-3 py-2 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                  placeholder="my-org/my-game"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm text-bolt-elements-textSecondary">
                Branch
                <input
                  className="px-3 py-2 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                />
              </label>
              <div className="flex justify-end">
                <DialogButton type="primary" onClick={link} disabled={busy}>
                  {busy ? 'Linking…' : 'Link repository'}
                </DialogButton>
              </div>
            </div>
          ) : diverged ? (
            <div className="flex flex-col gap-3">
              <div className="rounded-lg border border-yellow-500/40 bg-yellow-500/5 p-3 text-sm text-yellow-600 dark:text-yellow-400">
                The repo has changed since you last synced. Choose how to resolve — we never merge automatically.
              </div>
              <div className="flex flex-col gap-2">
                <DialogButton type="secondary" onClick={() => resolve('pull-overwrite')} disabled={busy}>
                  Pull (overwrite this project — a checkpoint is saved first)
                </DialogButton>
                <DialogButton type="secondary" onClick={() => resolve('push-to-new-branch')} disabled={busy}>
                  Push my changes to a new branch instead
                </DialogButton>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="text-sm text-bolt-elements-textSecondary">
                Linked to <span className="text-bolt-elements-textPrimary font-medium">{gitLink.repository}</span> (
                {gitLink.branch}).
              </div>
              <div className="flex gap-2 justify-end">
                <DialogButton type="secondary" onClick={pull} disabled={busy}>
                  {busy ? 'Working…' : `Sync from ${providerLabel}`}
                </DialogButton>
                <DialogButton type="primary" onClick={push} disabled={busy}>
                  {busy ? 'Working…' : `Push to ${providerLabel}`}
                </DialogButton>
              </div>
            </div>
          )}
        </div>
      </Dialog>
    </DialogRoot>
  );
}
