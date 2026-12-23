/**
 * "Where does my game live?" (SPEC §4.5.4d)
 *
 * The page a user reaches from the header menu when they want to know where their game is kept. It is
 * written for someone who came here to make a game and has never heard of git. Every other tool they have
 * used keeps a copy online, so "your work is a folder on your computer, and we have no copy" is genuinely
 * surprising and needs to be said in words, once, properly.
 *
 * ## The rules for editing this page
 *
 * **No git vocabulary.** Not commit, not push, not repository-as-a-concept. "Your GitHub account" is
 * the furthest it goes, because that is a place a person can picture. `save-status.spec.ts` pins the
 * same rule on every string in the badge; this page is held to it by review.
 *
 * **Do not sell it, and do not soften it.** There is one copy and we cannot bring it back. That is the
 * price of the work being theirs alone, and a reader who learns it here backs up in time.
 *
 * **Answer the fear, not the feature.** People do not want to know how saving works. They want to know
 * whether the thing they made is going to be there tomorrow, and who can see it.
 */
import { json, type MetaFunction } from '@remix-run/cloudflare';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { brand } from '~/config/brand';
import { SUPPORTED_BROWSERS } from '~/lib/local-project/status';

export const meta: MetaFunction = () => [
  { title: `Saving your projects — ${brand.productName}` },
  { name: 'description', content: 'Where your games are kept, and how to back them up.' },
];

export const loader = () => json({});

/** What a projects folder looks like, for a reader who has never seen theirs. */
const EXAMPLE_FOLDERS = `My Projects
├─ kart-racer
└─ space-chess`;

/** One question a worried reader asks, and its answer. */
function Question({ children, q }: { q: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold text-bolt-elements-textPrimary">{q}</h2>
      <div className="flex flex-col gap-2 text-bolt-elements-textSecondary leading-relaxed">{children}</div>
    </section>
  );
}

