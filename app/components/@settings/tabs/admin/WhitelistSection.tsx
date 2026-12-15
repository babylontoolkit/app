/**
 * The closed beta in Settings → Admin (`closed-beta-whitelist` plan T3, SPEC §4.10, §4.5.3).
 *
 * One switch and one list. With the switch on, only the people on the list (and admins) can create an
 * account, build and buy credits; with it off, anyone can. Every change is saved at once by
 * `/api/admin/whitelist` and applies without a restart. Entries from `WHITELIST_EMAILS` are shown as
 * "Set in server config" and cannot be removed here — they live in the deploy's settings.
 *
 * Two views (owner, 2026-12-14: the list "is pushing down all the other admin features"). The Admin tab
 * shows a compact card — the switch, how many entries, the last change and **Manage invite list** — and
 * the list itself, with the paste box and the filter, opens as its own view of the Admin tab
 * (`InviteListView`, mounted by `AdminTab` in place of the other sections) with a way back. A list of
 * thousands then costs the Admin page one line.
 *
 * Turning the switch OFF asks first, because it opens sign-up to everyone. A refused change shows the
 * server's own sentence and keeps what was typed, so a long paste with one typo is fixed, not retyped.
 * No timers and no animation loop: a settings panel only renders when something changes.
 */
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ConfirmationDialog } from '~/components/ui/Dialog';
import { Switch } from '~/components/ui/Switch';
import { classNames } from '~/utils/classNames';
import { ask, EmptyNote, FIELD, ROW, ROW_BUTTON, ROW_BUTTON_TONES, RowButton, SectionTitle } from './admin-ui';

/** The admin route this section reads and changes. */
const WHITELIST_URL = '/api/admin/whitelist';

/** Above this many entries the list gets a filter box, so one address can be found without scrolling. */
const FILTER_THRESHOLD = 20;

const PASTE_FIELD_ID = 'whitelist-paste';
const PASTE_HINT_ID = 'whitelist-paste-hint';
const FILTER_FIELD_ID = 'whitelist-filter';

/** What the current switch position means, in the words the owner reads next to it. */
const POSITION_SENTENCES = {
  on: 'Only people on this list (and admins) can create an account, build and buy credits.',
  off: 'Anyone can sign up, build and buy credits.',
};

/**
 * The closed beta as `/api/admin/whitelist` sends it. Declared here because a component may not import
 * anything of the server; it mirrors `WhitelistOverview` in `~/lib/.server/access/whitelist-store`.
 */
export interface WhitelistView {
  enabled: boolean;

  /** Entries managed in this panel: lowercase emails and `@domain` entries. */
  emails: string[];

  /** Entries from `WHITELIST_EMAILS`: always allowed, read-only here. */
  pinnedEmails: string[];

  /** ISO time of the last saved change, or null when the panel has never saved. */
  updatedAt: string | null;

  /** The admin who made the last change, or null when the panel has never saved. */
  updatedBy: string | null;
}

/** One change the route accepts. */
type WhitelistChange =
  | { intent: 'set-enabled'; enabled: boolean }
  | { intent: 'add'; text: string }
  | { intent: 'remove'; entry: string };

/** One row of the list: an entry and whether it comes from the server config. */
interface ListedEntry {
  entry: string;
  isPinned: boolean;
}

/**
 * Sends one change and answers with the saved state.
 * @throws A sentence for the person at the screen (the server's own, when it sent one).
 */
function sendChange(change: WhitelistChange): Promise<WhitelistView> {
  return ask<WhitelistView>(WHITELIST_URL, change);
}

/** Reads the error sentence `ask` threw. */
function problemText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

/** What a view of the closed beta needs: the saved state, why it could not load, and a way to change it. */
interface WhitelistController {
  whitelist: WhitelistView | undefined;
  loadProblem: string | undefined;

  /** The last refused switch or remove change, in the server's words. */
  changeProblem: string | undefined;

  /** Replaces the state with one the server answered (after an add). */
  setWhitelist: (whitelist: WhitelistView) => void;

