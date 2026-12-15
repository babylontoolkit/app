/** Find the account behind a user id, for callers without a session: payment messages, staff and jobs. */
import { LOCAL_USER } from '~/lib/.server/supabase/auth';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { isUuid } from '~/lib/.server/uuid';

/** Who an account belongs to, and where to write to. */
export interface AccountContact {
  id: string;
  email: string;
  isEmailVerified: boolean;
}

const NOT_FOUND = 404;

/**
 * The account behind a user id, or `null` when it was deleted or the id is not a UUID.
 *
 * Without Supabase there is one account, the local developer's.
 *
 * @throws Error when it cannot be read. That must not look like a deleted account, which costs a plan.
 */
export async function findAccount(userId: string, context?: unknown): Promise<AccountContact | null> {
  // `supabase-js` throws for an id that is not a UUID.
  if (!isUuid(userId)) {
    return null;
  }

  if (!isSupabaseConfigured(context)) {
    const { id, email, emailVerified } = LOCAL_USER;

    return userId === id ? { id, email, isEmailVerified: emailVerified } : null;
  }

  const admin = await createAdminClient(context);
  const { data, error } = await admin.auth.admin.getUserById(userId);

  if (error && error.status !== NOT_FOUND) {
    throw new Error(`Account lookup failed: ${error.message}`);
  }

  const user = data.user;

  return user ? { id: user.id, email: user.email ?? '', isEmailVerified: Boolean(user.email_confirmed_at) } : null;
}
