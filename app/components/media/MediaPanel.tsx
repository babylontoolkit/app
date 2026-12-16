/**
 * The Media generation panel (SPEC §4.16) — prompt + option dropdowns + the price BEFORE Generate.
 *
 * The price on the button is not an estimate: media prices are exact (the Marketplace price list), so
 * the panel quotes the server (`action:'quote'`, which uses the SAME lookup the debit uses) on every
 * option change, and the number shown is the number debited. Video is deliberately loud about cost —
 * a Kling 4K clip is four figures of credits, and the whole §4.16 billing design exists so nobody
 * finds that out afterwards.
 *
 * 🔴 THE MODEL LISTS ARE DATA (`data-driven-media-model-catalogue` FR6). Each time the panel opens it fetches
 * `GET /api/media/catalogue` — the session gateway's ACTIVE catalogue, built by `buildPanelCatalogue` — so a
 * promoted model, default or retirement shows on the next open with no deploy. A failed or slow fetch (5 s)
 * falls back to the same builder over the BAKED catalogue, silently: the server still refuses anything the
 * active list does not allow, so no money moves on a stale view.
 *
 * Options → payload mapping mirrors `agent/media-tools.ts`: one convention, two callers (`buildPanelRequest`).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { refreshSession, sessionStore } from '~/lib/stores/session';
import { bakedMediaCatalogue } from '~/lib/media/media-catalogue';
import {
  buildPanelCatalogue,
  buildPanelRequest,
  fieldShown,
  loadPanelCatalogue,
  panelModelFor,
  panelTabsOf,
  repointNote,
  type PanelCatalogue,
  type PanelModel,
  type PanelTab,
} from '~/lib/media/panel-catalogue';
import { trackMediaTask } from '~/lib/media/tasks';

interface MediaPanelProps {
  projectId: string;
  onClose: () => void;
}

/**
 * The served catalogue's state: `undefined` while the request is in flight, `null` once it failed or timed
 * out (the panel then draws the baked catalogue), or the served catalogue.
 */
type ServedCatalogue = PanelCatalogue | null | undefined;

/** What the quote is sent in place of free text — it says "some was given", never what. */
const QUOTE_TEXT_STANDIN = 'quoted';

/** The button label of each panel tab. */
const TAB_LABELS: Readonly<Record<PanelTab, string>> = { image: 'Image', video: 'Video', audio: 'Sound' };

interface TaskRow {
  id: string;
  kind: 'image' | 'video' | 'audio';
  model: string;
  prompt: string;
  destPath: string;
  status: 'pending' | 'succeeded' | 'failed' | 'unknown';
  credits: number;
  error?: string;
}

/**
 * The Media panel: model, options, prompt and the exact price, for the session's media gateway.
 * @param props - The project the media is generated into, and how to close the panel.
 * @returns The panel overlay.
 */
