import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { versionOf } = createRequire(import.meta.url)('../api/config.js');

test('version: the pull request number of the deployed commit, else its short hash', () => {
  assert.deepEqual(versionOf({ VERCEL_GIT_COMMIT_MESSAGE: 'Trips: each place opens as its own page (#59)', VERCEL_GIT_COMMIT_SHA: 'f98b8739c6f6' }), { version: '59', commit: 'f98b873' });
  assert.deepEqual(versionOf({ VERCEL_GIT_COMMIT_MESSAGE: 'Merge pull request #58 from ahlasahla2026-ux/parent-written-push', VERCEL_GIT_COMMIT_SHA: '87cfdbb000' }), { version: '58', commit: '87cfdbb' });
  assert.deepEqual(versionOf({ VERCEL_GIT_COMMIT_MESSAGE: 'Fix a typo', VERCEL_GIT_COMMIT_SHA: '1234567890' }), { version: '1234567', commit: '1234567' });
  assert.deepEqual(versionOf({}), { version: '', commit: '' });
});
