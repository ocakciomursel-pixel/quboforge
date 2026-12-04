// SPDX-License-Identifier: Apache-2.0
// Fixed-size node:worker_threads pool for the heavy API calls.
//
//   const pool = new SolverPool({ size: 2, timeoutMs: 60000 });
//   const result = await pool.run('cvrp', body);   // rejects with err.status set
//   await pool.close();
//
// Workers start lazily on the first job and are unref()'d while idle, so an idle
// pool never keeps the process alive. A job that exceeds timeoutMs terminates its
// worker (the only way to stop a busy JavaScript thread) and is answered with 503;
// the next job starts a fresh worker. size 0 runs the tasks inline (no threads).

import { Worker } from 'node:worker_threads';
import { runTask } from './tasks.mjs';

const WORKER_URL = new URL('./worker.mjs', import.meta.url);

function httpError(message, status) {
  return Object.assign(new Error(message), { status });
}

export class SolverPool {
  constructor({ size = 2, timeoutMs = 60000, maxQueue = 64 } = {}) {
    this.size = Math.max(0, Math.min(16, Math.floor(Number(size)) || 0));
    this.timeoutMs = Math.max(100, Number(timeoutMs) || 60000);
    this.maxQueue = Math.max(0, Math.floor(Number(maxQueue)) || 0);
    this.slots = [];
    this.queue = [];
    this.nextId = 1;
    this.closed = false;
    this.counters = { completed: 0, failed: 0, timeouts: 0, spawned: 0, inline: 0 };
  }

  get inline() {
    return this.size === 0;
  }

  stats() {
    // The counters go first: counters.inline (a run count) must not overwrite the
    // boolean `inline` flag; the count is reported as inlineRuns.
    return {
      ...this.counters,
      size: this.size,
      inline: this.inline,
      inlineRuns: this.counters.inline,
      workers: this.slots.length,
      busy: this.slots.filter((s) => s.job).length,
      queued: this.queue.length,
      timeoutMs: this.timeoutMs,
    };
  }

  /** Run a task; resolves with the plain result, rejects with err.status (400, 404, 503, 500). */
  run(task, body) {
    if (this.closed) return Promise.reject(httpError('solver pool is closed', 503));
    if (this.inline) {
      this.counters.inline++;
      return new Promise((resolve) => resolve(runTask(task, body)));
    }
    return new Promise((resolve, reject) => {
      if (this.queue.length >= this.maxQueue && !this.slots.some((s) => !s.job) && this.slots.length >= this.size) {
        reject(httpError('server busy: too many queued solver jobs, retry later', 503));
        return;
      }
      this.queue.push({ id: this.nextId++, task, body, resolve, reject, meta: null });
      this.dispatch();
    });
  }

  spawn() {
    const worker = new Worker(WORKER_URL);
    const slot = { worker, job: null, timer: null };
    this.counters.spawned++;
    worker.unref();
    worker.on('message', (msg) => {
      const job = slot.job;
      if (!job || !msg || msg.id !== job.id) return;
      this.finish(slot);
      if (msg.ok) {
        this.counters.completed++;
        job.resolve(msg.result);
      } else {
        this.counters.failed++;
        job.reject(httpError(msg.error, msg.status || 400));
      }
      this.dispatch();
    });
    const crash = (err) => {
      const job = slot.job;
      this.remove(slot);
      if (job) {
        this.counters.failed++;
        job.reject(httpError(`solver worker failed: ${String((err && err.message) || err)}`, 500));
      }
      this.dispatch();
    };
    worker.on('error', crash);
    worker.on('exit', (code) => {
      if (this.slots.includes(slot)) crash(new Error(`exited with code ${code}`));
    });
    this.slots.push(slot);
    return slot;
  }

  finish(slot) {
    clearTimeout(slot.timer);
    slot.timer = null;
    slot.job = null;
    slot.worker.unref();
  }

  remove(slot) {
    clearTimeout(slot.timer);
    this.slots = this.slots.filter((s) => s !== slot);
    slot.job = null;
  }

  dispatch() {
    while (this.queue.length && !this.closed) {
      let slot = this.slots.find((s) => !s.job);
      if (!slot && this.slots.length < this.size) slot = this.spawn();
      if (!slot) return;
      const job = this.queue.shift();
      slot.job = job;
      slot.worker.ref();
      slot.timer = setTimeout(() => {
        if (slot.job !== job) return;
        this.counters.timeouts++;
        this.remove(slot);
        slot.worker.terminate().catch(() => {});
        job.reject(httpError(`solver timed out after ${this.timeoutMs} ms`, 503));
        this.dispatch();
      }, this.timeoutMs);
      try {
        slot.worker.postMessage({ id: job.id, task: job.task, body: job.body });
      } catch (err) {
        this.finish(slot);
        job.reject(httpError(`request cannot be sent to a worker: ${String(err.message || err)}`, 400));
      }
    }
  }

  async close() {
    this.closed = true;
    for (const job of this.queue.splice(0)) job.reject(httpError('solver pool is closed', 503));
    const slots = this.slots.splice(0);
    await Promise.all(
      slots.map((slot) => {
        clearTimeout(slot.timer);
        if (slot.job) slot.job.reject(httpError('solver pool is closed', 503));
        slot.job = null;
        return slot.worker.terminate().catch(() => {});
      }),
    );
  }
}
