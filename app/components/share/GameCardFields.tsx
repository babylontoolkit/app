/** The fields of a game's card: title, description, repository for remixing, gallery (SPEC §4.8). */
import { useId, type ReactNode } from 'react';
import { classNames } from '~/utils/classNames';
import { MAX_GAME_DESCRIPTION_LENGTH, MAX_GAME_TITLE_LENGTH, type GalleryStatus } from '~/types/published-game';
import type { CardDraft } from './game-card-form';

const INPUT =
  'w-full px-3 py-2 rounded-lg border bg-bolt-elements-background-depth-2 text-sm text-bolt-elements-textPrimary ' +
  'placeholder:text-bolt-elements-textTertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500';

interface TextFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  type?: 'text' | 'url';

  /** Shown under the field, in place of `hint`, and read out with it. */
  error?: string;
  hint?: ReactNode;
  disabled?: boolean;
}

function TextField({ label, value, onChange, error, hint, ...input }: TextFieldProps) {
  const id = useId();
  const noteId = `${id}-note`;

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm text-bolt-elements-textSecondary">
        {label}
      </label>
      <input
        id={id}
        className={classNames(INPUT, error ? 'border-red-500' : 'border-bolt-elements-borderColor')}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={error || hint ? noteId : undefined}
        {...input}
      />
      {error && (
        <p id={noteId} role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {!error && hint && (
        <p id={noteId} className="text-xs text-bolt-elements-textSecondary">
          {hint}
        </p>
      )}
    </div>
  );
}

const GALLERY_NOTES: Record<GalleryStatus, string | undefined> = {
  none: undefined,
  pending: 'Waiting for a review.',
  approved: 'In the gallery. A new version, title or description is reviewed again first.',
  rejected: 'Not added after the last review. Tick the box to ask again.',
};

interface GameCardFieldsProps {
  draft: CardDraft;
  onChange: (change: Partial<CardDraft>) => void;

  titleError?: string;

  /** Why the server refused the repository address. */
  repositoryError?: string;

  /** The repository this project saves to. Offered as a button; the user decides. */
  linkedRepositoryUrl?: string;
  galleryStatus?: GalleryStatus;
  disabled?: boolean;
}

export function GameCardFields(props: GameCardFieldsProps) {
  const { draft, onChange, titleError, repositoryError, linkedRepositoryUrl, galleryStatus = 'none', disabled } = props;
  const galleryNote = GALLERY_NOTES[galleryStatus];
  const canOfferLinked = linkedRepositoryUrl && draft.repositoryUrl.trim() !== linkedRepositoryUrl;

  return (
    <>
      <TextField
        label="Title"
        value={draft.title}
        onChange={(title) => onChange({ title })}
        placeholder="My awesome game"
        maxLength={MAX_GAME_TITLE_LENGTH}
        error={titleError}
        disabled={disabled}
      />
      <TextField
        label="Description (optional)"
        value={draft.description}
        onChange={(description) => onChange({ description })}
        placeholder="A short blurb for the play page"
        maxLength={MAX_GAME_DESCRIPTION_LENGTH}
        disabled={disabled}
      />
      <div className="flex flex-col items-start gap-1">
        <div className="w-full">
          <TextField
            label="Public repository for remixing (optional)"
            type="url"
            value={draft.repositoryUrl}
            onChange={(repositoryUrl) => onChange({ repositoryUrl })}
            placeholder="https://github.com/you/your-game"
            error={repositoryError}
            hint="Adds a Remix button to your game. Anyone can then copy all the code in that repository. Leave it empty and nobody can."
            disabled={disabled}
          />
        </div>
        {canOfferLinked && (
          <button
            type="button"
            className="max-w-full truncate rounded bg-transparent text-xs font-medium text-purple-600 dark:text-purple-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500"
            onClick={() => onChange({ repositoryUrl: linkedRepositoryUrl })}
            disabled={disabled}
          >
            Use this project&apos;s repository: {linkedRepositoryUrl.replace('https://', '')}
          </button>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <label className="flex items-center gap-2 text-sm text-bolt-elements-textSecondary">
          <input
            type="checkbox"
            checked={draft.inGallery}
            onChange={(event) => onChange({ inGallery: event.target.checked })}
            disabled={disabled}
          />
          Show it in the public gallery (our team reviews it first)
        </label>
        {galleryNote && <p className="pl-5 text-xs text-bolt-elements-textSecondary">{galleryNote}</p>}
      </div>
    </>
  );
}
