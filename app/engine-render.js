// The 3D preview as the Hyperborea engine draws a planet in a galaxy level, ported from its source:
//
//  - the material is the planet's own .hbmat (the one Export to Hyperborea writes), compiled like the engine's
//    MaterialGraphCompiler (Hyperborea/src/MaterialGraph.cpp) but to GLSL, with its helper functions
//    (MaterialAssets.cpp kGraphFunctions);
//  - lit by Ogre-Next 3.0's PBS: the Default BRDF (GGX, height-correlated Smith, normalised Disney diffuse,
//    no diffuse Fresnel: Media/Hlms/Pbs/Any/Main/200.BRDFs_piece_ps.any), normal maps in the PBS normal slot
//    with the mesh's tangent frame (DirectX: +V is the binormal), emissive added after lighting;
//  - the lights a planet gets in Derelict Empires: its star's point light (Galaxy.cpp: colour 1 0.92 0.8,
//    power 15, attenuation from its radius, Ogre's setAttenuationBasedOnRadius and Forward+ range fade) and the
//    level's Environment sun; the ambient of a Space sky (the Milky Way, nearly black) or Environment's
//    hemisphere ambient for levels without a Sky;
//  - the Space sky behind it (Sky.cpp kViewPs stars()), then the level's PostProcessSettings: exposure,
//    saturation, contrast, tint, ACES (Narkowicz) and the sRGB target.
// Not modelled: bloom (0 in the galaxy levels), screen-space AO (nothing to occlude on a sphere), shadows.
(function () {
'use strict';

// ---------- .hbmat: settings and the graph (MaterialGraphIO) ----------
function tokens(line) {
  const out = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i++;
    if (i >= line.length) break;
    if (line[i] === '"') {
      let s = ''; i++;
      while (i < line.length && line[i] !== '"') { if (line[i] === '\\' && i + 1 < line.length) i++; s += line[i++]; }
      i++; out.push(s);
    } else {
      let s = '';
      while (i < line.length && !/\s/.test(line[i])) s += line[i++];
      out.push(s);
    }
  }
  return out;
}
function parseHbmat(text) {
  const m = {color: [1, 1, 1], opacity: 1, roughness: 0.5, metalness: 0, emissive: [0, 0, 0], unlit: false, blend: 'Opaque', alphaCutoff: 0.5,
    graph: {nodes: [], links: []}};
  let inGraph = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const t = tokens(line);
    if (inGraph) {
      if (t[0] === 'endgraph') { inGraph = false; continue; }
      if (t[0] === 'node') {
        const n = {id: +t[1], type: t[2], x: +t[3], y: +t[4], params: {}};
        for (let i = 5; i + 1 < t.length; i += 2) n.params[t[i]] = t[i + 1];
        m.graph.nodes.push(n);
      } else if (t[0] === 'link') m.graph.links.push({fromNode: +t[1], fromPin: +t[2], toNode: +t[3], toPin: +t[4]});
      continue;
    }
    if (t[0] === 'graph') { inGraph = true; continue; }
    const nums = t.slice(1).map(Number);
    if (t[0] === 'color') m.color = nums.slice(0, 3);
    else if (t[0] === 'emissive') m.emissive = nums.slice(0, 3).map(v => v * (nums.length > 3 ? nums[3] : 1));
    else if (t[0] === 'opacity' || t[0] === 'roughness' || t[0] === 'metalness' || t[0] === 'alphaCutoff') m[t[0]] = nums[0];
    else if (t[0] === 'unlit') m.unlit = t[1] === 'true';
    else if (t[0] === 'blend') m.blend = t[1];
  }
  return m;
}

// ---------- the graph compiler (MaterialGraph.cpp), emitting GLSL ----------
// Input pins with their fallbacks ("" = must be connected), as MaterialNodes::types() declares them.
const INPUTS = {
  Output: ['', '', '', '', '', '', ''],
  TextureSample: ['uv'], TextureParameter: ['uv'],
  Add: ['0', '0'], Subtract: ['0', '0'], Multiply: ['1', '1'], Divide: ['1', '1'],
  Lerp: ['0', '1', '0.5'], Clamp: ['0', '0', '1'], Saturate: ['0'], OneMinus: ['0'], Power: ['1', '2'],
  Abs: ['0'], Floor: ['0'], Ceil: ['0'], Frac: ['0'], Sine: ['0'], Cosine: ['0'], Min: ['0', '0'], Max: ['0', '0'],
  Dot: ['', ''], Normalize: [''], Length: [''], Distance: ['', ''], Step: ['0.5', '0'], SmoothStep: ['0', '1', '0'],
  AppendVector: ['', ''], ComponentMask: [''], Panner: ['uv', 'time'], Rotator: ['uv', 'time'], Noise: ['uv'],
  Desaturation: ['float3( 1, 1, 1 )', '1'], Checker: ['uv'],
};
const TITLE = {TextureSample: 'Texture Sample', OneMinus: '1-x', AppendVector: 'Append', ComponentMask: 'Mask', Output: 'Material Output'};
const KNOWN = new Set(Object.keys(INPUTS).concat(['Constant', 'Constant2Vector', 'Constant3Vector', 'Constant4Vector', 'TexCoord', 'WorldPosition',
  'CameraVector', 'PixelNormalWS', 'Time', 'ScalarParameter', 'VectorParameter', 'CollectionParameter', 'Fresnel']));

