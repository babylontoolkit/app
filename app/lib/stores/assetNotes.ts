/**
 * Asset component references for the agent context (SPEC §4.9).
 *
 * When a user adds a store asset (`introspectStoreAssetUrl`) or uploads a model of their own
 * (`addAssetToProject`), the browser reads its components and drops the resulting reference here. Chat reads
 * this atom into the `/api/agent` body's `assetNotes`, so the agent writes logic against the asset's REAL
 * components. Both are read in the browser: the server never fetches a hosted store URL, and it never sees
 * an uploaded file.
 *
 * De-duplicated and bounded: a reference is keyed by its heading line so re-adding the same asset does
 * not stack duplicates, and the list is capped so it can never grow into a context-budget problem (§4.2.8).
 */
import { atom } from 'nanostores';
import { componentReferenceHeading } from '~/lib/assets/introspect';

/** Cap the notes so an over-eager add loop can never bloat the generation context (§4.2.8). */
const MAX_NOTES = 12;

export const assetNotesAtom = atom<string[]>([]);

/** The first line of a component reference (`# Asset Component Reference: car.glb`) — its identity. */
function headingOf(reference: string): string {
  return reference.split('\n', 1)[0] ?? reference;
}

export function addAssetNote(reference: string): void {
  const heading = headingOf(reference);
  const existing = assetNotesAtom.get().filter((n) => headingOf(n) !== heading);

  assetNotesAtom.set([...existing, reference].slice(-MAX_NOTES));
}

/** Does the agent already have this asset's components? `assetName` is the name the reference was made with. */
export function hasAssetNote(notes: string[], assetName: string): boolean {
  return notes.some((note) => headingOf(note) === componentReferenceHeading(assetName));
}

/** Forget an asset the user removed, so the agent does not write logic against a file that is gone. */
export function removeAssetNote(assetName: string): void {
  const heading = componentReferenceHeading(assetName);

  assetNotesAtom.set(assetNotesAtom.get().filter((note) => headingOf(note) !== heading));
}

/** Cleared when switching projects, so one project's asset notes never leak into another's context. */
export function clearAssetNotes(): void {
  assetNotesAtom.set([]);
}
