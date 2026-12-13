import type { Message } from 'ai';
import { createScopedLogger } from '~/utils/logger';
import type { ChatHistoryItem } from './useChatHistory';
import type { Snapshot } from './types'; // Import Snapshot type
import { currentOwnerId } from './local-owner';

export interface IChatMetadata {
  /*
   * Optional now. It was required because the only chats carrying metadata were git imports; a chat
   * bound to a server-side PROJECT carries metadata too, and has no repo (§4.5).
   */
  gitUrl?: string;
  gitBranch?: string;
  netlifySiteId?: string;

  /**
   * The server-side project this chat belongs to (§4.5.5).
   *
   * This is the ONLY link between the browser's chat and the project that lives on the platform. It
   * is what makes a build resumable on another machine, shareable, and remixable — without it the
   * project exists solely in this IndexedDB and dies with the profile.
   *
   * MANY chats may carry the same `projectId` (§4.5.6) — that is the point of "New chat, same game".
   */
  projectId?: string;

  /**
   * This chat's identity everywhere but in this browser (§4.5.6): the name of its file in the project folder
   * (`.btk/chats/<serverChatId>.json`), its billing row and its AI session.
   *
   * 🔴 **This exists because the obvious key is a data-loss bug.** A chat's local id (`ChatHistoryItem.id`,
   * the IndexedDB key) comes from `getNextId`, which is `max(local keys) + 1` — a PER-BROWSER counter that
   * hands out "1", "2", "3". Two browsers' first chats would be the same file, and one would silently
   * overwrite the other.
   *
   * So the server id is a UUID minted here, and it is deliberately NOT the local id: upstream owns
   * `getNextId` and the URL scheme, we own this. Additive — upstream pulls still merge (§2.1a).
   *
   * Absent on a chat that has never been saved: it is minted at first save, not at chat creation, so an
   * abandoned empty chat costs nothing.
   */
  serverChatId?: string;
}

const logger = createScopedLogger('ChatHistory');

// this is used at the top level and never rejects
export async function openDatabase(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') {
    console.error('indexedDB is not available in this environment.');
    return undefined;
  }

  return new Promise((resolve) => {
    const request = indexedDB.open('boltHistory', 3);

    request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
      const db = (event.target as IDBOpenDBRequest).result;
      const oldVersion = event.oldVersion;

      if (oldVersion < 1) {
        if (!db.objectStoreNames.contains('chats')) {
          const store = db.createObjectStore('chats', { keyPath: 'id' });
          store.createIndex('id', 'id', { unique: true });
          store.createIndex('urlId', 'urlId', { unique: true });
        }
      }

      if (oldVersion < 2) {
        if (!db.objectStoreNames.contains('snapshots')) {
          db.createObjectStore('snapshots', { keyPath: 'chatId' });
        }
      }

      /*
       * v3 — repo-primary persistence (§4.5.4b).
       *
       * The `snapshots` store above is upstream's: ONE snapshot per chat, keyed by `chatId`, and
       * overwritten on every take. That is a cache of "the last state", not a history — it cannot
       * answer "restore to before this change" (§4.12), which is exactly what the SERVER snapshot
       * store used to answer. Under §4.5.4b the server no longer holds project files at all, so the
       * checkpoint history has to live here, keyed per project and per checkpoint.
       *
       * Additive: upstream's store is untouched and still written, so an upstream pull keeps working
       * and a downgrade loses history but never the current project.
       */
      if (oldVersion < 3) {
        if (!db.objectStoreNames.contains('projectSnapshots')) {
          const store = db.createObjectStore('projectSnapshots', { keyPath: 'id' });

          // The history read is always "every checkpoint of THIS project, oldest first".
          store.createIndex('projectId', 'projectId', { unique: false });
        }

        // Which checkpoint each project is currently sitting on — the pointer the server row held.
        if (!db.objectStoreNames.contains('projectState')) {
          db.createObjectStore('projectState', { keyPath: 'projectId' });
        }
      }
    };

    request.onsuccess = (event: Event) => {
      resolve((event.target as IDBOpenDBRequest).result);
    };

    request.onerror = (event: Event) => {
      resolve(undefined);
      logger.error((event.target as IDBOpenDBRequest).error);
    };
  });
}

