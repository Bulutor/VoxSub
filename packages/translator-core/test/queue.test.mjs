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

test('removes a job from a new output root while keeping the legacy root', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-roots-'));
  const legacyDir = path.join(root, 'legacy-jobs');
  const currentDir = path.join(root, 'current-output');
  const jobDir = path.join(currentDir, 'job-folder');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.mkdirSync(jobDir, { recursive: true });
  const queue = new JobQueue({
    jobsDir: legacyDir,
    allowedRoots: () => [legacyDir, currentDir],
    runner: async () => ({ pending: true, jobDir }),
  });
  const id = queue.add({ name: 'new-root' });
  await waitFor(() => queue.get(id).state === 'review');
  assert.equal(queue.remove(id), true);
  assert.equal(fs.existsSync(jobDir), false);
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

test('retries a failed export and clears the previous error while exporting', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-export-retry-'));
  const jobsDir = path.join(root, 'jobs');
  const jobDir = path.join(jobsDir, 'job-export-retry');
  fs.mkdirSync(jobDir, { recursive: true });
  let calls = 0;
  let releaseSecondExport;
  const secondExportGate = new Promise((resolve) => { releaseSecondExport = resolve; });
  const queue = new JobQueue({
    jobsDir,
    runner: async () => ({ pending: true, calibratable: true, jobDir }),
    exporter: async (targetDir) => {
      calls++;
      if (calls === 1) throw new Error('old export folder is busy');
      await secondExportGate;
      return { jobDir: targetDir, artifacts: [] };
    },
  });
  const id = queue.add({ name: 'retry-export' });
  await waitFor(() => queue.get(id).state === 'review');
  await queue.startExport(id);
  await waitFor(() => queue.get(id).state === 'failed');
  assert.match(queue.get(id).error, /busy/);

  await queue.startExport(id);
  assert.equal(queue.get(id).state, 'exporting');
  assert.equal(queue.get(id).error, null);
  releaseSecondExport();
  await waitFor(() => queue.get(id).state === 'done');
  assert.equal(calls, 2);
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

test('retry requeues a failed preparation and removes its partial job folder', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-retry-prepare-'));
  const jobsDir = path.join(root, 'jobs');
  const partialDir = path.join(jobsDir, 'partial');
  fs.mkdirSync(jobsDir, { recursive: true });
  let calls = 0;
  const queue = new JobQueue({
    jobsDir,
    runner: async (opts, { onJobDir }) => {
      calls++;
      if (calls === 1) {
        fs.mkdirSync(partialDir, { recursive: true });
        fs.writeFileSync(path.join(partialDir, 'leftover.txt'), 'partial', 'utf8');
        onJobDir?.(partialDir);
        throw new Error('temporary ASR failure');
      }
      return { pending: true, calibratable: true, jobId: 'retried' };
    },
  });
  const id = queue.add({ name: 'retry-prepare' });
  await waitFor(() => queue.get(id).state === 'failed');
  assert.equal(queue.get(id).jobDir, partialDir);
  assert.equal(fs.existsSync(partialDir), true);
  assert.equal(await queue.retry(id), true);
  await waitFor(() => queue.get(id).state === 'review');
  assert.equal(calls, 2);
  assert.equal(queue.get(id).error, null);
  assert.equal(queue.get(id).errorCode, null);
  assert.equal(queue.get(id).result.jobId, 'retried');
  assert.equal(fs.existsSync(partialDir), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('retry sends an export-failed review draft back to the exporter', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-retry-export-'));
  const jobsDir = path.join(root, 'jobs');
  const jobDir = path.join(jobsDir, 'job-export-retry-via-api');
  fs.mkdirSync(jobDir, { recursive: true });
  let calls = 0;
  const queue = new JobQueue({
    jobsDir,
    runner: async () => ({ pending: true, calibratable: true, jobDir }),
    exporter: async () => {
      calls++;
      if (calls === 1) throw new Error('output is busy');
      return { jobDir, artifacts: [] };
    },
  });
  const id = queue.add({ name: 'retry-export-via-api' });
  await waitFor(() => queue.get(id).state === 'review');
  await queue.startExport(id);
  await waitFor(() => queue.get(id).state === 'failed');
  assert.equal(await queue.retry(id), true);
  await waitFor(() => queue.get(id).state === 'done');
  assert.equal(calls, 2);
  assert.equal(queue.get(id).error, null);
  assert.equal(queue.get(id).errorCode, null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('retry re-queues a canceled preparation but refuses a same-language config error', async () => {
  let calls = 0;
  const queue = new JobQueue({
    runner: (opts, { signal }) => {
      calls++;
      if (calls === 1) {
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('canceled')), { once: true });
        });
      }
      return Promise.resolve({ pending: true, calibratable: true });
    },
  });
  const id = queue.add({ name: 'cancel-then-retry' });
  await waitFor(() => queue.get(id).state === 'running');
  assert.equal(queue.cancel(id), true);
  await waitFor(() => queue.get(id).state === 'canceled');
  assert.equal(await queue.retry(id), true);
  await waitFor(() => queue.get(id).state === 'review');
  assert.equal(calls, 2);

  const blocked = new JobQueue({
    runner: async () => {
      const err = new Error('detected source language matches target language');
      err.code = 'SAME_LANGUAGE';
      throw err;
    },
  });
  const blockedId = blocked.add({ name: 'same-language' });
  await waitFor(() => blocked.get(blockedId).state === 'failed');
  assert.equal(blocked.get(blockedId).errorCode, 'SAME_LANGUAGE');
  assert.equal(await blocked.retry(blockedId), false);
});

test('loads a legacy same-language failure as a non-retryable config error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-queue-legacy-same-lang-'));
  const persistPath = path.join(dir, 'queue.json');
  fs.writeFileSync(persistPath, JSON.stringify({
    version: 1,
    jobs: [{
      id: 'legacy', options: { sourceLang: 'auto', targetLang: 'th' },
      state: 'failed', progress: 35, stage: 'failed', jobDir: null, result: null,
      error: 'source and target must differ', createdAt: '2026-12-18T09:39:21.203Z',
    }],
  }), 'utf8');
  const queue = new JobQueue({ persistPath, runner: async () => ({}) });
  assert.equal(queue.get('legacy').errorCode, 'SAME_LANGUAGE');
  assert.equal(await queue.retry('legacy'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
