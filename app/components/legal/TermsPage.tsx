/**
 * The text of the Terms of Service (SPEC §5A, legal documents). A draft for the owner's review: `LegalPage`
 * says so until `brand.legal.effectiveDate` is set.
 *
 * Every product claim here matches what the code does (credits expire by the rules of credit-age.ts, the
 * creation fee is not refunded, a game is remixed only from the public repository its owner names, projects
 * exist only on the user's computer, sign-in and simple leaderboards for games follow the developer's plan with
 * the same 14 days of notice). Change the product and this page together.
 */
import { LegalList, LegalPage, LegalSection, SupportLink } from '~/components/legal/LegalPage';
import { brand } from '~/config/brand';
import type { BillingPageData } from '~/types/billing';

/** The Terms, with the rules for how long credits last on this server. */
export function TermsPage({ rules }: { rules: BillingPageData['rules'] }) {
  const { entityName, governingLaw } = brand.legal;

  return (
    <LegalPage
      title="Terms of Service"
      summary="The short version: your games are yours, and they are kept on your computer, so back them up. Use the service fairly, pay for what you use, and check what the AI makes before you rely on it."
      otherPage={{ label: 'Privacy Policy', href: brand.urls.privacy }}
    >
      <LegalSection title="Who these terms are between">
        <p>
          These terms are an agreement between you and {entityName || brand.company} (“we”, “us”). They cover the{' '}
          {brand.company} website, the AI game builder, the desktop agent, and the games we host for you. By using them,
          you accept these terms.
        </p>
      </LegalSection>

      <LegalSection title="Your account">
        <LegalList>
          <li>You must be at least 18 years old, or the age of majority where you live if that is higher.</li>
          <li>Give a real email address, and keep your sign-in details to yourself.</li>
          <li>You are responsible for what happens under your account. Tell us quickly if someone else gets in.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="Your games belong to you">
        <p>
          You own the games you create and the material you add to them. We claim no ownership of them. Your projects
          are ordinary files in a folder on your own computer.
        </p>
        <p>
          To run the service we need your permission to process your content while you build, to store and show the
          games you share, and to pass your content to the companies that help us run the service. We use that
          permission only to provide the service to you.
        </p>
        <p>
          The starter templates, libraries and other third-party material in a project keep their own licenses. Other
          people may also get similar results from the AI, so we cannot promise that what it makes is unique or can be
          protected.
        </p>
      </LegalSection>

      <LegalSection title="Keeping your work safe">
        <p>
          Your projects and your chats are kept in the projects folder on your computer. We do not keep a copy, so{' '}
          <strong>we cannot recover them</strong> if the folder is deleted, damaged or lost. Back them up with GitHub,
          GitLab or your own backup. Your chats are part of the folder and do not go to GitHub or GitLab.
        </p>
      </LegalSection>

      <LegalSection title="When you share a game">
        <LegalList>
          <li>
            Sharing gives your game a public link. Anyone with the link can play it, whether it is public or private in
            our Gallery.
          </li>
          <li>
            Every shared game is an entry in our Gallery. A public game is submitted to our public Gallery. A private
            game is not listed there, but anyone with its link can still play it and, when it has a repository, remix
            it.
          </li>
          <li>
            Adding a public repository address is optional. If you add one, we show it, and{' '}
            <strong>anyone can copy all the code and art in that repository</strong>, change it and share their own
            version. You must own what is in it, or have the right to share it.
          </li>
          <li>We may show a shared game’s title, description, link and repository in our Gallery.</li>
          <li>
            We decide what is in our Gallery. We may refuse, hide or remove any shared game, with its link, at any time
            and for any reason, for example because it breaks these terms or a policy we add later.
          </li>
          <li>
            You can take it offline. That stops us hosting it, but it does not take back copies other people already
            made.
          </li>
          <li>
            A shared game is <strong>not a backup</strong>: it is only the playable version, and your project cannot be
            rebuilt from it.
          </li>
          <li>
            Deploying a game to your own hosting, such as Netlify or Vercel, is between you and that company. These
            terms do not make us its host.
          </li>
        </LegalList>
        <p>Share only what you have the right to share.</p>
      </LegalSection>

      <LegalSection title="Credits and payment">
        <LegalList>
          <li>The builder runs on credits. Harder requests use more, because they use more AI.</li>
          <li>{[rules.plan, rules.pack, rules.countries].filter(Boolean).join(' ')}</li>
          <li>Starter credits and credits we add ourselves last as long as plan credits, in every country.</li>
          <li>The credits that expire first are used first. Your credits page shows when the next ones expire.</li>
          <li>
            Credits are not money: they cannot be exchanged for cash, given away, sold or moved to another account.
          </li>
          <li>Starting a project from one of our templates has a fixed fee, which is not refunded.</li>
          <li>
            If a request fails because of a fault on our side before it produces anything, we return the credits it
            used. If you stop a request, you pay for the part that ran.
          </li>
          <li>
            A monthly plan renews until you cancel it. You can cancel at any time on the credits page. You keep the
            credits you already have until they expire.
          </li>
          <li>
            Moving to a higher plan starts a new month at the new price on that day. Moving to a lower plan starts at
            your next renewal. Extra credits can only be bought with an active plan.
          </li>
          <li>
            Payments are handled by Stripe or Xsolla, on their own pages. If you have not used the credits of a
            purchase, you can have that purchase refunded within 14 days. A refund takes back the credits it gave. The
            law where you live may give you more rights.
          </li>
          <li>We may change prices. A change never affects credits you have already bought.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="Game Backends">
        <LegalList>
          <li>
            A Game Backend gives your games online services: sign-in, saves, profiles, leaderboards and purchases. It
            needs an active {brand.company} monthly plan, paid through Stripe or Xsolla. Credits alone are not enough.
          </li>
          <li>
            The services run in your own Supabase project. They ask us regularly whether your plan is active. We are
            told only which backend is asking, never anything about your players.
          </li>
          <li>
            If your plan ends, your services keep running for 14 days. During that time we show a notice in the builder
            and send you up to three emails: when the 14 days start, 3 days before the end, and when the services go
            offline. A fault on our side or at Stripe never counts as an ended plan.
          </li>
          <li>
            After the 14 days, these services stop for every game of yours: signing in, saves and profiles, reading and
            posting scores on leaderboards, new purchases and showing what a player owns, joining rooms and voice chat
            with these sign-ins, and changes in the Game Backend panel.
          </li>
          <li>
            These keep working: a match already being played, until it ends; recording the payments and refunds Xsolla
            reports, so no player loses money; a player’s request to delete their account and data; your full access to
            your own data in Supabase; and looking at the panel, exporting your data and renewing your plan.
          </li>
          <li>
            Nothing is deleted. When you renew, everything is back within minutes, with no new setup. Xsolla keeps
            charging players who subscribe in your games while your services are offline, so you can stop their
            subscriptions in Xsolla.
          </li>
          <li>
            Sign-in with Discord and simple leaderboards for your games are provided by us, through one Discord
            application that belongs to {brand.company}. They need no setup and no Game Backend. They follow your plan
            in the same way: without an active plan they keep running for 14 days, with the same notice and emails, and
            then stop for your games until you subscribe or renew. If you never had a plan, the 14 days start the first
            time a player signs in to one of your games.
          </li>
          <li>
            A player’s identity, meaning their Discord ID, username, display name and avatar, is given to your game only
            after the player agrees, for that game. You must not use it outside that game.
          </li>
          <li>
            The plan check is part of the services we install. Removing it, getting around it, or running the services
            without a valid pass from us breaks these terms.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="What you may not do">
        <LegalList>
          <li>Break the law, or make or share content that harms, harasses or deceives people.</li>
          <li>Create sexual content involving minors, or anything that exploits children.</li>
          <li>Use other people’s work, names or likeness without the right to.</li>
          <li>Share or deploy malware, phishing pages, or games built to steal data.</li>
          <li>Attack the service, get around its limits or payments, or use someone else’s account.</li>
          <li>Resell access to the service or share out our private templates.</li>
        </LegalList>
        <p>Your requests are processed by Anthropic’s AI models, so Anthropic’s usage policies apply as well.</p>
      </LegalSection>

      <LegalSection title="Reporting a game">
        <p>
          Every game in our Gallery has a Report link, and you do not need an account to use it. The link is in our
          Gallery, not on the game itself. You can also write to <SupportLink subject="Report a game" />. If you believe
          a game copies your work, tell us which game, what work, and how to reach you. We may remove a game while we
          look into it.
        </p>
      </LegalSection>

      <LegalSection title="The AI can be wrong">
        <p>
          The AI writes code and makes art automatically. It makes mistakes. Check the result before you share it,
          deploy it or depend on it. If you use the desktop agent, it can change files and run tools on your own
          computer, so keep backups of work that matters.
        </p>
      </LegalSection>

      <LegalSection title="Ending your use">
        <p>
          You can delete your account in Settings at any time. Any credits left in it are lost. We may suspend or close
          an account that breaks these terms. Unless the matter is urgent, we will tell you first. When an account is
          deleted, its shared games go offline. The project folders on your computer stay as they are.
        </p>
      </LegalSection>

      <LegalSection title="Our responsibility to you">
        <p>
          We work to keep the service running, but we provide it “as is”. We do not promise that it will always be
          available or free of errors.
        </p>
        <p>
          As far as the law allows, we are not liable for indirect losses such as lost profit or lost data, and our
          total liability is limited to what you paid us in the 12 months before the problem. Nothing here limits rights
          that the law does not let us limit.
        </p>
      </LegalSection>

      {governingLaw && (
        <LegalSection title="Governing law">
          <p>These terms are governed by the laws of {governingLaw}.</p>
        </LegalSection>
      )}

      <LegalSection title="Changes to these terms">
        <p>
          If we change these terms in a way that matters, we will tell you by email or in the app before the change
          takes effect. If you keep using the service after that, the new terms apply.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
