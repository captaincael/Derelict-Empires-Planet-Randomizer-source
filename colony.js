// Colony import JSON (data/colony_import/Colony_Import_*.json) for the Provinces tab: a port of the Go
// randomizer's prov.go. The top level is read as raw text per key, so saving keeps key order and every value the
// editor doesn't own exactly as it was written (number text included); it writes CRLF like the Go version.
"use strict";
const fs = require("fs");
const path = require("path");

// Skips one JSON value starting at i (after whitespace); returns the index just past it.
function skipValue(s, i) {
  while (/\s/.test(s[i])) i++;
  const c = s[i];
  if (c === '"') {
    for (i++; i < s.length; i++) { if (s[i] === "\\") i++; else if (s[i] === '"') return i + 1; }
    throw new Error("unterminated string");
  }
  if (c === "{" || c === "[") {
    let depth = 0;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { i = skipValue(s, i) - 1; continue; }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") { if (--depth === 0) return i + 1; }
    }
    throw new Error("unterminated " + c);
  }
  const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(s.slice(i, i + 64));
  if (!m) throw new Error("bad JSON value at " + i);
  return i + m[0].length;
}

function readColony(file) {
  let raw = fs.readFileSync(file, "utf8");
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  let comment = "";
  const lc = /^\s*\/\*[\s\S]*?\*\//.exec(raw);
  if (lc) { comment = raw.slice(0, lc[0].length); raw = raw.slice(lc[0].length); }
  let i = 0;
  while (/\s/.test(raw[i])) i++;
  if (raw[i] !== "{") throw new Error("not a JSON object");
  i++;
  const keys = [];
  for (;;) {
    while (/[\s,]/.test(raw[i])) i++;
    if (raw[i] === "}") break;
    if (raw[i] !== '"') throw new Error("expected a key at " + i);
    const ke = skipValue(raw, i);
    const k = JSON.parse(raw.slice(i, ke));
    i = ke;
    while (/\s/.test(raw[i])) i++;
    if (raw[i] !== ":") throw new Error("expected : after " + k);
    i++;
    while (/\s/.test(raw[i])) i++;
    const ve = skipValue(raw, i);
    keys.push({ k, raw: raw.slice(i, ve) });
    i = ve;
  }
  return { comment, keys };
}

// Go's json.Compact / json.Indent(prefix, indent) on raw JSON text: whitespace only, tokens untouched.
function reformat(raw, prefix, indent) {
  let out = "", depth = 0;
  const nl = () => "\n" + prefix + indent.repeat(depth);
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') { const e = skipValue(raw, i); out += raw.slice(i, e); i = e - 1; continue; }
    if (/\s/.test(c)) continue;
    if (indent === null) { out += c; continue; }
    if (c === "{" || c === "[") {
      let j = i + 1; while (/\s/.test(raw[j])) j++;
      if (raw[j] === (c === "{" ? "}" : "]")) { out += c + raw[j]; i = j; continue; }
      depth++; out += c + nl();
    } else if (c === "}" || c === "]") { depth--; out += nl() + c; }
    else if (c === ",") out += "," + nl();
    else if (c === ":") out += ": ";
    else out += c;
  }
  return out;
}

function writeColony(file, comment, keys) {
  let b = "";
  if (comment) b += comment + "\r\n";
  b += "{\r\n";
  keys.forEach((e, i) => {
    const v = e.raw.length > 200000 ? reformat(e.raw, "", null) : reformat(e.raw, "    ", "    "); // big pixel arrays stay compact
    b += "    " + JSON.stringify(e.k) + ": " + v.replace(/\n/g, "\r\n");
    if (i < keys.length - 1) b += ",";
    b += "\r\n";
  });
  b += "}\r\n";
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, b);
  fs.renameSync(tmp, file);
}

const PROV_KEYS = ["provinceField", "regionOfPixel", "countyOfPixel", "provinceStates", "_provinceEditor"];
const LOAD_KEYS = new Set([...PROV_KEYS, "placedBuildings", "planetData"]);

function loadProvinces(file) {
  const { keys } = readColony(file);
  const out = {};
  for (const e of keys) if (LOAD_KEYS.has(e.k)) out[e.k] = JSON.parse(e.raw);
  return out;
}

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

// mode "merge": replace the province keys inside an existing colony JSON (everything else and the key order kept,
// a timestamped .bak written first); mode "new": a standalone file.
function saveProvinces(file, mode, data) {
  if (!file) throw new Error("no path");
  let comment = "", keys, backup = "";
  if (mode === "merge") {
    ({ comment, keys } = readColony(file));
    backup = file + "." + stamp() + ".bak";
    fs.copyFileSync(file, backup);
  } else {
    keys = [{ k: "schemaVersion", raw: "1" }];
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  for (const k of PROV_KEYS) {
    if (!(k in data)) continue;
    const raw = JSON.stringify(data[k]);
    const hit = keys.find((e) => e.k === k);
    if (hit) hit.raw = raw; else keys.push({ k, raw });
  }
  writeColony(file, comment, keys);
  return { path: file, backup };
}

module.exports = { readColony, writeColony, reformat, loadProvinces, saveProvinces, stamp };
