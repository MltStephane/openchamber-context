import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildReport } from './breakdown.ts';
import type { ContextReport, SessionUsage } from './breakdown.ts';

const usage = (overrides: Partial<SessionUsage>): SessionUsage => ({
  source: 'opencode',
  model: 'openai/unlisted-model',
  catalogLimit: null,
  inputLimit: null,
  turns: [{ context: 12_000, output: 500, cacheRead: 0 }],
  compactedSinceLastTurn: false,
  firstUserMessageChars: 0,
  toolCalls: [],
  messageChars: { user: 0, notices: 0, text: 0, reasoning: 0, toolCalls: 0 },
  lastTurnAt: null,
  cacheTtlMs: null,
  compaction: { share: 0.1, min: 0 },
  ...overrides,
});

function okReport(overrides: Partial<SessionUsage>): Extract<ContextReport, { status: 'ok' }> {
  const report = buildReport(usage(overrides), [], [], null);
  assert.equal(report.status, 'ok');
  return report as Extract<ContextReport, { status: 'ok' }>;
}

test('the threshold is taken on the input limit when it is below the window', () => {
  const report = okReport({ catalogLimit: 400_000, inputLimit: 272_000 });
  assert.equal(report.limit, 400_000);
  assert.equal(report.compaction.threshold, 244_800);
  assert.equal(report.compaction.buffer, 155_200);
});

test('the threshold is taken on the window without an input limit', () => {
  const report = okReport({ catalogLimit: 400_000 });
  assert.equal(report.limit, 400_000);
  assert.equal(report.compaction.threshold, 360_000);
  assert.equal(report.compaction.buffer, 40_000);
});

test('an input limit above the window does not raise the threshold', () => {
  assert.equal(okReport({ catalogLimit: 200_000, inputLimit: 272_000 }).compaction.threshold, 180_000);
});

test('a window no source gave is reported as estimated', () => {
  const report = okReport({ catalogLimit: null });
  assert.equal(report.limit, 200_000);
  assert.equal(report.limitEstimated, true);
});

test('a window a source gave is not estimated', () => {
  assert.equal(okReport({ catalogLimit: 400_000 }).limitEstimated, false);
});

test('a compaction after the last call hides the total from before it', () => {
  assert.deepEqual(buildReport(usage({ compactedSinceLastTurn: true }), [], [], null), { status: 'compacted', source: 'opencode' });
});
