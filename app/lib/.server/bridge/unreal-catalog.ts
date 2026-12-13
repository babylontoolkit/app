/**
 * The server's catalog of Unreal Editor tools, per computer and project (unreal-engine-control D-P3).
 *
 * The editor's tools change between engine versions, so they are never declared one by one: the model lists them
 * with `unreal_tools` and calls one by exact name with `unreal_call`. To tier a call BEFORE consent, the server
 * needs the tool's toolset and access mode, so every `unreal.tools` result fills this catalog. A new editor
 * session id in the hello clears it (the editor restarted, and its tools may have changed), and a call to a tool
 * the catalog does not hold lists the tools first (`service.ts`). Each project has its own catalog, because each has its
 * own editor, on its own engine version, with its own plugins.
 *
 * In memory, on the one server instance that holds the relay (D5). The helper classifies every call again from its
 * own live listing and is authoritative, so a stale or empty catalog can only make the server ask MORE often.
 */
import type { UnrealAccessModeLookup } from '~/lib/bridge/unreal-tiers';
import { toolsetOf } from '~/lib/bridge/unreal-tiers';

/** What the catalog keeps about one editor tool. */
export interface UnrealCatalogEntry {
  toolset: string;

  /** `read`, `write` or `execute`, from the tool's `annotations.accessMode`; absent when the editor gave none. */
  accessMode?: string;
}

/** One tool of an `unreal.tools` listing, as the helper returns it. */
export interface UnrealListedTool {
  name: string;
  toolset?: string;
  accessMode?: string;
}

/**
 * The JSON an `unreal.tools` job answers with (T6): the editor's session and its tools. A listing too long for one
 * result names only the toolsets (`tools: []`, `toolsets: [{ name, tools }]`, `note`) — then `summarized` is true
 * and a missing tool says nothing about whether the editor has it.
 */
export interface UnrealToolListing {
  editorSessionId?: string;
  tools: UnrealListedTool[];
  summarized?: boolean;
}

/** The editor a catalog describes: one project on one paired computer. */
export interface UnrealEditorKey {
  deviceId: string;

  /** The project's name, as its calls name it. */
  project: string;
}

/** One editor's catalog: the session it was listed from, and the tools by exact name. */
interface EditorCatalog {
  editorSessionId?: string;
  tools: Map<string, UnrealCatalogEntry>;
}

const catalogs = new Map<string, EditorCatalog>();

/**
 * The map key of one editor's catalog.
 * @param editor - The computer and the project.
 * @returns A key no other pair of device and project has.
 */
function catalogKey(editor: UnrealEditorKey): string {
  return JSON.stringify([editor.deviceId, editor.project]);
}

/**
 * Records the tools of one `unreal.tools` listing for a project's editor. A listing from a different editor session than
 * the one held replaces the catalog; one from the same session adds to it (a toolset-filtered listing lists a part).
 * @param editor - The editor the listing came from.
 * @param listing - The parsed listing.
 */
export function rememberUnrealTools(editor: UnrealEditorKey, listing: UnrealToolListing): void {
  const held = catalogs.get(catalogKey(editor));
  const sameSession = held !== undefined && held.editorSessionId === listing.editorSessionId;
  const catalog: EditorCatalog = sameSession ? held : { editorSessionId: listing.editorSessionId, tools: new Map() };

  for (const tool of listing.tools) {
    const entry: UnrealCatalogEntry = { toolset: tool.toolset ?? toolsetOf(tool.name) };

    if (tool.accessMode) {
      entry.accessMode = tool.accessMode;
    }

    catalog.tools.set(tool.name, entry);
  }

  catalogs.set(catalogKey(editor), catalog);
}

/**
 * The catalog entry of one tool, by its exact name.
 * @param editor - The computer and the project.
 * @param toolName - The tool's full name.
 * @returns The entry, or undefined when the catalog does not hold it.
 */
export function lookupUnrealTool(editor: UnrealEditorKey, toolName: string): UnrealCatalogEntry | undefined {
  return catalogs.get(catalogKey(editor))?.tools.get(toolName);
}

/**
 * Drops a project's catalog, so the next editor tool call lists the tools first.
 * @param editor - The computer and the project.
 */
export function forgetUnrealTools(editor: UnrealEditorKey): void {
  catalogs.delete(catalogKey(editor));
}

/**
 * Clears a project's catalog when the hello reports a different editor session than the one the catalog was listed
 * from (D-P3). A hello with no editor session (the editor is stopped) keeps it: the next start brings a new session.
 * @param editor - The computer and the project.
 * @param editorSessionId - The project's editor session id in the device's latest hello.
 */
export function syncUnrealCatalogSession(editor: UnrealEditorKey, editorSessionId: string | undefined): void {
  const held = catalogs.get(catalogKey(editor));

  if (held && editorSessionId !== undefined && held.editorSessionId !== editorSessionId) {
    catalogs.delete(catalogKey(editor));
  }
}

/**
 * The access-mode lookup the tier rules take (`classifyUnrealTool`), over one project's catalog.
 * @param editor - The computer and the project.
 * @returns A lookup by exact tool name.
 */
export function unrealAccessModeLookup(editor: UnrealEditorKey): UnrealAccessModeLookup {
  return (toolName: string) => lookupUnrealTool(editor, toolName)?.accessMode;
}

/**
 * Parses the text of a successful `unreal.tools` job into a listing, in any of the helper's shapes: full, without
 * schemas, without descriptions, or the toolset summary. Tools without a string name are skipped.
 * @param text - The job's result text: the JSON `{ editorSessionId, tools: [...] }` (or the summary shape).
 * @returns The listing, or null when the text is not one.
 */
export function parseUnrealToolListing(text: string): UnrealToolListing | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { tools?: unknown }).tools)) {
    return null;
  }

  const { editorSessionId, tools, toolsets } = parsed as {
    editorSessionId?: unknown;
    tools: unknown[];
    toolsets?: unknown;
  };
  const listing: UnrealToolListing = { tools: tools.flatMap((tool): UnrealListedTool[] => toListedTool(tool)) };

  if (typeof editorSessionId === 'string') {
    listing.editorSessionId = editorSessionId;
  }

  if (Array.isArray(toolsets)) {
    listing.summarized = true;
  }

  return listing;
}

/**
 * One listed tool from untrusted JSON.
 * @param value - One element of the listing's `tools`.
 * @returns The tool, or an empty list when it has no name.
 */
function toListedTool(value: unknown): UnrealListedTool[] {
  if (!value || typeof value !== 'object') {
    return [];
  }

  const { name, toolset, accessMode } = value as { name?: unknown; toolset?: unknown; accessMode?: unknown };

  if (typeof name !== 'string' || name.length === 0) {
    return [];
  }

  const tool: UnrealListedTool = { name };

  if (typeof toolset === 'string' && toolset.length > 0) {
    tool.toolset = toolset;
  }

  if (typeof accessMode === 'string' && accessMode.length > 0) {
    tool.accessMode = accessMode;
  }

  return [tool];
}

/** Empties every catalog — for tests. */
export function resetUnrealCatalogsForTests(): void {
  catalogs.clear();
}
