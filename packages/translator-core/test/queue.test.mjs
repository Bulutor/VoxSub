import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JobQueue } from '../src/queue.mjs';

function waitFor(predicate, timeoutMs = 2000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('timeout'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

test('runs jobs sequentially and emits progress', async () => {
  const starts = [];
  const queue = new JobQueue({
    concurrency: 1,
    runner: async (opts, { onProgress }) => {
      starts.push(opts.name);
      onProgress({ stage: 'work', percent: 50 });
      await new Promise((r) => setTimeout(r, 10));
      onProgress({ stage: 'work', percent: 100 });
      return { name: opts.name };
    },
  });
  const a = queue.add({ name: 'a' });
  const b = queue.add({ name: 'b' });
  await once(queue, 'update');
  await waitFor(() => queue.list().every((j) => j.state === 'done'));
  assert.deepEqual(starts, ['a', 'b']);
  assert.equal(queue.get(a).state, 'done');
  assert.equal(queue.get(b).state, 'done');
  assert.equal(queue.get(a).progress, 100);
});

test('persists completed jobs and restores them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-'));
  const persistPath = path.join(dir, 'queue.json');
  const queue = new JobQueue({
    persistPath,
    runner: async () => ({ ok: true }),
  });
  const id = queue.add({ name: 'persisted' });
  await waitFor(() => queue.get(id).state === 'done');
  queue.flush();
  const restored = new JobQueue({ persistPath, runner: async () => ({}) });
  const job = restored.get(id);
  assert.ok(job);
  assert.equal(job.state, 'done');
  assert.equal(job.options.name, 'persisted');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('removes a finished job record without touching its folder', async () => {
  const queue = new JobQueue({ runner: async () => ({ ok: true }) });
  const id = queue.add({ name: 'remove-me' });
  await waitFor(() => queue.get(id).state === 'done');
  assert.equal(queue.remove(id), true);
  assert.equal(queue.get(id), null);
  assert.deepEqual(queue.list(), []);
  assert.equal(queue.remove(id), false);
});

test('refuses to remove a running job', async () => {
  const queue = new JobQueue({
    runner: () => new Promise((resolve) => setTimeout(resolve, 50)),
  });
  const id = queue.add({ name: 'still-running' });
  await waitFor(() => queue.get(id).state === 'running');
  assert.equal(queue.remove(id), false);
  assert.ok(queue.get(id));
});

test('cancels a running job through its AbortSignal', async () => {
  const queue = new JobQueue({
    runner: (opts, { signal }) => new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 1000);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('canceled'));
      }, { once: true });
    }),
  });
  const id = queue.add({ name: 'cancel-me' });
  await waitFor(() => queue.get(id).state === 'running');
  assert.equal(queue.cancel(id), true);
  await waitFor(() => queue.get(id).state === 'canceled');
  assert.equal(queue.get(id).error, null);
});

test('stops at review when the runner returns a pending result', async () => {
  const queue = new JobQueue({
    runner: async () => ({ pending: true, calibratable: true, jobId: 'job-1' }),
  });
  const id = queue.add({ name: 'review-me' });
  await waitFor(() => queue.get(id).state === 'review');
  const job = queue.get(id);
  assert.equal(job.progress, 100);
  assert.equal(job.result.pending, true);
  assert.equal(queue.cancel(id), true);
  assert.equal(queue.get(id).state, 'canceled');
});

test('removes the job folder together with the record', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-dir-'));
  const jobsDir = path.join(root, 'jobs');
  const jobDir = path.join(jobsDir, 'job-folder');
  fs.mkdirSync(jobDir, { recursive: true });
  fs.writeFileSync(path.join(jobDir, 'export.srt'), 'x', 'utf8');
  const queue = new JobQueue({
    jobsDir,
    runner: async () => ({ pending: true, jobDir }),
  });
  const id = queue.add({ name: 'delete-files' });
  await waitFor(() => queue.get(id).state === 'review');
  assert.equal(queue.remove(id), true);
  assert.equal(queue.get(id), null);
  assert.equal(fs.existsSync(jobDir), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('refuses to delete a folder outside the jobs root', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-outside-'));
  const jobsDir = path.join(root, 'jobs');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(jobsDir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const queue = new JobQueue({
    jobsDir,
    runner: async () => ({ pending: true, jobDir: outside }),
  });
  const id = queue.add({ name: 'outside' });
  await waitFor(() => queue.get(id).state === 'review');
  assert.throws(() => queue.remove(id), /outside jobs dir/);
  assert.equal(fs.existsSync(outside), true);
  assert.ok(queue.get(id));
  fs.rmSync(root, { recursive: true, force: true });
});

test('exports a reviewed job and marks it done', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-export-'));
  const jobsDir = path.join(root, 'jobs');
  const jobDir = path.join(jobsDir, 'job-export');
  fs.mkdirSync(jobDir, { recursive: true });
  const queue = new JobQueue({
    jobsDir,
    runner: async () => ({ pending: true, jobDir }),
    exporter: async (targetDir, { onProgress }) => {
      assert.equal(targetDir, jobDir);
      onProgress({ stage: 'export', percent: 90 });
      return { jobDir: targetDir, artifacts: [] };
    },
  });
  const id = queue.add({ name: 'export-me' });
  await waitFor(() => queue.get(id).state === 'review');
  await queue.startExport(id);
  await waitFor(() => queue.get(id).state === 'done');
  assert.equal(queue.get(id).progress, 100);
  assert.equal(queue.get(id).result.pending, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('cancels a running export and allows deletion', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-export-cancel-'));
  const jobsDir = path.join(root, 'jobs');
  const jobDir = path.join(jobsDir, 'job-export-cancel');
  fs.mkdirSync(jobDir, { recursive: true });
  const queue = new JobQueue({
    jobsDir,
    runner: async () => ({ pending: true, jobDir }),
    exporter: (targetDir, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('canceled')), { once: true });
    }),
  });
  const id = queue.add({ name: 'export-cancel' });
  await waitFor(() => queue.get(id).state === 'review');
  await queue.startExport(id);
  await waitFor(() => queue.get(id).state === 'exporting');
  assert.equal(queue.cancel(id), true);
  await waitFor(() => queue.get(id).state === 'canceled');
  assert.equal(queue.remove(id), true);
  assert.equal(fs.existsSync(jobDir), false);
  fs.rmSync(root, { recursive: true, force: true });
});