const num = (s, f) => { const v = parseFloat(s); return isFinite(v) ? v : f; };
function lit(v) { // %.6g, then ".0" when there's no point or exponent
  let s = Number(v).toPrecision(6);
  if (s.includes('e')) s = String(Number(s)); else if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (!/[.eEn]/.test(s)) s += '.0';
  return s;
}
const nums = (s, count, fallback) => { const out = String(s || '').trim().split(/\s+/).map(Number).filter(isFinite).slice(0, count); while (out.length < count) out.push(fallback); return out; };
const typeName = n => n === 1 ? 'float' : 'vec' + n;
function castTo(v, n) {
  if (v.n === n) return v.expr;
  if (v.n === 1) return `(${typeName(n)}( ${v.expr} ))`;
  if (v.n > n) return `(${v.expr})` + ['', '.x', '.xy', '.xyz'][n];
  let s = `${typeName(n)}( ${v.expr}`;
  for (let i = v.n; i < n; i++) s += ', 0.0';
  return s + ' )';
}

// The texture a graph samples -> one of the preview's maps (by the export's file names).
function mapOf(tex) {
  const t = String(tex || '').toLowerCase();
  if (/_basecolor(_\d+)?\.\w+$/.test(t)) return 'B';
  if (/_normal(_\d+)?\.\w+$/.test(t)) return 'N';
  if (/_orm(_\d+)?\.\w+$/.test(t)) return 'O';
  if (/_emissive(_\d+)?\.\w+$/.test(t)) return 'E';
  if (/_clouds(_\d+)?\.\w+$/.test(t)) return 'C';
  return 'W'; // anything else: white (runtime/White, as a Texture Parameter without a default)
}
const STORED_SRGB = {B: true, E: true, N: false, O: false, C: false, W: false};

