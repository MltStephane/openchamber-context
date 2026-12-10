import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compactionWindow, findModelLimit, runtimeLimit } from './model-limits.ts';
import type { RuntimeAccess } from './model-limits.ts';

const MODELS_RESPONSE = {
  location: { directory: '/project' },
  data: [
    { id: 'fable', modelID: 'fable', providerID: 'claude-agent', limit: { context: 1_000_000, output: 0 } },
    { id: 'gpt-5', modelID: 'gpt-5', providerID: 'openai', limit: { context: 400_000, input: 272_000, output: 128_000 } },
  ],
};
const SERVICE_PASSWORD = 'not-a-real-password';

function serviceFile(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'model-limits-')), 'service.json');
  writeFileSync(path, JSON.stringify({ url: 'http://127.0.0.1:1', password: SERVICE_PASSWORD }));
  return path;
}

const answering = (body: unknown, status = 200): typeof fetch => async () => new Response(JSON.stringify(body), { status });

test('compactionWindow caps input by context', () => {
  assert.equal(compactionWindow({ context: 400_000, input: 272_000 }), 272_000);
  assert.equal(compactionWindow({ context: 200_000, input: 272_000 }), 200_000);
});

test('compactionWindow uses the only limit a model has', () => {
  assert.equal(compactionWindow({ context: null, input: 272_000 }), 272_000);
  assert.equal(compactionWindow({ context: 400_000, input: null }), 400_000);
  assert.equal(compactionWindow({ context: 400_000, input: 0 }), 400_000);
  assert.equal(compactionWindow({ context: null, input: null }), null);
});

test('findModelLimit reads the model matching provider and id', () => {
  assert.deepEqual(findModelLimit(MODELS_RESPONSE, 'openai', 'gpt-5'), { context: 400_000, input: 272_000 });
  assert.deepEqual(findModelLimit(MODELS_RESPONSE, 'claude-agent', 'fable'), { context: 1_000_000, input: null });
});

test('findModelLimit returns null for a model or a body it does not know', () => {
  assert.equal(findModelLimit(MODELS_RESPONSE, 'openai', 'fable'), null);
  assert.equal(findModelLimit(MODELS_RESPONSE, 'openai', 'unknown'), null);
  assert.equal(findModelLimit({ data: 'nope' }, 'openai', 'gpt-5'), null);
  assert.equal(findModelLimit(null, 'openai', 'gpt-5'), null);
  assert.equal(findModelLimit({ data: [{ id: 'gpt-5', providerID: 'openai', limit: { context: 0 } }] }, 'openai', 'gpt-5'), null);
});

test('runtimeLimit asks the server with basic auth and the session directory', async () => {
  const requests: { url: string; authorization: string | null }[] = [];
  const access: RuntimeAccess = {
    servicePath: serviceFile(),
    now: () => 0,
    fetch: async (input, init) => {
      requests.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify(MODELS_RESPONSE));
    },
  };
  assert.deepEqual(await runtimeLimit('openai', 'gpt-5', '/asked project', access), { context: 400_000, input: 272_000 });
  assert.deepEqual(requests, [
    {
      url: 'http://127.0.0.1:1/api/model?location[directory]=%2Fasked%20project',
      authorization: `Basic ${Buffer.from(`opencode:${SERVICE_PASSWORD}`).toString('base64')}`,
    },
  ]);
});

test('runtimeLimit keeps the model list for a minute, per directory', async () => {
  let calls = 0;
  let now = 0;
  const access: RuntimeAccess = {
    servicePath: serviceFile(),
    now: () => now,
    fetch: async () => {
      calls += 1;
      return new Response(JSON.stringify(MODELS_RESPONSE));
    },
  };
  await runtimeLimit('openai', 'gpt-5', '/cached', access);
  now = 59_000;
  await runtimeLimit('openai', 'gpt-5', '/cached', access);
  assert.equal(calls, 1);
  now = 61_000;
  await runtimeLimit('openai', 'gpt-5', '/cached', access);
  assert.equal(calls, 2);
});

test('runtimeLimit returns null without a service file', async () => {
  let called = false;
  const access: RuntimeAccess = {
    servicePath: join(tmpdir(), 'model-limits-missing', 'service.json'),
    now: () => 0,
    fetch: async () => {
      called = true;
      return new Response('{}');
    },
  };
  assert.equal(await runtimeLimit('openai', 'gpt-5', '/no-service', access), null);
  assert.equal(called, false);
});

test('runtimeLimit returns null when the server fails', async () => {
  const servicePath = serviceFile();
  const failing: (typeof fetch)[] = [
    async () => {
      throw new TypeError('fetch failed');
    },
    answering({}, 401),
    async () => new Response('not json'),
  ];
  for (const [index, fetch] of failing.entries()) {
    assert.equal(await runtimeLimit('openai', 'gpt-5', `/failing-${index}`, { servicePath, now: () => 0, fetch }), null);
  }
});

test('runtimeLimit does not ask a failing server again for ten seconds', async () => {
  let calls = 0;
  let now = 0;
  let fetch: typeof globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  const access: RuntimeAccess = {
    servicePath: serviceFile(),
    now: () => now,
    fetch: (...args) => {
      calls += 1;
      return fetch(...args);
    },
  };
  assert.equal(await runtimeLimit('openai', 'gpt-5', '/unanswered', access), null);
  now = 9_000;
  fetch = answering(MODELS_RESPONSE);
  assert.equal(await runtimeLimit('openai', 'gpt-5', '/unanswered', access), null);
  assert.equal(calls, 1);
  now = 11_000;
  assert.deepEqual(await runtimeLimit('openai', 'gpt-5', '/unanswered', access), { context: 400_000, input: 272_000 });
  assert.equal(calls, 2);
});
