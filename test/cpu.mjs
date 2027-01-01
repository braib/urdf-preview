// CPU drawing: the same picture as the graphics card, and the preview goes on when the card stops or nothing can draw.
import assert from 'assert';
export default async ({ page, tab, posts, shot, log, send, settle, model }) => {
  const mode = () => page.evaluate(() => viewer.mode), nogpu = !!process.env.NOGPU, text = s => page.textContent(s);
  await page.evaluate(() => {
    window.pixels = full => { viewer.touch(); viewer.draw(full); const c = viewer.renderer.domElement, o = document.createElement('canvas'); o.width = c.width; o.height = c.height; const x = o.getContext('2d'); x.fillStyle = '#1f1f1f'; x.fillRect(0, 0, o.width, o.height); x.drawImage(c, 0, 0); return { w: o.width, d: x.getImageData(0, 0, o.width, o.height).data }; };
    // Share of the picture whose colour is clearly different, outside of thin edges.
    window.differs = (a, b) => { if (a.d.length !== b.d.length) return 1; let n = 0; const W = a.w, bad = i => Math.max(Math.abs(a.d[i] - b.d[i]), Math.abs(a.d[i + 1] - b.d[i + 1]), Math.abs(a.d[i + 2] - b.d[i + 2])) > 60; for (let i = W * 8; i < a.d.length - W * 8; i += 4) if (bad(i) && bad(i + 4) && bad(i - 4) && bad(i + W * 4) && bad(i - W * 4)) n++; return n / (a.d.length / 4); };
    window.card = []; window.empty = () => { const p = window.pixels(true); let n = 0; for (let i = 0; i < p.d.length; i += 4) if (p.d[i] !== 31) n++; return n / (p.d.length / 4); };
  });
  const compare = (i, full) => page.evaluate(([i, full]) => differs(card[i], pixels(full)), [i, full]);
  const only = (...on) => page.evaluate(on => { for (const k of Object.keys(viewer.layers)) viewer.layers[k] = on.includes(k); viewer.applyLayers(); }, on);
  await page.evaluate(() => { viewer.colorMode = 'none'; viewer.onPick(undefined); viewer.fit(); document.activeElement.blur(); });
  if (!nogpu) {
    assert.equal(await mode(), 'gpu'); assert.doesNotMatch(await text('#foot'), /CPU/);
    const sets = [['visual', 'grid'], ['collision'], ['visual', 'axes', 'frames', 'labels', 'com', 'inertia', 'sensors', 'grid']]; for (const s of sets) { await only(...s); await page.evaluate(() => { card.push(pixels()); }); }
    // the card stops while the preview is open
    await page.evaluate(() => viewer.gpu.forceContextLoss()); await page.waitForFunction(() => viewer.mode === 'cpu', null, { timeout: 8000 }); assert.match(await text('#foot'), /CPU drawing/); assert.match(await text('#status'), /using CPU, slower/);
    for (const [i, s] of sets.entries()) { await only(...s); const full = await compare(i, true), light = await compare(i, false); if (i === 0) assert.ok(await page.evaluate(() => empty()) > 0.05, 'something is drawn'); console.log(s.join('+'), 'differs', full, light); assert.ok(full < 0.004, `${s}: ${full}`); assert.ok(light < 0.01, `${s} light: ${light}`); }
    await page.click('text=Try GPU again'); assert.equal(await mode(), 'gpu'); await only(...sets[0]); assert.ok(await compare(0) < 0.001, 'as before'); assert.doesNotMatch(await text('#foot'), /CPU/); await page.waitForTimeout(1700); assert.equal(await mode(), 'gpu', 'stays');
  } else {
    assert.equal(await mode(), 'cpu'); assert.match(await text('#status'), /using CPU, slower/); await page.click('text=Try GPU again'); assert.match(await text('#status'), /Still no graphics card/); assert.equal(await mode(), 'cpu');
    await page.waitForFunction(() => /using CPU/.test(document.getElementById('status').textContent), null, { timeout: 6000 }); await page.click('#status [aria-label="Close"]'); assert.ok(await page.isHidden('#status'));
    await only('visual'); await page.waitForFunction(() => viewer.soft.stats.full, null, { timeout: 8000 }); await shot('cpu');
    // clicking the middle of the base selects it; a drag turns the view
    const box = await page.locator('#view').boundingBox(), p = await page.evaluate(() => { const v = viewer.links.get('base').g.position.clone().project(viewer.camera); return [v.x, v.y]; }), at = [box.x + (p[0] + 1) / 2 * box.width, box.y + (1 - p[1]) / 2 * box.height];
    await page.mouse.click(...at); assert.equal(await page.evaluate(() => viewer.selected), 'base');
    const cam = () => page.evaluate(() => viewer.camera.position.toArray()), c = await cam(); await page.mouse.move(...at); await page.mouse.down(); await page.mouse.move(at[0] + 80, at[1], { steps: 4 }); await page.mouse.up(); assert.notDeepEqual(await cam(), c);
    posts.length = 0; await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('g'); assert.ok(posts[0].data.length > 3000);
    // very near: parts reach behind the camera
    await page.evaluate(() => { viewer.controls.target.set(0, 0, 0); viewer.camera.position.set(0.52, 0.1, 0.1); viewer.controls.update(); }); await only('visual', 'grid'); assert.ok(await page.evaluate(() => empty()) > 0.05); assert.equal(await mode(), 'cpu');
    // nothing can draw: the rest works on
    await page.evaluate(() => { HTMLCanvasElement.prototype.getContext = () => null; viewer.useCpu(); }); assert.equal(await mode(), 'none'); assert.match(await text('#status'), /tabs still work/); await send({ type: 'model', model: structuredClone(model) }); await settle(); await tab('Tree'); assert.match(await text('#panel'), /hand/);
  }
  assert.ok(!log.some(x => /PAGEERROR|^error/.test(x)), log.join('\n')); console.log('cpu test passed');
};