function compileGraph(mat) {
  const g = mat.graph;
  const byId = new Map(g.nodes.map(n => [n.id, n]));
  const linkInto = (id, pin) => g.links.find(l => l.toNode === id && l.toPin === pin);
  const out = {ok: false, error: '', body: '', normal: 'none'};
  const done = new Map(), visiting = new Set();
  let body = '', failed = false;
  const fail = (id, msg) => { if (!failed) { failed = true; out.error = msg; out.errorNode = id; } return {expr: '0.0', n: 1}; };
  const set = (id, pin, v) => done.set(id * 256 + pin, v);
  const emit = (id, pin, n, expr) => { const v = `hbN${id}_${pin}`; body += `    ${typeName(n)} ${v} = ${expr};\n`; return {expr: v, n}; };
  const fallback = f => f === 'uv' ? {expr: 'hbUV0', n: 2} : f === 'time' ? {expr: 'hbTimeS', n: 1}
    : f.startsWith('float3') ? {expr: f.replace('float3', 'vec3'), n: 3} : {expr: !f ? '0.0' : f.includes('.') ? f : f + '.0', n: 1};
  const title = n => TITLE[n.type] || n.type;
  const input = (node, pin) => {
    const l = linkInto(node.id, pin);
    if (l) return value(l.fromNode, l.fromPin);
    const f = (INPUTS[node.type] || [])[pin];
    if (!f) return fail(node.id, `${title(node)}: connect its input`);
    return fallback(f);
  };
  const binary = (node, op, fn) => {
    const a = input(node, 0), b = input(node, 1);
    if (a.n !== 1 && b.n !== 1 && a.n !== b.n) return fail(node.id, `${title(node)}: can't combine ${typeName(a.n)} and ${typeName(b.n)}`);
    const n = Math.max(a.n, b.n);
    return emit(node.id, 0, n, fn ? `${op}( ${castTo(a, n)}, ${castTo(b, n)} )` : `( ${castTo(a, n)} ${op} ${castTo(b, n)} )`);
  };
  const unary = (node, fn) => { const a = input(node, 0); return emit(node.id, 0, a.n, `${fn}( ${a.expr} )`); };
  const sampleOutputs = (node, tex, sampler) => {
    const id = node.id, uv = input(node, 0), m = mapOf(tex);
    const wantSrgb = sampler === 'Color';
    const raw = `hbSamp${m}( ${castTo(uv, 2)} )`;
    // the engine decodes sRGB per its Sampler Type; the preview stores each map one way: convert when they differ
    const sample = wantSrgb === STORED_SRGB[m] || sampler === 'Normal' && !STORED_SRGB[m] ? raw : wantSrgb ? `hbToLinear4( ${raw} )` : `hbToSrgb4( ${raw} )`;
    let rgba;
    if (sampler === 'Normal') {
      const xy = emit(id, 90, 2, `${sample}.xy * 2.0 - 1.0`);
      rgba = emit(id, 5, 4, `vec4( ${xy.expr}, sqrt( saturate( 1.0 - dot( ${xy.expr}, ${xy.expr} ) ) ), 1.0 )`);
    } else rgba = emit(id, 5, 4, sample);
    set(id, 0, {expr: rgba.expr + '.xyz', n: 3}); set(id, 1, {expr: rgba.expr + '.x', n: 1}); set(id, 2, {expr: rgba.expr + '.y', n: 1});
    set(id, 3, {expr: rgba.expr + '.z', n: 1}); set(id, 4, {expr: rgba.expr + '.w', n: 1}); set(id, 5, rgba);
  };
  function value(nodeId, pin) {
    const key = nodeId * 256 + pin;
    if (done.has(key)) return done.get(key);
    const node = byId.get(nodeId);
    if (!node) return fail(nodeId, 'A link points at a missing node');
    if (!KNOWN.has(node.type)) return fail(nodeId, 'Unknown node type ' + node.type);
    if (visiting.has(nodeId)) return fail(nodeId, title(node) + ' is part of a loop');
    visiting.add(nodeId);
    generate(node);
    visiting.delete(nodeId);
    if (!done.has(key)) return fail(nodeId, `${title(node)} has no output ${pin}`);
    return done.get(key);
  }
  function generate(n) {
    const t = n.type, id = n.id, P = k => n.params[k];
    if (t === 'Constant') set(id, 0, {expr: lit(num(P('R'), 1)), n: 1});
    else if (/^Constant[234]Vector$/.test(t)) {
      const c = +t[8];
      const v = nums(P(c === 2 ? 'RG' : c === 3 ? 'RGB' : 'RGBA'), c, c === 4 ? 1 : 0);
      set(id, 0, {expr: `${typeName(c)}( ${v.map(lit).join(', ')} )`, n: c});
    } else if (t === 'TexCoord') set(id, 0, emit(id, 0, 2, `hbUV0 * vec2( ${lit(num(P('UTiling'), 1))}, ${lit(num(P('VTiling'), 1))} )`));
    else if (t === 'WorldPosition') set(id, 0, {expr: 'hbWorldPos', n: 3});
    else if (t === 'CameraVector') set(id, 0, {expr: 'hbCameraVector', n: 3});
    else if (t === 'PixelNormalWS') set(id, 0, {expr: 'hbNormalWS', n: 3});
    else if (t === 'Time') set(id, 0, emit(id, 0, 1, `hbTimeS * ${lit(num(P('Speed'), 1))}`));
    else if (t === 'TextureSample') {
      if (!P('Texture')) { fail(id, 'Texture Sample: pick a texture'); return; }
      sampleOutputs(n, P('Texture'), P('SamplerType') || 'Color');
    } else if (t === 'TextureParameter') sampleOutputs(n, P('Texture') || 'runtime/White', P('SamplerType') || 'Color');
    else if (t === 'ScalarParameter') set(id, 0, {expr: lit(num(P('Default'), 0)), n: 1});
    else if (t === 'VectorParameter') {
      // the atmosphere's lights are the game's to set (Galaxy.cpp): here, the preview's
      const e = P('Name') === 'LightVector' || P('Name') === 'SunVector' ? 'hb' + P('Name') : `vec4( ${nums(P('Default') || '1 1 1 1', 4, 1).map(lit).join(', ')} )`;
      set(id, 0, {expr: e + '.xyz', n: 3}); set(id, 1, {expr: e + '.x', n: 1}); set(id, 2, {expr: e + '.y', n: 1});
      set(id, 3, {expr: e + '.z', n: 1}); set(id, 4, {expr: e + '.w', n: 1}); set(id, 5, {expr: e, n: 4});
    } else if (t === 'CollectionParameter') set(id, 0, {expr: '0.0', n: 1}); // set by game code at run time: 0 here
    else if (t === 'Add') set(id, 0, binary(n, '+'));
    else if (t === 'Subtract') set(id, 0, binary(n, '-'));
    else if (t === 'Multiply') set(id, 0, binary(n, '*'));
    else if (t === 'Divide') set(id, 0, binary(n, '/'));
    else if (t === 'Min') set(id, 0, binary(n, 'min', true));
    else if (t === 'Max') set(id, 0, binary(n, 'max', true));
    else if (t === 'Power') { const a = input(n, 0), b = input(n, 1); set(id, 0, emit(id, 0, a.n, `pow( max( ${a.expr}, 0.0 ), ${castTo(b, a.n)} )`)); }
    else if (t === 'Lerp') {
      const a = input(n, 0), b = input(n, 1), al = input(n, 2);
      if (a.n !== 1 && b.n !== 1 && a.n !== b.n) { fail(id, 'Lerp: A and B must be the same size'); return; }
      const c = Math.max(a.n, b.n);
      if (al.n !== 1 && al.n !== c) { fail(id, 'Lerp: Alpha must be one value or the size of A and B'); return; }
      set(id, 0, emit(id, 0, c, `mix( ${castTo(a, c)}, ${castTo(b, c)}, ${castTo(al, c)} )`));
    } else if (t === 'Clamp') { const a = input(n, 0), mn = input(n, 1), mx = input(n, 2); set(id, 0, emit(id, 0, a.n, `clamp( ${a.expr}, ${castTo(mn, a.n)}, ${castTo(mx, a.n)} )`)); }
    else if (t === 'Saturate') set(id, 0, unary(n, 'saturate'));
    else if (t === 'OneMinus') { const a = input(n, 0); set(id, 0, emit(id, 0, a.n, `( 1.0 - ${a.expr} )`)); }
    else if (t === 'Abs' || t === 'Floor' || t === 'Ceil' || t === 'Frac') set(id, 0, unary(n, {Abs: 'abs', Floor: 'floor', Ceil: 'ceil', Frac: 'fract'}[t]));
    else if (t === 'Sine' || t === 'Cosine') {
      const a = input(n, 0), period = Math.max(1e-4, num(P('Period'), 1));
      set(id, 0, emit(id, 0, a.n, `${t === 'Sine' ? 'sin' : 'cos'}( ${a.expr} * ${lit(Math.fround(6.2831853 / period))} )`));
    } else if (t === 'Dot') { const a = input(n, 0), b = input(n, 1), c = Math.max(a.n, b.n); set(id, 0, emit(id, 0, 1, `dot( ${castTo(a, c)}, ${castTo(b, c)} )`)); }
    else if (t === 'Normalize') set(id, 0, unary(n, 'normalize'));
    else if (t === 'Length') { const a = input(n, 0); set(id, 0, emit(id, 0, 1, `length( ${a.expr} )`)); }
    else if (t === 'Distance') { const a = input(n, 0), b = input(n, 1), c = Math.max(a.n, b.n); set(id, 0, emit(id, 0, 1, `distance( ${castTo(a, c)}, ${castTo(b, c)} )`)); }
    else if (t === 'Step') { const y = input(n, 0), x = input(n, 1), c = Math.max(y.n, x.n); set(id, 0, emit(id, 0, c, `step( ${castTo(y, c)}, ${castTo(x, c)} )`)); }
    else if (t === 'SmoothStep') { const a = input(n, 0), b = input(n, 1), v = input(n, 2); set(id, 0, emit(id, 0, v.n, `smoothstep( ${castTo(a, v.n)}, ${castTo(b, v.n)}, ${v.expr} )`)); }
    else if (t === 'AppendVector') {
      const a = input(n, 0), b = input(n, 1), c = a.n + b.n;
      if (c > 4) { fail(id, 'Append: the result would have more than 4 components'); return; }
      set(id, 0, emit(id, 0, c, `${typeName(c)}( ${a.expr}, ${b.expr} )`));
    } else if (t === 'ComponentMask') {
      const a = input(n, 0);
      let sw = '';
      ['R', 'G', 'B', 'A'].forEach((k, i) => {
        if (P(k) === 'true') { if (i >= a.n) fail(id, `Mask: the input has no ${k} channel`); else sw += 'xyzw'[i]; }
      });
      if (failed) return;
      if (!sw) { fail(id, 'Mask: pick at least one channel'); return; }
      const src = a.n === 1 ? `vec4( ${a.expr} )` : `(${a.expr})`; // GLSL can't swizzle a float
      set(id, 0, {expr: `${src}.${sw}`, n: sw.length});
    } else if (t === 'Panner') {
      const uv = input(n, 0), time = input(n, 1);
      set(id, 0, emit(id, 0, 2, `${castTo(uv, 2)} + vec2( ${lit(num(P('SpeedX'), 0.1))}, ${lit(num(P('SpeedY'), 0))} ) * ${castTo(time, 1)}`));
    } else if (t === 'Rotator') {
      const uv = input(n, 0), time = input(n, 1);
      const c = `vec2( ${lit(num(P('CenterX'), 0.5))}, ${lit(num(P('CenterY'), 0.5))} )`;
      const a = `( ${castTo(time, 1)} * ${lit(Math.fround(6.2831853 * num(P('Speed'), 0.25)))} )`;
      set(id, 0, emit(id, 0, 2, `hbRotate2( ${castTo(uv, 2)} - ${c}, ${a} ) + ${c}`));
    } else if (t === 'Fresnel') set(id, 0, emit(id, 0, 1, `hbFresnel( ${lit(num(P('Exponent'), 5))}, ${lit(num(P('BaseReflect'), 0.04))}, hbNormalWS, hbCameraVector )`));
    else if (t === 'Noise') {
      const p = input(n, 0);
      if (p.n < 2) { fail(id, 'Noise: Position needs 2 or 3 components (UVs or a world position)'); return; }
      const fn = P('Function') || 'Gradient', oct = Math.min(8, Math.max(1, Math.trunc(num(P('Octaves'), 3))));
      const pos = `${castTo(p, 3)} * ${lit(num(P('Scale'), 4))}`;
      set(id, 0, emit(id, 0, 1, fn === 'Voronoi' ? `hbVoronoi( ${pos} )` : `hbFbm( ${pos}, ${oct}, ${fn === 'Value' ? 1 : 0} )`));
    } else if (t === 'Desaturation') {
      const c = input(n, 0), f = input(n, 1), col = castTo(c, 3);
      set(id, 0, emit(id, 0, 3, `mix( ${col}, vec3( dot( ${col}, vec3( 0.3, 0.59, 0.11 ) ) ), ${castTo(f, 1)} )`));
    } else if (t === 'Checker') { const uv = input(n, 0); set(id, 0, emit(id, 0, 1, `hbChecker( ${castTo(uv, 2)} * ${lit(num(P('Tiles'), 8))} )`)); }
    else if (t === 'Output') fail(id, "The Material Output can't feed other nodes");
    else fail(id, 'Unknown node type ' + t);
  }

  const o = g.nodes.find(n => n.type === 'Output');
  if (!o) { out.error = 'No Material Output node'; return out; }
  const pinValue = (pin, fb) => { const l = linkInto(o.id, pin); return l ? value(l.fromNode, l.fromPin) : fb; };
  const vec3 = c => `vec3( ${c.map(lit).join(', ')} )`;
  const base = pinValue(0, {expr: vec3(mat.color), n: 3});
  const metal = pinValue(1, {expr: lit(mat.metalness), n: 1});
  const rough = pinValue(2, {expr: lit(mat.roughness), n: 1});
  const emis = pinValue(3, {expr: vec3(mat.emissive), n: 3});
  const opacity = pinValue(4, {expr: lit(mat.opacity), n: 1});
  const mask = pinValue(5, {expr: '1.0', n: 1});
  // Normal: a Normal texture sample with the mesh's own UVs goes into PBS's normal map slot (the mesh's tangents);
  // anything else is a tangent-space normal applied with a frame from the UVs (v runs down: +y is up the texture)
  let computed = null;
  const nl = linkInto(o.id, 6);
  if (nl) {
    const s = byId.get(nl.fromNode);
    if (s && s.type === 'TextureSample' && s.params.SamplerType === 'Normal' && !linkInto(s.id, 0) && s.params.Texture) {
      out.normal = 'slot'; out.normalMap = mapOf(s.params.Texture);
    } else { computed = value(nl.fromNode, nl.fromPin); out.normal = 'computed'; }
  }
  if (failed) return out;
  let code = body;
  code += `    hbBase = ${castTo(base, 3)};\n    hbMetal = saturate( ${castTo(metal, 1)} );\n`;
  code += `    hbRough = saturate( ${castTo(rough, 1)} );\n    hbEmissive = ${castTo(emis, 3)};\n`;
  code += `    hbOpacity = saturate( ${castTo(opacity, 1)} );\n    hbMask = ${castTo(mask, 1)};\n`;
  if (computed) code += `    hbTS = ${castTo(computed, 3)};\n`;
  out.body = code;
  out.unlit = !!mat.unlit;
  out.masked = mat.blend === 'Masked';
  out.alphaCutoff = mat.alphaCutoff;
  out.ok = true;
  return out;
}

