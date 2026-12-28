import fs from 'fs'; import path from 'path'; import core from '../dist/core.js';
const src = process.argv[2], files = [];
(function walk(d) { for (const e of fs.readdirSync(d)) { if (['.git', 'build', 'install'].includes(e)) continue; const p = path.join(d, e); let s; try { s = fs.statSync(p); } catch { continue; } if (s.isDirectory()) walk(p); else if (/\.(xacro|urdf)$/.test(e)) files.push(p); } })(src);
const host = core.nodeHost([src]);
for (const f of files) {
  const roots = core.findRoots(f, x => fs.readFileSync(x, 'utf8'));
  if (roots.length) continue;
  const n = path.relative(src, f);
  try {
    const t = performance.now(), r = core.processXacro(f, host), m = core.buildModel(r.root, f, host, r.args), ms = (performance.now() - t).toFixed();
    if (!m.links.length) { console.log(`-- ${n}: no links`); continue; }
    const c = {}; for (const d of m.diags) { const k = d.severity + ': ' + d.message.replace(/"[^"]*"/g, '"…"').replace(/\/[^ ]*\//g, '…/').replace(/[\d.]+/g, '#'); (c[k] ??= []).push(d.src.line); }
    console.log(`OK ${n}: ${m.links.length} links ${m.joints.length} joints ${m.sensors.length} sensors ${ms}ms`); for (const [k, v] of Object.entries(c)) console.log(`     ${v.length}x ${k}`);
  } catch (e) { console.log(`ERR ${n}: ${e.message} @${e.src?.file.split('/').pop()}:${e.src?.line}`); }
}
