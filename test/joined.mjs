// Joined links collide too, but not where they overlap at the joint by design. Inside links only when ticked.
import assert from 'assert';
export default async ({ page, send, settle, model, shot, log }) => {
  const wait = () => page.waitForTimeout(120), set = async v => { await page.evaluate(v => viewer.setJoint('hinge', 0, v), v); await wait(); };
  const hits = () => page.evaluate(() => viewer.hits.map(h => [...h].sort().join('+')).sort()), inner = () => page.evaluate(() => viewer.innerHits), panel = () => page.textContent('#panel');
  await set(1.5); await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('c'); await wait();
  assert.deepEqual(await hits(), ['arm+base'], 'started in a colliding pose: still found'); assert.equal(await page.evaluate(() => viewer.value('hinge')), 1.5, 'the pose is kept');
  assert.deepEqual(await page.evaluate(() => viewer.links.get('arm').g.matrixWorld.elements.map(x => +x.toFixed(6))[0]), +Math.cos(1.5).toFixed(6), 'and shown');
  await set(0); assert.deepEqual(await hits(), []); await set(0.5); assert.deepEqual(await hits(), [], 'overlap at the hinge is normal'); assert.match(await panel(), /base \+ arm/);
  assert.deepEqual(await inner(), []); assert.doesNotMatch(await panel(), /fixed together/);
  await page.click('text=Also check inside links'); await wait();
  assert.deepEqual(await inner(), [{ a: 'base', b: 'base', shapes: [[0, 2]] }, { a: 'base', b: 'sunk', shapes: [[0, 0]] }], 'flush only touches');
  assert.deepEqual(await hits(), []); assert.match(await panel(), /base: shapes 1 and 3/); assert.match(await panel(), /base and sunk \(fixed together\)/); await shot('inside');
  await page.click('[aria-label="Ignore inside base"]', { force: true }); await wait(); assert.equal((await inner()).length, 1);
  await page.click('text=Check 1 ignored pair again'); await wait(); assert.equal((await inner()).length, 2);
  // an edit of the robot is noticed
  const m = structuredClone(model); m.joints.find(j => j.name === 'f2').origin.xyz = [0, 0.6, 0]; await send({ type: 'model', model: m }); await settle(); assert.equal((await inner()).length, 1);
  await page.click('text=Also check inside links'); await wait(); assert.deepEqual(await inner(), []); await set(1.5); assert.deepEqual(await hits(), ['arm+base']);
  assert.ok(!log.some(x => /PAGEERROR|^error/.test(x)), log.join('\n')); console.log('joined test passed');
};
