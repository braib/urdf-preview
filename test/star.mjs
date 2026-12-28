// The star is a hint; only pressing the button asks for a change.
import assert from 'assert';
export default async ({ page, tab, send, posts, shot, log }) => {
  const bad = await page.evaluate(() => viewer.model.links.map(l => [l.name, viewer.inertiaCheck(l.name)]));
  const c = Object.fromEntries(bad); assert.equal(c.good.bad, false); assert.ok(c.good.diff < 1e-6); assert.equal(c.wrong.bad, true); assert.match(c.holes.why, /holes/); assert.equal(c.light, null);
  await page.evaluate(() => viewer.setPoseValues({})); await tab('Tree'); assert.equal(await page.locator('.tree .star').count(), 1); assert.match(await page.textContent('#foot'), /★1/);
  assert.ok(!posts.some(p => p.type === 'fixInertia'));
  const pick = n => page.evaluate(n => viewer.onPick(n), n); await tab('Inspect');
  await pick('good'); assert.match(await page.textContent('#panel'), /Matches its mass/); assert.equal(await page.locator('text=Fix inertia').count(), 0);
  await pick('holes'); assert.match(await page.textContent('#panel'), /Not checked: the mesh has holes/);
  await pick('wrong'); assert.match(await page.textContent('#panel'), /Does not match its mass and volume/); await shot('star'); assert.ok(!posts.some(p => p.type === 'fixInertia'), 'looking changes nothing');
  await page.click('text=Fix inertia in code'); const p = posts.filter(p => p.type === 'fixInertia'); assert.equal(p.length, 1); assert.equal(p[0].link, 'wrong'); assert.ok(Math.abs(p[0].targets.wrong.ixx - 0.2) < 1e-6); assert.deepEqual(Object.keys(p[0].targets).sort(), ['good', 'wrong']);
  await send({ type: 'fixed', link: 'wrong', ok: false, text: 'Nothing was changed: test.' }); await page.waitForTimeout(50); assert.match(await page.textContent('#panel'), /Nothing was changed: test/);
  assert.ok(!log.some(x => /PAGEERROR|^error/.test(x)), log.join('\n')); console.log('star test passed');
};
