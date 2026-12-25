/**
 * Privacy Policy (SPEC §5A, legal documents). A draft for the owner's review: `LegalPage` says so until
 * `brand.legal.effectiveDate` is set.
 *
 * Two disclosures must stay true: Anthropic stores the agent sessions and they are not covered by Zero
 * Data Retention (§3), and projects and chats exist only on the user's computer, so we cannot recover
 * them (§4.5.4d). Adding a vendor that receives user data, or keeping anything new, means adding it here.
 *
 * The section `Players of games made here` is for people with no account here: it lists exactly what CODEWRX
 * Player Services keep about a player (codewrx-player-services D1, D10, D12) and how it is removed. Change what
 * the player-services store holds and that section together.
 */
import { json, type MetaFunction } from '@remix-run/cloudflare';
import { LegalList, LegalPage, LegalSection, SupportLink } from '~/components/legal/LegalPage';
import { brand } from '~/config/brand';

export const meta: MetaFunction = () => [
  { title: `Privacy Policy — ${brand.company}` },
  { name: 'description', content: `What ${brand.company} knows about you, why, and how to delete it.` },
];

export const loader = () => json({});

export default function Privacy() {
  const { entityName } = brand.legal;

  return (
    <LegalPage
      title="Privacy Policy"
      summary="The short version: your projects and chats stay on your computer. We keep what we need to run your account and the games you share. We do not sell it, and you can delete it."
      otherPage={{ label: 'Terms of Service', href: brand.urls.terms }}
    >
      <LegalSection title="Who we are">
        <p>
          {entityName || brand.company} runs this service and decides how the information described here is used. Write
          to <SupportLink subject="Privacy" /> about anything on this page.
        </p>
      </LegalSection>

      <LegalSection title="What stays on your computer">
        <p>
          Your projects and your chats are saved in the projects folder you choose on your own computer. We keep no copy
          of them, so <strong>we cannot recover them</strong>. Back them up with GitHub, GitLab or your own backup.
          Chats do not go to GitHub or GitLab, so only a copy of the folder keeps them.
        </p>
        <p>
          They pass through our servers while you use them: when the AI works on your project, and when you import one
          from GitHub or GitLab. We do not keep them after that, apart from what is listed below.
        </p>
      </LegalSection>

      <LegalSection title="What we keep">
        <LegalList>
          <li>
            <strong>Your account.</strong> Your email address and sign-in details. If you sign in with Google or GitHub,
            the basic profile they send us.
          </li>
          <li>
            <strong>A small record of each project and chat.</strong> An ID number, the game platform, how far the first
            build got, and what has been billed. It does not hold names, files or messages.
          </li>
          <li>
            <strong>Games you share.</strong> The finished, playable game, its title and description, whether it is
            public or private in our Gallery, and the address of its public code repository if you give one. We do not
            receive your project’s source files or chats when you share.
          </li>
          <li>
            <strong>Payments and credits.</strong> What you bought, when, and how your credits were used, including
            which AI did the work and how long it took. Stripe or Xsolla takes your card details. We never see or store
            the card number. They tell us your billing country, which decides when your credits expire.
          </li>
          <li>
            <strong>Connected accounts.</strong> If you connect GitHub or GitLab, we store an encrypted access key so
            that we can import your projects from there when you ask.
          </li>
          <li>
            <strong>Work on its way to you.</strong> When you ask for a picture, video or sound, we keep your
            description until the file is saved in your project. When the AI runs a job on your computer through the
            desktop agent, we keep the result until it has reached your chat. If either never arrives, we erase it when
            you next work on that project after 30 days, or when you delete the project.
          </li>
          <li>
            <strong>The desktop agent.</strong> If you pair it, we store the pairing, your computer’s name, the game
            tools and projects it finds there by name, and a list of the jobs it ran.
          </li>
          <li>
            <strong>Reports.</strong> What people write when they report a shared game, and who sent it if they were
            signed in.
          </li>
          <li>
            <strong>Technical records.</strong> Errors, how long requests took, and steps such as “project created” or
            “game shared”. These can include the name of a file or repository. Our servers also see your IP address, as
            every website does, and use it to limit abuse.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="What we use it for">
        <p>
          To run your account, build and host your games, take payment, answer you, fix faults, stop abuse, and meet our
          legal duties. We do not sell your personal information, and we do not show ads.
        </p>
      </LegalSection>

      <LegalSection title="The AI, and what it stores">
        <p>
          When you ask for something, your message, your attachments and the parts of your project the AI needs are sent
          to Anthropic, which runs the AI. Anthropic stores those sessions — the conversation and the steps the AI takes
          on your project — under its own data retention terms. Deleting a chat, a project or your account here does not
          delete them there. They are <strong>not</strong> covered by Anthropic’s Zero Data Retention option.
        </p>
        <p>When the AI makes pictures, video or sound, the description is sent to the media service that makes them.</p>
        <p>Do not put passwords, keys or other people’s private information in your messages or your project.</p>
      </LegalSection>

      <LegalSection title="Who else handles your information">
        <LegalList>
          <li>
            <strong>Anthropic</strong>: the AI that builds your game.
          </li>
          <li>
            <strong>KIE and fal</strong>: pictures, video and sound.
          </li>
          <li>
            <strong>Supabase</strong>: accounts and our database. What we keep about players of games is in the same
            database, kept apart from the accounts.
          </li>
          <li>
            <strong>Discord</strong>: sign-in for players of the games made here.
          </li>
          <li>
            <strong>Amazon Web Services</strong>: our servers, and storage for the games you share.
          </li>
          <li>
            <strong>Stripe</strong>: payments.
          </li>
          <li>
            <strong>Xsolla</strong>: payments, if you choose to pay there.
          </li>
          <li>
            <strong>Resend</strong>: emails about your account and credits.
          </li>
          <li>
            <strong>Google and GitHub</strong>: sign-in, if you choose it. Our pages load their fonts from Google, which
            sees your IP address.
          </li>
          <li>
            <strong>GitHub and GitLab</strong>: the address of a project, when you import it from there.
          </li>
          <li>
            <strong>Services you connect yourself</strong>, such as Netlify, Vercel or your own Supabase project.
          </li>
        </LegalList>
        <p>
          These companies may handle information in countries other than yours. We also share information when the law
          requires it, or if the business is sold, in which case this policy still applies to it.
        </p>
      </LegalSection>

      <LegalSection title="Shared games">
        <p>
          A shared game has a public link, whether it is public or private in our Gallery: anyone with the link can play
          it, and anyone who can play it can also download the files it is made of. Private only keeps it out of the
          public Gallery list. It runs on a separate web address, away from your account. If you give a public
          repository address, anyone can see it and copy the code there.
        </p>
        <p>
          Games are made by our users, so a game may collect information of its own. Report it from our Gallery if one
          asks for something it should not.
        </p>
      </LegalSection>

      <LegalSection title="Players of games made here">
        <p>
          This part is for people who play a game made with {brand.company}, with or without an account here. A game
          made here can let you sign in with Discord. We run that sign-in for the game, and a simple leaderboard. This
          is what we keep about you as a player:
        </p>
        <LegalList>
          <li>
            <strong>Who you are on Discord.</strong> Your Discord ID, username, display name and avatar, as Discord
            sends them to us when you sign in.
          </li>
          <li>
            <strong>Your agreements.</strong> Which games you agreed to sign in to.
          </li>
          <li>
            <strong>Your scores.</strong> The scores you post to a game’s simple leaderboards.
          </li>
        </LegalList>
        <p>
          <strong>We do not ask Discord for your email address, and we do not keep one.</strong> A game needs to know
          who is playing and which name to show beside a score. It does not need a way to write to you, so we ask
          Discord only who you are.
        </p>
        <p>
          A game learns who you are only after you agree, for that game. The first time you sign in to a game, we name
          the game and its developer and ask whether to share your Discord name with it. If you say no, the game is told
          nothing about you. If you agree, that game is given your Discord ID, your Discord names and your avatar.
          Another game asks again, even one by the same developer.
        </p>
        <p>
          Some games also keep saves, a profile or purchases in a backend their developer runs. The developer holds that
          information, not us. Ask in the game, or ask its developer, about it.
        </p>
        <p>To have what we keep removed:</p>
        <LegalList>
          <li>
            <strong>In the game.</strong> A game can offer to delete your account. That removes your agreement and your
            scores for that game, and the game asks again if you ever sign in to it.
          </li>
          <li>
            <strong>By writing to us.</strong> Write to <SupportLink subject="Remove my player information" /> with your
            Discord ID or username. We then remove everything listed above, for every game.
          </li>
        </LegalList>
        <p>
          If a developer hid you from a game’s leaderboards, that game keeps your Discord ID on its hidden list until
          you ask us to remove it. When a developer deletes a game’s project, the agreements and scores we keep for that
          game are deleted with it.
        </p>
      </LegalSection>

      <LegalSection title="Cookies and your browser">
        <p>
          We use cookies to keep you signed in. Your browser also stores your settings, the message you are typing, and
          a working copy of the projects and chats you open, which makes them open faster and lets you undo. The
          projects folder is the copy that counts. If you connect certain outside services, their access keys are kept
          in your browser too. We do not use advertising cookies.
        </p>
      </LegalSection>

      <LegalSection title="How long we keep it, and deleting it">
        <p>
          We keep your information while you have an account. Deleting a project deletes its folder from your computer
          and our small record of it. Its shared game stays online unless you also take it offline. Taking a game
          offline deletes it from our servers.
        </p>
        <p>
          Deleting your account, in Settings → Profile, deletes our records of your projects, your shared games, your
          connected accounts and your sign-in. It <strong>does not touch the folders on your computer</strong>.
        </p>
        <p>Some things remain after that:</p>
        <LegalList>
          <li>Payment and credit records, which we must keep for our accounts. They no longer point to you.</li>
          <li>Copies other people made by remixing your game from its public repository.</li>
          <li>What Anthropic, Stripe and the other companies above keep under their own rules.</li>
          <li>Anything you saved to your own GitHub or GitLab account.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="Your rights">
        <p>
          Depending on where you live, you may have the right to see, correct, move or delete your information, or to
          object to how we use it. Write to <SupportLink subject="Privacy request" /> and we will help. You can also
          complain to your local data protection authority.
        </p>
      </LegalSection>

      <LegalSection title="Children">
        <p>
          The builder is for people aged 18 and over. We do not knowingly keep information about children. If you think
          we have, tell us and we will delete it.
        </p>
      </LegalSection>

      <LegalSection title="Changes to this policy">
        <p>If we change this policy in a way that matters, we will tell you by email or in the app first.</p>
      </LegalSection>
    </LegalPage>
  );
}
