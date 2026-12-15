// node dump_shader.mjs <repo-root> <viewer3d.js rel> <raymarch.js rel> <out.frag> [<defaults.json>]
// Runs a viewer's real shader patch chain (from `const RM = makeMaterial` up to `const half =`) against a stub THREE and writes the FINAL
// fragment shader; optionally the makeMaterial uniform defaults as JSON. Used by scripts/e2e_atlas_parity.py and the parity unit test.
import fs from "fs"; import path from "path"; import {pathToFileURL} from "url";
const [root, vrel, rrel, out, defs] = process.argv.slice(2);
const src = fs.readFileSync(path.join(root, vrel), "utf8");
const a = src.indexOf("const RM = makeMaterial(T, {n: nCube}), U = RM.uniforms;");
const b = src.indexOf("const half = lv =>", a);
if (a < 0 || b < 0) throw new Error("shader patch chain markers not found in " + vrel);
const rm = await import(pathToFileURL(path.join(root, rrel)).href);
const flat = x => (x && typeof x === "object" ? (x.v ?? "<obj>") : x);
class V { constructor(...x) { this.v = x; } set(...x) { this.v = x; return this; } }
const T = {GLSL3: 1, BackSide: 1, CustomBlending: 1, AddEquation: 1, SrcAlphaFactor: 1, OneMinusSrcAlphaFactor: 1, OneFactor: 1, ZeroFactor: 1,
  RedFormat: 1, RGBAFormat: 1, UnsignedByteType: 1, LinearFilter: 1, Data3DTexture: class { constructor() { this.image = {}; } },
  DataTexture: class { constructor() { this.image = {}; } }, Vector2: V, Vector3: V, Vector4: V, ShaderMaterial: class { constructor(o) { Object.assign(this, o); } dispose() {} }};
const DUST_LAWS = {skirt: {vec: [0.58, 0.78, 1.15], scat: 0.45}};
const names = ["makeMaterial", "applyEmissionMode", "macroMax", "packMacro", "lodWindow", "strictPatch"].filter(n => rm[n]);
const fn = new Function("T", "DUST_LAWS", "manifest", "nCube", "boxScale", "cloudySbOffset", ...names, body(src.slice(a, b)) + "\n return RM;");
function body(s) { return s; }
const RM = fn(T, DUST_LAWS, {generator: {stars: "tngsight.stars/1"}}, 32, 1, () => 0, ...names.map(n => rm[n]));
fs.writeFileSync(out, RM.material.fragmentShader);
if (defs) { const o = {}; for (const [k, u] of Object.entries(RM.uniforms)) o[k] = flat(u.value); fs.writeFileSync(defs, JSON.stringify(o)); }
