import assert from 'assert';
export default async ({ page, tab }) => {
  const L = () => page.evaluate(() => ({ ...viewer.layers })), order = ['visual', 'collision', 'inertia', 'com', 'axes', 'frames', 'labels', 'sensors', 'grid'];
  await page.evaluate(() => document.activeElement.blur());
  for (let i = 0; i < 9; i++) { const a = await L(); await page.keyboard.press(String(i + 1)); const b = await L(); assert.deepEqual(order.filter(k => a[k] !== b[k]), [order[i]]); await page.keyboard.press(String(i + 1)); assert.deepEqual(await L(), a); }
  const a = await L(); for (const k of ['Control+1', 'Alt+2', 'Shift+F', 'Control+p']) await page.keyboard.press(k); assert.deepEqual(await L(), a, 'modified keys are ignored'); assert.ok(await page.isVisible('#side'));
  await page.keyboard.press('p'); assert.ok(await page.isHidden('#side')); await page.keyboard.press('p');
  const j = await page.evaluate(() => { const n = viewer.model.joints.find(j => j.type === 'revolute').name; viewer.setJoint(n, 0, 0.3); return n; });
  await tab('Joints'); await page.click('.joint input[type=number]'); await page.keyboard.press('1'); assert.deepEqual(await L(), a, 'typing a number does not toggle layers');
  await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('z'); assert.equal(await page.evaluate(n => viewer.value(n), j), 0);
  console.log('keys test passed');
};