// ---------- GLSL ----------
const FUNCS = `
float saturate( float x ) { return clamp( x, 0.0, 1.0 ); }
vec2 saturate( vec2 x ) { return clamp( x, 0.0, 1.0 ); }
vec3 saturate( vec3 x ) { return clamp( x, 0.0, 1.0 ); }
vec4 saturate( vec4 x ) { return clamp( x, 0.0, 1.0 ); }
vec4 hbToLinear4( vec4 c ) { return vec4( mix( c.rgb / 12.92, pow( ( c.rgb + 0.055 ) / 1.055, vec3( 2.4 ) ), step( 0.04045, c.rgb ) ), c.a ); }
vec4 hbToSrgb4( vec4 c ) { return vec4( mix( c.rgb * 12.92, 1.055 * pow( c.rgb, vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, c.rgb ) ), c.a ); }
vec2 hbRotate2( vec2 p, float a ) { float s = sin( a ), c = cos( a ); return vec2( c * p.x - s * p.y, s * p.x + c * p.y ); }
float hbFresnel( float exponent, float baseReflect, vec3 n, vec3 v ) { float f = pow( 1.0 - saturate( dot( n, v ) ), exponent ); return baseReflect + ( 1.0 - baseReflect ) * f; }
float hbChecker( vec2 p ) { vec2 c = floor( p ); return fract( ( c.x + c.y ) * 0.5 ) * 2.0; }
vec3 hbHash3( vec3 p ) {
  p = vec3( dot( p, vec3( 127.1, 311.7, 74.7 ) ), dot( p, vec3( 269.5, 183.3, 246.1 ) ), dot( p, vec3( 113.5, 271.9, 124.6 ) ) );
  return fract( sin( p ) * 43758.5453123 ) * 2.0 - 1.0; }
float hbHash1( vec3 p ) { return fract( sin( dot( p, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 ); }
float hbGradientNoise( vec3 p ) {
  vec3 i = floor( p ), f = fract( p ), u = f * f * ( 3.0 - 2.0 * f );
  float n000 = dot( hbHash3( i ), f ), n100 = dot( hbHash3( i + vec3( 1, 0, 0 ) ), f - vec3( 1, 0, 0 ) );
  float n010 = dot( hbHash3( i + vec3( 0, 1, 0 ) ), f - vec3( 0, 1, 0 ) ), n110 = dot( hbHash3( i + vec3( 1, 1, 0 ) ), f - vec3( 1, 1, 0 ) );
  float n001 = dot( hbHash3( i + vec3( 0, 0, 1 ) ), f - vec3( 0, 0, 1 ) ), n101 = dot( hbHash3( i + vec3( 1, 0, 1 ) ), f - vec3( 1, 0, 1 ) );
  float n011 = dot( hbHash3( i + vec3( 0, 1, 1 ) ), f - vec3( 0, 1, 1 ) ), n111 = dot( hbHash3( i + vec3( 1, 1, 1 ) ), f - vec3( 1, 1, 1 ) );
  float nx00 = mix( n000, n100, u.x ), nx10 = mix( n010, n110, u.x ), nx01 = mix( n001, n101, u.x ), nx11 = mix( n011, n111, u.x );
  return mix( mix( nx00, nx10, u.y ), mix( nx01, nx11, u.y ), u.z ) * 0.5 + 0.5; }
float hbValueNoise( vec3 p ) {
  vec3 i = floor( p ), f = fract( p ), u = f * f * ( 3.0 - 2.0 * f );
  float a = mix( hbHash1( i ), hbHash1( i + vec3( 1, 0, 0 ) ), u.x ), b = mix( hbHash1( i + vec3( 0, 1, 0 ) ), hbHash1( i + vec3( 1, 1, 0 ) ), u.x );
  float c = mix( hbHash1( i + vec3( 0, 0, 1 ) ), hbHash1( i + vec3( 1, 0, 1 ) ), u.x ), d = mix( hbHash1( i + vec3( 0, 1, 1 ) ), hbHash1( i + vec3( 1, 1, 1 ) ), u.x );
  return mix( mix( a, b, u.y ), mix( c, d, u.y ), u.z ); }
float hbFbm( vec3 p, int octaves, int valueNoise ) {
  float sum = 0.0, amp = 0.5, norm = 0.0;
  for( int o = 0; o < 8; ++o ) { if( o >= octaves ) break; sum += ( valueNoise != 0 ? hbValueNoise( p ) : hbGradientNoise( p ) ) * amp; norm += amp; p *= 2.0; amp *= 0.5; }
  return sum / norm; }
float hbVoronoi( vec3 p ) {
  vec3 i = floor( p ), f = fract( p ); float d = 8.0;
  for( int z = -1; z <= 1; ++z ) for( int y = -1; y <= 1; ++y ) for( int x = -1; x <= 1; ++x ) {
    vec3 g = vec3( x, y, z ), r = g + hbHash3( i + g ) * 0.5 + 0.5 - f; d = min( d, dot( r, r ) ); }
  return sqrt( d ); }
`;

