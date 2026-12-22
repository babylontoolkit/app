// @vitest-environment jsdom
/** The AI models section: pick a model, save, and see it in effect. */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ModelSelectionView, ModelSlotId } from '~/types/admin-models';
import { ModelsSection } from './ModelsSection';

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

const slot = (id: ModelSlotId, label: string, model: string) => ({
  slot: id,
  label,
  chosen: null,
  serverModel: model,
  serverSetting: 'LLM_MODEL',
  model,
  price: { input: 2, output: 10, cachedInput: 0.1, estimatedFrom: null },
  isUnknown: false,
});
const VIEW: ModelSelectionView = {
  slots: [slot('standard', 'Standard', 'claude-sonnet-5-6'), slot('enhancer', 'Prompt enhancer', 'claude-sonnet-5-6')],
  options: [
    { id: 'claude-sonnet-6', name: 'Claude Sonnet 6' },
    { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' },
  ],
  warning: null,
};

const sent: unknown[] = [];

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.body) {
      sent.push(JSON.parse(String(init.body)));
    }

    return new Response(JSON.stringify(init?.body ? { ok: true, warning: null } : VIEW));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('saves only the changed model and reports it', async () => {
  const onSaved = vi.fn();
  render(<ModelsSection onSaved={onSaved} />);

  const select = await screen.findByLabelText('Standard');
  expect(screen.getByText('Save models')).toBeDisabled();

  fireEvent.change(select, { target: { value: 'claude-sonnet-6' } });
  fireEvent.click(screen.getByText('Save models'));

  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(sent).toEqual([{ models: { standard: 'claude-sonnet-6' } }]);
});

it('saves a price, leaving out an empty cached price', async () => {
  render(<ModelsSection onSaved={vi.fn()} />);
  fireEvent.click((await screen.findAllByLabelText('Change the price of claude-sonnet-5-6'))[0]);
  fireEvent.change(screen.getByLabelText('Input $'), { target: { value: '3' } });
  fireEvent.change(screen.getByLabelText('Cached input $'), { target: { value: '' } });
  fireEvent.click(screen.getByText('Save price'));

  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent).toEqual([{ prices: { 'claude-sonnet-5-6': { inputPerMTok: 3, outputPerMTok: 10 } } }]);
});
