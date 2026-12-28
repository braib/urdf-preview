// Dumps poses and inertia results so test/maths.py can check them independently.
import fs from 'fs';
export default async ({ page, model, out }) => {
  const d = await page.evaluate(() => { const q = {}; for (const j of viewer.model.joints) if (j.type !== 'fixed' && !j.mimic) { q[j.name] = viewer.home(j) + 0.1 * (1 + Object.keys(q).length % 3); viewer.setJoint(j.name, 0, q[j.name]); }
    return { q, poses: Object.fromEntries(viewer.model.links.map(l => { const r = viewer.relPose(viewer.model.root, l.name); return [l.name, [...r.p.toArray(), ...r.q.toArray()]]; })), totals: { mass: viewer.totals().mass, com: viewer.totals().com.toArray() }, boxes: [...viewer.links.values()].filter(n => n.layers.inertia.children.length).map(n => { const c = n.layers.inertia.children[0].children[0]; return [n.l.name, c.scale.toArray(), c.quaternion.toArray()]; }) }; });
  fs.writeFileSync(`${out}/maths.json`, JSON.stringify({ model, ...d }));
};
