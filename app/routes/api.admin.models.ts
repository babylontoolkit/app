/**
 * The models the app runs (SPEC §4.6.1a), admin only.
 *
 *   GET  /api/admin/models → what each slot runs, its price, and the models Anthropic offers
 *   POST /api/admin/models → `{ models?, prices? }`: live at once, no restart (`billing/model-selection.ts`)
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { ensureMarketPrices } from '~/lib/.server/billing/market-price-store';
import {
  describeModelSelection,
  saveModelSelection,
  type ModelSelectionChange,
} from '~/lib/.server/billing/model-selection';
import { getObjectStore } from '~/lib/.server/storage';
import { requireAdmin } from '~/lib/.server/supabase/auth';

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireAdmin(request, context);

    return json(await describeModelSelection(await ensureMarketPrices('Anthropic', context), context));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const change = await request.json<ModelSelectionChange>();
    const result = await saveModelSelection(getObjectStore(context), change, context);

    if (!result.ok) {
      return json({ error: true, message: result.errors.join(' ') }, 422);
    }

    return json({ ok: true, warning: result.warning ?? null });
  } catch (error) {
    return errorResponse(error);
  }
}
