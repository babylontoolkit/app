# spec/local-project.md — The project folder (SPEC §4.5.4d)

A project is a folder on the user's computer. It holds the files, the conversations and the facts about the
project. The app builder reads and writes that folder; our servers keep no copy of it. This document describes
the folder, its file formats, the modules that use it and the rules that must hold.

## The folder

The user picks one projects folder once (in the gate, or Settings → Features → *Where your projects live*).

```
<projects folder>/
  <slug>/                    one project
    …                        the project's files
    .btk-project.json        the marker: { projectId, … }
    .btk/
      .gitignore             contains "*"
      project.json           the facts
      chats/<chatId>.json    one conversation
      chats/index.json       a cache for the sidebar
      history/               the undo history (SPEC §4.12)
```

Projects sit directly in the folder the user picked. Choosing it creates nothing, and the app makes no folder of its own
there. Companion projects for Unity, Unreal and Blender live in those editors' own folders (SPEC §4.17). The user may
keep anything else beside the projects; it is never changed, and a folder that cannot be read never breaks the list.

`<slug>` comes from the project's name and is only a name. **The marker says which project a folder is.**
Renaming a project does not rename its folder, and moving or renaming a folder by hand does not break it.

### `.btk/project.json`

| Field | Meaning |
|---|---|
| `version` | `1` |
| `projectId` | The server's id of the project. When it and the marker differ, the marker wins |
| `name` | The name the user sees |
| `platform`, `templateId` | What the project was made from |
| `createdAt` | ISO date |
| `buildBrief` | The first request, until the first build has ended |
| `gitLink` | `provider`, `repository`, `branch`, `lastSyncedCommit`. All of the first three, or no link. Not read or written while saving to a repository is off (SPEC §4.13) |
| `publishedShareId` | The game this project publishes to |
| `remixedFrom` | `shareId`, `title`, `repositoryUrl` of the game it was copied from |
| `companion` | `engine` (`blender`, `unity`, `unreal`) and `project`, the name of the editor project this game's content is made in (SPEC §4.17). Never a path. A damaged value is ignored. A copy, a remix and an import have none |
| `unfinishedFiles` | Only while the project's first files are being written: where they come from (`starter`, `repository`, `remix`, `folder`). Read it with `unfinishedFilesOf` |

### `.btk/chats/<chatId>.json`

`id`, `title`, `createdAt`, `updatedAt`, `messages`. The id is a UUID and is the file's name; anything else is
refused. `index.json` is a cache: an entry counts only while its stamp matches the chat file, so a deleted or
wrong index costs a slower read and nothing else.

### Files that cannot be read

- **A damaged chat file** is reported and the other chats still list. Saving under its name first keeps the old
  bytes as `<chatId>.json.damaged`.
- **A damaged `project.json`** makes the project show as unreadable. It is never overwritten.
- **A folder with a marker and no `.btk/`** is an older project. It lists, and gets its facts when it is opened.

### `.btk/` never leaves the computer

`isProjectDataPath` (`project-format.ts`) is the one rule, and every ordinary door applies it: the sandbox, the
file map, a commit, the ZIP, a published build and the AI's context. A repository that contains a `.btk/` folder
does not bring it in.

## Writing

- **Files.** `LocalMirror` listens to `sandbox.watchPaths`, the stream that also fills `FilesStore`, so every
  writer is covered: the agent, the editor, an undo, a pull, a render. It groups changes and compares before it
  writes.
- **A change the disk refuses** (a write, a delete, a new folder) is *outstanding*: it is kept for as long as the
  project is open and tried again after 2, 5, 15 and then every 30 seconds. A newer change to the same path replaces
  it. While any is left, the *Not saved* bar says how many, the browser warns before the tab closes, and *Try again*
  writes them all at once. A write that fails leaves the file as it was: its old content, or no file.
- **Chats.** `chat-folder.ts` saves the open chat at most every two seconds while a reply arrives and once at the
  end. A failed save is tried again after 2, 5, 15 and 30 seconds and is shown. A save with fewer messages than
  the file is refused, unless the user rewound the chat (`allowShorterChat`).
- **Facts.** `saveProjectFacts` changes the named fields and leaves the others.
- Writes for one project wait for each other in one tab. Two tabs on one project are last write wins.

## The undo history

`undo-history.ts` keeps it in `.btk/history/` (SPEC §4.12). A checkpoint lists the hash of every file, and only the
versions the project no longer has are stored.

