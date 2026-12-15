// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { brand } from '~/config/brand';
import Privacy from '~/routes/privacy';
import { LegalAgreement, LegalFooter } from './LegalLinks';
import { TermsPage } from './TermsPage';

// The header mounts the whole app chrome, which these pages only borrow.
vi.mock('~/components/header/Header', () => ({ Header: () => null }));

const CREDIT_RULES = {
  plan: 'Plan credits last 90 days after they are added.',
  pack: 'Extra credits last 365 days after you buy them.',
  countries: null,
};

const initialLegal = { ...brand.legal };

afterEach(() => {
  cleanup();
  Object.assign(brand.legal, initialLegal);
});

const textOf = (page: JSX.Element) => render(page).container.textContent ?? '';
const linksOf = (element: JSX.Element) =>
  Array.from(render(element).container.querySelectorAll('a')).map((link) => link.getAttribute('href'));

describe('the legal pages', () => {
  it.each([
    ['Terms', <TermsPage key="terms" rules={CREDIT_RULES} />],
    ['Privacy', <Privacy key="privacy" />],
  ])('%s says it is a draft until a date is set', (_name, page) => {
    Object.assign(brand.legal, { effectiveDate: '' });
    expect(textOf(page)).toContain('Draft.');
    cleanup();

    Object.assign(brand.legal, { effectiveDate: 'January 1, 2027' });

    const approved = textOf(page);
    expect(approved).not.toContain('Draft.');
    expect(approved).toContain('In effect from January 1, 2027');
  });

  it('the terms name the company and the law only once they are set', () => {
    Object.assign(brand.legal, { entityName: '', governingLaw: '' });
    expect(textOf(<TermsPage rules={CREDIT_RULES} />)).not.toContain('Governing law');
    cleanup();

    Object.assign(brand.legal, { entityName: 'Example Studio LLC', governingLaw: 'Exampleland' });

    const text = textOf(<TermsPage rules={CREDIT_RULES} />);
    expect(text).toContain('Example Studio LLC');
    expect(text).toContain('governed by the laws of Exampleland');
  });

  it('the privacy page makes the two disclosures the spec requires (§3, §4.5.4d)', () => {
    const text = textOf(<Privacy />);

    expect(text).toContain('Anthropic stores those sessions');
    expect(text).toContain('not covered by Anthropic’s Zero Data Retention');
    expect(text).toContain('We keep no copy of them, so we cannot recover them');
  });

  it('the terms say users own their games and that a public repository can be copied', () => {
    const text = textOf(<TermsPage rules={CREDIT_RULES} />);

    expect(text).toContain('You own the games you create');
    expect(text).toContain('anyone can copy all the code and art in that repository');
  });
});

describe('links to them', () => {
  it('the sign-in form names both', () => {
    expect(linksOf(<LegalAgreement />)).toEqual(['/terms', '/privacy']);
  });

  it('the landing footer links to the marketing site, the terms and the privacy policy', () => {
    expect(linksOf(<LegalFooter />)).toEqual(['https://www.codewrx.games', '/terms', '/privacy']);
  });
});
