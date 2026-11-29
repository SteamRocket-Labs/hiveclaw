import { useEffect, useState } from 'react';

import { fileApi, type FileVersionSummary, type ResourceAuthorityOptions } from '../../api/domains/files';

export type ArtifactVersionOption = {
  /** '' is the delivered snapshot the card points at; anything else is a stored file version. */
  id: string;
  /** 1-based version number among the stored versions, oldest first. Null for an unmatched delivery. */
  number: number | null;
  createdAt: string | null;
};

/**
 * The canvas version list of a workspace file: the delivered snapshot first (named by its
 * version number when its content hash matches a stored version), then the older ones.
 * Best effort: any failure leaves only the delivered snapshot, so the canvas never blocks on it.
 */
export function useArtifactVersions({ agentId, path, contentHash, enabled, authority }: {
  agentId: string | undefined;
  path: string;
  contentHash?: string;
  enabled: boolean;
  authority?: ResourceAuthorityOptions;
}): ArtifactVersionOption[] {
  const [versions, setVersions] = useState<{ key: string; list: ArtifactVersionOption[] }>({ key: '', list: [] });
  const key = `${agentId}:${path}:${contentHash || ''}:${authority?.operatorView ? authority.reason : 'owner'}`;
  useEffect(() => {
    if (!enabled || !agentId) return undefined;
    let live = true;
    let request: ReturnType<typeof fileApi.versions>;
    // The API throws at once when operator view has no audit reason; the list is optional either way.
    try { request = fileApi.versions(agentId, path, 0, 20, authority); } catch { return undefined; }
    request.then((page) => {
      if (!live) return;
      const stored = page.versions.filter((version: FileVersionSummary) => version.state === 'available');
      const numbered = stored.map((version, index) => ({
        id: version.version_id,
        number: page.total - page.offset - index,
        createdAt: version.created_at,
        hash: version.content_hash,
      }));
      const delivered = numbered.find((version) => contentHash && version.hash === contentHash);
      const list: ArtifactVersionOption[] = [
        { id: '', number: delivered?.number ?? null, createdAt: delivered?.createdAt ?? null },
        ...numbered.filter((version) => version !== delivered).map(({ hash: _hash, ...option }) => option),
      ];
      setVersions({ key, list });
    }).catch(() => { if (live) setVersions({ key, list: [] }); });
    return () => { live = false; };
    // authority is derived from the same identity as `key`; a new object each render must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);
  return versions.key === key ? versions.list : [];
}
