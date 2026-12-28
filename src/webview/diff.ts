import type { El, Src } from '../xml';
import type { Model } from '../urdf';
export interface Change { kind: 'link' | 'joint'; name: string; what: string; from?: string; to?: string; src?: Src }
/** Flatten an element to "inertial/mass value" -> value, so two versions can be compared line by line. */
function flat(e: El, out = new Map<string, { v: string; src: Src }>(), path = ''): typeof out {
  for (const [k, v] of Object.entries(e.attrs)) out.set(`${path} ${k}`.trim(), { v, src: { ...e.src, line: e.attrLines[k] ?? e.src.line } });
  if (e.text.trim()) out.set(`${path} text`.trim(), { v: e.text.trim(), src: e.src });
  const total = new Map<string, number>(), n = new Map<string, number>();
  for (const c of e.children) total.set(c.tag, (total.get(c.tag) ?? 0) + 1);
  for (const c of e.children) {
    const i = (n.get(c.tag) ?? 0) + 1; n.set(c.tag, i);
    const p = `${path ? path + '/' : ''}${c.tag}${total.get(c.tag)! > 1 ? `[${i}]` : ''}`;
    if (!Object.keys(c.attrs).length && !c.children.length && !c.text.trim()) out.set(p, { v: 'present', src: c.src });
    flat(c, out, p);
  }
  return out;
}
export function changes(a: Model, b: Model): Change[] {
  const out: Change[] = [];
  for (const kind of ['link', 'joint'] as const) {
    const list = (m: Model) => new Map((kind === 'link' ? m.links : m.joints).map(x => [x.name, x] as const));
    const A = list(a), B = list(b);
    for (const [name, x] of B) {
      const old = A.get(name);
      if (!old) { out.push({ kind, name, what: 'added', src: x.el.src }); continue; }
      const all = (y: { el: El; extra: El[] }) => { const m = flat(y.el); y.extra.forEach((e, i) => flat(e, m, `${e.tag}${y.extra.length > 1 ? `[${i + 1}]` : ''}`)); return m; };
      const p = all(old), q = all(x);
      for (const [k, v] of q) if (p.get(k)?.v !== v.v) out.push({ kind, name, what: k, from: p.get(k)?.v, to: v.v, src: v.src });
      for (const [k, v] of p) if (!q.has(k)) out.push({ kind, name, what: k, from: v.v, src: x.el.src });
    }
    for (const name of A.keys()) if (!B.has(name)) out.push({ kind, name, what: 'removed' });
  }
  return out;
}
