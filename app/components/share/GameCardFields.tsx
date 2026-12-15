/** The fields of a game's card: title, description, repository for remixing, Public or Private (SPEC §4.8). */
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

/** Where a shared game stands in our Gallery, in one sentence (D15). */
export const GALLERY_STATE_SENTENCES: Record<GalleryStatus, string> = {
  none: 'Private. Anyone with the link can play it.',
  pending: 'Your link works now. The public Gallery lists your game after our review.',
  approved: 'In our public Gallery. A new version is reviewed again first.',
  rejected: 'Not accepted into the public Gallery. Share a new version to ask again.',
};

/** One of the two Gallery choices. */
interface VisibilityOption {
  isPublic: boolean;
  label: string;
  explanation: string;
}

/** Private first: a new game starts there (D15). */
const VISIBILITY_OPTIONS: readonly VisibilityOption[] = [
  {
    isPublic: false,
    label: 'Private',
    explanation: 'Only you see it in the Gallery. Anyone with the link can play it.',
  },
  { isPublic: true, label: 'Public', explanation: 'Also shown to everyone in our Gallery, after our team reviews it.' },
];

const REPOSITORY_HINT =
  "Lets other people remix your game: a Remix button in our Gallery and on your game's badge. Anyone can then " +
  'copy all the code in that repository. Leave it empty and nobody can.';

interface VisibilityChoiceProps {
  isPublic: boolean;
  onChange: (isPublic: boolean) => void;

  /** The shared game's state, for the sentence under the choice. Absent for a game that was never shared. */
  galleryStatus?: GalleryStatus;
  disabled?: boolean;
}

/**
 * Public or Private in our Gallery, as two radio cards (D15). The choice decides only whether the public
 * Gallery lists the game, never who may play it.
 */
export function VisibilityChoice({ isPublic, onChange, galleryStatus, disabled }: VisibilityChoiceProps) {
  const name = useId();

  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="mb-1 text-sm text-bolt-elements-textSecondary">In our Gallery</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {VISIBILITY_OPTIONS.map((option) => {
          const isChosen = option.isPublic === isPublic;

          return (
            <label
              key={option.label}
              className={classNames(
                'flex cursor-pointer items-start gap-2 rounded-lg border p-3 transition-colors',
                'focus-within:ring-2 focus-within:ring-purple-500',
                isChosen
                  ? 'border-purple-500 bg-purple-500/5'
                  : 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-2',
              )}
            >
              <input
                type="radio"
                name={name}
                className="mt-0.5 accent-purple-500"
                checked={isChosen}
                onChange={() => onChange(option.isPublic)}
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-bolt-elements-textPrimary">{option.label}</span>
                <span className="text-xs text-bolt-elements-textSecondary">{option.explanation}</span>
              </span>
            </label>
          );
        })}
      </div>
      {galleryStatus && (
        <p className="text-xs text-bolt-elements-textSecondary">{GALLERY_STATE_SENTENCES[galleryStatus]}</p>
      )}
    </fieldset>
  );
}

interface GameCardFieldsProps {
  draft: CardDraft;
  onChange: (change: Partial<CardDraft>) => void;

  titleError?: string;

  /** Why the server refused the repository address. */
  repositoryError?: string;

  /** The repository this project saves to. Offered as a button; the user decides. */
  linkedRepositoryUrl?: string;

  /** The shared game's state in our Gallery. Absent for a game that was never shared. */
  galleryStatus?: GalleryStatus;
  disabled?: boolean;
}

/** The card's fields, with the Gallery choice last. */
export function GameCardFields(props: GameCardFieldsProps) {
  const { draft, onChange, titleError, repositoryError, linkedRepositoryUrl, galleryStatus, disabled } = props;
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
        placeholder="A short blurb for the Gallery"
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
            hint={REPOSITORY_HINT}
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
      <VisibilityChoice
        isPublic={draft.isPublic}
        onChange={(isPublic) => onChange({ isPublic })}
        galleryStatus={galleryStatus}
        disabled={disabled}
      />
    </>
  );
}
