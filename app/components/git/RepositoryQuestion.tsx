/**
 * The question in front of every project made from a link: which repository, and where its files will go
 * (SPEC §4.8, §4.13). Used by `/remix/:shareId` and `/git?url=`.
 *
 * A link must never create a project by itself, so the page that opens only asks. Nothing starts until
 * `onConfirm`, and the click behind it is also what the browser needs before it opens the projects folder.
 */
import { useStore } from '@nanostores/react';
import { useEffect, useState, type ReactNode } from 'react';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '~/components/projects/control-styles';
import { UnsupportedBrowserNotice } from '~/components/projects/UnsupportedBrowserNotice';
import { localProjectState, openProjectsFolder, type LocalProjectState } from '~/lib/local-project';
import { slugForFolder } from '~/lib/local-project/dir-name';
import { INTENT_PHRASES, type WorkspaceIntent } from '~/lib/local-project/folder-gate';
import { findFreeFolderName } from '~/lib/local-project/fsa-store';

export interface RepositoryQuestionProps {
  intent: WorkspaceIntent;

  /** The small line above the name, e.g. "Remix this game". */
  heading: string;

  /** What the project will be called; its folder is named after it. */
  projectName: string;
  description?: string;

  /** As the user will recognise it. It may come straight from a link, so it can be anything. */
  repositoryUrl: string;

  /** What happens to the files, and what it costs. */
  note: string;

  /** Why the last attempt made nothing. */
  problem?: { title: string; message: string };
  confirmLabel: string;
  onConfirm: () => void;

  /** The way out: where it goes, and what it says. */
  cancel: { href: string; label: string };
}

/**
 * The folder the project will really get, with a number when the name is in use.
 * @returns `undefined` while the projects folder cannot be read, or has not answered yet.
 */
function useFreeFolderName(folder: LocalProjectState, projectName: string): string | undefined {
  const [freeName, setFreeName] = useState<string>();
  const openFolderName = folder.kind === 'connected' ? folder.folderName : undefined;

  useEffect(() => {
    let isCurrent = true;

    const lookUp = async (): Promise<void> => {
      const projectsFolder = await openProjectsFolder();
      const name = projectsFolder && (await findFreeFolderName(projectsFolder, projectName));

      if (isCurrent) {
        setFreeName(name);
      }
    };

    setFreeName(undefined);

    if (openFolderName) {
      // Without an answer the question says what happens when the name is taken, which is true either way.
      lookUp().catch(() => undefined);
    }

    return () => {
      isCurrent = false;
    };
  }, [openFolderName, projectName]);

  return freeName;
}

/** Where the project will go. It never reads as if a folder that is already there would be written to. */
function destinationOf(folder: LocalProjectState, projectName: string, freeName: string | undefined): string {
  const wantedName = slugForFolder(projectName);

  if (folder.kind !== 'connected' && folder.kind !== 'needs-permission') {
    return `${wantedName} in your projects folder, which you choose next. If that name is taken, a number is added.`;
  }

  return freeName
    ? `${folder.folderName}/${freeName}`
    : `${folder.folderName}/${wantedName}. If that name is taken, a number is added.`;
}

export function RepositoryQuestion({
  intent,
  heading,
  projectName,
  description,
  repositoryUrl,
  note,
  problem,
  confirmLabel,
  onConfirm,
  cancel,
}: RepositoryQuestionProps) {
  const folder = useStore(localProjectState);
  const freeName = useFreeFolderName(folder, projectName);

  if (folder.kind === 'unavailable') {
    return <UnsupportedBrowserNotice goal={INTENT_PHRASES[intent]} />;
  }

  return (
    <section className="w-full max-w-lg rounded-xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-6">
      <p className="text-sm text-bolt-elements-textSecondary">{heading}</p>
      <h1 className="mt-1 text-xl font-semibold text-bolt-elements-textPrimary break-words">{projectName}</h1>
      {description && <p className="mt-2 text-sm text-bolt-elements-textSecondary break-words">{description}</p>}
      <dl className="mt-5 flex flex-col gap-3 text-sm">
        <Fact label="Copied from">
          <RepositoryAddress address={repositoryUrl} />
        </Fact>
        <Fact label="Saved to">{destinationOf(folder, projectName, freeName)}</Fact>
      </dl>
      <p className="mt-5 text-sm leading-relaxed text-bolt-elements-textSecondary">{note}</p>
      {problem && (
        <div role="alert" className="mt-5 rounded-lg border border-bolt-elements-borderColor p-4 text-sm">
          <h2 className="font-medium text-bolt-elements-textPrimary">{problem.title}</h2>
          <p className="mt-1 text-bolt-elements-textSecondary">{problem.message}</p>
        </div>
      )}
      <div className="mt-6 flex flex-wrap gap-2">
        <button type="button" onClick={onConfirm} className={PRIMARY_BUTTON}>
          {confirmLabel}
        </button>
        <a href={cancel.href} className={SECONDARY_BUTTON}>
          {cancel.label}
        </a>
      </div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-bolt-elements-textSecondary">{label}</dt>
      <dd className="mt-0.5 text-bolt-elements-textPrimary break-words">{children}</dd>
    </div>
  );
}

/** A link only for a web address: `javascript:` in a crafted link must stay text. */
function RepositoryAddress({ address }: { address: string }) {
  if (!/^https?:\/\//i.test(address)) {
    return <span className="break-all">{address}</span>;
  }

  return (
    <a
      href={address}
      target="_blank"
      rel="noopener noreferrer"
      className="text-bolt-elements-item-contentAccent hover:underline break-all"
    >
      {address}
    </a>
  );
}