// The Space sky (Sky.cpp kViewPs): stars and the Milky Way. starX/starY/pole: no TimeOfDay, so X, -Z, Y.
const SKY = `
float skHash13( vec3 p ) { p = fract( p * 0.1031 ); p += dot( p, p.zyx + 31.32 ); return fract( ( p.x + p.y ) * p.z ); }
vec3 skHash33( vec3 p ) { p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) ); p += dot( p, p.yxz + 33.33 ); return fract( ( p.xxy + p.yxx ) * p.zyx ); }
float skNoise3( vec3 p ) {
  vec3 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( skHash13( i ), skHash13( i + vec3( 1, 0, 0 ) ), f.x ), mix( skHash13( i + vec3( 0, 1, 0 ) ), skHash13( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( skHash13( i + vec3( 0, 0, 1 ) ), skHash13( i + vec3( 1, 0, 1 ) ), f.x ), mix( skHash13( i + vec3( 0, 1, 1 ) ), skHash13( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z ); }
float skFbm3( vec3 p ) { float v = 0.0, a = 0.5; for( int i = 0; i < 4; ++i ) { v += a * skNoise3( p ); p *= 2.03; a *= 0.5; } return v; }
vec3 starLayer( vec3 d, float cells, float chance, float pixel, float t ) {
  vec3 id = floor( d * cells ); vec3 h = skHash33( id );
  if( h.x > chance ) return vec3( 0.0 );
  vec3 pos = normalize( ( id + 0.25 + 0.5 * skHash33( id + 17.13 ) ) / cells );
  float size = max( pixel * 0.8, 0.00025 ); vec3 dd = d - pos;
  float b = exp( -dot( dd, dd ) / ( size * size ) ) * ( 0.00025 * 0.00025 ) / ( size * size ) * 1.6;
  b *= pow( h.y, 5.0 ) * 6.0 + 0.04;
  b *= 0.75 + 0.25 * sin( t * ( 2.0 + h.z * 5.0 ) + h.y * 40.0 );
  return mix( vec3( 1.0, 0.72, 0.5 ), vec3( 0.72, 0.85, 1.15 ), h.z ) * b; }
vec3 spaceStars( vec3 V, float pixel, float t ) {
  vec3 d = vec3( V.x, -V.z, V.y );
  vec3 c = starLayer( d, 90.0, 0.3, pixel, t ) + starLayer( d, 230.0, 0.1, pixel, t * 1.3 ) * 0.4;
  float g = dot( d, normalize( vec3( 0.35, -0.55, 0.76 ) ) );
  float band = exp( -g * g * 28.0 ) * ( 0.35 + 0.65 * skFbm3( d * 6.0 ) );
  band *= 0.7 + 0.3 * skFbm3( d * 23.0 );
  return c + vec3( 0.55, 0.62, 0.8 ) * band * 0.012; }
`;

