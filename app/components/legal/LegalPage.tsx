/**
 * The shared frame of the Terms and Privacy pages (SPEC §5A, legal documents).
 *
 * The text is a DRAFT until `brand.legal.effectiveDate` is set: the page says so at the top, so an
 * unreviewed document cannot quietly pass for an approved one.
 */
import type { ReactNode } from 'react';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { brand } from '~/config/brand';

/** One headed part of a legal page. */
export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold text-bolt-elements-textPrimary">{title}</h2>
      <div className="flex flex-col gap-2 text-bolt-elements-textSecondary leading-relaxed">{children}</div>
    </section>
  );
}

/** A bulleted list in the page's style. */
export function LegalList({ children }: { children: ReactNode }) {
  return <ul className="list-disc pl-5 flex flex-col gap-1.5">{children}</ul>;
}

/** The support address as a link. */
export function SupportLink({ subject }: { subject: string }) {
  return (
    <a
      className="text-bolt-elements-item-contentAccent hover:underline"
      href={`mailto:${brand.support.email}?subject=${encodeURIComponent(subject)}`}
    >
      {brand.support.email}
    </a>
  );
}

export interface LegalPageProps {
  title: string;

  /** The short version, shown under the title. */
  summary: ReactNode;

  /** Where the footer points: the other legal page. */
  otherPage: { label: string; href: string };
  children: ReactNode;
}

export function LegalPage({ title, summary, otherPage, children }: LegalPageProps) {
  const { effectiveDate } = brand.legal;

  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1">
      <BackgroundRays />
      <Header />
      <div className="flex-1 overflow-y-auto">
        <article className="max-w-2xl mx-auto px-6 py-10 flex flex-col gap-8">
          <header className="flex flex-col gap-2">
            <h1 className="text-2xl font-bold text-bolt-elements-textPrimary">{title}</h1>
            {effectiveDate && <p className="text-sm text-bolt-elements-textTertiary">In effect from {effectiveDate}</p>}
            <p className="text-bolt-elements-textSecondary">{summary}</p>
          </header>

          {!effectiveDate && (
            <div
              role="note"
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300"
            >
              <strong>Draft.</strong> This page is still being reviewed and may change before it takes effect.
            </div>
          )}

          {children}

          <footer className="pt-4 border-t border-bolt-elements-borderColor text-sm text-bolt-elements-textTertiary">
            Questions? Write to <SupportLink subject={title} />. See also our{' '}
            <a className="text-bolt-elements-item-contentAccent hover:underline" href={otherPage.href}>
              {otherPage.label}
            </a>
            .
          </footer>
        </article>
      </div>
    </div>
  );
}
