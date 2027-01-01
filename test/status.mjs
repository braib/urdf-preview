// Version label, and the offer to use ROS when the preview cannot read an expression.
import assert from 'assert'; import fs from 'fs';
export default async ({ page, send, settle, model, posts, log }) => {
  const v = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
  assert.ok((await page.textContent('#foot')).endsWith('v' + v), 'version is shown');
  await send({ type: 'error', message: 'nope', ros: false }); assert.doesNotMatch(await page.textContent('#status'), /ROS/);
  await send({ type: 'error', message: 'Cannot read the expression', ros: true }); await page.click('text=Try with ROS xacro');
  assert.equal(posts.pop().type, 'useRos');
  await send({ type: 'model', model: { ...model, note: 'Read with ROS xacro.' } }); await settle(); assert.match(await page.textContent('#status'), /Read with ROS xacro/);
  await send({ type: 'model', model }); await settle(); if (process.env.NOGPU) assert.match(await page.textContent('#status'), /using CPU/); else assert.ok(await page.isHidden('#status'));
  assert.ok(!log.some(x => /PAGEERROR|^error/.test(x)), log.join('\n')); console.log('status test passed');
};