- **Every write to the project's own files goes through `UndoHistory.replacing`**, which keeps the version a checkpoint
  needs before it is replaced or removed. A new door that writes around it loses undo for what it writes.
- **The open project has one `UndoHistory`**, shared by the mirror, the outside-edit check and the checkpoints
  (`openUndoHistory`). A second one would not know what the first is about to replace.
- **An edit from another editor**: the disk already has the new version, so the earlier one is taken from the workspace
  (`keepVersion`) before the edit is read in.
- **`history/` holds copies, never the project.** Deleting it costs undo and nothing else.

## Reading

- **Opening a project** reads the folder whole and hands it to `restoreFiles` with `protectNothing`: the folder is
  the whole truth, `.env` included. `selectMountSource` knows `disk`, `local` (the copy an older version kept in the browser, when
  the project has no folder yet) and `empty`. A repository that moved while there is unsynced work is reported as a
  divergence over the files on disk; it never replaces them by itself.
- **Edits from another editor** are found by looking at the files' dates every two seconds, while the tab is
  visible and no reply or restore is running. *Reload from disk* in the ⋯ menu does it at once. A path with an
  outstanding change is left out: the disk is behind there.
- **Opening a chat** reads its file. The browser's cached copy fills in only when the folder has nothing to say.
  Restored messages never run their actions again (SPEC §4.5.6).
- **A reply that finished without a browser** is added by `missed-reply.ts` (SPEC §4.5.4d).

## The list of projects

`project-library.ts` reads the projects folder for both the dashboard and the sidebar.

| State | What the user sees |
|---|---|
| `checking` | A short wait |
| `signed-out` | Sign in |
| `unsupported` | This browser cannot write to a folder; these can |
| `no-folder` | *Choose a folder* |
| `locked` | *Open your projects folder*, with the projects this browser remembers |
| `ready` | The projects |
| `failed` | What went wrong, and *Try again* |

It reads again when a view opens, when the window gets focus, when the folder or the account changes, and after the
app's own actions. It does not poll.

Each folder is one of:

- **A project of this account.** The server is asked once per project; until it answers, the project is shown and
  opening it waits for the answer.
  On a local App Builder a project the server has no record of is registered again under its own id and game key
  (`restore-project.ts`, `projects/restore.ts`), because its only user can only have lost it. With accounts it is a
  folder to claim.
- **A folder to claim** with *Use this project*: no marker but a `package.json`, a second folder with the same
  project id, or a project of another account. Claiming registers a new project, writes a new marker and facts, and
  keeps every file. It is free.
- **An unreadable project.** Shown with the reason.
- Anything else is left out.

**Actions** (`project-actions.ts`, `chat-actions.ts`): rename, duplicate, delete, rename chat, export chat, delete
chat. An action checks the marker again before it changes anything, because a row on screen may be older than the
disk.

- **Duplicate** copies the files to a free folder and registers a new project. It does not take the chats, the Git
  link or the published game. It is refused while the project is missing files (`unfinishedFiles`), and so is *Use
  this project*: the copy would look complete. An interrupted folder import cannot be finished, so there the advice is
  to delete it and import the folder again. *Duplicate* is also refused while a change could not be saved.
- **Delete** names the folder and warns when it holds a `.git`. The server settles what is owed and removes its record
  first, and a refusal changes nothing. Then, with *take the game offline*, the game goes, and last the folder and
  the browser's cached copies. A game that could not be taken offline does not stop the delete: the user is told it
  is still online and listed under *Published games*. A folder that could not be removed is named. A second try
  after a lost answer finishes the rest.
- **Opening** is always a full page load, because a tab has one sandbox for its whole life.

## The gate

A projects folder is required to build (SPEC §4.5.4d). `runStartProject` and `mountProjectFiles` wait for
`requireProjectsFolderForWorkspace(intent)`. `runFolderGate` (`workspace-gate.ts`) refreshes the folder's state,
asks `decideFolderGate`, and either goes on at once or publishes a request that `ProjectsFolderGate` draws.

| Gate | What the user sees |
|---|---|
| `choose` | *Choose a folder on this computer* / *Cancel* |
| `reconnect` | *Open <the folder's name>* / *Use a different folder…* / *Cancel* |
| `unsupported` | The browsers that work, with links to the gallery and the account |
| `checking` | A short cover, while the account is not known yet |
| `no-answer` | That the account cannot be reached, and *Cancel*. It goes on by itself once the account answers |
| `pass` | Nothing |

The folder is remembered for good, per account, in this browser (`handles.ts`). Access to it is the browser's to
give: it asks again in a new session, and only inside a click, which is what the gate's button is for.

