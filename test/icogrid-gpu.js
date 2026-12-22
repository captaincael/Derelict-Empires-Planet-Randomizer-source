// The icosahedral grid's GLSL (icogrid.js glsl()) gives what the JS gives: a hidden Electron window draws a 1024 x 512
// map where every pixel places its point on the grid (n = 128) and samples a field over the cells; the JS does the
// same for each pixel.
//   node test/icogrid-gpu.js
"use strict";
const path = require("path");
if (!process.versions.electron) {
  const r = require("child_process").spawnSync(require("electron"), [__filename], { stdio: "inherit" });
  process.exit(r.status === null ? 1 : r.status);
}
const { app, BrowserWindow } = require("electron");
const IG = require("../app/icogrid.js");
const W = 1024, H = 512, n = 128;
const fn = (x, y, z) => Math.sin(3 * x) + y * y - Math.cos(2 * z);

app.whenReady().then(async () => {
  let code = 1;
  try {
    const g = IG.build(n), f = new Float32Array(g.N);
    for (let k = 0; k < g.N; k++) f[k] = fn(g.pos[k * 3], g.pos[k * 3 + 1], g.pos[k * 3 + 2]);
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    await win.loadURL("about:blank");
    const tex = Array.from(IG.texData(g, f));
    const res = await win.webContents.executeJavaScript(`(() => {
      const W = ${W}, H = ${H}, TW = ${IG.TEX_W}, TH = ${IG.texRows(g.N)};
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) return { error: 'no WebGL2 float targets' };
      const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, '#version 300 es\\nvoid main(){ vec2 v = vec2( gl_VertexID & 1, gl_VertexID >> 1 ) * 4.0 - 1.0; gl_Position = vec4( v, 0.0, 1.0 ); }'));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, '#version 300 es\\nprecision highp float; precision highp int; precision highp sampler2D;\\n' + ${JSON.stringify(IG.glsl())} + \`
        uniform sampler2D uF; out vec4 o; const float PI = 3.14159265358979;
        void main() { vec2 uv = gl_FragCoord.xy / vec2( ${W}.0, ${H}.0 ); float lon = uv.x * 2.0 * PI, lat = ( 0.5 - uv.y ) * PI;
          vec3 P = vec3( cos( lat ) * cos( lon ), sin( lat ), cos( lat ) * sin( lon ) );
          ivec3 c; vec3 w; icoLocate( P, c, w );
          o = vec4( icoSample( uF, P ).r, float( c.x ), float( c.y ), float( c.z ) ); }\`));
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return { error: gl.getProgramInfoLog(p) };
      gl.useProgram(p);
      const ft = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, ft);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TW, TH, 0, gl.RGBA, gl.FLOAT, new Float32Array(${JSON.stringify(tex)}));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.uniform1i(gl.getUniformLocation(p, 'uF'), 0); gl.uniform1i(gl.getUniformLocation(p, 'uIcoN'), ${n});
      const ot = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, ot); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, W, H);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ot, 0);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, ft);
      gl.viewport(0, 0, W, H); gl.drawArrays(gl.TRIANGLES, 0, 3);
      const out = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, out);
      return { out: Array.from(out) };
    })()`);
    if (res.error) throw new Error(res.error);
    const out = res.out, L = new Float64Array(6);
    let same = 0, worst = 0, worstT = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W, v = (y + 0.5) / H, lon = u * 2 * Math.PI, lat = (0.5 - v) * Math.PI;
      const P = [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)], i = (y * W + x) * 4;
      g.locate(P[0], P[1], P[2], L);
      const a = [L[0], L[1], L[2]].sort((p, q) => p - q), b = [out[i + 1], out[i + 2], out[i + 3]].sort((p, q) => p - q);
      if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) same++;
      worst = Math.max(worst, Math.abs(out[i] - g.sample(f, P[0], P[1], P[2])));
      worstT = Math.max(worstT, Math.abs(out[i] - fn(P[0], P[1], P[2])));
    }
    const share = same / (W * H);
    console.log(`GPU and JS pick the same triangle for ${(share * 100).toFixed(3)}% of pixels; samples differ by at most ${worst.toExponential(2)} (${worstT.toExponential(2)} from the true field)`);
    if (share < 0.999) throw new Error("the GPU places points differently");
    if (worst > 1e-3) throw new Error("the GPU's samples differ from the JS's");
    console.log("icogrid-gpu: ok");
    code = 0;
  } catch (e) { console.error("FAIL:", e.message); }
  app.exit(code);
});