  /** Saves a switch or remove change; a refusal sets `changeProblem` and changes nothing on screen. */
  applyChange: (change: WhitelistChange) => Promise<void>;
}

/**
 * Loads the closed beta once per view and keeps it in step with every change. Each view loads its own copy,
 * so coming back from the list shows the count the server has now.
 */
function useWhitelist(): WhitelistController {
  const [whitelist, setWhitelist] = useState<WhitelistView>();
  const [loadProblem, setLoadProblem] = useState<string>();
  const [changeProblem, setChangeProblem] = useState<string>();

  useEffect(() => {
    ask<WhitelistView>(WHITELIST_URL)
      .then(setWhitelist)
      .catch((error: unknown) => setLoadProblem(problemText(error)));
  }, []);

  const applyChange = async (change: WhitelistChange): Promise<void> => {
    setChangeProblem(undefined);

    try {
      setWhitelist(await sendChange(change));
    } catch (error) {
      setChangeProblem(problemText(error));
    }
  };

  return { whitelist, loadProblem, changeProblem, setWhitelist, applyChange };
}

/** "3 entries on the list", worded for one or many. */
function describeCount(count: number): string {
  return `${count} ${count === 1 ? 'entry' : 'entries'} on the list`;
}

/**
 * The Closed beta card on the Admin tab: the switch, how big the list is, and the way into it. The list
 * itself is never drawn here, so its length never pushes the rest of the Admin tab down.
 */
export function WhitelistSection({ onManageList }: { onManageList: () => void }) {
  const { whitelist, loadProblem, changeProblem, applyChange } = useWhitelist();

  return (
    <section>
      <SectionTitle>Closed beta</SectionTitle>
      {loadProblem && <Problem>{loadProblem}</Problem>}
      {!whitelist && !loadProblem && <EmptyNote>Loading…</EmptyNote>}
      {whitelist && (
        <div className="mt-2 flex flex-col gap-3">
          <BetaSwitch
            isEnabled={whitelist.enabled}
            onChange={(enabled) => applyChange({ intent: 'set-enabled', enabled })}
          />
          {changeProblem && <Problem>{changeProblem}</Problem>}
          <ListSummary whitelist={whitelist} onManageList={onManageList} />
          <LastChange whitelist={whitelist} />
        </div>
      )}
    </section>
  );
}

/** One line for the whole list: how many entries, how many come from the server config, and the way in. */
function ListSummary({ whitelist, onManageList }: { whitelist: WhitelistView; onManageList: () => void }) {
  const listed = toListedEntries(whitelist);
  const pinnedCount = listed.filter((row) => row.isPinned).length;

  return (
    <div className={classNames(ROW, 'justify-between')}>
      <span className="flex flex-col">
        <span className="text-sm text-bolt-elements-textPrimary" data-testid="whitelist-count">
          {listed.length === 0 ? 'Nobody is on the list yet' : describeCount(listed.length)}
        </span>
        {pinnedCount > 0 && <span className="text-xs">{pinnedCount} set in server config</span>}
      </span>
      <button
        type="button"
        onClick={onManageList}
        className={classNames(ROW_BUTTON, ROW_BUTTON_TONES.plain, 'flex items-center gap-1')}
      >
        Manage invite list
        <span className="i-ph:caret-right w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * The invite list as its own view of the Admin tab: the paste box, the filter and every entry, with a way
 * back. The switch stays on the card; this view only says which position it is in.
 */
export function InviteListView({ onBack }: { onBack: () => void }) {
  const { whitelist, loadProblem, changeProblem, setWhitelist, applyChange } = useWhitelist();

  return (
    <section className="flex flex-col gap-3 p-1">
      <button
        type="button"
        onClick={onBack}
        className={classNames(ROW_BUTTON, ROW_BUTTON_TONES.plain, 'self-start flex items-center gap-1')}
      >
        <span className="i-ph:arrow-left w-3.5 h-3.5" aria-hidden="true" />
        Back to Admin
      </button>
      <SectionTitle>Closed beta · invite list</SectionTitle>
      {loadProblem && <Problem>{loadProblem}</Problem>}
      {!whitelist && !loadProblem && <EmptyNote>Loading…</EmptyNote>}
      {whitelist && (
        <>
          <p className="text-xs text-bolt-elements-textSecondary">
            {whitelist.enabled ? 'Closed beta is on. ' : 'Closed beta is off. '}
            {whitelist.enabled ? POSITION_SENTENCES.on : POSITION_SENTENCES.off}
          </p>
          <AddEntriesForm onAdded={setWhitelist} />
          {changeProblem && <Problem>{changeProblem}</Problem>}
          <EntryList whitelist={whitelist} onRemove={(entry) => applyChange({ intent: 'remove', entry })} />
          <LastChange whitelist={whitelist} />
        </>
      )}
    </section>
  );
}

/** A refusal or failure, in the server's words. */
function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
      {children}
    </p>
  );
}

