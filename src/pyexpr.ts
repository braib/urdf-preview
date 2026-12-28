/** Evaluator for the subset of Python expressions used inside xacro ${...}. No JS eval involved. */
export class Flt { constructor(public v: number) {} }
export type Val = any;
export interface Scope { has(k: string): boolean; get(k: string): Val }
export class PyDict { constructor(public m: Map<Val, Val> = new Map()) {} }
/** Something this evaluator cannot do, although real Python might. */
export class Unsupported extends Error {}
const unreadable = (near: string) => new Unsupported(`Cannot read the expression near "${near}" (a typing mistake, or Python that this preview does not support yet)`);
export class PyTuple { constructor(public a: Val[]) {} }

type Node =
  | { k: 'lit'; v: Val } | { k: 'name'; n: string }
  | { k: 'bin'; op: string; l: Node; r: Node } | { k: 'un'; op: string; e: Node }
  | { k: 'bool'; op: string; l: Node; r: Node } | { k: 'cmp'; first: Node; rest: [string, Node][] }
  | { k: 'if'; c: Node; a: Node; b: Node } | { k: 'attr'; o: Node; n: string }
  | { k: 'idx'; o: Node; i: Node } | { k: 'slice'; o: Node; a?: Node; b?: Node; c?: Node }
  | { k: 'call'; f: Node; args: Node[]; kw: [string, Node][] }
  | { k: 'list' | 'tuple'; e: Node[] } | { k: 'dict'; e: [Node, Node][] }
  | { k: 'comp'; e: Node; f: { v: string[]; it: Node; c: Node[] }[] }
  | { k: 'lambda'; p: { n: string; d?: Node }[]; e: Node };

