const protocolKinds = new Map([[1, 'sacred-artifact'], [3, 'history'], [4, 'research']]);

export const needsProvenance = (kind) => protocolKinds.has(Number(kind));

export function verifyProvenance(kind, metadata) {
  const expected = protocolKinds.get(Number(kind));
  if (!expected) return;
  if (metadata?.schema !== 'yugala-heritage-v1' || metadata?.kind !== expected
      || typeof metadata.summary !== 'string' || !metadata.summary.trim()) {
    throw new Error('Use the heritage metadata format and specify the record kind and summary.');
  }
  if (!Array.isArray(metadata.sources) || !metadata.sources.length || metadata.sources.some((source) =>
    typeof source?.citation !== 'string' || !source.citation.trim())) {
    throw new Error('Add at least one source with a citation to the heritage metadata.');
  }
  if (expected === 'history' && (typeof metadata.dateClaim !== 'string' || !metadata.dateClaim.trim())) {
    throw new Error('Record the claimed date or period in the history metadata.');
  }
}