// c: the ground's compiled graph; air: the atmosphere shell's (or null), on a sphere `shell` x the planet's
function fragmentShader(c, air, shell) {
  return `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform vec2 res; uniform float camYaw, spinYaw, pitch, zoom, timeS, cloudT;
uniform vec3 Lstar, Cstar, Lsun, Csun;        // world: direction towards the light; its colour x power (x attenuation)
uniform vec3 ambUp, ambLo, ambDir;             // hemisphere ambient (world direction)
uniform float ev, satur, contr, toneMap, skyK;
uniform vec3 tint;
uniform sampler2D tB, tN, tO, tE, tC, tP;
uniform float provOp, hasE, hasC;
uniform float starP, sunP;                     // the lights' powers, for the atmosphere
const float PI = 3.141592654;
mat3 rotY( float a ) { float c = cos( a ), s = sin( a ); return mat3( c, 0., -s, 0., 1., 0., s, 0., c ); }
mat3 rotX( float a ) { float c = cos( a ), s = sin( a ); return mat3( 1., 0., 0., 0., c, s, 0., -s, c ); }
vec2 gDX, gDY;
vec4 hbSampB( vec2 uv ) { return textureGrad( tB, uv, gDX, gDY ); }
vec4 hbSampN( vec2 uv ) { return textureGrad( tN, uv, gDX, gDY ); }
vec4 hbSampO( vec2 uv ) { return textureGrad( tO, uv, gDX, gDY ); }
vec4 hbSampE( vec2 uv ) { return hasE > 0.5 ? textureGrad( tE, uv, gDX, gDY ) : vec4( 0.0, 0.0, 0.0, 1.0 ); }
vec4 hbSampC( vec2 uv ) { return hasC > 0.5 ? textureGrad( tC, uv, gDX, gDY ) : vec4( 0.0, 0.0, 0.0, 1.0 ); }
vec4 hbSampW( vec2 uv ) { return vec4( 1.0 ); }
${FUNCS}
${SKY}
// Ogre-Next PBS, BRDF_Default with GGX_height_correlated, full32, no diffuse Fresnel; specular colour 1
vec3 brdf( vec3 L, vec3 lightC, vec3 N, vec3 V, vec3 diffuse, vec3 F0, float perc, float rough, float NdotV ) {
  vec3 H = normalize( L + V );
  float NdotL = saturate( dot( N, L ) ), NdotH = saturate( dot( N, H ) ), VdotH = saturate( dot( V, H ) );
  float sqR = rough * rough;
  float lv = NdotL * sqrt( ( -NdotV * sqR + NdotV ) * NdotV + sqR );
  float ll = NdotV * sqrt( ( -NdotL * sqR + NdotL ) * NdotL + sqR );
  float G = 0.5 / ( ( lv + ll + 1e-6 ) * PI );
  float f = ( NdotH * sqR - NdotH ) * NdotH + 1.0;
  float R = sqR / ( f * f );
  vec3 fresnelS = F0 + pow( 1.0 - VdotH, 5.0 ) * ( 1.0 - F0 );
  vec3 Rs = fresnelS * ( R * G );
  float energyBias = perc * 0.5, energyFactor = mix( 1.0, 1.0 / 1.51, perc );
  float fd90 = energyBias + 2.0 * VdotH * VdotH * perc;
  float lightScatter = 1.0 + ( fd90 - 1.0 ) * pow( 1.0 - NdotL, 5.0 );
  float viewScatter = 1.0 + ( fd90 - 1.0 ) * pow( 1.0 - NdotV, 5.0 );
  vec3 Rd = ( lightScatter * viewScatter * energyFactor ) * diffuse;
  return NdotL * ( Rs * lightC + Rd * lightC );
}
vec3 aces( vec3 x ) { return saturate( ( x * ( 2.51 * x + 0.03 ) ) / ( x * ( 2.43 * x + 0.59 ) + 0.14 ) ); }
vec3 toSRGB( vec3 c ) { return mix( c * 12.92, 1.055 * pow( c, vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, c ) ); }

vec3 planet( vec2 uv, mat3 Rc ) {
  float r2 = min( dot( uv, uv ), 0.99999 );
  vec3 n = vec3( uv, sqrt( 1.0 - r2 ) );                    // view space, unit sphere
  mat3 R = rotX( pitch ) * rotY( camYaw + spinYaw );        // planet -> view
  vec3 p = n * R;
  float lon = atan( p.z, p.x ); if( lon < 0.0 ) lon += 2.0 * PI;
  float lat = asin( clamp( p.y, -1., 1. ) );
  vec2 tc = vec2( lon / ( 2.0 * PI ), 0.5 - lat / PI );
  gDX = dFdx( tc ); gDY = dFdy( tc ); gDX.x -= round( gDX.x ); gDY.x -= round( gDY.x );
  vec3 T = R * vec3( -sin( lon ), 0.0, cos( lon ) );                                   // +U (east)
  vec3 Nth = R * vec3( -sin( lat ) * cos( lon ), cos( lat ), -sin( lat ) * sin( lon ) ); // north (-V)
  vec3 N = n;
${c.normal === 'slot' ? `  { vec4 t = hbSamp${c.normalMap}( tc ); vec2 xy = t.xy * 2.0 - 1.0; vec3 ts = vec3( xy, sqrt( saturate( 1.0 - dot( xy, xy ) ) ) );
    N = normalize( T * ts.x - Nth * ts.y + n * ts.z ); }                                  // binormal +V: DirectX` : ''}
  vec3 V = vec3( 0.0, 0.0, 1.0 );
  mat3 Rt = transpose( Rc );
  vec2 hbUV0 = tc; float hbTimeS = cloudT;
  vec3 hbNormalWS = normalize( Rt * N ), hbWorldPos = Rt * n, hbCameraVector = Rt * V;
  vec3 hbBase, hbEmissive, hbTS = vec3( 0.0, 0.0, 1.0 ); float hbMetal, hbRough, hbOpacity, hbMask;
${c.body}
  if( provOp > 0.0 ) { vec4 ov = texture( tP, tc ); vec3 ol = pow( ov.rgb, vec3( 2.2 ) ); hbBase = mix( hbBase, ol, ov.a * provOp ); hbEmissive += ol * ov.a * 0.04; }
${c.normal === 'computed' ? '  N = normalize( T * hbTS.x + Nth * hbTS.y + n * hbTS.z );' : ''}
${c.unlit ? '  return hbBase + hbEmissive;' : `
  vec3 diffuse = hbBase * ( 1.0 - hbMetal ) * 0.31830989;
  vec3 F0 = mix( vec3( 0.04 ), hbBase, hbMetal );
  float perc = max( hbRough, 0.02 ), rough = max( perc * perc, 0.001 );
  float NdotV = saturate( dot( N, V ) );
  vec3 col = brdf( normalize( Rc * Lstar ), Cstar, N, V, diffuse, F0, perc, rough, NdotV )
           + brdf( normalize( Rc * Lsun ), Csun, N, V, diffuse, F0, perc, rough, NdotV );
  // ambient: Ogre's hemisphere colours through its environment BRDF (DFG: Karis' fit)
  vec3 hd = normalize( Rc * ambDir ), refl = 2.0 * dot( V, N ) * N - V;
  vec3 envD = mix( ambLo, ambUp, dot( hd, N ) * 0.5 + 0.5 ), envS = mix( ambLo, ambUp, dot( hd, refl ) * 0.5 + 0.5 );
  vec4 r4 = perc * vec4( -1.0, -0.0275, -0.572, 0.022 ) + vec4( 1.0, 0.0425, 1.04, -0.04 );
  float a004 = min( r4.x * r4.x, exp2( -9.28 * NdotV ) ) * r4.x + r4.y;
  vec2 AB = vec2( -1.04, 1.04 ) * a004 + r4.zw;
  col += envD * diffuse * PI + envS * ( F0 * AB.x + AB.y );
  return col + hbEmissive;`}
}