export async function getAll(db: IDBDatabase): Promise<ChatHistoryItem[]> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const request = store.getAll();

    request.onsuccess = () => resolve(request.result as ChatHistoryItem[]);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Write a chat, stamped with the account that owns it (`local-owner.ts`).
 *
 * 🔴 The owner is read from the module store rather than taken as an argument, deliberately. This has
 * a dozen call sites, none of which have a session in scope, and an unstamped write is INVISIBLE to
 * its own author — the chat simply stops appearing in the sidebar, with nothing thrown and nothing
 * logged. Making the stamp automatic is what makes it impossible for a new call site to forget.
 *
 * ⚠️ An unknown owner PRESERVES whatever the record already had; it never clears it. `put` replaces
 * the whole record, so writing `ownerId: undefined` during a boot race (the session resolves
 * asynchronously, and the user can be typing before it does) would un-own a live conversation and
 * hide it from the person writing it. Hence the read-then-put inside one transaction.
 */
export async function setMessages(
  db: IDBDatabase,
  id: string,
  messages: Message[],
  urlId?: string,
  description?: string,
  timestamp?: string,
  metadata?: IChatMetadata,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readwrite');
    const store = transaction.objectStore('chats');

    if (timestamp && isNaN(Date.parse(timestamp))) {
      reject(new Error('Invalid timestamp'));
      return;
    }

    // One transaction: the record cannot change between reading its owner and writing it back.
    const existing = store.get(id);

    existing.onerror = () => reject(existing.error);

    existing.onsuccess = () => {
      const previous = existing.result as ChatHistoryItem | undefined;
      const request = store.put({
        id,
        messages,
        urlId,
        description,
        timestamp: timestamp ?? new Date().toISOString(),
        metadata,
        ownerId: currentOwnerId() ?? previous?.ownerId,
      });

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    };
  });
}

/**
 * Attribute legacy chats to the account that owns them — the plan comes from `planAdoption`.
 *
 * Records written before ownership existed carry none, and `ownsLocalRecord` gives an unstamped
 * record to nobody, so without this every pre-existing conversation would silently vanish from its
 * own owner's sidebar on upgrade. Stamping is the ONLY mutation here: messages, urlId, description,
 * timestamp and metadata are written back exactly as found.
 *
 * A record that disappeared between planning and applying is skipped rather than recreated — the
 * plan is a list of ids, and putting one back would resurrect a chat the user deleted in another tab.
 */
export async function stampChatOwners(db: IDBDatabase, ids: readonly string[], ownerId: string): Promise<number> {
  if (ids.length === 0) {
    return 0;
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readwrite');
    const store = transaction.objectStore('chats');
    let stamped = 0;

    for (const id of ids) {
      const read = store.get(id);

      read.onsuccess = () => {
        const record = read.result as ChatHistoryItem | undefined;

        // Gone, or claimed by someone else since the plan was made. Both mean: not ours to touch.
        if (!record || record.ownerId !== undefined) {
          return;
        }

        store.put({ ...record, ownerId });
        stamped += 1;
      };
    }

    transaction.oncomplete = () => resolve(stamped);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function getMessages(db: IDBDatabase, id: string): Promise<ChatHistoryItem> {
  return (await getMessagesById(db, id)) || (await getMessagesByUrlId(db, id));
}

export async function getMessagesByUrlId(db: IDBDatabase, id: string): Promise<ChatHistoryItem> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const index = store.index('urlId');
    const request = index.get(id);

    request.onsuccess = () => resolve(request.result as ChatHistoryItem);
    request.onerror = () => reject(request.error);
  });
}

export async function getMessagesById(db: IDBDatabase, id: string): Promise<ChatHistoryItem> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const request = store.get(id);

    request.onsuccess = () => resolve(request.result as ChatHistoryItem);
    request.onerror = () => reject(request.error);
  });
}

