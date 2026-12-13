/**
 * Brand module — the single source of every user-facing brand string (SPEC §2.3, §2.5; CLAUDE.md
 * "Branding rule").
 *
 * **No bolt.diy marks in any user-facing surface, and nothing brand-shaped is ever hardcoded in a
 * component, email, meta tag, PWA manifest, or the public play page.** Product name, taglines,
 * attribution lines, support links, and asset paths all come from here. Swapping the brand is a change
 * to this one file (+ the assets it points at) — which is the whole point of the rule: the final name
 * is undecided (SPEC open question #18) and must be swappable without a hunt through the codebase.
 *
 * **Client-safe by construction.** This module is imported by client components, so it holds only
 * static strings — never `process.env`. The two absolute URLs that genuinely vary per environment,
 * the app origin (`APP_URL`) and the share domain (`SHARE_DOMAIN`), are resolved SERVER-SIDE (see
 * `.server/platform-urls.ts` and `share/serve.ts`; only their production defaults are written here) and
 * are deliberately NOT brand fields — putting them in a client module would inline a build-time value
 * and break per-environment deploys. Everything else (marketing site, docs, legal, support) is a
 * stable public URL and lives here.
 *
 * **Asset paths** are public-served URL paths (Vite serves `public/` at the web root). Swapping visual
 * identity = replace those files under `public/` and, if the filenames change, repoint them here. The
 * CI grep-gate (SPEC §2.5 rule 4) enforces that the brand STRINGS live here and nowhere else; binary
 * assets carry no such strings, so their location is a functional choice, not a debrand one.
 *
 * MIT attribution for inherited bolt.diy code lives in LICENSE and source-file headers ONLY, never in
 * the UI (§2.3) — this module never carries it.
 */
export interface Brand {
  /** The product's working name (browser title, headers, receipts). Final name undecided — change here only. */
  productName: string;

  /** The product's working title (logo title). Final name undecided — change here only. */
  productTitle: string;

  /** Full/legal-ish product name for formal surfaces (footers, emails, ToS headers). */
  productFullName: string;

  /**
   * Short, filesystem- and URL-safe slug (kebab-case, no dots). Used where a NAME would be invalid or
   * ugly: download filenames (`<slug>-event-logs.json`), deploy site/repo name prefixes. Never a
   * display string — those use `productName`.
   */
  productSlug: string;

  /** One-line positioning statement. */
  tagline: string;

  /** `<meta name="description">` for the app shell — public/SEO facing. */
  metaDescription: string;

  /** The empty-state intro shown before a chat starts (BaseChat `#intro`). */
  intro: {
    heading: string;
    subheading: string;
  };

  /** The technology-brand layer. Part of the brand, not decoration (§2.5 rule 3). */
  poweredBy: {
    name: string;
    url: string;
  };

  /** Legal entity for footers/receipts. Placeholder until the company is named (SPEC open questions). */
  company: string;

  /** Stable public URLs (NOT the per-env app/play origins — those are server env; see file header). */
  urls: {
    marketing: string;
    docs: string;

    /** In-app pages, so staging and local development open their own copy. */
    terms: string;
    privacy: string;
  };

  /**
   * What only the owner can decide about the legal pages. An empty value is left out of the text, and an
   * empty `effectiveDate` marks both pages as a draft.
   */
  legal: {
    /** The registered company name. Empty → `company` is used. */
    entityName: string;

    /** The place whose law applies, e.g. "the State of Hawaii, USA". */
    governingLaw: string;

    /** The day the terms take effect, e.g. "January 1, 2027". Set it only once the text is approved. */
    effectiveDate: string;
  };

  /** Support surface. */
  support: {
    email: string;
  };

  /** Public social links (empty string = not shown). */
  social: {
    x: string;
    github: string;
    discord: string;
  };

  /** Visual identity — public-served paths (see file header on swapping). */
  assets: {
    logo: string;
    logoLight: string;
    logoDark: string;
    mark: string;
    favicon: string;
    ogImage: string;
  };

  /** The badge on a shared game that cannot be remixed (§4.8). It opens the app. */
  playBadgeAttribution: string;

  /** The badge on a shared game that can be remixed, shown instead of the other one. */
  playBadgeRemixLabel: string;
}

export const brand: Brand = {
  productName: 'Project Manager',
  productTitle: '3D GAME BUILDER',
  productFullName: 'Web Game Development Studio',
  productSlug: 'codewrx-web-game-builder',
  tagline: 'Create 3D Games With AI',
  metaDescription:
    'Create 3D web games with AI using ThreeJS, BabylonJS, Unity Engine or Unreal Engine — describe your game and watch it come to life.',
  intro: {
    heading: 'Build A 3D Web Game',
    subheading: 'Describe your game and watch it come to life — ready in minutes, exportable as real projects.',
  },
  poweredBy: {
    name: 'codewrx.ai',
    url: 'https://codewrx.ai',
  },

  /*
   * The company behind the product — and, DELIBERATELY, what the chat greets the user with: "How can
   * codewrx.ai help you today?" (`ChatBox.tsx`). Confirmed 2026-07-16.
   *
   * Called out because it reads as a bug and is not one: the product name is "Game Builder", so a
   * greeting using `company` looks like someone reached for the wrong field. Leave it. The brand gate
   * cannot protect this — it catches hardcoded names OUTSIDE this file, and this is inside it.
   */
  company: 'codewrx.ai',
  urls: {
    marketing: 'https://www.codewrx.games',
    docs: 'https://docs.codewrx.ai',
    terms: '/terms',
    privacy: '/privacy',
  },
  legal: {
    entityName: '',
    governingLaw: '',
    effectiveDate: '',
  },
  support: {
    email: 'support@codewrx.ai',
  },
  social: {
    x: '',
    github: 'https://github.com/codewrxai',
    discord: '',
  },
  assets: {
    logo: '/logo.svg',
    logoLight: '/logo-light.png',
    logoDark: '/logo-dark.png',
    mark: '/logo-codewrx.svg',

    /*
     * `?v=` busts the browser's favicon cache, which survives ordinary reloads: bump it whenever
     * `public/favicon.ico` changes (v8 = the lightning bolt from icons/logo.svg on the title bar's #6a44b8 purple, 2026-12-11).
     */
    favicon: '/favicon.ico?v=8',
    ogImage: '/logo-light-styled.png',
  },
  playBadgeAttribution: 'Made with codewrx.ai',
  playBadgeRemixLabel: 'Remix with codewrx.ai',
};

/**
 * The public addresses a PRODUCTION server uses when `APP_URL` / `SHARE_DOMAIN` are not set. Read them
 * through `configuredAppUrl` and `resolveShareDomain` on the server, never from a component: staging and
 * local development use other addresses.
 *
 * The two must stay separate registrable domains. Published games are other people's code, and on the
 * app's own domain they could reach its cookies (SPEC §5).
 */
export const DEFAULT_APP_URL = 'https://codewrx.ai';
export const DEFAULT_SHARE_DOMAIN = 'codewrx.games';
