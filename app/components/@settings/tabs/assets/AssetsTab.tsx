/**
 * The Assets tab (SPEC §4.9).
 *
 * Two sections: the STORE catalog (hosted scenes, interactive prefabs, packs — read from
 * `/api/assets/catalog`) and YOUR UPLOADS for the current project (models/textures/audio).
 *
 * An upload never leaves the computer: `addAssetToProject` checks the file here and writes it into the open
 * project, so the list is simply the project's own uploads folder. A model is read for Toolkit components on
 * the way in, and the tab surfaces whether that happened ("components read").
 */
import { useEffect, useState } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { projectId as projectIdStore } from '~/lib/persistence';
import { addAssetToProject, removeUploadedAsset, uploadedAssets } from '~/lib/assets/add-to-project';
import { introspectStoreAssetUrl } from '~/lib/assets/store-introspect';
import { MAX_ASSET_FILE_BYTES } from '~/lib/assets/validate';
import { addAssetNote, assetNotesAtom, hasAssetNote } from '~/lib/stores/assetNotes';
import { isRestoreInFlight } from '~/lib/stores/restore-flag';
import { workbenchStore } from '~/lib/stores/workbench';

interface CatalogScene {
  id: string;
  title: string;
  description: string;
  sceneUrl: string;
  premium: boolean;
}
interface CatalogPrefab {
  id: string;
  title: string;
  description: string;
  components: string[];
  assetUrl?: string;
  premium: boolean;
}
interface CatalogPack {
  id: string;
  title: string;
  description: string;
  premium: boolean;
}
interface Catalog {
  scenes: CatalogScene[];
  prefabs: CatalogPrefab[];
  packs: CatalogPack[];
}

