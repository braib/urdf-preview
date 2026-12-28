// The maths against textbook formulas, and the plan behind the Fix button.
import assert from 'assert'; import fs from 'fs'; import core from '../dist/core.js';
const near = (a, b, tol, what) => { for (const k of core.KEYS) assert.ok(Math.abs(a[k] - b[k]) <= tol * Math.max(b.ixx, b.iyy, b.izz), `${what} ${k}: ${a[k]} instead of ${b[k]}`); };
const verts = f => [...fs.readFileSync(`test/fixtures/${f}`, 'utf8').matchAll(/vertex (\S+) (\S+) (\S+)/g)].flatMap(m => m.slice(1).map(Number)), mesh = (v, o = 0) => core.meshSolid((i, k) => v[i * 3 + k] + o, v.length / 3), zero = [0, 0, 0];
const I = (ixx, iyy, izz, ixy = 0, ixz = 0, iyz = 0) => ({ ixx, ixy, ixz, iyy, iyz, izz });
const box = verts('box.stl'), mm = [.001, 0, 0, 0, 0, .001, 0, 0, 0, 0, .001, 0, 0, 0, 0, 1], want = I(.25, .2, .13), pose = { xyz: [1, 2, 3], rpy: [.3, -.7, 1.1] };
near(core.inertiaOf(core.transform(mesh(box), mm), 12, zero), want, 1e-9, 'box'); near(core.inertiaOf(core.transform(mesh(box, 5e4), mm), 12, zero), want, 1e-6, 'far from the origin');
const mirrored = [...mm]; mirrored[5] = -.001; near(core.inertiaOf(core.transform(mesh(box), mirrored), 12, zero), want, 1e-9, 'mirrored');
near(core.inertiaOf(core.transform(core.transform(mesh(box), mm), core.matrix(pose)), 12, pose.rpy), want, 1e-9, 'turned mesh in turned <inertial>');
near(core.inertiaOf(core.primitiveSolid({ type: 'cylinder', radius: .1, length: .4 }, pose), 6, pose.rpy), I(6 * (.03 + .16) / 12, 6 * (.03 + .16) / 12, .03), 1e-9, 'cylinder');
near(core.inertiaOf(core.primitiveSolid({ type: 'sphere', radius: .1 }, pose), 5, zero), I(.02, .02, .02), 1e-9, 'sphere');
const half = z => core.primitiveSolid({ type: 'box', size: [.2, .3, .2] }, { xyz: [0, 0, z], rpy: zero }); near(core.inertiaOf(core.combine([half(-.1), half(.1)]), 12, zero), want, 1e-9, 'two halves');
assert.equal(mesh(box).open, false); assert.equal(mesh(verts('open_box.stl')).open, true);

// Fix button: files only exist in memory, so any write would fail
const plan = (body, link, targets) => { const f = '/r.xacro', text = `<robot name="r" xmlns:xacro="http://www.ros.org/wiki/xacro">${body}</robot>`, host = { read: () => text, exists: () => true, list: () => [], findPackage: () => undefined }; const p = core.planInertia(f, host, {}, link, targets); plan.also = p.also; return p.problem ?? p.edits.map(e => [text.slice(e.start, e.end), e.text]); };
const inertia = (x, xy = '0') => `<inertial><mass value="1"/><inertia ixx="${x}" ixy="${xy}" ixz="0" iyy="2" iyz="0" izz="2"/></inertial>`, link = (n, t) => `<link name="${n}">${t}</link>`;
assert.deepEqual(plan(link('a', inertia('1')) + link('b', inertia('1')), 'a', { a: I(2, 2, 2) }), [['1', '2']], 'plain number, other link untouched');
const legs = ixy => `<xacro:macro name="in" params="x xy"><inertial><mass value="1"/><inertia ixx="\${x}" ixy="\${xy}" ixz="0" iyy="2" iyz="0" izz="2"/></inertial></xacro:macro><xacro:macro name="leg" params="n reflect"><link name="\${n}"><xacro:in x="1" xy="${ixy}"/></link></xacro:macro><xacro:leg n="l" reflect="1"/><xacro:leg n="r" reflect="-1"/>`;
const pair = { l: I(2, 2, 2, .3), r: I(2, 2, 2, -.3) };
assert.deepEqual(plan(legs('${-0.1 * reflect}'), 'l', pair), [['1', '2'], ['-0.1', '0.3']], 'mirrored legs through two macros'); assert.deepEqual(plan.also, ['r'], 'says which other links change'); assert.deepEqual(plan(legs('${-0.1 * reflect}'), 'r', pair), [['1', '2'], ['-0.1', '0.3']]);
assert.match(plan(legs('0.1'), 'l', pair), /"r" uses the same numbers but needs different/); assert.match(plan(legs('${-0.1 * reflect}'), 'l', { l: pair.l }), /could not be checked/);
assert.deepEqual(plan(legs('0'), 'l', { l: I(2, 2, 2, .05), r: I(2, 2, 2, -.05) }), [['1', '2']], 'a small mirrored term behind a shared 0 is left alone');
assert.match(plan(link('a', inertia('${2*(1+3)}')), 'a', { a: I(2, 2, 2) }), /formula/);
assert.deepEqual(plan('<xacro:property name="p" value="1"/>' + link('a', inertia('${p}')), 'a', { a: I(2, 2, 2) }), [['1', '2']]);
assert.match(plan('<xacro:property name="p" value="1"/>' + link('a', inertia('${p}') + '<visual><geometry><sphere radius="${p}"/></geometry></visual>'), 'a', { a: I(2, 2, 2) }), /something else/);
assert.match(plan(link('a', inertia('2')), 'a', { a: I(2, 2, 2) }), /already match/);
console.log('inertia test passed');