${air ? `// the atmosphere: an unlit additive shell; r2 < 1 on it
vec3 atmosphere( vec2 uv, mat3 Rc ) {
  float r2 = min( dot( uv, uv ), 0.99999 );
  vec3 n = vec3( uv, sqrt( 1.0 - r2 ) ), p = n * ( rotX( pitch ) * rotY( camYaw + spinYaw ) );
  float lon = atan( p.z, p.x ); if( lon < 0.0 ) lon += 2.0 * PI;
  vec2 hbUV0 = vec2( lon / ( 2.0 * PI ), 0.5 - asin( clamp( p.y, -1., 1. ) ) / PI );
  gDX = dFdx( hbUV0 ); gDY = dFdy( hbUV0 ); gDX.x -= round( gDX.x ); gDY.x -= round( gDY.x );
  mat3 Rt = transpose( Rc ); float hbTimeS = cloudT;
  vec3 hbNormalWS = normalize( Rt * n ), hbWorldPos = Rt * n, hbCameraVector = Rt * vec3( 0.0, 0.0, 1.0 );
  vec4 hbLightVector = vec4( Lstar, starP ), hbSunVector = vec4( Lsun, sunP );
  vec3 hbBase, hbEmissive, hbTS = vec3( 0.0, 0.0, 1.0 ); float hbMetal, hbRough, hbOpacity, hbMask;
${air.body}
  return hbBase + hbEmissive;
}` : ''}

