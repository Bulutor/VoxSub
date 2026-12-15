/** In-process job queue with JSON persistence, cancellation and export. */

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { runJob, prepareJob, exportJob } from './job.mjs';

export { runJob, prepareJob, exportJob };
export {
  readTranslationDraft,
  readMachineDraft,
  saveTranslationDraft,
  readPrepared,
  summarizeTranslation,
  diffAgainstMachine,
  validateForExport,
} from './translation-store.mjs';

function plain(job) {
  const { abort, ...rest } = job;
  return { ...rest };
}

const BUSY = new Set(['queued', 'running', 'canceling', 'exporting']);

export class JobQueue extends EventEmitter {
  constructor({
    concurrency = 1,
    runner = runJob,
    exporter = exportJob,
    persistPath = null,
    jobsDir = null,
  } = {}) {
    super();
    this.concurrency = Math.max(1, concurrency);
    this.runner = runner;
    this.exporter = exporter;
    this.persistPath = persistPath;
    this.jobsDir = jobsDir ? path.resolve(jobsDir) : null;
    this.jobs = new Map();
    this.order = [];
    this.running = 0;
    this.exporting = false;
    this.exportRun = null;
    this._persistTimer = null;
    this.load();
  }

  load() {
    if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
      for (const job of data.jobs ?? []) {
        if (!job?.id) continue;
        if (job.state === 'running' || job.state === 'canceling' || job.state === 'exporting') {
          job.state = 'failed';
          job.error = 'interrupted by app restart';
          job.stage = 'failed';
          job.progress = 0;
        }
        this.jobs.set(job.id, job);
        this.order.push(job.id);
      }
    } catch {
      // Corrupt queue file: start fresh rather than blocking the app.
    }
  }

  resume() {
    queueMicrotask(() => this.pump());
  }

  persist() {
    if (!this.persistPath) return;
    clearTimeout(this._persistTimer);
    this._persistTimer = setTimeout(() => this.flush(), 120);
  }

  flush() {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      const data = JSON.stringify({
        version: 1,
        jobs: [...this.jobs.values()].map(plain),
      }, null, 2);
      const tmp = `${this.persistPath}.tmp`;
      fs.writeFileSync(tmp, data, 'utf8');
      fs.rmSync(this.persistPath, { force: true });
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // Persistence must never crash a running job.
    }
  }

  add(options) {
    const id = randomUUID();
    const job = {
      id,
      options,
      state: 'queued',
      progress: 0,
      stage: 'queued',
      jobDir: null,
      result: null,
      error: null,
      createdAt: new Date().toISOString(),
    };
    this.jobs.set(id, job);
    this.order.push(id);
    this.emit('update', plain(job));
    this.persist();
    queueMicrotask(() => this.pump());
    return id;
  }

  get(id) {
    const job = this.jobs.get(id);
    return job ? plain(job) : null;
  }

  list() {
    return this.order.map((id) => plain(this.jobs.get(id)));
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (job.state === 'review') {
      job.state = 'canceled';
      job.stage = 'canceled';
      job.progress = 0;
      this.emit('update', plain(job));
      this.persist();
      return true;
    }
    if (job.state === 'exporting') {
      job.state = 'canceling';
      job.stage = 'canceling';
      job.abort?.abort();
      this.emit('update', plain(job));
      this.persist();
      return true;
    }
    if (['done', 'failed', 'canceled'].includes(job.state)) return false;
    if (job.state === 'running') {
      job.state = 'canceling';
      job.stage = 'canceling';
      job.abort?.abort();
    } else if (job.state === 'queued') {
      job.state = 'canceled';
      job.stage = 'canceled';
    } else {
      return false;
    }
    this.emit('update', plain(job));
    this.persist();
    return true;
  }

  /**
   * Delete the job record and its job folder (videos, SRTs, draft, work).
   * The folder is removed before the record so a failure keeps the record.
   */
  remove(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (BUSY.has(job.state)) return false;
    const jobDir = job.jobDir || job.result?.jobDir || null;
    if (jobDir) this.removeJobDir(jobDir);
    this.jobs.delete(id);
    this.order = this.order.filter((item) => item !== id);
    this.emit('removed', id);
    this.flush();
    return true;
  }

  removeJobDir(jobDir) {
    if (!this.jobsDir) return;
    const root = path.resolve(this.jobsDir);
    const target = path.resolve(jobDir);
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (!target.startsWith(prefix)) throw new Error(`refusing to delete outside jobs dir: ${target}`);
    if (!fs.existsSync(target)) return;
    fs.rmSync(target, { recursive: true, force: true });
  }

  /** Refresh the review card summary after the editor saves a draft. */
  updateSummary(id, translation) {
    const job = this.jobs.get(id);
    if (!job?.result || !translation) return false;
    job.result = {
      ...job.result,
      translation: { ...(job.result.translation ?? {}), ...translation },
    };
    this.emit('update', plain(job));
    this.persist();
    return true;
  }

  async startExport(id, options = {}) {
    if (!this.exporter) throw new Error('export is not configured');
    if (this.exporting) throw new Error('another export is already running');
    const job = this.jobs.get(id);
    if (!job) throw new Error('job not found');
    if (BUSY.has(job.state)) throw new Error('job is busy');
    const jobDir = job.jobDir || job.result?.jobDir;
    if (!jobDir) throw new Error('job folder not found');
    const controller = new AbortController();
    job.abort = controller;
    job.state = 'exporting';
    job.stage = 'export';
    job.progress = 60;
    this.emit('update', plain(job));
    this.persist();
    this.exporting = true;
    this.exportRun = this.runExport(job, jobDir, controller, options);
    return true;
  }

  async runExport(job, jobDir, controller, options) {
    try {
      const result = await this.exporter(jobDir, {
        signal: controller.signal,
        allowEmpty: Boolean(options.allowEmpty),
        onProgress: (event) => {
          job.stage = event.stage ?? job.stage;
          job.progress = event.percent ?? job.progress;
          this.emit('update', plain(job));
          this.persist();
        },
      });
      if (controller.signal.aborted || job.state === 'canceling' || job.state === 'canceled') {
        job.state = 'canceled';
        job.stage = 'canceled';
        job.progress = 0;
        job.error = null;
      } else {
        job.state = 'done';
        job.stage = 'done';
        job.progress = 100;
        job.result = { ...(job.result ?? {}), ...result, pending: false, calibratable: true };
      }
    } catch (err) {
      if (controller.signal.aborted || job.state === 'canceling' || job.state === 'canceled') {
        job.state = 'canceled';
        job.stage = 'canceled';
        job.progress = 0;
        job.error = null;
      } else {
        job.state = 'failed';
        job.stage = 'failed';
        job.error = String(err?.message ?? err);
      }
    } finally {
      delete job.abort;
      this.exporting = false;
      this.emit('update', plain(job));
      this.persist();
    }
  }

  async pump() {
    while (this.running < this.concurrency) {
      const next = this.order
        .map((id) => this.jobs.get(id))
        .find((job) => job.state === 'queued');
      if (!next) return;
      this.running++;
      next.state = 'running';
      next.stage = 'starting';
      next.abort = new AbortController();
      this.emit('update', plain(next));
      this.persist();
      try {
        const result = await this.runner(next.options, {
          signal: next.abort.signal,
          onProgress: (event) => {
            next.stage = event.stage;
            next.progress = event.percent ?? next.progress;
            this.emit('update', plain(next));
            this.persist();
          },
          onJobDir: (dir) => {
            next.jobDir = dir;
            this.persist();
          },
        });
        if (next.abort.signal.aborted || next.state === 'canceling' || next.state === 'canceled') {
          next.state = 'canceled';
          next.stage = 'canceled';
          next.error = null;
        } else if (result?.pending) {
          next.state = 'review';
          next.stage = 'review';
          next.progress = 100;
          next.result = result;
        } else {
          next.state = 'done';
          next.stage = 'done';
          next.progress = 100;
          next.result = result;
        }
      } catch (err) {
        if (next.abort.signal.aborted || next.state === 'canceling' || next.state === 'canceled') {
          next.state = 'canceled';
          next.stage = 'canceled';
          next.error = null;
        } else {
          next.state = 'failed';
          next.stage = 'failed';
          next.error = String(err?.message ?? err);
        }
      } finally {
        delete next.abort;
        this.running--;
        this.emit('update', plain(next));
        this.persist();
      }
    }
  }
}