const TOK = /\s*(?:((?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(\*\*|\/\/|<<|>>|[<>=!]=|[-+*\/%()\[\]{},:.<>=&|^~]))/y;
interface Tok { t: 'num' | 'name' | 'str' | 'op' | 'end'; s: string }
function lex(s: string): Tok[] {
  const out: Tok[] = [];
  let p = 0;
  s = s.trim();
  while (p < s.length) {
    TOK.lastIndex = p;
    const m = TOK.exec(s);
    if (!m) throw unreadable(s.slice(p));
    p = TOK.lastIndex;
    out.push(m[1] ? { t: 'num', s: m[1] } : m[2] ? { t: 'name', s: m[2] } : m[3] ? { t: 'str', s: m[3] } : { t: 'op', s: m[4] });
  }
  out.push({ t: 'end', s: '' });
  return out;
}

class Parser {
  i = 0;
  constructor(public t: Tok[]) {}
  is(s: string) { const t = this.t[this.i]; return (t.t === 'op' || t.t === 'name') && t.s === s; }
  eat(s: string) { if (this.is(s)) { this.i++; return true; } return false; }
  need(s: string) { if (!this.eat(s)) throw unreadable(this.t[this.i].s || "the end"); }
  top(): Node {
    const e = this.exprList();
    if (this.t[this.i].t !== 'end') throw unreadable(this.t[this.i].s);
    return e;
  }
  exprList(): Node {
    const e = this.expr();
    if (!this.is(',')) return e;
    const a = [e];
    while (this.eat(',')) { if (this.t[this.i].t === 'end' || this.is(')')) break; a.push(this.expr()); }
    return { k: 'tuple', e: a };
  }
  expr(): Node {
    if (this.eat('lambda')) {
      const p: { n: string; d?: Node }[] = [];
      while (!this.is(':')) {
        const t = this.t[this.i++];
        if (t.t !== 'name') throw unreadable(t.s);
        p.push({ n: t.s, d: this.eat('=') ? this.expr() : undefined });
        if (!this.eat(',')) break;
      }
      this.need(':');
      return { k: 'lambda', p, e: this.expr() };
    }
    const a = this.or();
    if (!this.eat('if')) return a;
    const c = this.or();
    this.need('else');
    return { k: 'if', c, a, b: this.expr() };
  }
  or(): Node { let l = this.and(); while (this.eat('or')) l = { k: 'bool', op: 'or', l, r: this.and() }; return l; }
  and(): Node { let l = this.not(); while (this.eat('and')) l = { k: 'bool', op: 'and', l, r: this.not() }; return l; }
  not(): Node { return this.eat('not') ? { k: 'un', op: 'not', e: this.not() } : this.cmp(); }
  cmp(): Node {
    const first = this.bitor();
    const rest: [string, Node][] = [];
    for (;;) {
      let op = '';
      for (const o of ['==', '!=', '<=', '>=', '<', '>', 'in']) if (this.eat(o)) { op = o; break; }
      if (!op && this.is('not') && this.t[this.i + 1].s === 'in') { this.i += 2; op = 'not in'; }
      if (!op && this.eat('is')) op = this.eat('not') ? 'is not' : 'is';
      if (!op) break;
      rest.push([op, this.bitor()]);
    }
    return rest.length ? { k: 'cmp', first, rest } : first;
  }
  binl(ops: string[], sub: () => Node): Node {
    let l = sub();
    for (;;) {
      const op = ops.find(o => this.eat(o));
      if (!op) return l;
      l = { k: 'bin', op, l, r: sub() };
    }
  }
  bitor(): Node { return this.binl(['|'], () => this.binl(['^'], () => this.binl(['&'], () => this.binl(['<<', '>>'], () => this.sum())))); }
  sum(): Node { return this.binl(['+', '-'], () => this.term()); }
  term(): Node { return this.binl(['*', '//', '/', '%'], () => this.unary()); }
  unary(): Node {
    for (const op of ['-', '+', '~']) if (this.eat(op)) return { k: 'un', op, e: this.unary() };
    const b = this.postfix();
    return this.eat('**') ? { k: 'bin', op: '**', l: b, r: this.unary() } : b;
  }
  postfix(): Node {
    let o = this.atom();
    for (;;) {
      if (this.eat('.')) {
        const t = this.t[this.i++];
        if (t.t !== 'name') throw unreadable('.' + t.s);
        o = { k: 'attr', o, n: t.s };
      } else if (this.eat('[')) {
        const a = this.is(':') ? undefined : this.expr();
        if (this.eat(':')) {
          const b = this.is(']') || this.is(':') ? undefined : this.expr();
          o = { k: 'slice', o, a, b, c: this.eat(':') && !this.is(']') ? this.expr() : undefined };
        } else o = { k: 'idx', o, i: a! };
        this.need(']');
      } else if (this.eat('(')) {
        const args: Node[] = [], kw: [string, Node][] = [];
        while (!this.is(')')) {
          if (this.t[this.i].t === 'name' && this.t[this.i + 1].s === '=') { const n = this.t[this.i].s; this.i += 2; kw.push([n, this.expr()]); }
          else { const e = this.expr(); args.push(this.is('for') ? this.comp(e) : e); }
          if (!this.eat(',')) break;
        }
        this.need(')');
        o = { k: 'call', f: o, args, kw };
      } else return o;
    }
  }
  comp(e: Node): Node {
    const f: { v: string[]; it: Node; c: Node[] }[] = [];
    while (this.eat('for')) {
      const v: string[] = [], paren = this.eat('(');
      do { const t = this.t[this.i++]; if (t.t !== 'name') throw unreadable(t.s); v.push(t.s); } while (this.eat(','));
      if (paren) this.need(')');
      this.need('in');
      const it = this.or(), c: Node[] = [];
      while (this.eat('if')) c.push(this.or());
      f.push({ v, it, c });
    }
    return { k: 'comp', e, f };
  }
  atom(): Node {
    const t = this.t[this.i++];
    if (t.t === 'num') {
      const s = t.s.replace(/_/g, '');
      return { k: 'lit', v: /[.eE]/.test(s) ? new Flt(Number(s)) : Number(s) };
    }
    if (t.t === 'str') {
      let s = unq(t.s);
      while (this.t[this.i].t === 'str') s += unq(this.t[this.i++].s);
      return { k: 'lit', v: s };
    }
    if (t.t === 'name') {
      if (t.s === 'True') return { k: 'lit', v: true };
      if (t.s === 'False') return { k: 'lit', v: false };
      if (t.s === 'None') return { k: 'lit', v: null };
      if (['if', 'else', 'for', 'in', 'and', 'or', 'lambda', 'is'].includes(t.s)) throw unreadable(t.s);
      return { k: 'name', n: t.s };
    }
    if (t.s === '(') {
      if (this.eat(')')) return { k: 'tuple', e: [] };
      const e = this.exprList(); this.need(')'); return e;
    }
    if (t.s === '[') {
      const a: Node[] = [];
      while (!this.is(']')) {
        const e = this.expr();
        if (this.is('for')) { const c = this.comp(e); this.need(']'); return c; }
        a.push(e);
        if (!this.eat(',')) break;
      }
      this.need(']');
      return { k: 'list', e: a };
    }
    if (t.s === '{') {
      const a: [Node, Node][] = [];
      while (!this.is('}')) { const k = this.expr(); this.need(':'); a.push([k, this.expr()]); if (!this.eat(',')) break; }
      this.need('}');
      return { k: 'dict', e: a };
    }
    throw t.t === 'end' ? new Error('unexpected end of expression') : unreadable(t.s);
  }
}
const unq = (s: string) => s.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t' } as any)[c] ?? (/['"\\]/.test(c) ? c : '\\' + c));

export const isNum = (v: Val) => typeof v === 'number' || typeof v === 'boolean' || v instanceof Flt;
export const num = (v: Val): number => {
  if (v instanceof Flt) return v.v;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return +v;
  throw new Error(`expected a number but got ${typeof v === 'string' ? `text "${v}"` : pyStr(v)}`);
};
export const truthy = (v: Val): boolean =>
  v instanceof Flt ? v.v !== 0 : Array.isArray(v) ? v.length > 0 : v instanceof PyTuple ? v.a.length > 0 : v instanceof PyDict ? v.m.size > 0 : !!v;
export function fmtFloat(v: number): string {
  if (!isFinite(v)) return isNaN(v) ? 'nan' : v > 0 ? 'inf' : '-inf';
  if (Object.is(v, -0)) return '-0.0';
  const a = Math.abs(v);
  if (a !== 0 && (a < 1e-4 || a >= 1e16)) return v.toExponential().replace(/e([+-])(\d)$/, 'e$10$2');
  const s = String(v);
  return s.includes('.') ? s : s + '.0';
}
export function pyStr(v: Val, repr = false): string {
  if (typeof v === 'string') return repr ? `'${v}'` : v;
  if (v instanceof Flt) return fmtFloat(v.v);
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (v === null || v === undefined) return 'None';
  if (Array.isArray(v)) return `[${v.map(x => pyStr(x, true)).join(', ')}]`;
  if (v instanceof PyTuple) return `(${v.a.map(x => pyStr(x, true)).join(', ')}${v.a.length === 1 ? ',' : ''})`;
  if (v instanceof PyDict) return `{${[...v.m].map(([k, x]) => `${pyStr(k, true)}: ${pyStr(x, true)}`).join(', ')}}`;
  return typeof v === 'function' ? '<function>' : String(v);
}
const iter = (v: Val): Val[] => {
  if (Array.isArray(v)) return v;
  if (v instanceof PyTuple) return v.a;
  if (v instanceof PyDict) return [...v.m.keys()];
  if (typeof v === 'string') return [...v];
  throw new Error(`${pyStr(v)} is not iterable`);
};
const eq = (a: Val, b: Val): boolean => {
  if (isNum(a) && isNum(b)) return num(a) === num(b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (a instanceof PyTuple && b instanceof PyTuple) return eq(a.a, b.a);
  return a === b;
};
const lt = (a: Val, b: Val): boolean => {
  if (typeof a === 'string' && typeof b === 'string') return a < b;
  const s = (x: Val) => Array.isArray(x) ? x : x instanceof PyTuple ? x.a : undefined, x = s(a), y = s(b);
  if (x && y) { for (let i = 0; i < x.length && i < y.length; i++) if (!eq(x[i], y[i])) return lt(x[i], y[i]); return x.length < y.length; }
  return num(a) < num(b);
};
function bin(op: string, a: Val, b: Val): Val {
  if (op === '+') {
    if (typeof a === 'string' && typeof b === 'string') return a + b;
    if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
    if (typeof a === 'string' || typeof b === 'string') throw new Error(`cannot add text and a number (${pyStr(a, true)} + ${pyStr(b, true)})`);
  }
  if (op === '*') {
    if (typeof a === 'string' || Array.isArray(a)) [a, b] = [b, a];
    if (typeof b === 'string') return b.repeat(Math.max(0, num(a)));
    if (Array.isArray(b)) return Array.from({ length: Math.max(0, num(a)) }, () => b).flat();
  }
  if (op === '%' && typeof a === 'string') {
    const args = b instanceof PyTuple ? [...b.a] : [b];
    return a.replace(/%(?:0?(\d+))?(?:\.(\d+))?([sdifg%])/g, (m, w, p, c) => {
      if (c === '%') return '%';
      const v = args.shift();
      const s = c === 's' ? pyStr(v) : c === 'f' ? num(v).toFixed(p === undefined ? 6 : +p) : String(c === 'g' ? num(v) : Math.trunc(num(v)));
      return w ? s.padStart(+w, m[1] === '0' ? '0' : ' ') : s;
    });
  }
  const f = a instanceof Flt || b instanceof Flt, x = num(a), y = num(b);
  const mk = (v: number) => f ? new Flt(v) : v;
  if ((op === '/' || op === '//' || op === '%') && y === 0) throw new Error('division by zero');
  switch (op) {
    case '+': return mk(x + y);
    case '-': return mk(x - y);
    case '*': return mk(x * y);
    case '/': return new Flt(x / y);
    case '//': return mk(Math.floor(x / y));
    case '%': { const r = x % y; return mk(r !== 0 && (r < 0) !== (y < 0) ? r + y : r); }
    case '**': return f || y < 0 ? new Flt(x ** y) : x ** y;
    case '|': return x | y;
    case '&': return x & y;
    case '^': return x ^ y;
    case '<<': return x << y;
    default: return x >> y;
  }
}
const index = (o: Val, i: Val): Val => {
  if (o instanceof PyDict) {
    for (const [k, v] of o.m) if (eq(k, i)) return v;
    throw new Error(`key ${pyStr(i, true)} not found`);
  }
  const a = iter(o);
  const n = num(i), v = a[n < 0 ? n + a.length : n];
  if (v === undefined) throw new Error('list index out of range');
  return v;
};
const slice = <T>(a: T[], from: Val, to: Val, by: Val): T[] => {
  const n = a.length, st = by === null || by === undefined ? 1 : num(by), out: T[] = [];
  if (!st) throw new Error('slice step cannot be zero');
  const at = (v: Val, d: number) => { if (v === null || v === undefined) return d; const x = num(v) < 0 ? num(v) + n : num(v); return st > 0 ? Math.min(n, Math.max(0, x)) : Math.min(n - 1, Math.max(-1, x)); };
  const s = at(from, st > 0 ? 0 : n - 1), e = at(to, st > 0 ? n : -1);
  for (let i = s; st > 0 ? i < e : i > e; i += st) out.push(a[i]);
  return out;
};
const STR: Record<string, (s: string, ...a: Val[]) => Val> = {
  lower: s => s.toLowerCase(), upper: s => s.toUpperCase(), strip: s => s.trim(),
  startswith: (s, p) => s.startsWith(p), endswith: (s, p) => s.endsWith(p),
  replace: (s, a, b) => s.split(a).join(b), split: (s, d) => d === undefined ? s.trim().split(/\s+/) : s.split(d),
  join: (s, a) => iter(a).join(s), find: (s, x) => s.indexOf(x), capitalize: s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(),
  format: (s, ...a) => { let n = 0; return s.replace(/\{(\d*)\}/g, (_, i) => pyStr(a[i === '' ? n++ : +i])); },
};
function attr(o: Val, n: string): Val {
  if (n.startsWith('__')) throw new Error(`Use of invalid name(s): ${n}`);
  if (typeof o === 'string' && Object.hasOwn(STR, n)) return (...a: Val[]) => {
    if (n !== 'format' && a.length > STR[n].length - 1) throw new Unsupported(`This preview does not support ${a.length} values in .${n}() yet`);
    return STR[n](o, ...a);
  };
  if (o instanceof PyDict) {
    if (o.m.has(n)) return o.m.get(n);
    if (n === 'keys') return () => [...o.m.keys()];
    if (n === 'values') return () => [...o.m.values()];
    if (n === 'items') return () => [...o.m].map(e => new PyTuple(e));
    if (n === 'get') return (k: Val, d: Val = null) => o.m.has(k) ? o.m.get(k) : d;
    throw new Error(`The dictionary has no key '${n}'`);
  }
  if (Array.isArray(o)) {
    if (n === 'index') return (v: Val) => { const i = o.findIndex(x => eq(x, v)); if (i < 0) throw new Error(`${pyStr(v, true)} is not in the list`); return i; };
    if (n === 'count') return (v: Val) => o.filter(x => eq(x, v)).length;
  }
  if (o && typeof o.get === 'function' && typeof o.has === 'function' && o.has(n)) return o.get(n);
  if (typeof o === 'string' || Array.isArray(o)) throw new Unsupported(`This preview does not support .${n} here`);
  throw new Error(`'${n}' is not defined`);
}
function run(e: Node, s: Scope): Val {
  switch (e.k) {
    case 'lit': return e.v;
    case 'name':
      if (e.n.startsWith('__')) throw new Error(`Use of invalid name(s): ${e.n}`);
      if (!s.has(e.n)) throw new Error(`name '${e.n}' is not defined`);
      return s.get(e.n);
    case 'bin': return bin(e.op, run(e.l, s), run(e.r, s));
    case 'un': {
      const v = run(e.e, s);
      if (e.op === 'not') return !truthy(v);
      const n = num(v), r = e.op === '-' ? -n : e.op === '~' ? ~n : n;
      return v instanceof Flt ? new Flt(r) : r === 0 ? 0 : r;
    }
    case 'bool': { const l = run(e.l, s); return truthy(l) === (e.op === 'or') ? l : run(e.r, s); }
    case 'cmp': {
      let l = run(e.first, s);
      for (const [op, rn] of e.rest) {
        const r = run(rn, s);
        const isIn = () => typeof r === 'string' ? r.includes(l) : iter(r).some(x => eq(x, l));
        const ok = op === '==' ? eq(l, r) : op === '!=' ? !eq(l, r) : op === '<' ? lt(l, r) : op === '>' ? lt(r, l)
          : op === '<=' ? lt(l, r) || eq(l, r) : op === '>=' ? lt(r, l) || eq(l, r)
          : op === 'in' ? isIn() : op === 'not in' ? !isIn() : op === 'is' ? l === r : l !== r;
        if (!ok) return false;
        l = r;
      }
      return true;
    }
    case 'if': return truthy(run(e.c, s)) ? run(e.a, s) : run(e.b, s);
    case 'attr': return attr(run(e.o, s), e.n);
    case 'idx': return index(run(e.o, s), run(e.i, s));
    case 'slice': {
      const o = run(e.o, s), r = slice(iter(o), e.a && run(e.a, s), e.b && run(e.b, s), e.c && run(e.c, s));
      return typeof o === 'string' ? r.join('') : o instanceof PyTuple ? new PyTuple(r) : r;
    }
    case 'call': {
      const f = run(e.f, s);
      if (typeof f !== 'function') throw new Error(`${pyStr(f)} is not callable`);
      const args = e.args.map(a => run(a, s));
      if (e.kw.length && !(f as any).kw) throw new Unsupported(`This preview does not support "${e.kw[0][0]}=" here`);
      if (e.kw.length) args.push(new Kw(e.kw.map(([k, n]) => [k, run(n, s)])));
      return f(...args);
    }
    case 'lambda': {
      const defs = e.p.map(p => p.d && run(p.d, s));
      return takesKw((...a: Val[]) => {
        const v = new Map<string, Val>(), kw = a[a.length - 1] instanceof Kw ? (a.pop() as Kw).kv : [];
        if (a.length > e.p.length) throw new Error(`lambda takes ${e.p.length} value(s) but got ${a.length}`);
        a.forEach((x, i) => v.set(e.p[i].n, x));
        for (const [k, x] of kw) { if (v.has(k) || !e.p.some(p => p.n === k)) throw new Error(`lambda got an unexpected "${k}="`); v.set(k, x); }
        e.p.forEach((p, i) => { if (!v.has(p.n)) { if (!p.d) throw new Error(`lambda is missing the value "${p.n}"`); v.set(p.n, defs[i]); } });
        return run(e.e, { has: k => v.has(k) || s.has(k), get: k => v.has(k) ? v.get(k) : s.get(k) });
      });
    }
    case 'list': return e.e.map(x => run(x, s));
    case 'tuple': return new PyTuple(e.e.map(x => run(x, s)));
    case 'dict': return new PyDict(new Map(e.e.map(([k, v]) => [run(k, s), run(v, s)])));
    case 'comp': {
      const out: Val[] = [];
      const loop = (n: number, sc: Scope) => {
        if (n === e.f.length) { out.push(run(e.e, sc)); return; }
        const { v: names, it, c } = e.f[n];
        for (const v of iter(run(it, sc))) {
          const vals = names.length > 1 ? iter(v) : [v];
          if (vals.length !== names.length) throw new Error(`expected ${names.length} values but got ${vals.length}`);
          const inner: Scope = { has: k => names.includes(k) || sc.has(k), get: k => names.includes(k) ? vals[names.indexOf(k)] : sc.get(k) };
          if (c.every(x => truthy(run(x, inner)))) loop(n + 1, inner);
        }
      };
      loop(0, s);
      return out;
    }
  }
}
export class Kw { constructor(public kv: [string, Val][]) {} }
/** Marks a function that understands key=value arguments. All others refuse them instead of ignoring them. */
const takesKw = <T extends Function>(f: T): T => Object.assign(f, { kw: true });
const options = (a: Val[], ...allowed: string[]): Record<string, Val> => {
  if (!(a[a.length - 1] instanceof Kw)) return {};
  const kv = (a.pop() as Kw).kv, bad = kv.find(([k]) => !allowed.includes(k));
  if (bad) throw new Error(`unexpected "${bad[0]}="`);
  return Object.fromEntries(kv);
};

const cache = new Map<string, Node>();
export function evalExpr(src: string, scope: Scope): Val {
  let n = cache.get(src);
  if (!n) {
    if (cache.size > 20000) cache.clear();
    cache.set(src, n = new Parser(lex(src)).top());
  }
  return run(n, scope);
}

export function builtins(): Map<string, Val> {
  const F = (f: (...a: number[]) => number) => (...a: Val[]) => new Flt(f(...a.map(num)));
  const I = (f: (a: number) => number) => (a: Val) => f(num(a));
  const math = new PyDict(new Map<string, Val>(Object.entries({
    pi: new Flt(Math.PI), e: new Flt(Math.E), tau: new Flt(2 * Math.PI), inf: new Flt(Infinity), nan: new Flt(NaN),
    sin: F(Math.sin), cos: F(Math.cos), tan: F(Math.tan), asin: F(Math.asin), acos: F(Math.acos), atan: F(Math.atan), atan2: F(Math.atan2),
    sinh: F(Math.sinh), cosh: F(Math.cosh), tanh: F(Math.tanh), exp: F(Math.exp), log10: F(Math.log10), log2: F(Math.log2),
    log: (a: Val, b?: Val) => new Flt(b === undefined ? Math.log(num(a)) : Math.log(num(a)) / Math.log(num(b))),
    sqrt: (a: Val) => { if (num(a) < 0) throw new Error('math domain error: sqrt of a negative number'); return new Flt(Math.sqrt(num(a))); },
    pow: F(Math.pow), hypot: F(Math.hypot), fabs: F(Math.abs), fmod: F((a, b) => a % b), copysign: F((a, b) => Math.abs(a) * (b < 0 || Object.is(b, -0) ? -1 : 1)),
    radians: F(a => a * (Math.PI / 180)), degrees: F(a => a * (180 / Math.PI)),
    floor: I(Math.floor), ceil: I(Math.ceil), trunc: I(Math.trunc),
    isnan: (a: Val) => isNaN(num(a)), isinf: (a: Val) => Math.abs(num(a)) === Infinity,
  })));
  const toFloat = (v: Val = 0) => {
    if (typeof v !== 'string') return new Flt(num(v));
    if (!v.trim() || isNaN(Number(v))) throw new Error(`could not convert "${v}" to a number`);
    return new Flt(Number(v));
  };
  const pick = (d: number) => takesKw((...a: Val[]) => {
    const o = options(a, 'key', 'default'), v = a.length === 1 ? iter(a[0]) : a, key = (x: Val) => o.key ? o.key(x) : x;
    if (!v.length) { if ('default' in o) return o.default; throw new Error('min() or max() of an empty list'); }
    return v.reduce((x, y) => (d < 0 ? lt(key(y), key(x)) : lt(key(x), key(y))) ? y : x);
  });
  const rnd = (x: number) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; };
  const py: Record<string, Val> = {
    len: (v: Val) => iter(v).length, str: (v: Val = '') => pyStr(v), float: toFloat,
    int: (v: Val = 0) => {
      if (typeof v !== 'string') return Math.trunc(num(v));
      if (!/^\s*[+-]?\d+\s*$/.test(v)) throw new Error(`could not convert "${v}" to an integer`);
      return parseInt(v, 10);
    },
    bool: (v: Val = false) => truthy(v), min: pick(-1), max: pick(1), abs: (v: Val) => v instanceof Flt ? new Flt(Math.abs(v.v)) : Math.abs(num(v)),
    round: (v: Val, n?: Val) => n === undefined ? rnd(num(v)) : v instanceof Flt ? new Flt(Number(v.v.toFixed(num(n)))) : v,
    list: (v?: Val) => v === undefined ? [] : [...iter(v)], tuple: (v?: Val) => new PyTuple(v === undefined ? [] : [...iter(v)]),
    dict: takesKw((...a: Val[]) => new PyDict(new Map(a.flatMap(x => x instanceof Kw ? x.kv : x instanceof PyDict ? [...x.m] : iter(x).map(p => iter(p) as [Val, Val]))))),
    map: (f: Val, ...v: Val[]) => { const l = v.map(iter); return Array.from({ length: Math.min(...l.map(x => x.length)) }, (_, i) => f(...l.map(x => x[i]))); }, sum: (v: Val, from: Val = 0) => iter(v).reduce((a, b) => bin('+', a, b), from),
    range: (a: Val, b?: Val, c: Val = 1) => {
      const [s, e, st] = b === undefined ? [0, num(a), 1] : [num(a), num(b), num(c)];
      if (!st) throw new Error('range() step must not be zero');
      const n = Math.max(0, Math.ceil((e - s) / st));
      if (n > 1e5) throw new Error('range() is too large');
      return Array.from({ length: n }, (_, i) => s + i * st);
    },
    sorted: takesKw((...a: Val[]) => {
      const o = options(a, 'key', 'reverse'), key = (x: Val) => o.key ? o.key(x) : x, d = truthy(o.reverse ?? false) ? -1 : 1;
      return iter(a[0]).map(x => [key(x), x]).sort(([x], [y]) => lt(x, y) ? -d : lt(y, x) ? d : 0).map(x => x[1]);
    }), reversed: (v: Val) => [...iter(v)].reverse(),
    enumerate: (v: Val, from: Val = 0) => iter(v).map((x, i) => new PyTuple([i + num(from), x])), zip: (...a: Val[]) => { const l = a.map(iter); return l[0].slice(0, Math.min(...l.map(x => x.length))).map((_, i) => new PyTuple(l.map(x => x[i]))); },
    any: (v: Val) => iter(v).some(truthy), all: (v: Val) => iter(v).every(truthy),
  };
  return new Map<string, Val>([...math.m, ...Object.entries(py), ['math', math], ['python', new PyDict(new Map(Object.entries(py)))]]);
}
