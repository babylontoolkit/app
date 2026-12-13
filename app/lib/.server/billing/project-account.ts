/**
 * Who may add a project to their account, and which projects came from our templates (SPEC §4.4a, §4.6).
 *
 * The owner's rule (2026-12-12): `PROJECT_CREATE_CREDITS` is charged only for a new project made from one
 * of the platform templates. Imports and remixes work on an existing project and are free. Every door —
 * template, import or remix — still needs a signed-in, verified account with a credit balance above zero.
 */
import { json } from '@remix-run/cloudflare';
import type { Project } from '~/lib/.server/projects/types';
import { IMPORT_ORIGIN } from '~/lib/registry/import-origin';
import { getLedger } from './ledger';
import { getBillingConfig } from './rates';

/**
 * Refuse a caller whose credit balance is not above zero.
 *
 * It only reads the balance: a free door writes no ledger row. Unmetered mode (`BILLING_ENFORCED=false`)
 * refuses nobody, as everywhere else in billing.
 *
 * @param input.userId - The signed-in user, from the session.
 * @param input.context - The request context that carries the environment.
 * @returns A 402 response to send back, or `null` when the caller may continue.
 */
export async function denyWithoutPositiveBalance(input: {
  userId: string;
  context?: unknown;
}): Promise<Response | null> {
  if (!getBillingConfig(input.context).enforced) {
    return null;
  }

  const balance = await getLedger(input.context).balance(input.userId);

  if (balance > 0) {
    return null;
  }

  return json(
    {
      error: true,
      message: `You need a positive credit balance to create, import or remix a project, and you have ${balance}. Add credits to continue.`,
      statusCode: 402,
      isRetryable: false,
      balance,
    },
    { status: 402 },
  );
}

/**
 * Whether a project was created from a platform template, the only kind that pays the creation fee and
 * the only kind that may download a template.
 *
 * @param project - The project row.
 * @returns False for an import, which a remix is too.
 */
export function isTemplateProject(project: Pick<Project, 'origin'>): boolean {
  return project.origin !== IMPORT_ORIGIN;
}
