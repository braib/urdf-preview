// Expressions compared with the real ROS xacro when it is installed, and with the stored ROS answers otherwise.
import assert from 'assert'; import fs from 'fs'; import os from 'os'; import path from 'path'; import core from '../dist/core.js';
const CASES = [
  ['sorted([1,3,2], reverse=True)', '[3, 2, 1]'], ['sorted([3,-1,2], key=lambda x: -x)', '[3, 2, -1]'], ['max([1,-5,3], key=lambda x: x*x)', '-5'], ['min([4,2,8])', '2'],
  ['(lambda x, r=1: x*r)(2)', '2'], ['(lambda x, r=1: x*r)(2, r=5)', '10'], ['(lambda: 7)()', '7'], ['list(map(lambda x: x*2, [1,2]))', '[2, 4]'],
  ['[1,2,3,4][::2]', '[1, 3]'], ['[1,2,3,4][::-1]', '[4, 3, 2, 1]'], ['[1,2,3,4][-3:-1]', '[2, 3]'], ["'abcdef'[1:5:2]", 'bd'], ['(1,2,3)[1:]', '(2, 3)'], ['[1,2][None:1]', '[1]'],
  ['[x+y for x in [1,2] for y in [10,20]]', '[11, 21, 12, 22]'], ['[x for x in range(9) if x%2 if x>3]', '[5, 7]'], ['[a*b for (a,b) in [(1,2),(3,4)]]', '[2, 12]'],
  ['sorted([(2,1),(1,5),(1,2)])', '[(1, 2), (1, 5), (2, 1)]'], ['dict(a=1)["a"]', '1'], ["'1 2 3'.split()[1]", '2'], ['round(2.675, 2)', '2.67'],
];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-expr-')), host = core.nodeHost([]), esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const doc = list => `<r xmlns:xacro="http://www.ros.org/wiki/xacro">${list.map(e => `<a v="\${${esc(e)}}"/>`).join('')}</r>`;
const ours = e => { const f = path.join(dir, 'x.xacro'); fs.writeFileSync(f, doc([e])); return core.processXacro(f, host).root.children[0].attrs.v; };
try {
  for (const [e, want] of CASES) assert.equal(ours(e), want, e);
  if (core.findRos()) { const f = path.join(dir, 'ros.xacro'); fs.writeFileSync(f, doc(CASES.map(c => c[0]))); const root = await core.rosXacro(f, {}); root.children.forEach((c, i) => assert.equal(c.attrs.v, CASES[i][1], 'ROS: ' + CASES[i][0])); }
  // Limits of the preview are reported as such, and never ignored.
  const fail = e => { try { ours(e); } catch (x) { return x; } assert.fail('should fail: ' + e); };
  for (const e of ['{1,2}', "'a b c'.split(' ', 1)", 'round(1.5, ndigits=0)', "'abc'.zfill(5)", 'x := 3']) assert.equal(fail(e).unsupported, true, e);
  for (const e of ['nope + 1', '1/0', '[1][5]', 'sorted([1], wrong=1)']) assert.equal(fail(e).unsupported, false, e);
  assert.match(fail('1 ? 2').message, /Cannot read the expression near/);
  // Missing and existing meshes are both listed, so the preview can watch them.
  const u = path.join(dir, 'm.urdf'); fs.writeFileSync(path.join(dir, 'a.stl'), 'x');
  fs.writeFileSync(u, '<robot name="r"><link name="l">' + ['a.stl', 'b.stl'].map(n => `<visual><geometry><mesh filename="${n}"/></geometry></visual>`).join('') + '</link></robot>');
  assert.deepEqual(core.buildModel(core.processXacro(u, host).root, u, host).assets.map(p => path.basename(p)), ['a.stl', 'b.stl']);
  console.log(`${CASES.length} expressions correct${core.findRos() ? ' and equal to ROS' : ' (ROS not installed, stored answers used)'}`);
} finally { fs.rmSync(dir, { recursive: true }); }