Creation asks before the project row, the credit debit and the first byte. Cancelling a creation makes nothing.
Cancelling an open throws `ProjectsFolderDeclinedError`, which shows *This project was not opened* with *Try again*.

## Files

| File | Role |
|---|---|
| `project-format.ts` | The formats, the names and `isProjectDataPath` (pure) |
| `project-data.ts`, `project-chats.ts` | Read and write `project.json` and the chats |
| `project-files.ts` | Write a project's first files; `../registry/finish-project.ts` finishes an interrupted one |
| `project-list.ts` | Read the projects folder |
| `project-library.ts`, `project-ownership.ts`, `remembered-projects.ts` | The list the dashboard and the sidebar draw |
| `project-actions.ts`, `chat-actions.ts`, `action-lock.ts` | What the user can do to a project or a chat |
| `open-project.ts`, `forget-project.ts` | Open a project; drop the browser's cache of one |
| `published-game.ts` | The folder's link to its published game |
| `index.ts` | The wiring: the folder's state, `projectFacts`, `ensureFolderForProject`, `reloadFromDisk` |
| `folder-gate.ts`, `workspace-gate.ts` | The gate's decision and its waiting |
| `fsa-store.ts`, `dir-name.ts`, `handles.ts`, `types.ts` | Folders, names, the remembered handle |
| `mirror.ts`, `external-changes.ts`, `scan.ts`, `write-queue.ts` | Out to the disk, in from the disk |
| `undo-history.ts`; `../persistence/checkpoints.ts`, `browser-copies.ts`, `browser-copy-reader.ts` | The undo history; taking and restoring a checkpoint; moving the old ones out of the browser, each read in a worker of its own because one is a whole project |
| `status.ts` | Every sentence about the folder |
| `memory-directory.ts` | The test double; it performs every write and delete |

All in `app/lib/local-project/`. The conversations' module is `app/lib/persistence/chat-folder.ts`.

## Never regress — each fails silently

1. **A folder is identified by its marker, never its name.** A folder with the same name and another marker, or
   none, is never adopted; the next free `slug-N` is made. A file with that name counts as taken too.
2. **Paths are checked at the folder.** `splitRelativePath` refuses absolute paths and `.` / `..`. This code can
   write to a real directory.
3. **Bytes are copied before they are written.** The sandbox may hand out its own storage (`spec/sandbox-seam.md`).
4. **A mount from disk never rewrites the folder.** Events during a restore are compared before writing, and the
   mirror starts with the dates the mount read.
5. **An outside edit never bounces back out.** The path is marked `expectEcho` before it is written into the
   sandbox. Without it the two sides rewrite each other forever.
6. **A failed write is loud, is never given up, and never blocks the next one.** It shows *Not saved*, which cannot be
   dismissed, until that very path is written. Another file's good write says nothing about it. Until then the path is
   never read from the disk into the workspace (`LocalMirror.isOutstanding`), or the old file would replace the user's
   newest work.
7. **`MAP_EXCLUDED_DIRS` is the one list of folders left out** (`node_modules`, `.git`, `dist` and the like), in both
   directions.
8. **Creation ends when the project's folder cannot be written** (SPEC §8a rule 4): the record is undone, no folder is
   left and the user is told. A write that fails later is shown and tried again; it ends nothing.
9. **`ensureFolderForProject` joins concurrent callers,** or one project gets two folders.
10. **A project folder is deleted only by the user's own *Delete*,** after the server has answered, or when a new
    copy that failed is undone. Both read the marker again just before they remove anything, because the folder around
    the project is the user's own. Forgetting the projects folder touches nothing.
11. **No page address decides the gate.** `/` is the front page and the builder, so an address cannot answer the
    question, and a list of addresses cannot see the one nobody listed.
12. **The gate never lets a project through without a folder.** After its time limit it says the account cannot be
    reached and offers *Cancel*. A folder state that could not be read still asks.
13. **Declining an open throws.** A refusal that resolves is read as success, and the workbench opens over it.
14. **`index.ts` imports the sandbox and the workbench lazily.** Their modules run at import, and this one is
    imported by the boot screen and the settings.
15. **No answer is never an answer.** The ownership check, the Git status and the missed-reply question each keep
    "could not ask" apart from yes and no.

## Limits

- Chrome, Edge, Brave and Opera. Safari and Firefox cannot write to a folder the user picks.
- A deleted folder is gone. We have no copy.
- Two tabs on one project are last write wins.
- Edits from outside are found by checking, not by a notification.
