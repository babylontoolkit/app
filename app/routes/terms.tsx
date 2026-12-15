/**
 * Terms of Service (SPEC §5A, legal documents). The text is in `TermsPage`; how long credits last comes from
 * this server's settings, so the page can never promise something else than the ledger does.
 */
import { json, type LoaderFunctionArgs, type MetaFunction } from '@remix-run/cloudflare';
import { useLoaderData } from '@remix-run/react';
import { TermsPage } from '~/components/legal/TermsPage';
import { brand } from '~/config/brand';
import { describeCreditRules, readCreditAgeSettings } from '~/lib/.server/billing/credit-age';

export const meta: MetaFunction = () => [
  { title: `Terms of Service — ${brand.company}` },
  { name: 'description', content: `The rules for using ${brand.company}.` },
];

export const loader = ({ context }: LoaderFunctionArgs) =>
  json({ rules: describeCreditRules(readCreditAgeSettings(context)) });

export default function Terms() {
  return <TermsPage rules={useLoaderData<typeof loader>().rules} />;
}
