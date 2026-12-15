/**
 * Closed beta admin endpoints (`closed-beta-whitelist` plan T3, SPEC §4.10, §4.5.3).
 *
 *   GET  /api/admin/whitelist                                → the rule in force + who last changed it
 *   POST /api/admin/whitelist  { intent: 'set-enabled', enabled } → turn the closed beta on or off
 *   POST /api/admin/whitelist  { intent: 'add', text }            → add pasted emails / `@domain` entries
 *   POST /api/admin/whitelist  { intent: 'remove', entry }        → remove one entry
 *
 * Every POST answers with the new overview, so the panel shows exactly what was saved. Admin-only
 * (session `isAdmin`): an open endpoint would let anyone add themselves to the list or open the door.
 * The saved list is in force at once in this process — no restart or deploy (plan decision 1).
 *
 * Refusals carry the store's own sentences (`WhitelistEntryError` names every bad entry, all in
 * `SAFE_ERRORS`), so the admin sees what to fix. Nothing here logs an email: the store logs counts only.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import {
  addWhitelistEntries,
  readWhitelistOverview,
  removeWhitelistEntry,
  setWhitelistEnabled,
  type WhitelistOverview,
} from '~/lib/.server/access/whitelist-store';
import { requireAdmin } from '~/lib/.server/supabase/auth';

/** One change the Admin panel can ask for, after the body has been checked. */
type WhitelistChange =
  | { intent: 'set-enabled'; enabled: boolean }
  | { intent: 'add'; text: string }
  | { intent: 'remove'; entry: string };

/** The sentence for a body that is not one of the three changes above. */
const UNKNOWN_CHANGE_MESSAGE =
  "Send { intent: 'set-enabled', enabled }, { intent: 'add', text } or { intent: 'remove', entry }.";

/**
 * The closed beta as the Admin panel shows it.
 * @returns The overview (`enabled`, `emails`, `pinnedEmails`, `updatedAt`, `updatedBy`), 403 for a non-admin,
 * or 503 when the saved list cannot be read.
 */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
  try {
    await requireAdmin(request, context);

    return json(await readWhitelistOverview(context));
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Applies one change to the closed beta and answers with the new overview.
 * @returns The new overview; 400 for a malformed body or an invalid entry (nothing saved); 403 for a
 * non-admin (nothing read, nothing saved); 503 when the current list cannot be read (nothing saved).
 */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
  try {
    const admin = await requireAdmin(request, context);
    const change = toWhitelistChange(await request.json().catch(() => undefined));

    if (!change) {
      return json({ error: true, message: UNKNOWN_CHANGE_MESSAGE }, 400);
    }

    return json(await applyChange(change, admin.id, context));
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Runs a checked change against the store.
 * @param change - What the admin asked for.
 * @param adminId - Recorded as `updatedBy`.
 * @param context - The Remix load context.
 * @returns The overview after the change.
 */
function applyChange(change: WhitelistChange, adminId: string, context: unknown): Promise<WhitelistOverview> {
  if (change.intent === 'set-enabled') {
    return setWhitelistEnabled(change.enabled, adminId, context);
  }

  if (change.intent === 'add') {
    return addWhitelistEntries(change.text, adminId, context);
  }

  return removeWhitelistEntry(change.entry, adminId, context);
}

/**
 * Checks an untrusted request body. Every field is type-checked, so a string `"false"` can never be read
 * as a switch position.
 * @param body - The parsed JSON body, or undefined when it was not JSON.
 * @returns The change, or undefined when the body is not one of the three known shapes.
 */
function toWhitelistChange(body: unknown): WhitelistChange | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined;
  }

  const fields = body as Record<string, unknown>;

  if (fields.intent === 'set-enabled' && typeof fields.enabled === 'boolean') {
    return { intent: 'set-enabled', enabled: fields.enabled };
  }

  if (fields.intent === 'add' && typeof fields.text === 'string') {
    return { intent: 'add', text: fields.text };
  }

  if (fields.intent === 'remove' && typeof fields.entry === 'string') {
    return { intent: 'remove', entry: fields.entry };
  }

  return undefined;
}
