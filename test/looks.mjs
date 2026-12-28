export default async ({ page, tab, btn, shot, log }) => {
  const t = (process.env.THEME ?? 'dark') + (process.env.W ?? '');
  await page.selectOption('#bar select[title^="Colour"]', 'none'); for (const x of ['Frames', 'Names', 'Sensors']) await btn(x);
  await tab('Joints'); await page.evaluate(() => { const j = viewer.model.joints.filter(j => j.type !== 'fixed'); viewer.setJoint(j[1].name, 0, 0.3); }); await shot(`${t}-joints`);
  await btn('Self-collision'); await page.waitForTimeout(400); await shot(`${t}-checks`);
  console.log('self-collision', JSON.stringify(await page.evaluate(() => { const first = viewer.checkMs; viewer.check(); return { first: first | 0, ms: +viewer.checkMs.toFixed(1), hits: viewer.hits.length, sample: viewer.hits.slice(0, 4) }; })));
  await tab('Inspect'); await shot(`${t}-inspect`); await tab('Tree'); await shot(`${t}-tree`);
};