export function AssetsTab() {
  const activeProjectId = useStore(projectIdStore);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const assets = uploadedAssets(useStore(workbenchStore.files));
  const assetNotes = useStore(assetNotesAtom);
  const [uploading, setUploading] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/assets/catalog')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => data && setCatalog(data as Catalog))
      .catch(() => undefined);
  }, []);

  const onUpload = async (file: File) => {
    if (!activeProjectId) {
      toast.error('Open a project first.');
      return;
    }

    if (isRestoreInFlight()) {
      toast.error('Your project is still opening. Try again in a moment.');
      return;
    }

    if (file.size > MAX_ASSET_FILE_BYTES) {
      toast.error('That file is larger than 50 MB.');
      return;
    }

    setUploading(true);

    try {
      const result = await addAssetToProject(file.name, new Uint8Array(await file.arrayBuffer()));

      if (result.ok) {
        const components = result.hasComponents ? ' — components read for the agent' : '';
        toast.success(`Added to your project at ${result.destPath}${components}.`);
      } else {
        toast.error(result.message);
      }
    } catch (error) {
      toast.error(`Could not add the file to your project: ${(error as Error).message}`);
    } finally {
      setUploading(false);
    }
  };

  /**
   * Add a store-catalog asset to the current project (§4.9). The server gate decides: a free item is
   * added; a premium item the user does not own returns 402, and we start the one-time purchase. On a
   * successful add of a scene/prefab we introspect its GLB IN THE BROWSER so the agent learns its real
   * components (the server never fetches a hosted store URL).
   */
  const onAddCatalog = async (item: { id: string; title: string; premium: boolean; url?: string }) => {
    if (!activeProjectId) {
      toast.error('Open a project first.');
      return;
    }

    setAddingId(item.id);

    try {
      const response = await fetch(`/api/projects/${activeProjectId}/assets/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId: item.id }),
      });

      const data = (await response.json()) as {
        ok?: boolean;
        message?: string;
        reason?: string;
        item?: { url?: string };
      };

      if (response.ok && data.ok) {
        const url = data.item?.url ?? item.url;

        if (url) {
          const intro = await introspectStoreAssetUrl(url);

          if (intro.reference) {
            addAssetNote(intro.reference);
          }
        }

        toast.success(`Added "${item.title}" — the agent can use it now.`);

        return;
      }

      if (response.status === 402 && data.reason === 'needs-purchase') {
        const purchase = await fetch('/api/assets/purchase', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assetId: item.id }),
        });
        const pdata = (await purchase.json()) as { url?: string; message?: string };

        if (purchase.ok && pdata.url) {
          window.location.href = pdata.url; // Off to Stripe Checkout; the webhook grants on return.
          return;
        }

        toast.error(pdata.message ?? 'Could not start the purchase.');

        return;
      }

      if (response.status === 402 && data.reason === 'payments-not-configured') {
        toast.info('Premium purchases are not available on this server yet.');
        return;
      }

      toast.error(data.message ?? 'Could not add this asset.');
    } catch {
      toast.error('Could not reach the server. Please try again.');
    } finally {
      setAddingId(null);
    }
  };

  const onDelete = async (destPath: string) => {
    try {
      await removeUploadedAsset(destPath);
    } catch (error) {
      toast.error(`Could not remove the file: ${(error as Error).message}`);
    }
  };

  return (
    <div className="flex flex-col gap-6 p-1">
      <section>
        <h3 className="text-sm font-semibold text-bolt-elements-textPrimary">Your uploads</h3>
        <p className="text-xs text-bolt-elements-textSecondary mt-0.5">
          Add your own models (.glb/.gltf), textures, or audio. They go straight into your project. The agent reads a
          model's components automatically.
        </p>

        {!activeProjectId ? (
          <div className="mt-3 text-sm text-bolt-elements-textSecondary">Open a project to upload assets.</div>
        ) : (
          <>
            <label className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-accent-500 text-white text-sm cursor-pointer hover:bg-bolt-elements-button-primary-backgroundHover">
              <span className="i-ph:upload-simple" />
              {uploading ? 'Uploading…' : 'Upload asset'}
              <input
                type="file"
                className="hidden"
                accept=".glb,.gltf,.png,.jpg,.jpeg,.webp,.ktx2,.mp3,.ogg,.wav,.m4a"
                disabled={uploading}
                onChange={(e) => e.target.files?.[0] && onUpload(e.target.files[0])}
              />
            </label>

            <div className="mt-3 flex flex-col gap-1.5">
              {assets.length === 0 ? (
                <div className="text-sm text-bolt-elements-textSecondary">No uploads yet.</div>
              ) : (
                assets.map((asset) => (
                  <div
                    key={asset.destPath}
                    className="flex items-center gap-2 px-3 py-2 rounded-md border border-bolt-elements-borderColor"
                  >
                    <span className="i-ph:file-3d text-bolt-elements-textSecondary" />
                    <span className="text-sm text-bolt-elements-textPrimary flex-1 truncate">{asset.filename}</span>
                    {hasAssetNote(assetNotes, asset.destPath) && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-green-500/10 text-green-600 dark:text-green-400">
                        components read
                      </span>
                    )}
                    {asset.byteSize !== undefined && (
                      <span className="text-xs text-bolt-elements-textTertiary">
                        {(asset.byteSize / 1024 / 1024).toFixed(1)} MB
                      </span>
                    )}
                    <button
                      className="i-ph:trash text-bolt-elements-textTertiary hover:text-red-500"
                      onClick={() => void onDelete(asset.destPath)}
                      title="Remove from your project"
                    />
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </section>

      <section>
        <h3 className="text-sm font-semibold text-bolt-elements-textPrimary">Asset store</h3>
        <p className="text-xs text-bolt-elements-textSecondary mt-0.5">
          Hosted scenes and interactive prefabs you can add to any project.
        </p>

        {!catalog ? (
          <div className="mt-3 text-sm text-bolt-elements-textSecondary">Loading…</div>
        ) : (
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
            {[...catalog.prefabs, ...catalog.scenes].map((item) => (
              <div key={item.id} className="rounded-md border border-bolt-elements-borderColor p-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-bolt-elements-textPrimary">{item.title}</span>
                  {item.premium && (
                    <span className="text-xs px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-500">Premium</span>
                  )}
                </div>
                <p className="text-xs text-bolt-elements-textSecondary mt-1">{item.description}</p>
                {'components' in item && item.components.length > 0 && (
                  <div className="mt-1.5 text-xs text-bolt-elements-textTertiary">{item.components.join(' · ')}</div>
                )}
                <button
                  className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs bg-bolt-elements-button-secondary-background text-bolt-elements-textPrimary hover:bg-bolt-elements-button-secondary-backgroundHover disabled:opacity-60"
                  disabled={!activeProjectId || addingId === item.id}
                  title={activeProjectId ? undefined : 'Open a project first'}
                  onClick={() =>
                    onAddCatalog({
                      id: item.id,
                      title: item.title,
                      premium: item.premium,
                      url: 'assetUrl' in item ? item.assetUrl : 'sceneUrl' in item ? item.sceneUrl : undefined,
                    })
                  }
                >
                  <span
                    className={
                      addingId === item.id
                        ? 'i-svg-spinners:90-ring-with-bg'
                        : item.premium
                          ? 'i-ph:lock-key'
                          : 'i-ph:plus'
                    }
                  />
                  {item.premium ? 'Buy & add' : 'Add to project'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
