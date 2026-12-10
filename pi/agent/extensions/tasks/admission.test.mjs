import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiJiti } from '../../../test-helpers.mjs';
const jiti = await createPiJiti(import.meta.url);
const { reserveSpec, reserveJob } = await jiti.import('./admission.ts');
const independent = await (await createPiJiti(import.meta.url)).import('./admission.ts');

test('spec and job reservations exclude each other synchronously and release idempotently', () => {
  const owner = {}, other = {};
  const spec = reserveSpec(owner);
  assert.throws(() => independent.reserveJob(owner), /unavailable during a workflow/);
  assert.throws(() => reserveSpec(owner), /already running/);
  const otherJob = reserveJob(other); otherJob();
  spec(); spec();
  const a = reserveJob(owner), b = independent.reserveJob(owner);
  assert.throws(() => reserveSpec(owner), /Stop background/);
  a(); a();
  assert.throws(() => reserveSpec(owner), /Stop background/);
  b();
  const next = reserveSpec(owner); next();
});
