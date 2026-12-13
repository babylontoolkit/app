/**
 * Terms of Service (SPEC §5A, legal documents). A draft for the owner's review: `LegalPage` says so
 * until `brand.legal.effectiveDate` is set.
 *
 * Every product claim here matches what the code does (credits never expire, the creation fee is not
 * refunded, a game is remixed only from the public repository its owner names, projects exist only on the
 * user's computer). Change the product and this page together.
 */
import { json, type MetaFunction } from '@remix-run/cloudflare';
import { LegalList, LegalPage, LegalSection, SupportLink } from '~/components/legal/LegalPage';
import { brand } from '~/config/brand';

export const meta: MetaFunction = () => [
  { title: `Terms of Service — ${brand.company}` },
  { name: 'description', content: `The rules for using ${brand.company}.` },
];

export const loader = () => json({});

export default function Terms() {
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
          games you publish, and to pass your content to the companies that help us run the service. We use that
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

      <LegalSection title="When you publish a game">
        <LegalList>
          <li>Anyone with the link can play it.</li>
          <li>
            Adding a public repository address is optional. If you add one, we show it, and{' '}
            <strong>anyone can copy all the code and art in that repository</strong>, change it and publish their own
            version. You must own what is in it, or have the right to share it.
          </li>
          <li>If you submit it to the public gallery and we accept it, we may show its title, description and link.</li>
          <li>
            You can take it offline. That stops us hosting it, but it does not take back copies other people already
            made.
          </li>
          <li>
            We may remove a published game at any time. A published game is <strong>not a backup</strong>: it is only
            the playable version, and your project cannot be rebuilt from it.
          </li>
        </LegalList>
        <p>Publish only what you have the right to share.</p>
      </LegalSection>

      <LegalSection title="Credits and payment">
        <LegalList>
          <li>The builder runs on credits. Harder requests use more, because they use more AI.</li>
          <li>
            Credits do not expire. They are not money: they cannot be exchanged for cash or moved to someone else.
          </li>
          <li>Starting a project from one of our templates has a fixed fee, which is not refunded.</li>
          <li>
            If a request fails because of a fault on our side before it produces anything, we return the credits it
            used. If you stop a request, you pay for the part that ran.
          </li>
          <li>
            A monthly plan renews until you cancel it. You can cancel at any time from the billing page, and you keep
            the credits you already have.
          </li>
          <li>
            Payments are handled by Stripe. Apart from the cases above, purchases are final unless the law where you
            live gives you a right to a refund.
          </li>
          <li>We may change prices. A change never affects credits you have already bought.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="What you may not do">
        <LegalList>
          <li>Break the law, or make or publish content that harms, harasses or deceives people.</li>
          <li>Create sexual content involving minors, or anything that exploits children.</li>
          <li>Use other people’s work, names or likeness without the right to.</li>
          <li>Publish malware, phishing pages, or games built to steal data.</li>
          <li>Attack the service, get around its limits or payments, or use someone else’s account.</li>
          <li>Resell access to the service or share out our private templates.</li>
        </LegalList>
        <p>Your requests are processed by Anthropic’s AI models, so Anthropic’s usage policies apply as well.</p>
      </LegalSection>

      <LegalSection title="Reporting a game">
        <p>
          Every published game has a report link. You can also write to <SupportLink subject="Report a game" />. If you
          believe a game copies your work, tell us which game, what work, and how to reach you. We may remove a game
          while we look into it.
        </p>
      </LegalSection>

      <LegalSection title="The AI can be wrong">
        <p>
          The AI writes code and makes art automatically. It makes mistakes. Check the result before you publish it or
          depend on it. If you use the desktop agent, it can change files and run tools on your own computer, so keep
          backups of work that matters.
        </p>
      </LegalSection>

      <LegalSection title="Ending your use">
        <p>
          You can delete your account in Settings at any time. Any credits left in it are lost. We may suspend or close
          an account that breaks these terms. Unless the matter is urgent, we will tell you first. When an account is
          deleted, its published games go offline. The project folders on your computer stay as they are.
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