export async function deleteById(db: IDBDatabase, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['chats', 'snapshots'], 'readwrite'); // Add snapshots store to transaction
    const chatStore = transaction.objectStore('chats');
    const snapshotStore = transaction.objectStore('snapshots');

    const deleteChatRequest = chatStore.delete(id);
    const deleteSnapshotRequest = snapshotStore.delete(id); // Also delete snapshot

    let chatDeleted = false;
    let snapshotDeleted = false;

    const checkCompletion = () => {
      if (chatDeleted && snapshotDeleted) {
        resolve(undefined);
      }
    };

    deleteChatRequest.onsuccess = () => {
      chatDeleted = true;
      checkCompletion();
    };
    deleteChatRequest.onerror = () => reject(deleteChatRequest.error);

    deleteSnapshotRequest.onsuccess = () => {
      snapshotDeleted = true;
      checkCompletion();
    };

    deleteSnapshotRequest.onerror = (event) => {
      if ((event.target as IDBRequest).error?.name === 'NotFoundError') {
        snapshotDeleted = true;
        checkCompletion();
      } else {
        reject(deleteSnapshotRequest.error);
      }
    };

    transaction.oncomplete = () => {
      // This might resolve before checkCompletion if one operation finishes much faster
    };
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function getNextId(db: IDBDatabase): Promise<string> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const request = store.getAllKeys();

    request.onsuccess = () => {
      const highestId = request.result.reduce((cur, acc) => Math.max(+cur, +acc), 0);
      resolve(String(+highestId + 1));
    };

    request.onerror = () => reject(request.error);
  });
}

export async function getUrlId(db: IDBDatabase, id: string): Promise<string> {
  const idList = await getUrlIds(db);

  if (!idList.includes(id)) {
    return id;
  } else {
    let i = 2;

    while (idList.includes(`${id}-${i}`)) {
      i++;
    }

    return `${id}-${i}`;
  }
}

async function getUrlIds(db: IDBDatabase): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const idList: string[] = [];

    const request = store.openCursor();

    request.onsuccess = (event: Event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;

      if (cursor) {
        idList.push(cursor.value.urlId);
        cursor.continue();
      } else {
        resolve(idList);
      }
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

/** @returns The new chat's address: its server chat id when it belongs to a project, else one made for this browser. */
export async function createChatFromMessages(
  db: IDBDatabase,
  description: string,
  messages: Message[],
  metadata?: IChatMetadata,
): Promise<string> {
  const newId = await getNextId(db);
  const newUrlId = metadata?.serverChatId ?? (await getUrlId(db, newId));

  await setMessages(
    db,
    newId,
    messages,
    newUrlId,
    description,
    undefined, // Use the current timestamp
    metadata,
  );

  return newUrlId;
}

export async function updateChatMetadata(
  db: IDBDatabase,
  id: string,
  metadata: IChatMetadata | undefined,
): Promise<void> {
  const chat = await getMessages(db, id);

  if (!chat) {
    throw new Error('Chat not found');
  }

  await setMessages(db, id, chat.messages, chat.urlId, chat.description, chat.timestamp, metadata);
}

export async function getSnapshot(db: IDBDatabase, chatId: string): Promise<Snapshot | undefined> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('snapshots', 'readonly');
    const store = transaction.objectStore('snapshots');
    const request = store.get(chatId);

    request.onsuccess = () => resolve(request.result?.snapshot as Snapshot | undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function setSnapshot(db: IDBDatabase, chatId: string, snapshot: Snapshot): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('snapshots', 'readwrite');
    const store = transaction.objectStore('snapshots');
    const request = store.put({ chatId, snapshot });

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function deleteSnapshot(db: IDBDatabase, chatId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('snapshots', 'readwrite');
    const store = transaction.objectStore('snapshots');
    const request = store.delete(chatId);

    request.onsuccess = () => resolve();

    request.onerror = (event) => {
      if ((event.target as IDBRequest).error?.name === 'NotFoundError') {
        resolve();
      } else {
        reject(request.error);
      }
    };
  });
}
