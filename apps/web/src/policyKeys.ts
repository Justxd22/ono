import type { PolicySigningKey } from './signedPolicy';

// Official signing and offline recovery keys are pinned in release source, never supplied by
// mutable runtime configuration. Signet development intentionally has no policy keys yet.
export const policySigningKeys: readonly PolicySigningKey[] = [];

export function selectPolicyKeys(ids: string[]): PolicySigningKey[] {
  if (!Array.isArray(ids) || ids.length === 0)
    throw new Error('Policy registry has no pinned key IDs');
  const selected = ids.map((id) => policySigningKeys.find((key) => key.id === id.toLowerCase()));
  if (selected.some((key) => !key)) throw new Error('Runtime requested an unpinned policy key ID');
  return selected as PolicySigningKey[];
}
