// Compares the built-in xacro engine with the ROS `xacro` command for every xacro file in a workspace.
import { execFile } from 'child_process'; import { promisify } from 'util'; import fs from 'fs'; import path from 'path'; import os from 'os';
import core from '../dist/core.js';
const extra = process.argv.slice(3), args = Object.fromEntries(extra.map(a => a.split(':=')));
const run = promisify(execFile), src = process.argv[2], files = [];
(function walk(d) { for (const e of fs.readdirSync(d)) { if (['.git', 'build', 'install', 'node_modules'].includes(e)) continue; const p = path.join(d, e); let s; try { s = fs.statSync(p); } catch { continue; } if (s.isDirectory()) walk(p); else if (/\.(xacro|urdf)$/.test(e)) files.push(p); } })(src);
const host = core.nodeHost([src]);
// Normalise package locations: ROS answers with install/share, we answer with the source folder.
const norm = s => s.replace(/\/[^\s"']*?\/(?:install\/[^/]+\/share|src(?:\/[^/\s"']+)*?)\/([^/\s"']+)\/(urdf[^/]*|meshes|config|mesh)\//g, '<$1>/$2/');
const flat = (e, o = []) => { o.push(e.tag, ...Object.entries(e.attrs).filter(([k]) => !k.startsWith('xmlns')).sort().map(([k, v]) => `${k}=${norm(v).trim()}`), norm(e.text).replace(/\s+/g, ' ').trim()); e.children.forEach(c => flat(c, o)); o.push('/' + e.tag); return o; };
const same = (a, b) => { if (a === b) return true; const x = a.split(/[\s=]+/), y = b.split(/[\s=]+/); return x.length === y.length && x.every((v, i) => v === y[i] || (v !== '' && Math.abs(+v - +y[i]) <= 1e-12 * Math.max(1, Math.abs(+v)))); };
let ok = 0, bad = 0, both = 0; const q = [...files];
await Promise.all(Array.from({ length: Math.min(8, os.cpus().length) }, async () => {
  for (let f; (f = q.shift());) {
    let ros, rerr, mine, merr;
    try { ros = (await run('xacro', [f, ...extra], { maxBuffer: 1e8 })).stdout; } catch (e) { rerr = (e.stderr || e.message).split('\n').find(l => /rror|ndefined|nknown|not/.test(l)) || e.stderr; }
    try { mine = core.processXacro(f, host, { ...args }).root; } catch (e) { merr = e.message; }
    const n = path.relative(src, f);
    if (rerr && merr) { both++; continue; }
    if (rerr || merr) { bad++; console.log(`DIFF ${n}\n   ros: ${rerr ?? 'ok'}\n   ours: ${merr ?? 'ok'}`); continue; }
    const a = flat(core.parseXml(ros, 'ros')), b = flat(mine), i = a.findIndex((v, k) => b[k] === undefined || !same(v, b[k]));
    if (i >= 0 || a.length !== b.length) { bad++; console.log(`DIFF ${n} @${i}\n   ros: ${a.slice(i - 2, i + 2)}\n   ours: ${b.slice(i - 2, i + 2)}`); } else ok++;
  }
}));
console.log(`${files.length} files: ${ok} identical, ${both} fail in both (fragments), ${bad} different`);
process.exitCode = bad ? 1 : 0;
