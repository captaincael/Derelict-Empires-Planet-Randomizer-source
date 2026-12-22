// Erosion off the window's thread: {id, planet, key, n, h, rain, sea, strength} in, {id, planet, key, h, delta} out
// (Float64Arrays, transferred).
// The same code as the window's (icogrid.js, drainage.js, erosion.js), so the result is the same as a direct call.
'use strict';
self.window = self;
importScripts('icogrid.js', 'drainage.js', 'erosion.js');
self.onmessage = (ev) => {
  const m = ev.data;
  try {
    const g = self.ICOGRID.build(m.n), r = self.EROSION.erode(g, m.h, {sea: m.sea, strength: m.strength, rain: m.rain});
    self.postMessage({id: m.id, planet: m.planet, key: m.key, h: r.h, delta: r.delta}, [r.h.buffer, r.delta.buffer]);
  } catch (e) { self.postMessage({id: m.id, planet: m.planet, key: m.key, error: String(e && e.message || e)}); }
};
