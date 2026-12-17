// Runs generations on worker threads. Each generation's buffers are SharedArrayBuffers every worker sees; a stage
// is run by all workers at once, taking rows in small chunks from a shared counter (like the Go version's
// channel of rows), so fast and slow rows even out.
"use strict";
const os = require("os");
const path = require("path");
const { Worker } = require("worker_threads");
const { generateWith, allocBuffers, generateSync } = require("./gen");

const CHUNK = 4; // rows per grab

class Pool {
  constructor(n) {
    this.n = Math.max(1, n || os.cpus().length);
    this.workers = [];
    this.queue = Promise.resolve();
    this.genId = 0;
  }
  start() {
    if (this.workers.length) return;
    for (let i = 0; i < this.n; i++) {
      const w = new Worker(path.join(__dirname, "worker.js"));
      w.unref();
      w.pending = null;
      w.on("message", (m) => {
        const p = w.pending; w.pending = null;
        if (!p) return;
        if (m.error) p.reject(new Error(m.error)); else p.resolve();
      });
      w.on("error", (e) => { const p = w.pending; w.pending = null; if (p) p.reject(e); });
      this.workers.push(w);
    }
  }
  post(w, msg) {
    return new Promise((resolve, reject) => { w.pending = { resolve, reject }; w.postMessage(msg); });
  }
  // One generation at a time: later calls wait their turn.
  generate(params, W, H) {
    const job = this.queue.then(() => this._generate(params, W, H));
    this.queue = job.catch(() => {});
    return job;
  }
  async _generate(params, W, H) {
    if (H < 64) return generateSync(params, W, H); // not worth the round trips
    this.start();
    const genId = ++this.genId;
    const counter = new Int32Array(new SharedArrayBuffer(4));
    let buffers = null;
    return generateWith(params, W, H,
      (plan) => {
        const B = allocBuffers(plan, W * H, H, true);
        buffers = {};
        for (const k of Object.keys(B)) buffers[k] = B[k].buffer;
        return B;
      },
      async (stage, args) => {
        Atomics.store(counter, 0, 0);
        const first = genId; // setup rides along with the first stage of each generation
        await Promise.all(this.workers.map((w) => this.post(w, { genId: first, params, W, H, buffers, stage, args: args || {}, counter: counter.buffer, chunk: CHUNK })));
      });
  }
  close() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
  }
}

module.exports = { Pool };
