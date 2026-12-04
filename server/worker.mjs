// SPDX-License-Identifier: Apache-2.0
// worker_threads entry point of the solver pool: receives { id, task, body },
// runs the task from server/tasks.mjs and posts the plain result back.

import { parentPort, threadId } from 'node:worker_threads';
import { runTask } from './tasks.mjs';

if (!parentPort) throw new Error('server/worker.mjs must run inside a worker thread');

parentPort.on('message', (msg) => {
  const id = msg && msg.id;
  try {
    const result = runTask(msg.task, msg.body);
    parentPort.postMessage({ id, ok: true, result, threadId });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String((err && err.message) || err), status: (err && err.status) || 400, threadId });
  }
});