interface BetaSwitchProps {
  isEnabled: boolean;

  /** Saves the new position. Resolves when the save has settled, refused or not. */
  onChange: (enabled: boolean) => Promise<void>;
}

/**
 * The on/off switch with the sentence for its position. Turning it off waits for a confirmation, because
 * it opens sign-up to everyone; turning it on saves at once.
 */
function BetaSwitch({ isEnabled, onChange }: BetaSwitchProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirmingOff, setIsConfirmingOff] = useState(false);

  const save = async (enabled: boolean): Promise<void> => {
    setIsSaving(true);
    await onChange(enabled);
    setIsSaving(false);
  };

  const requestChange = (enabled: boolean): void => {
    if (isSaving) {
      return;
    }

    if (!enabled) {
      setIsConfirmingOff(true);
      return;
    }

    void save(true);
  };

  const confirmOff = (): void => {
    setIsConfirmingOff(false);
    void save(false);
  };

  return (
    <div className={ROW}>
      <label className="flex flex-1 items-center gap-3 cursor-pointer">
        <Switch checked={isEnabled} onCheckedChange={requestChange} />
        <span className="flex flex-col">
          <span className="text-sm text-bolt-elements-textPrimary">
            {isEnabled ? 'Closed beta is on' : 'Closed beta is off'}
          </span>
          <span className="text-xs">{isEnabled ? POSITION_SENTENCES.on : POSITION_SENTENCES.off}</span>
        </span>
      </label>
      {isSaving && <span className="text-xs">Saving…</span>}
      <ConfirmationDialog
        isOpen={isConfirmingOff}
        onClose={() => setIsConfirmingOff(false)}
        onConfirm={confirmOff}
        title="Open sign-up to everyone?"
        description="Turning the closed beta off lets anyone sign up, build and buy credits. The list is kept, so you can turn it back on at any time."
        confirmLabel="Turn off"
        variant="destructive"
      />
    </div>
  );
}

/** The paste box: one or many emails or `@domain` entries, separated by commas, spaces or new lines. */
function AddEntriesForm({ onAdded }: { onAdded: (whitelist: WhitelistView) => void }) {
  const [text, setText] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [problem, setProblem] = useState<string>();

  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setProblem(undefined);
    setIsAdding(true);

    try {
      onAdded(await sendChange({ intent: 'add', text }));
      setText('');
    } catch (error) {
      // The text stays in the box, so the named entries can be fixed in place.
      setProblem(problemText(error));
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <form className="flex flex-col gap-1" onSubmit={(event) => void add(event)}>
      <label htmlFor={PASTE_FIELD_ID} className="text-xs text-bolt-elements-textSecondary">
        Add people
      </label>
      <div className="flex gap-2 items-start">
        <textarea
          id={PASTE_FIELD_ID}
          aria-describedby={PASTE_HINT_ID}
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={2}
          placeholder="ada@studio.com, @studio.com"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          className={classNames(FIELD, 'resize-y')}
        />
        <button
          type="submit"
          disabled={isAdding || text.trim() === ''}
          className={classNames(ROW_BUTTON, ROW_BUTTON_TONES.good)}
        >
          {isAdding ? 'Adding…' : 'Add'}
        </button>
      </div>
      <p id={PASTE_HINT_ID} className="text-xs text-bolt-elements-textTertiary">
        Paste one or many emails, or @domain to let a whole company in. Separate them with commas, spaces or new lines.
      </p>
      {problem && <Problem>{problem}</Problem>}
    </form>
  );
}

