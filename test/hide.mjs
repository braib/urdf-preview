// Hiding links changes only what is drawn, never totals, collisions or code.
import assert from 'assert';
export default async ({ page, send, settle, model, posts, tab, shot, log }) => {
  const key = async k => { await page.keyboard.press(k); await page.waitForTimeout(120); }, pick = n => page.evaluate(n => viewer.onPick(n), n);
  const seen = () => page.evaluate(() => [...viewer.links.values()].filter(n => n.layers.visual.visible).map(n => n.l.name).sort()), all = model.links.map(l => l.name).sort();
  const foot = () => page.textContent('#foot'), but = (...x) => all.filter(n => !x.includes(n));
  await page.evaluate(() => { viewer.onPick(undefined); document.activeElement.blur(); }); await key('h'); assert.deepEqual(await seen(), all); assert.match(await page.textContent('#status'), /Select a link first/);
  const mass = await page.evaluate(() => viewer.totals().mass);
  // ticked by default: the children go along; E is for the children only
  await key('t'); const box = page.locator('.treetop input'); assert.equal(await box.isChecked(), true); posts.length = 0;
  await pick('arm'); await key('h'); assert.deepEqual(await seen(), but('arm', 'hand')); await key('h'); assert.deepEqual(await seen(), all);
  await key('e'); assert.deepEqual(await seen(), but('hand'), 'the selected link stays'); await key('e'); assert.deepEqual(await seen(), all);
  await pick('base'); await key('e'); assert.deepEqual(await seen(), ['base']); await key('a'); await pick('hand'); await key('e'); assert.deepEqual(await seen(), all); assert.match(await page.textContent('#status'), /no links after it/);
  await page.click('text=Hide children too'); assert.equal(await box.isChecked(), false); assert.ok(posts.every(p => p.type === 'reveal'), 'nothing is stored');
  await pick('arm'); await key('h'); assert.deepEqual(await seen(), but('arm'), 'the hand after the arm stays'); assert.match(await foot(), /1 hidden/); assert.equal(await page.evaluate(() => viewer.joints.get('j2').marker.visible), false);
  await key('h'); assert.deepEqual(await seen(), all); assert.doesNotMatch(await foot(), /hidden/);
  await key('l'); assert.deepEqual(await seen(), all, 'L does nothing');
  await key('s'); assert.deepEqual(await seen(), ['arm']); await key('s'); assert.deepEqual(await seen(), all);
  // a selected joint means the link it moves
  await page.evaluate(() => viewer.onPick('base')); await key('t'); await page.click('.tree .type[title="Joint slide"]'); await key('h'); assert.deepEqual(await seen(), but('hand'));
  // the code cursor lands in a macro that made several links: the selected one is kept
  await pick('hand'); await send({ type: 'cursor', links: ['base', 'arm', 'hand'], joints: [] }); await key('h'); assert.deepEqual(await seen(), all, 'still the hand'); await key('h');
  // hidden links still collide, and an edit keeps them hidden
  await page.evaluate(() => viewer.setJoint('slide', 0, -1.82)); await key('c'); assert.deepEqual(await page.evaluate(() => viewer.hits), [['base', 'hand']]); assert.match(await page.textContent('#panel'), /hand \(hidden\)/); await key('c');
  await send({ type: 'model', model: structuredClone(model) }); await settle(); assert.deepEqual(await seen(), but('hand')); assert.equal(await page.evaluate(() => viewer.totals().mass), mass);
  // tree: click, show all; closed branches stay closed
  await key('t'); await page.click('.tree [aria-label="Show hand"]'); assert.deepEqual(await seen(), all);
  await box.check(); await page.click('.tree [aria-label="Hide arm"]'); assert.deepEqual(await seen(), but('arm', 'hand')); await shot('hidden');
  await page.click('text=Show all links (2 hidden)'); await box.uncheck(); assert.deepEqual(await seen(), all); assert.ok(await page.evaluate(() => [...document.querySelectorAll('.tree details')].every(d => d.open)), 'the eye does not fold the tree');
  await page.evaluate(() => { document.querySelector('.tree details').open = false; }); await pick('base').catch(() => {}); await page.evaluate(() => { document.querySelector('.tree details').open = false; }); await key('h'); assert.equal(await page.evaluate(() => document.querySelector('.tree details').open), false); await key('a'); assert.deepEqual(await seen(), all);
  // a hidden link cannot be clicked in the 3D view, and fit uses what is visible
  const mid = () => page.evaluate(() => { const b = viewer.renderer.domElement.getBoundingClientRect(); let got = 'nothing'; const old = viewer.onPick; viewer.onPick = n => { got = n; }; viewer.pick({ clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }); viewer.onPick = old; return got; });
  await page.evaluate(() => { viewer.layers.visual = true; viewer.applyLayers(); }); await pick('hand'); await key('v'); assert.equal(await mid(), 'hand'); await key('h'); assert.notEqual(await mid(), 'hand');
  const target = () => page.evaluate(() => viewer.controls.target.toArray().map(x => +x.toFixed(3))); await key('f'); assert.deepEqual(await target(), [0, 0, 0], 'only the base is left'); await key('a'); await key('f'); assert.notDeepEqual(await target(), [0, 0, 0]);
  // the other keys
  for (const [k, t] of [['j', 'joints'], ['i', 'inspect'], ['t', 'tree'], ['o', 'pose'], ['k', 'checks'], ['r', 'robot']]) { await key(k); assert.equal(await page.evaluate(() => document.getElementById('panel').dataset.tab), t); }
  const dir = () => page.evaluate(() => { const c = viewer.camera.position.clone().sub(viewer.controls.target).normalize(); return c.toArray().map(Math.round).map(x => x + 0); });
  for (const [k, d] of [['x', [1, 0, 0]], ['y', [0, 1, 0]], ['u', [0, 0, 1]]]) { await key(k); assert.deepEqual(await dir(), d); }
  await key('n'); assert.deepEqual(await page.evaluate(() => [viewer.checking, viewer.inside]), [true, true]); await key('n'); assert.deepEqual(await page.evaluate(() => [viewer.checking, viewer.inside]), [true, false]); await key('c');
  await key('j'); const unit = () => page.textContent('.joint .unit'); const u = await unit(); await key('d'); assert.notEqual(await unit(), u); await key('d');
  posts.length = 0; await key('g'); assert.deepEqual(posts.map(p => p.type), ['png']);
  await key('?'); const list = await page.locator('#keys kbd').allTextContents(); assert.equal(new Set(list).size, list.length, 'every key is used once'); assert.ok(list.length >= 28); await shot('keys'); await key('Escape'); assert.equal(await page.locator('#keys').count(), 0);
  assert.ok(posts.every(p => ['png', 'reveal', 'store'].includes(p.type)), 'no key asks to change code');
  assert.ok(!log.some(x => /PAGEERROR|^error/.test(x)), log.join('\n')); console.log('hide test passed');
};
