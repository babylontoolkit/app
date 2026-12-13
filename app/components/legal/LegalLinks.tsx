import { brand } from '~/config/brand';
import { classNames } from '~/utils/classNames';

const LINK = 'hover:underline hover:text-bolt-elements-textSecondary';

/** The line under the sign-in form: an account can be created from here, so the terms are named here. */
export function LegalAgreement() {
  return (
    <p className="mt-4 text-[11px] text-center text-bolt-elements-textTertiary">
      By continuing, you agree to our{' '}
      <a className="underline" href={brand.urls.terms} target="_blank" rel="noreferrer">
        Terms
      </a>{' '}
      and{' '}
      <a className="underline" href={brand.urls.privacy} target="_blank" rel="noreferrer">
        Privacy Policy
      </a>
      .
    </p>
  );
}

/** The quiet row of links at the bottom of the landing page. */
export function LegalFooter({ className }: { className?: string }) {
  return (
    <footer className={classNames('flex justify-center gap-5 px-4 text-xs text-bolt-elements-textTertiary', className)}>
      <a className={LINK} href={brand.urls.marketing} target="_blank" rel="noreferrer">
        About
      </a>
      <a className={LINK} href={brand.urls.terms}>
        Terms
      </a>
      <a className={LINK} href={brand.urls.privacy}>
        Privacy
      </a>
    </footer>
  );
}