void main() {
  vec2 uv = v * vec2( res.x / res.y, 1.0 ) / zoom;
  mat3 Rc = rotX( pitch ) * rotY( camYaw );                  // world -> view
  // the sky behind: a 60 degree view
  vec3 dirW = transpose( Rc ) * normalize( vec3( v * vec2( res.x / res.y, 1.0 ) * 0.57735, -1.0 ) );
  vec3 col = spaceStars( dirW, length( fwidth( dirW ) ), timeS ) * skyK;
  float r = length( uv ), fw = max( fwidth( r ), 1e-5 );
  float cover = 1.0 - smoothstep( 1.0 - fw, 1.0 + fw * 0.5, r );
  if( cover > 0.0 ) col = mix( col, planet( r > 0.99999 ? uv / r * 0.99999 : uv, Rc ), cover );
${air ? `  vec2 ua = uv / ${lit(shell)};
  if( dot( ua, ua ) < 1.0 ) col += atmosphere( ua, Rc );` : ''}
  // PostProcess.cpp kToneMapPs (no bloom, no AO)
  col = max( col * exp2( ev ), 0.0 );
  float l = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
  col = max( mix( vec3( l ), col, satur ), 0.0 );
  col = 0.18 * pow( max( col / 0.18, 0.0 ), vec3( contr ) );
  col *= tint;
  col = toneMap > 0.5 ? aces( col ) : saturate( col );
  o = vec4( toSRGB( col ), 1.0 );
}`;
}

// ---------- lighting from a level ----------
// Environment's defaults (Components.cpp) and the galaxy levels' values when there's no project.
const DEFAULT_LEVEL = {name: '(built in: the galaxy levels)', env: {sunR: 1, sunG: 0.95, sunB: 0.85, sunPower: 6, sunYaw: -60, sunPitch: -40,
  skyR: 0.3, skyG: 0.5, skyB: 0.7, groundR: 0.6, groundG: 0.45, groundB: 0.3, ambient: 0.02},
  post: {exposure: 0, toneMapping: true, saturation: 1, contrast: 1, tintR: 1, tintG: 1, tintB: 1}, sky: {mode: 'Space', intensity: 1, lighting: 1, stars: 1}};
const STAR_DEFAULT = {color: [1, 0.92, 0.8], power: 3.5}; // Galaxy.cpp: the star's PointLight (read from the project's source when there is one)
const STAR = Object.assign({}, STAR_DEFAULT);
function setStar(s) { Object.assign(STAR, STAR_DEFAULT, s || {}); }
// Ogre: setAttenuationBasedOnRadius( r, 0.00192 ): 1 / ( 0.5 + 0.5 d^2 / r^2 ), faded to 0 at its range (32.26 r).
// A planet sits within its star's orbit bounds, d <= 2/3 of the light's radius (radius = 1.5 x bounds / 2).
const RANGE = Math.sqrt(4 * 0.5 * (1 / 0.00192 - 0.5)) / (2 * 0.5); // in radii
function starAtten(orbit) { const x = Math.max(0, Math.min(1, orbit)) * (2 / 3); return 1 / (0.5 + 0.5 * x * x) * Math.max(1 - x / RANGE, 0); }
function lighting(level) {
  const L = level || DEFAULT_LEVEL, e = Object.assign({}, DEFAULT_LEVEL.env, L.env || {}), p = Object.assign({}, DEFAULT_LEVEL.post, L.post || {});
  const sky = L.sky || null, space = !!sky && sky.mode !== 'Color' && (sky.lighting ?? 1) > 0;
  const deg = Math.PI / 180, yaw = e.sunYaw * deg, pit = e.sunPitch * deg;
  const shines = [Math.cos(pit) * Math.sin(yaw), Math.sin(pit), Math.cos(pit) * Math.cos(yaw)];
  const sunTo = shines.map(c => -c); // towards the sun
  const sun = [e.sunR, e.sunG, e.sunB].map(c => c * e.sunPower);
  let up, lo, dir;
  if (space) { // the sky's own light: a Space sky is the Milky Way, ~0.0013 on average, plus faint stars
    const k = 0.0013 * Math.max(0, sky.intensity ?? 1) * Math.max(0, sky.lighting ?? 1);
    up = lo = [0.55 * k + 0.0003, 0.62 * k + 0.0003, 0.8 * k + 0.0003]; dir = [0, 1, 0];
  } else { // Environment's hemisphere (RenderBridge ApplyEnvironment)
    up = [e.skyR, e.skyG, e.skyB].map(c => c * e.ambient); lo = [e.groundR, e.groundG, e.groundB].map(c => c * e.ambient * 0.66);
    dir = [sunTo[0], sunTo[1] + 0.2, sunTo[2]];
  }
  return {sunTo, sun, ambUp: up, ambLo: lo, ambDir: dir, sky: space && sky.mode === 'Space' ? Math.max(0, sky.intensity ?? 1) * Math.max(0, sky.stars ?? 1) : 0,
    ev: p.exposure || 0, tone: p.toneMapping !== false ? 1 : 0, sat: p.saturation ?? 1, con: p.contrast ?? 1, tint: [p.tintR ?? 1, p.tintG ?? 1, p.tintB ?? 1],
    summary: `${sky ? (sky.mode || 'Sky') + ' sky' : 'no sky'} · level sun ${(+e.sunPower).toFixed(2).replace(/\.?0+$/, '')} · ` +
      `${p.toneMapping !== false ? 'ACES' : 'no tone mapping'} · EV ${(+p.exposure || 0).toFixed(1)}` +
      ((p.bloomIntensity || 0) > 0 ? ` · bloom ${p.bloomIntensity} not shown` : '')};
}

window.EngineRender = {parseHbmat, compileGraph, fragmentShader, lighting, starAtten, STAR, setStar, DEFAULT_LEVEL, mapOf};
})();
