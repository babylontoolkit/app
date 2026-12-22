/**
 * AI models — pick the model for Standard, Premium, Platinum and the prompt enhancer (SPEC §4.6.1a). A change is
 * live at once: no restart, no deployment. The list comes from Anthropic, so a new model appears by itself.
 */
import { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import type { ModelPrice, ModelSelectionView, ModelSlotId, ModelSlotView } from '~/types/admin-models';
import { ask, EmptyNote, FIELD, ROW, ROW_BUTTON, ROW_BUTTON_TONES, SectionTitle, showError } from './admin-ui';

const MODELS_URL = '/api/admin/models';

/** The choice that hands a slot back to its environment variable. */
const SERVER_SETTING = '';

const PRICE_FIELDS = [
  { key: 'inputPerMTok', label: 'Input $', from: 'input' },
  { key: 'outputPerMTok', label: 'Output $', from: 'output' },
  { key: 'cachedInputPerMTok', label: 'Cached input $', from: 'cachedInput' },
] as const;

type PriceDraft = Record<(typeof PRICE_FIELDS)[number]['key'], string>;

function describePrice(price: ModelPrice | null): string {
  if (!price) {
    return 'No price yet.';
  }

  const rates = `$${price.input} input, $${price.output} output, $${Number(price.cachedInput.toFixed(4))} cached input per million tokens`;

  return price.estimatedFrom ? `${rates} (estimated from ${price.estimatedFrom})` : rates;
}

function serverSettingLabel(slot: ModelSlotView): string {
  return `Server setting: ${slot.serverModel} (${slot.serverSetting ?? 'default'})`;
}

export function ModelsSection({ onSaved }: { onSaved: () => void }) {
  const [view, setView] = useState<ModelSelectionView>();
  const [hasFailed, setHasFailed] = useState(false);
  const [choices, setChoices] = useState<Partial<Record<ModelSlotId, string>>>({});
  const [pricing, setPricing] = useState<{ model: string; draft: PriceDraft }>();
  const [isSaving, setIsSaving] = useState(false);

  const load = async (): Promise<void> => {
    try {
      setView(await ask<ModelSelectionView>(MODELS_URL));
      setChoices({});
    } catch (error) {
      setHasFailed(true);
      showError(error);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const send = async (body: unknown, done: string): Promise<void> => {
    setIsSaving(true);

    try {
      const { warning } = await ask<{ warning: string | null }>(MODELS_URL, body);

      if (warning) {
        toast.warning(warning);
      } else {
        toast.success(done);
      }

      setPricing(undefined);
      await load();
      onSaved();
    } catch (error) {
      showError(error);
    } finally {
      setIsSaving(false);
    }
  };

  const saveModels = () =>
    send(
      { models: Object.fromEntries(Object.entries(choices).map(([slot, model]) => [slot, model || null])) },
      'Models saved. The next message uses them.',
    );

  const savePrice = ({ model, draft }: { model: string; draft: PriceDraft }) => {
    const entered = PRICE_FIELDS.filter(({ key }) => draft[key].trim()).map(({ key }) => [key, Number(draft[key])]);

    return send({ prices: { [model]: Object.fromEntries(entered) } }, `Price saved for ${model}.`);
  };

  if (!view) {
    return (
      <section>
        <SectionTitle>AI models</SectionTitle>
        <EmptyNote>{hasFailed ? 'The models could not be loaded.' : 'Loading…'}</EmptyNote>
      </section>
    );
  }

  const hasChanges = view.slots.some(
    ({ slot, chosen }) => choices[slot] !== undefined && choices[slot] !== (chosen ?? SERVER_SETTING),
  );

  return (
    <section>
      <SectionTitle>AI models</SectionTitle>
      <EmptyNote>Changes apply to the next message. No restart or deployment is needed.</EmptyNote>
      {view.warning && <EmptyNote>{view.warning}</EmptyNote>}

      <div className="mt-2 space-y-2">
        {view.slots.map((slot) => {
          const value = choices[slot.slot] ?? slot.chosen ?? SERVER_SETTING;
          const isEdited = value !== (slot.chosen ?? SERVER_SETTING);
          const fieldId = `model-${slot.slot}`;
          const isListed = !value || view.options.some(({ id }) => id === value);

          return (
            <div key={slot.slot} className={ROW}>
              <label htmlFor={fieldId} className="w-32 text-sm text-bolt-elements-textPrimary">
                {slot.label}
              </label>
              <select
                id={fieldId}
                className={FIELD}
                disabled={isSaving}
                value={value}
                onChange={(event) => setChoices({ ...choices, [slot.slot]: event.target.value })}
              >
                <option value={SERVER_SETTING}>{serverSettingLabel(slot)}</option>
                {!isListed && <option value={value}>{value}</option>}
                {view.options.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name === id ? id : `${name} (${id})`}
                  </option>
                ))}
              </select>
              <div className="w-full flex flex-wrap items-center gap-2 text-xs">
                {isEdited ? (
                  <span>Not saved yet. Running now: {slot.model}</span>
                ) : (
                  <>
                    <span>{describePrice(slot.price)}</span>
                    <button
                      type="button"
                      aria-label={`Change the price of ${slot.model}`}
                      className={`${ROW_BUTTON} ${ROW_BUTTON_TONES.plain}`}
                      onClick={() => setPricing({ model: slot.model, draft: draftOf(slot.price) })}
                    >
                      Change price
                    </button>
                  </>
                )}
                {slot.isUnknown && !isEdited && (
                  <span className="text-red-600 dark:text-red-400">
                    Anthropic does not offer {slot.model}. Pick another model.
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className={`mt-2 ${ROW_BUTTON} ${ROW_BUTTON_TONES.good}`}
        disabled={!hasChanges || isSaving}
        onClick={() => void saveModels()}
      >
        {isSaving ? 'Saving…' : 'Save models'}
      </button>

      {pricing && (
        <form
          className={`mt-2 ${ROW}`}
          onSubmit={(event) => {
            event.preventDefault();
            void savePrice(pricing);
          }}
        >
          <div className="w-full text-xs">
            Price of {pricing.model}, per million tokens, from Anthropic&apos;s pricing page
          </div>
          {PRICE_FIELDS.map(({ key, label }) => (
            <label key={key} className="flex items-center gap-1 text-xs">
              {label}
              <input
                className={`${FIELD} w-24`}
                type="number"
                min="0"
                step="any"
                required={key !== 'cachedInputPerMTok'}
                value={pricing.draft[key]}
                onChange={(event) => setPricing({ ...pricing, draft: { ...pricing.draft, [key]: event.target.value } })}
              />
            </label>
          ))}
          <button type="submit" disabled={isSaving} className={`${ROW_BUTTON} ${ROW_BUTTON_TONES.good}`}>
            Save price
          </button>
          <button
            type="button"
            className={`${ROW_BUTTON} ${ROW_BUTTON_TONES.plain}`}
            onClick={() => setPricing(undefined)}
          >
            Cancel
          </button>
        </form>
      )}
    </section>
  );
}

function draftOf(price: ModelPrice | null): PriceDraft {
  return Object.fromEntries(
    PRICE_FIELDS.map(({ key, from }) => [key, price ? String(Number(price[from].toFixed(4))) : '']),
  ) as PriceDraft;
}
