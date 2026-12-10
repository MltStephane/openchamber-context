const DEFAULT_LIMIT = 200_000;
const ONE_MILLION = 1_000_000;

/**
 * Models with a 1M window whose id does not say so. Taken from the local
 * Claude provider's catalog on 2026-11-15, for when it cannot be read.
 */
const KNOWN_LIMITS: Record<string, number> = {
  'claude-opus-5-5': ONE_MILLION,
  'claude-fable-5-2': ONE_MILLION,
  'claude-fable-5-1': ONE_MILLION,
  'claude-sonnet-5-5': ONE_MILLION,
  'claude-haiku-5-5': ONE_MILLION,
  'claude-sonnet-5': ONE_MILLION,
  'claude-opus-4-8': ONE_MILLION,
  'claude-opus-4-7': ONE_MILLION,
};

/** `estimated` when no source gave the window, so it is only what the model id tells. */
export type ContextLimit = { tokens: number; estimated: boolean };

/** The catalog's window when a source gives one, else what the model id tells. */
export function contextLimit(model: string | null, catalogLimit: number | null): ContextLimit {
  if (catalogLimit && catalogLimit > 0) return { tokens: catalogLimit, estimated: false };
  return { tokens: fallbackLimit(model), estimated: true };
}

function fallbackLimit(model: string | null): number {
  if (!model) return DEFAULT_LIMIT;
  const id = model.toLowerCase();
  if (id.includes('1m')) return ONE_MILLION;
  const bareId = id.slice(id.lastIndexOf('/') + 1);
  return KNOWN_LIMITS[bareId] ?? DEFAULT_LIMIT;
}
