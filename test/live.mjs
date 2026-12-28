// Live-edit behaviour of the webview.
import assert from 'assert'; import fs from 'fs';
export default async ({ page, send, settle, model, posts, host, core, robot, shot, tab, btn, log }) => {
  const rebuild = edit => { const h = { ...host, read: f => { const t = host.read(f); return edit(t, f); } }; const r = core.processXacro(robot, h); return core.buildModel(r.root, robot, h, r.args); };
  const cam = () => page.evaluate(() => viewer.camera.position.toArray().concat(viewer.controls.target.toArray()));
  const j = model.joints.find(j => j.type === 'revolute');
  await tab('Joints');
  await page.evaluate(n => viewer.setJoint(n, 0, 0.4), j.name);
  assert.equal(await page.inputValue('.joint input[type=number]'), '22.9');
  await page.mouse.move(400, 400); await page.mouse.down(); await page.mouse.move(470, 430); await page.mouse.up(); await page.waitForTimeout(100);
  const c = await cam(), mass = await page.evaluate(() => viewer.totals().mass);
  // edit: base mass 0.147 -> 5.147, joint damping -> 7.5
  const m2 = rebuild(t => t.replace('value="0.147"', 'value="5.147"'));
  m2.joints.find(x => x.name === j.name).damping = 7.5;
  await send({ type: 'model', model: m2 }); await settle();
  assert.deepEqual(await cam(), c, 'camera must not move on edit');
  assert.equal(await page.evaluate(n => viewer.value(n), j.name), 0.4, 'joint position kept');
  assert.ok(Math.abs(await page.evaluate(() => viewer.totals().mass) - mass - 5) < 1e-9, 'mass updated');
  assert.match(await page.textContent('#panel'), /damping 7\.5/);
  // tighter limit clamps the joint
  const m3 = structuredClone(m2); m3.joints.find(x => x.name === j.name).limit.upper = 0.2;
  await send({ type: 'model', model: m3 }); await settle();
  assert.equal(await page.evaluate(n => viewer.value(n), j.name), 0.2);
  // broken code keeps the robot and shows the error
  await send({ type: 'error', message: '<link> is never closed', src: { file: '/a/b.urdf', line: 12, endLine: 12 } });
  assert.match(await page.textContent('#status'), /last working version.*never closed.*b\.urdf:12/); await shot('error');
  await send({ type: 'model', model: m2 }); await settle();
  assert.ok(await page.isHidden('#status'));
  // cursor in code highlights, clicking the 3D part jumps to the code
  await send({ type: 'cursor', links: [model.links[2].name], joints: [] }); await page.waitForTimeout(50);
  assert.deepEqual(await page.evaluate(() => [...viewer.highlighted]), [model.links[2].name]);
  await btn('Fit'); await page.waitForTimeout(100);
  const pt = await page.evaluate(() => { // screen position of some visible mesh
    const r = viewer.renderer.domElement.getBoundingClientRect();
    let got; const old = viewer.onPick; viewer.onPick = n => { got = n; };
    for (let y = r.top + 60; y < r.bottom; y += 15) for (let x = r.left + 60; x < r.right; x += 15) { got = undefined; viewer.pick({ clientX: x, clientY: y }); if (got) { viewer.onPick = old; return { x, y, got }; } }
  });
  posts.length = 0; await page.mouse.click(pt.x, pt.y); await page.waitForTimeout(100);
  const l = model.links.find(l => l.name === pt.got);
  assert.deepEqual(posts.find(p => p.type === 'reveal').src, l.el.src);
  // pose tab against ROS-independent maths: base->base is identity
  await tab('Pose'); await page.selectOption('#panel select >> nth=0', model.root); assert.match(await page.textContent('#panel'), /xyz \(m\)0  0  0/);
  await tab('Tree'); await shot('tree');
  // memory: 30 edits must not leak geometries
  const g0 = await page.evaluate(() => viewer.renderer.info.memory.geometries);
  for (let i = 0; i < 30; i++) { await send({ type: 'model', model: i % 2 ? m2 : m3 }); await settle0(page); }
  await settle(); const g1 = await page.evaluate(() => viewer.renderer.info.memory.geometries);
  assert.ok(g1 <= g0 + 5, `geometry leak ${g0} -> ${g1}`);
  assert.ok(!log.some(x => /PAGEERROR|^error/.test(x)), log.join('\n'));
  console.log('live test passed');
};
const settle0 = p => p.waitForFunction(() => viewer.pending === 0);
