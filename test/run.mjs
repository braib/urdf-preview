// Runs all tests that work on this computer, side by side. The build must be up to date (npm test does that).
import { execFile } from 'child_process'; import { mkdtempSync } from 'fs'; import os from 'os'; import path from 'path'; import core from '../dist/core.js';
const jobs = [['expressions', ['test/expr.mjs']], ['extension', ['test/extension.cjs']], ['inertia', ['test/inertia.mjs']]], skipped = [], setup = core.findRos(), pw = process.env.PLAYWRIGHT_DIR;
if (setup) jobs.push(['same as ROS', ['test/xacro.oracle.mjs', 'test/fixtures']]); else skipped.push('same as ROS (ROS is not installed)');
if (pw) { const out = mkdtempSync(path.join(os.tmpdir(), 'urdf-view-')); jobs.push(['window: star', ['test/view.mjs', pw, out, 'test/fixtures/inertia.urdf'], { SCENARIO: 'test/star.mjs' }]); jobs.push(['window: joined links', ['test/view.mjs', pw, out, 'test/fixtures/joined.urdf'], { SCENARIO: 'test/joined.mjs' }]); const cpu = { NOGPU: '1' }; for (const s of ['features', 'hide', 'keys', 'status', 'cpu']) for (const [t, e] of [['', {}], [' (no graphics card)', cpu]]) jobs.push([`window: ${s}${t}`, ['test/view.mjs', pw, out, 'test/fixtures/collide.urdf'], { SCENARIO: `test/${s}.mjs`, ...e }]); jobs.push(['window: joined links (no graphics card)', ['test/view.mjs', pw, out, 'test/fixtures/joined.urdf'], { SCENARIO: 'test/joined.mjs', ...cpu }]); }
else skipped.push('3D window (set PLAYWRIGHT_DIR)');
const run = ([name, args, env]) => new Promise(ok => execFile('bash', ['-c', '[ -n "$0" ] && source "$0" >/dev/null 2>&1; exec node "$@"', setup ?? '', ...args], { env: { ...process.env, ...env }, timeout: 120000 }, (e, out, err) => { console.log(`${e ? 'FAIL' : 'ok  '} ${name}${e ? '\n' + out + err : ''}`); ok(!e); }));
// A few at a time, so that the browsers do not slow each other down.
const res = [], next = async () => { while (jobs.length) res.push(await run(jobs.shift())); };
await Promise.all(Array.from({ length: 6 }, next));
skipped.forEach(s => console.log('skip ' + s));
process.exitCode = res.every(Boolean) ? 0 : 1;
