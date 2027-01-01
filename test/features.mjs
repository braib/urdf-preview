import assert from 'assert';
export default async ({ page, send, settle, model, posts, btn, tab, shot, log }) => {
  const set = (n, v) => page.evaluate(([n, v]) => viewer.setJoint(n, 0, v), [n, v]), wait = () => page.waitForTimeout(120);
  const hits = async () => { await wait(); return page.evaluate(() => viewer.hits.map(h => [...h].sort().join('+')).sort()); };
  await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('c');
  assert.deepEqual(await hits(), [], 'neighbours and fixed parts are not reported');
  await set('slide', -1.25); assert.deepEqual(await hits(), ['arm+hand'], 'joined links: the hand went into the arm (z 1 to 2), it was outside at zero');
  await set('slide', -1.79); assert.deepEqual(await hits(), [], 'gap of 1 cm');            // sphere centre 0.71
  await set('slide', -1.82); assert.deepEqual(await hits(), ['base+hand'], '2 cm overlap'); // centre 0.68
  await set('slide', -2.5); assert.deepEqual(await hits(), ['base+hand'], 'completely inside is a collision too'); // centre 0, no surfaces touch base
  assert.match(await page.textContent('#foot'), /1 collision/); await shot('collision-hit');
  // hand completely contains cover
  await set('slide', -2.85); assert.deepEqual(await hits(), ['base+hand', 'cover+hand']);
  // ignore a pair, then restore it
  await page.click('[aria-label^="Ignore base and hand"], [aria-label^="Ignore hand and base"]', { force: true }); assert.deepEqual(await hits(), ['cover+hand']);
  assert.deepEqual(posts.filter(p => p.type === 'store').pop().data.ignored, ['base|hand']);
  await page.click('text=Check 1 ignored pair again'); assert.deepEqual(await hits(), ['base+hand', 'cover+hand']);
  await page.keyboard.press('c'); assert.equal(await page.evaluate(() => viewer.checking), false);
  // saved poses
  await tab('Joints'); await set('j2', 0.5); await page.click('text=Save current pose'); await page.keyboard.type('folded 1zp'); await page.keyboard.press('Enter');
  const st = posts.filter(p => p.type === 'store').pop().data; assert.deepEqual(st.poses, [{ name: 'folded 1zp', q: { j2: [0.5], slide: [-2.85] } }]);
  assert.ok(await page.evaluate(() => viewer.layers.visual), 'typing a name does not trigger shortcuts');
  await page.click('text=Save current pose'); await page.keyboard.type('nope'); await page.keyboard.press('Escape'); assert.equal(await page.locator('.item .grow').count(), 1);
  await page.click('[aria-label^="All joints"]'); assert.equal(await page.evaluate(() => viewer.value('j2')), 0);
  await page.click('.item .grow'); assert.deepEqual(await page.evaluate(() => [viewer.value('j2'), viewer.value('slide')]), [0.5, -2.85]);
  await send({ type: 'stored', data: st }); await wait(); assert.equal(await page.locator('.item .grow').count(), 1, 'poses come back from storage');
  await page.click('[aria-label^="Delete pose"]', { force: true }); assert.equal(await page.locator('.item .grow').count(), 0);
  // compare
  await page.evaluate(() => { viewer.resetJoints(); document.activeElement.blur(); }); await page.keyboard.press('b');
  assert.match(await page.textContent('#panel'), /No changes yet/); assert.deepEqual(await page.evaluate(() => viewer.ghostShown), []);
  const m = structuredClone(model), s = m.joints.find(j => j.name === 'slide'); s.origin.xyz = [0, 0.5, 2]; s.el.children.find(c => c.tag === 'origin').attrs.xyz = '0 0.5 2';
  await send({ type: 'model', model: m }); await settle();
  assert.deepEqual(await page.evaluate(() => viewer.ghostShown), ['hand'], 'only the moved link is ghosted');
  assert.match(await page.textContent('#panel'), /slide origin xyz0 0 2 → 0 0\.5 2/); assert.match(await page.textContent('#foot'), /1 change/); await btn('Fit'); await wait(); await shot('compare');
  posts.length = 0; await page.click('.change'); assert.equal(posts[0].src.line, s.el.children.find(c => c.tag === 'origin').attrLines.xyz);
  await tab('Checks'); await page.click('text=Restart'); assert.deepEqual(await page.evaluate(() => viewer.ghostShown), []);
  assert.deepEqual([...new Set(posts.map(p => p.type))].filter(t => !['reveal', 'store', 'ready'].includes(t)), [], 'nothing is ever sent that could edit code');
  assert.ok(!log.some(x => /PAGEERROR|^error/.test(x)), log.join('\n')); console.log('features test passed');
};
