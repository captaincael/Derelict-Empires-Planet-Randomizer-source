// A generator worker: keeps the current generation's setup and buffers, runs stages on the rows it grabs.
"use strict";
const { parentPort } = require("worker_threads");
const { prepare, stages } = require("./gen");

let cur = { genId: -1, ctx: null, B: null };

function views(buffers, N) {
  const B = {};
  for (const [k, buf] of Object.entries(buffers)) {
    const bytes = buf.byteLength;
    B[k] = bytes === N * 4 ? new Float32Array(buf) : new Uint8Array(buf);
  }
  return B;
}

parentPort.on("message", (m) => {
  try {
    if (m.genId !== cur.genId) {
      cur = { genId: m.genId, ctx: prepare(m.params, m.W, m.H), B: views(m.buffers, m.W * m.H) };
    }
    const { ctx, B } = cur;
    const fn = stages[m.stage];
    const counter = new Int32Array(m.counter);
    for (;;) {
      const y0 = Atomics.add(counter, 0, m.chunk);
      if (y0 >= m.H) break;
      fn(ctx, B, y0, Math.min(m.H, y0 + m.chunk), m.args);
    }
    parentPort.postMessage({ ok: true });
  } catch (e) {
    parentPort.postMessage({ error: (e && e.stack) || String(e) });
  }
});
