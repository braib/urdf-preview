/** Plans the edit behind the "Fix inertia in code" button. Never writes anything itself. */
import { KEYS, mismatch, Tensor } from './inertia';
import { inertiaProblem } from './urdf';
import { Host, processXacro } from './xacro';
import { attrSpan, El, Src } from './xml';

export interface Edit { file: string; start: number; end: number; text: string; line: number }
const NUM = String.raw`(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const say = (s: Src) => `${s.file.split('/').pop()}:${s.line}`;
/** Finds the edits that give `link` the wanted inertia. Tries them in memory first, and refuses if anything else would change wrongly. */
export function planInertia(file: string, host: Host, args: Record<string, string>, link: string, want: Record<string, Tensor>): { edits: Edit[]; /** Other links that share the same numbers */ also: string[] } | { problem: string } {
  const before = processXacro(file, host, args), raw = new Map<Src, El>(), props = new Map<string, El[]>();
  const walk = (e: El) => { raw.set(e.src, e); if (e.tag === 'xacro:property' && e.attrs.name) props.set(e.attrs.name, [...(props.get(e.attrs.name) ?? []), e]); e.children.forEach(walk); };
  before.docs.forEach(walk);
  const tensors = (root: El) => new Map(root.children.filter(e => e.tag === 'link').map(e => { const t = e.children.find(c => c.tag === 'inertial')?.children.find(c => c.tag === 'inertia'); return [e.attrs.name, t] as const; }));
  const value = (t: El | undefined) => Object.fromEntries(KEYS.map(k => [k, Number(t?.attrs[k] ?? 0)])) as unknown as Tensor;
  // Everything in the robot except the inertia numbers must stay exactly the same.
  const rest = (e: El): string => e.tag === 'inertia' ? '<inertia>' : `<${e.tag} ${JSON.stringify(e.attrs)}>${e.text.trim()}${e.children.map(rest).join('')}</>`;
  const el = tensors(before.root).get(link), goal = want[link];
  if (!el || !goal) return { problem: 'this link has no <inertia> to change' };
  const now = value(el), top = Math.max(goal.ixx, goal.iyy, goal.izz);

  /** Follows a value through macro parameters and properties to the number that was typed. */
  const locate = (owner: El, attr: string, via: Src[], cur: number, target: number, depth = 0): Edit | string => {
    const text = owner.attrs[attr], span = attrSpan.get(owner)?.[attr];
    if (text === undefined || !span || depth > 20) return 'its source could not be found';
    const at = (from: number, to: number, v: number): Edit => ({ file: owner.src.file, start: span[0] + from, end: span[0] + to, text: String(+v.toPrecision(6)), line: owner.attrLines[attr] });
    if (new RegExp(`^\\s*[+-]?${NUM}\\s*$`).test(text)) return at(0, span[1] - span[0], target);
    const formula = `it comes from the formula "${text}" (${say({ ...owner.src, line: owner.attrLines[attr] ?? owner.src.line })})`;
    const body = /^\s*\$\{([^{}]*)\}\s*$/.exec(text)?.[1];
    if (body === undefined || span[1] - span[0] !== text.length) return formula;
    const name = /^\s*([A-Za-z_]\w*)\s*$/.exec(body)?.[1];
    if (name) {
      const call = via[0] && raw.get(via[0]);
      if (call && call.attrs[name] !== undefined) return locate(call, name, via.slice(1), cur, target, depth + 1);
      const p = props.get(name) ?? [];
      return p.length === 1 && p[0].attrs.value !== undefined ? locate(p[0], 'value', [], cur, target, depth + 1) : `"${name}" is not set in exactly one place`;
    }
    // number * name * name, in any order, for example -0.0028 * reflect
    const nums = [...body.matchAll(new RegExp(`(?<![\\w.])${NUM}(?![\\w.])`, 'g'))];
    if (nums.length !== 1 || !new RegExp(`^\\s*[+-]?\\s*(?:${NUM}|[A-Za-z_]\\w*)(?:\\s*\\*\\s*[+-]?\\s*(?:${NUM}|[A-Za-z_]\\w*))*\\s*$`).test(body)) return formula;
    const sign = /(^|\*)(\s*)-$/.test(body.slice(0, nums[0].index)) ? 1 : 0, from = text.indexOf('{') + 1 + nums[0].index! - sign, typed = Number(nums[0][0]) * (sign ? -1 : 1);
    return typed && cur ? at(from, from + sign + nums[0][0].length, target / (cur / typed)) : formula;
  };

  let problem = '';
  // Second try: leave small terms alone, since mirrored legs often share a typed 0.
  for (const small of [0.005, 0.05]) {
    const edits: Edit[] = []; problem = '';
    for (const k of KEYS) {
      if (Math.abs(now[k] - goal[k]) <= small * top) continue;
      const src = raw.get(el.src), e = src ? locate(src, k, el.via ?? [], now[k], goal[k]) : 'its source could not be found';
      if (typeof e === 'string') { problem = `${k} cannot be changed safely: ${e}`; break; }
      const same = edits.find(x => x.file === e.file && x.start === e.start);
      if (!same) edits.push(e); else if (Math.abs(Number(same.text) - Number(e.text)) > 0.02 * top) { problem = `two different values come from one number (${say({ file: e.file, line: e.line, endLine: e.line })})`; break; }
    }
    if (problem) continue;
    if (!edits.length) return { problem: 'the values already match' };
    const texts = new Map<string, string>();
    for (const e of [...edits].sort((a, b) => b.start - a.start)) { const t = texts.get(e.file) ?? host.read(e.file); texts.set(e.file, t.slice(0, e.start) + e.text + t.slice(e.end)); }
    const after = processXacro(file, { ...host, read: f => texts.get(f) ?? host.read(f) }, args);
    if (rest(before.root) !== rest(after.root)) { problem = 'the same numbers are also used for something else'; continue; }
    const old = tensors(before.root), also: string[] = [];
    for (const [n, t] of tensors(after.root)) {
      const v = value(t), was = value(old.get(n));
      if (n !== link && KEYS.every(k => v[k] === was[k])) continue;
      if (!want[n]) problem = `link "${n}" uses the same numbers and could not be checked`;
      else if (mismatch(v, want[n]) > small * 1.2 + 1e-4) problem = `link "${n}" uses the same numbers but needs different ones`;
      else if (inertiaProblem(v)) problem = `the result would be impossible for link "${n}"`;
      if (problem) break;
      if (n !== link) also.push(n);
    }
    if (!problem) return { edits, also };
  }
  return { problem };
}