export default function SavingProjects() {
  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1">
      <BackgroundRays />
      <Header />
      <div className="flex-1 overflow-y-auto">
        <article className="max-w-2xl mx-auto px-6 py-10 flex flex-col gap-8">
          <header className="flex flex-col gap-2">
            <h1 className="text-2xl font-bold text-bolt-elements-textPrimary">Saving your projects</h1>
            <p className="text-bolt-elements-textSecondary">
              The short version: your projects and your chats are files in a folder on <strong>your computer</strong>.
              They are saved there as you work. We do not keep a copy.
            </p>
          </header>

          <div
            role="note"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300"
          >
            <strong>We cannot recover a lost project.</strong> If the folder is deleted or your computer breaks, we have
            nothing to give you back. Keep a second copy: in GitHub, in GitLab, or with your own backup.
          </div>

          <Question q="Where is my game?">
            <p>
              The first time you make a project, you choose a folder on your computer. Every project gets its own folder
              inside it:
            </p>
            <pre
              aria-label="Example: My Projects, with one folder for each game"
              className="overflow-x-auto rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-3 text-sm leading-relaxed text-bolt-elements-textPrimary"
            >
              {EXAMPLE_FOLDERS}
            </pre>
            <p>
              They are ordinary files. You can look at them, copy them, or open them in any editor. To see or change the
              folder, go to <strong>Settings → Features → Where your projects live</strong>.
            </p>
          </Question>

          <Question q="How do I back it up?">
            <p>Any of these works, and you can use more than one:</p>
            <ul className="list-disc pl-5 flex flex-col gap-1.5">
              <li>
                <strong>GitHub or GitLab.</strong> Open the project, use the menu at the top, and choose{' '}
                <strong>Link to GitHub</strong> or <strong>Link to GitLab</strong>. After that, press{' '}
                <strong>Commit changes</strong> whenever the game is at a point you would want to come back to. This
                keeps the game’s files, but <strong>not your chats</strong>.
              </li>
              <li>
                <strong>Your own backup.</strong> Include your projects folder in the backup you already use, or copy it
                to another drive. This keeps everything, chats included.
              </li>
            </ul>
          </Question>

          <Question q="What happens when I press Commit changes?">
            <p>
              Linking a project makes a new <strong>private</strong> place for it in your own account, named after your
              project, and puts your game in it. Private means only you, and people you invite, can see it.
            </p>
            <p>
              After that, each press adds whatever you have changed since the last one. When something is waiting, the
              top of the project says <strong>Changes not synced</strong>. Nothing is sent to your account unless you
              press the button.
            </p>
            <p>
              You need a free GitHub or GitLab account, and that is all. You do not have to learn how they work. If a
              press fails, we tell you, and the files on your computer are not changed.
            </p>
          </Question>

          <Question q="Can I work on another computer?">
            <p>Yes. There are two ways:</p>
            <ul className="list-disc pl-5 flex flex-col gap-1.5">
              <li>
                <strong>Through GitHub or GitLab.</strong> Press <strong>Commit changes</strong> on the first computer.
                On the other one, sign in here, press <strong>Clone a repo</strong> on the start page and pick your
                game. It becomes a new project there. Your chats do not come with it.
              </li>
              <li>
                <strong>By copying the folder.</strong> Copy the whole project folder, hidden files included, into the
                projects folder on the other computer. Your chats come with it. If the dashboard shows{' '}
                <strong>Use this project</strong>, press it.
              </li>
            </ul>
            <p>
              The two computers do not update each other. A change you make on one is not on the other until you move it
              there yourself.
            </p>
          </Question>

          <Question q="Which browsers work?">
            <p>
              To build, use {SUPPORTED_BROWSERS} on a computer. Safari, Firefox, phones and the browser built into VS
              Code cannot save to a folder on your computer, so you cannot build there. You can still play games, browse
              the gallery and manage your account.
            </p>
          </Question>

          <Question q="My browser asks to open the folder again. Is something wrong?">
            <p>
              No. Browsers ask for a click before a website may open a folder. If you cleared your browser’s data,
              choose the same folder again, and your projects and chats are back.
            </p>
          </Question>

          <Question q="What happens when I delete something?">
            <ul className="list-disc pl-5 flex flex-col gap-1.5">
              <li>
                <strong>A project:</strong> its folder is deleted from your computer, chats included. It does not go to
                the Trash, and we cannot bring it back. A copy in GitHub or GitLab stays.
              </li>
              <li>
                <strong>A chat:</strong> its file is deleted from the project folder. The game does not change.
              </li>
              <li>
                <strong>A shared game:</strong> it stays online when you delete its project, unless you tick{' '}
                <strong>Also take the game offline</strong>. You can take it offline later from the dashboard.
              </li>
              <li>
                <strong>Your account:</strong> your shared games are deleted. The folders on your computer are not
                touched.
              </li>
            </ul>
          </Question>

          <Question q="Who can see my game?">
            <p>
              Only you, until you press <strong>Share</strong>. Then we put the finished, playable game online and add
              it to our Gallery, and anyone with the link can play it. It starts as <strong>Private</strong>: only you
              see it in the Gallery. Choose <strong>Public</strong> and everyone sees it there too, after our team
              reviews it. Your project files and chats stay on your computer.
            </p>
            <p>
              <strong>Deploy</strong> is the other way: it puts a production copy on your own hosting, such as Netlify
              or Vercel.
            </p>
            <p>
              If you add a public repository address when you share, anyone can copy the code there and make their own
              version. Leave it empty and nobody can remix your game.
            </p>
            <p>A shared game is not a backup. It is only the playable version, and we may take it down at any time.</p>
          </Question>

          <Question q="Where do my conversations with the AI go?">
            <p>
              They are saved in the project’s folder, in a hidden folder called <strong>.btk</strong>. We do not keep
              them.
            </p>
            <p>
              The AI is run by Anthropic. Anthropic stores each session, meaning the conversation and the steps the AI
              takes on your project, under its own data retention terms. Those sessions are not covered by zero data
              retention, and deleting a chat here does not delete them there. Our{' '}
              <a className="text-bolt-elements-item-contentAccent hover:underline" href={brand.urls.privacy}>
                Privacy Policy
              </a>{' '}
              says more.
            </p>
          </Question>

          <Question q="It says there are two versions of my project. What did I do?">
            <p>
              Nothing wrong. It means your game changed in two places: on this computer, and in your GitHub or GitLab
              account, perhaps from another computer. We will not guess which one you meant, so we ask.
            </p>
            <p>
              Whichever you pick, the other one is kept. You are choosing which version to carry on with, not which one
              to throw away.
            </p>
          </Question>

          <Question q="Can I stop using this and keep my game?">
            <p>
              Yes, and you do not need our permission or our help. It is already on your computer, in ordinary code you
              can open in any editor.
            </p>
          </Question>

          <footer className="pt-4 border-t border-bolt-elements-borderColor text-sm text-bolt-elements-textTertiary">
            Still stuck?{' '}
            <a
              className="text-bolt-elements-item-contentAccent hover:underline"
              href={`mailto:${brand.support.email}?subject=Saving%20projects`}
            >
              Ask us
            </a>
            .
          </footer>
        </article>
      </div>
    </div>
  );
}
