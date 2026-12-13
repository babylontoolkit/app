/**
 * The open project's place on disk, for the two surfaces that show it: the mark beside the project's name
 * and the "not saved" bar (SPEC §4.5.4d). The wording is in `save-status.ts`.
 */
import { useStore } from '@nanostores/react';
import { localProjectState, writeProjectAgain } from '~/lib/local-project';
import { chatSaveState, flushChatSaves } from './chat-folder';
import type { FolderSaveFacts } from './save-status';

/** What is known now about the folder of the open project. */
export function useFolderSaveFacts(): FolderSaveFacts {
  const chat = useStore(chatSaveState);
  const folder = useStore(localProjectState);

  // Also while the folder is locked: what could not be written before that is still not saved.
  const isKnown = folder.kind === 'connected' || folder.kind === 'needs-permission';

  return { chat, files: isKnown ? folder.project : undefined };
}

/** "Try again": write every file and every conversation that is waiting. Call it inside the click. */
export async function saveToFolderAgain(): Promise<void> {
  await Promise.all([writeProjectAgain(), flushChatSaves()]);
}
