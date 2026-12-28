// Runs all tests that work on this computer, side by side. The build must be up to date (npm test does that).
import { execFile } from 'child_process'; import { mkdtempSync } from 'fs'; import os from 'os'; import path from 'path'; import core from '../dist/core.js';
const jobs = [['expressions', ['test/expr.mjs']], ['extension', ['test/extension.cjs']], ['inertia', ['test/inertia.mjs']]], skipped = [], setup = core.findRos(), pw = process.env.PLAYWRIGHT_DIR;
if (setup) jobs.push(['same as ROS', ['test/xacro.oracle.mjs', 'test/fixtures']]); else skipped.push('same as ROS (ROS is not installed)');
if (pw) { const out = mkdtempSync(path.join(os.tmpdir(), 'urdf-view-')); jobs.push(['window: star', ['test/view.mjs', pw, out, 'test/fixtures/inertia.urdf'], { SCENARIO: 'test/star.mjs' }]); for (const s of ['features', 'keys', 'status']) jobs.push([`window: ${s}`, ['test/view.mjs', pw, out, 'test/fixtures/collide.urdf'], { SCENARIO: `test/${s}.mjs` }]); }
else skipped.push('3D window (set PLAYWRIGHT_DIR)');
const run = ([name, args, env]) => new Promise(ok => execFile('bash', ['-c', '[ -n "$0" ] && source "$0" >/dev/null 2>&1; exec node "$@"', setup ?? '', ...args], { env: { ...process.env, ...env }, timeout: 120000 }, (e, out, err) => { console.log(`${e ? 'FAIL' : 'ok  '} ${name}${e ? '\n' + out + err : ''}`); ok(!e); }));
const res = await Promise.all(jobs.map(run));
skipped.forEach(s => console.log('skip ' + s));
process.exitCode = res.every(Boolean) ? 0 : 1;
