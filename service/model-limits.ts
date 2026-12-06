import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** A model's window (`context`) and the part of it a request may fill (`input`), when OpenCode gives them. */
export type ModelLimit = { context: number | null; input: number | null };

type RawLimit = { context?: unknown; input?: unknown };
type RuntimeModel = { id?: unknown; providerID?: unknown; limit?: RawLimit };
type ModelsCatalog = Record<string, { models?: Record<string, { limit?: RawLimit }> }>;
type ServiceInfo = { url?: unknown; password?: unknown };

/** What `runtimeLimit` reaches outside the process, replaceable in tests. */
export type RuntimeAccess = { servicePath: string; fetch: typeof fetch; now: () => number };

const SERVICE_PATH = join(homedir(), '.local/state/opencode/service.json');
const MODELS_CATALOG_PATH = join(homedir(), '.cache/opencode/models.json');
const SERVICE_USER = 'opencode';
/** The page waits on this call: a server that does not answer must not hold it. */
const REQUEST_TIMEOUT_MS = 2000;
/** The page refreshes after every turn; the model list does not change that often. */
const MODELS_TTL_MS = 60_000;
/** One report reads the limits once per subagent: a server that just failed is not asked again within it. */
const FAILURE_TTL_MS = 10_000;

const DEFAULT_ACCESS: RuntimeAccess = { servicePath: SERVICE_PATH, fetch: (...args) => fetch(...args), now: Date.now };

const positive = (value: unknown): number | null => (typeof value === 'number' && value > 0 ? value : null);

/** Null when the source gives neither figure, so the next source gets its turn. */
function toModelLimit(raw: RawLimit | undefined): ModelLimit | null {
  const limit = { context: positive(raw?.context), input: positive(raw?.input) };
  return limit.context === null && limit.input === null ? null : limit;
}

/**
 * What OpenCode compacts against (https://opencode.ai/docs/compaction/): `input` capped by
 * `context`, or the one the model has.
 */
export function compactionWindow(limit: ModelLimit): number | null {
  const context = positive(limit.context);
  const input = positive(limit.input);
  if (context !== null && input !== null) return Math.min(input, context);
  return input ?? context;
}

/** The limits of one model in the body of OpenCode's `GET /api/model`. */
export function findModelLimit(response: unknown, providerID: string, modelID: string): ModelLimit | null {
  const models = (response as { data?: unknown } | null)?.data;
  if (!Array.isArray(models)) return null;
  const model = (models as (RuntimeModel | null)[]).find((entry) => entry?.providerID === providerID && entry.id === modelID);
  return toModelLimit(model?.limit);
}

const runtimeModels = new Map<string, { readAt: number; response: unknown }>();
const runtimeFailures = new Map<string, { failedAt: number; error: unknown }>();

/**
 * The limits the running OpenCode server applies to a model: unlike the models.dev cache, they
 * carry what the provider and the user's config changed. Null whenever the server cannot say.
 */
export async function runtimeLimit(
  providerID: string,
  modelID: string,
  directory: string | null,
  access: RuntimeAccess = DEFAULT_ACCESS,
): Promise<ModelLimit | null> {
  try {
    return findModelLimit(await readRuntimeModels(directory, access), providerID, modelID);
  } catch {
    return null;
  }
}

async function readRuntimeModels(directory: string | null, access: RuntimeAccess): Promise<unknown> {
  const key = directory ?? '';
  const cached = runtimeModels.get(key);
  if (cached && access.now() - cached.readAt < MODELS_TTL_MS) return cached.response;
  const failure = runtimeFailures.get(key);
  if (failure && access.now() - failure.failedAt < FAILURE_TTL_MS) throw failure.error;

  try {
    const response = await fetchRuntimeModels(directory, access);
    runtimeModels.set(key, { readAt: access.now(), response });
    runtimeFailures.delete(key);
    return response;
  } catch (error) {
    runtimeFailures.set(key, { failedAt: access.now(), error });
    throw error;
  }
}

async function fetchRuntimeModels(directory: string | null, access: RuntimeAccess): Promise<unknown> {
  const service = JSON.parse(readFileSync(access.servicePath, 'utf8')) as ServiceInfo;
  if (typeof service.url !== 'string' || typeof service.password !== 'string') throw new Error('incomplete service file');
  const query = directory ? `?location[directory]=${encodeURIComponent(directory)}` : '';
  const answer = await access.fetch(`${service.url}/api/model${query}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${SERVICE_USER}:${service.password}`).toString('base64')}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!answer.ok) throw new Error(`model list answered ${answer.status}`);
  return (await answer.json()) as unknown;
}

// The service stops after ten quiet minutes, so a catalog read once stays fresh enough.
let catalog: ModelsCatalog | null = null;

/** The limits in OpenCode's models.dev cache, a file not every install has, for when the server cannot be asked. */
export function catalogLimit(providerID: string, modelID: string): ModelLimit | null {
  try {
    catalog ??= JSON.parse(readFileSync(MODELS_CATALOG_PATH, 'utf8')) as ModelsCatalog;
  } catch {
    return null;
  }
  return toModelLimit(catalog[providerID]?.models?.[modelID]?.limit);
}