export function MediaPanel({ projectId, onClose }: MediaPanelProps) {
  /*
   * WHICH gateway is serving renders — a rendering hint from `/api/me`, never an authority (the quote
   * is still the referee). The served catalogue names its own gateway; this one picks the BAKED fallback
   * when the catalogue request fails.
   *
   * 🔴 `null` IS ITS OWN STATE (2026-08-11): *this deployment serves no media at all*. Drawing KIE's
   * catalogue for it offered models no gateway could serve, and the user learned that only when the
   * quote came back refused.
   */
  const { media, loading: sessionLoading } = useStore(sessionStore);
  const mediaProvider = media.provider;
  const [served, setServed] = useState<ServedCatalogue>(undefined);

  /*
   * The catalogue is fetched ONCE PER OPEN — the panel mounts when it opens — and held in state, so a
   * promotion shows on the next open and nothing is re-read per render. A failure or the 5-second timeout
   * resolves `null` without a word; the baked catalogue is drawn instead.
   */
  useEffect(() => {
    let active = true;

    void loadPanelCatalogue().then((catalogue) => {
      if (active) {
        setServed(catalogue);
      }
    });

    return () => {
      active = false;
    };
  }, []);

  const panel = useMemo((): PanelCatalogue | null => {
    if (served) {
      return served;
    }

    return served === null && mediaProvider ? buildPanelCatalogue(bakedMediaCatalogue(mediaProvider)) : null;
  }, [served, mediaProvider]);

  /*
   * ONE vocabulary. The task record, the wire and the price list all say `audio`; only the TAB says
   * "Sound". A UI-side `'sound'` would have to be translated at every boundary, and a translation
   * nobody can see is how two spellings of one fact drift apart.
   */
  const [kind, setKind] = useState<PanelTab>('image');

  /* The model the user picked on this tab, or '' for none — the tab then shows its catalogue default. */
  const [modelId, setModelId] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [prompt, setPrompt] = useState('');
  const [credits, setCredits] = useState<number | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  /* The model the quote PRICED — a transparent request on a model without alpha moves to one that has it. */
  const [quotedModel, setQuotedModel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tasks, setTasks] = useState<TaskRow[]>([]);

  const models = useMemo((): PanelModel[] => panel?.tabs[kind] ?? [], [panel, kind]);
  const model = useMemo(
    (): PanelModel | undefined => (panel ? panelModelFor(panel, kind, modelId) : undefined),
    [panel, kind, modelId],
  );

  const switchKind = (next: PanelTab) => {
    setKind(next);
    setModelId('');
    setValues({});
  };

  /*
   * The catalogue can change under a mounted panel (the served answer replaces nothing, but the session's
   * gateway can arrive or flip after first paint). Left alone, `modelId` would keep naming a model the new
   * list does not contain — so the pick is cleared and the tab falls back to its default.
   */
  useEffect(() => {
    if (modelId && !models.some((candidate) => candidate.id === modelId)) {
      setModelId('');
      setValues({});
    }
  }, [models, modelId]);

  const loadTasks = useCallback(() => {
    fetch(`/api/projects/${projectId}/media`)
      .then((response) => (response.ok ? response.json() : { tasks: [] }))
      .then((data) => setTasks(((data as { tasks?: TaskRow[] }).tasks ?? []).slice(0, 8)))
      .catch(() => undefined);
  }, [projectId]);

  useEffect(loadTasks, [loadTasks]);

  /*
   * What the QUOTE sees of the values. Free text (fal lyrics) never prices a task, so the quote gets a
   * stand-in that only says whether some was given — enough for the server's validation to accept or
   * refuse it, without re-quoting on every keystroke.
   */
  const quoteValues = useMemo(() => {
    const out = { ...values };

    for (const field of model?.fields ?? []) {
      if (field.input === 'text') {
        out[field.key] = values[field.key]?.trim() ? QUOTE_TEXT_STANDIN : '';
      }
    }

    return out;
  }, [model, values]);

  /*
   * SPEECH IS PRICED BY ITS TEXT (`per_1k_chars`), so its quote must carry the words — a quote with an
   * empty prompt is refused ("the text to speak is required to price it") and the Generate button
   * would never get a price. Every other kind prices on options alone and quotes with no prompt, as
   * before. Debounced, so typing a line re-quotes once rather than once per key.
   */
  const pricesByText = model?.role === 'speech';
  const [quotedPrompt, setQuotedPrompt] = useState('');

  useEffect(() => {
    const next = pricesByText ? prompt : '';
    const timer = setTimeout(() => setQuotedPrompt(next), next ? 400 : 0);

    return () => clearTimeout(timer);
  }, [pricesByText, prompt]);

  /* The price on the button — re-quoted whenever anything that prices the task changes. */
  useEffect(() => {
    let cancelled = false;

    setCredits(null);
    setQuoteError(null);
    setQuotedModel(null);

    /*
     * No gateway means no model, and quoting one would ask the server to price `undefined`. The panel
     * renders its unavailable card in that state; this effect simply has nothing to do.
     */
    if (!model) {
      return undefined;
    }

    // Nothing to price yet — speech has no price until it has words; the button waits for them.
    if (pricesByText && !quotedPrompt.trim()) {
      return undefined;
    }

    fetch(`/api/projects/${projectId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'quote', ...buildPanelRequest(model, quoteValues, quotedPrompt) }),
    })
      .then(async (response) => {
        const data = (await response.json()) as { credits?: number; message?: string; model?: string };

        if (cancelled) {
          return;
        }

        if (response.ok && typeof data.credits === 'number') {
          setCredits(data.credits);
          setQuotedModel(data.model ?? null);
        } else {
          setQuoteError(data.message ?? 'This combination is not priced.');
        }
      })
      .catch(() => !cancelled && setQuoteError('Could not price this combination.'));

    return () => {
      cancelled = true;
    };
  }, [projectId, model, quoteValues, quotedPrompt, pricesByText]);

  const repoint = repointNote(model, quotedModel, models);

  const generate = async () => {
    if (!prompt.trim()) {
      toast.error(`Describe the ${kind} you want to generate.`);
      return;
    }

    /*
     * Unreachable from the rendered form (no model means the unavailable card is shown instead), but
     * a start request is a DEBIT — it does not get to be reached by a path nobody checked.
     */
    if (!model) {
      return;
    }

    setBusy(true);

    try {
      const response = await fetch(`/api/projects/${projectId}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', ...buildPanelRequest(model, values, prompt) }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        taskId?: string;
        destPath?: string;
        credits?: number;
        message?: string;
      };

      if (!response.ok || !data.ok || !data.taskId || !data.destPath) {
        toast.error(data.message ?? 'The generation could not start.');
        return;
      }

      toast.success(`Generating — ${data.credits} credits. It will be saved to ${data.destPath}.`);

      /*
       * The debit is SETTLED — re-read the server's balance so the header shows it (a settled charge the
       * UI cannot see reads as a leak; the enhancer precedent). Again when the task ends, because a
       * failed render is refunded and the header must show that too. Never subtracted locally.
       */
      void refreshSession();
      void trackMediaTask({ projectId, taskId: data.taskId, destPath: data.destPath, kind })
        .then(loadTasks)
        .finally(() => void refreshSession());
      loadTasks();
      setPrompt('');
    } finally {
      setBusy(false);
    }
  };

  /*
   * No gateway, so there is no form to draw — and drawing one would invite the user to compose a
   * request every quote refuses. AFTER every hook, or this early return changes the hook order
   * between renders (the session arrives async, so both branches really do happen in one mount).
   *
   * ⚠️ Two different sentences, because they are two different facts. `loading` means /api/me has not
   * answered yet and media may well be available a moment from now; a settled `null` means this
   * deployment serves none, which is the operator's to fix and not worth waiting for. Collapsing them
   * would either tell a healthy user their platform has no media, or leave someone staring at a
   * spinner that is never going to resolve — the `mount-source.ts` "said none is not said nothing"
   * rule, one screen up. The catalogue request in flight is the same "not yet" (at most 5 seconds).
   */
  if (!model) {
    const checking = served === undefined || (served === null && sessionLoading);

    return (
      <div
        className="overlay-centered fixed inset-0 z-50 flex items-center justify-center bg-black/50"
        onClick={onClose}
      >
        <div
          className="w-[420px] max-w-[92vw] rounded-lg bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor p-4 flex flex-col gap-3"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-bolt-elements-textPrimary">Generate media</h2>
            <button className="i-ph:x text-bolt-elements-textSecondary" onClick={onClose} title="Close" />
          </div>
          <p className="text-xs text-bolt-elements-textSecondary">
            {checking
              ? 'Checking which image and video models are available…'
              : 'Image and video generation is not available on this deployment — the configured provider serves no renders.'}
          </p>
        </div>
      </div>
    );
  }

  const tabs = panel ? panelTabsOf(panel) : [];

  return (
    <div className="overlay-centered fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div
        className="w-[560px] max-w-[92vw] max-h-[85vh] overflow-y-auto rounded-lg bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor p-4 flex flex-col gap-3"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-bolt-elements-textPrimary">Generate media</h2>
          <button className="i-ph:x text-bolt-elements-textSecondary" onClick={onClose} title="Close" />
        </div>

        <div className="flex gap-1 rounded-md border border-bolt-elements-borderColor p-0.5 self-start">
          {/* Sound is absent, not disabled, on a gateway that serves no audio. */}
          {tabs.map((tab) => (
            <button
              key={tab}
              className={
                kind === tab
                  ? 'px-3 py-1 text-xs rounded bg-accent-500 text-white'
                  : 'px-3 py-1 text-xs rounded text-bolt-elements-textSecondary hover:bg-bolt-elements-background-depth-2'
              }
              onClick={() => switchKind(tab)}
            >
              {TAB_LABELS[tab]}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-bolt-elements-textSecondary col-span-2">
            Model
            <select
              className="px-2 py-1.5 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
              value={model.id}
              onChange={(event) => {
                setModelId(event.target.value);
                setValues({});
              }}
            >
              {models.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          {model.fields
            .filter((field) => fieldShown(field, model.fields, values))
            .map((field) =>
              field.input === 'text' ? (
                <label
                  key={field.key}
                  className="flex flex-col gap-1 text-xs text-bolt-elements-textSecondary col-span-2"
                >
                  {field.label}
                  <textarea
                    className="w-full h-16 text-sm p-2 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary resize-none"
                    placeholder="The words to sing"
                    value={values[field.key] ?? field.default}
                    onChange={(event) => setValues((previous) => ({ ...previous, [field.key]: event.target.value }))}
                  />
                </label>
              ) : (
                <label key={field.key} className="flex flex-col gap-1 text-xs text-bolt-elements-textSecondary">
                  {field.label}
                  <select
                    className="px-2 py-1.5 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
                    value={values[field.key] ?? field.default}
                    onChange={(event) => setValues((previous) => ({ ...previous, [field.key]: event.target.value }))}
                  >
                    {field.choices.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                </label>
              ),
            )}
        </div>

        <textarea
          className="w-full h-20 text-sm p-2 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary resize-none"
          placeholder={
            kind === 'image'
              ? 'Describe the image — e.g. "seamless sci-fi metal floor texture, top-down, tileable"'
              : kind === 'video'
                ? 'Describe the video — e.g. "cinematic flythrough of a neon city at night"'
                : model.role === 'speech'
                  ? 'The exact words to speak — e.g. "New lap record!"'
                  : model.role === 'music'
                    ? 'Describe the track — e.g. "driving synthwave, upbeat, retro arcade"'
                    : 'Describe the sound — e.g. "arcade coin pickup chime, short and bright"'
          }
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />

        {quoteError && <div className="text-xs px-3 py-2 rounded-md bg-amber-500/10 text-amber-600">{quoteError}</div>}

        {/*
         * The RE-POINT, said out loud: a transparent image on a model with no alpha channel renders on the
         * gateway's native-alpha model instead, and the price on the button is THAT model's row.
         */}
        {repoint && (
          <div className="text-xs px-3 py-2 rounded-md bg-accent-500/10 text-bolt-elements-textSecondary">
            {repoint}
          </div>
        )}

        <button
          className="self-end px-4 py-2 text-sm rounded-md bg-accent-500 text-white hover:bg-bolt-elements-button-primary-backgroundHover disabled:opacity-50"
          disabled={busy || credits === null || !prompt.trim()}
          onClick={() => void generate()}
        >
          {busy ? 'Starting…' : credits !== null ? `Generate — ${credits.toLocaleString()} credits` : 'Generate'}
        </button>

        {tasks.length > 0 && (
          <div className="flex flex-col gap-1">
            <div className="text-xs font-medium text-bolt-elements-textSecondary">Recent</div>
            {tasks.map((task) => (
              <div
                key={task.id}
                className="flex items-center gap-2 px-2 py-1.5 rounded-md border border-bolt-elements-borderColor text-xs"
              >
                <span
                  className={
                    task.status === 'succeeded'
                      ? 'i-ph:check-circle text-green-500'
                      : task.status === 'failed'
                        ? 'i-ph:x-circle text-red-500'
                        : task.status === 'unknown'
                          ? 'i-ph:question text-amber-500'
                          : 'i-svg-spinners:90-ring-with-bg text-bolt-elements-textSecondary'
                  }
                />
                <div className="flex-1 min-w-0">
                  <div className="text-bolt-elements-textPrimary truncate">{task.prompt || task.model}</div>
                  <div className="text-bolt-elements-textTertiary truncate">
                    {task.destPath} · {task.credits} credits
                    {task.status === 'failed' && ` · refunded${task.error ? ` — ${task.error}` : ''}`}
                    {task.status === 'unknown' && ' · not confirmed by the provider — credits held for review'}
                  </div>
                </div>
                {task.status === 'pending' && (
                  <button
                    className="px-2 py-0.5 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary"
                    onClick={() =>
                      void trackMediaTask({
                        projectId,
                        taskId: task.id,
                        destPath: task.destPath,
                        kind: task.kind,
                      }).then(loadTasks)
                    }
                  >
                    Resume
                  </button>
                )}
                {task.status === 'succeeded' && (
                  <button
                    className="px-2 py-0.5 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary"
                    title="Write the file into the project again"
                    onClick={() =>
                      void trackMediaTask(
                        { projectId, taskId: task.id, destPath: task.destPath, kind: task.kind },
                        { force: true },
                      )
                    }
                  >
                    Re-save
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