/**
 * Every entry in force, alphabetically: server-config entries first, labelled and without a remove button.
 * An entry that is in both lists is shown once, as the config entry, since removing the panel copy would
 * not take it off the list.
 */
function toListedEntries(whitelist: WhitelistView): ListedEntry[] {
  const pinned = new Set(whitelist.pinnedEmails);
  const pinnedRows = [...pinned].sort().map((entry) => ({ entry, isPinned: true }));
  const panelRows = whitelist.emails
    .filter((entry) => !pinned.has(entry))
    .sort()
    .map((entry) => ({ entry, isPinned: false }));

  return [...pinnedRows, ...panelRows];
}

interface EntryListProps {
  whitelist: WhitelistView;

  /** Removes one panel entry. Resolves when the save has settled. */
  onRemove: (entry: string) => Promise<void>;
}

/** The list with its count, a remove button per panel entry, and a filter box once it is long. */
function EntryList({ whitelist, onRemove }: EntryListProps) {
  const [filter, setFilter] = useState('');
  const listed = useMemo(() => toListedEntries(whitelist), [whitelist]);
  const isFilterShown = listed.length > FILTER_THRESHOLD;
  const needle = isFilterShown ? filter.trim().toLowerCase() : '';
  const shown = needle === '' ? listed : listed.filter((row) => row.entry.includes(needle));
  const countText = describeCount(listed.length);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-bolt-elements-textSecondary" data-testid="whitelist-count">
          {countText}
        </span>
        {isFilterShown && (
          <>
            <label htmlFor={FILTER_FIELD_ID} className="sr-only">
              Filter the list
            </label>
            <input
              id={FILTER_FIELD_ID}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              className={classNames(FIELD, 'max-w-xs')}
            />
          </>
        )}
      </div>
      {listed.length === 0 && <EmptyNote>Nobody is on the list yet.</EmptyNote>}
      {listed.length > 0 && shown.length === 0 && <EmptyNote>No entry matches “{filter.trim()}”.</EmptyNote>}
      {shown.length > 0 && (
        <ul aria-label="Invite list" className="flex flex-col gap-1">
          {shown.map((row) => (
            <EntryRow key={`${row.isPinned ? 'config' : 'panel'}:${row.entry}`} row={row} onRemove={onRemove} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One entry: the address, and either its remove button or the server-config label. */
function EntryRow({ row, onRemove }: { row: ListedEntry; onRemove: (entry: string) => Promise<void> }) {
  return (
    <li className={classNames(ROW, 'justify-between')}>
      <span className="text-sm text-bolt-elements-textPrimary break-all">{row.entry}</span>
      {row.isPinned ? (
        <span className="text-xs text-bolt-elements-textTertiary">Set in server config</span>
      ) : (
        <RowButton label={`Remove ${row.entry}`} tone="danger" onClick={() => onRemove(row.entry)}>
          Remove
        </RowButton>
      )}
    </li>
  );
}

/** When the closed beta was last changed here, and by whom. */
function LastChange({ whitelist }: { whitelist: WhitelistView }) {
  if (!whitelist.updatedAt) {
    return (
      <p className="text-xs text-bolt-elements-textTertiary">
        Not changed here yet: the switch starts from the server's WHITELIST_ENABLED setting.
      </p>
    );
  }

  const changedAt = new Date(whitelist.updatedAt).toLocaleString(undefined, {
    dateStyle: 'long',
    timeStyle: 'short',
  });

  return (
    <p className="text-xs text-bolt-elements-textTertiary">
      Last changed {changedAt}
      {whitelist.updatedBy ? ` by ${whitelist.updatedBy}` : ''}.
    </p>
  );
}
