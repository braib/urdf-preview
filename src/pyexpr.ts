/** Evaluator for the subset of Python expressions used inside xacro ${...}. No JS eval involved. */
export class Flt { constructor(public v: number) {} }
export type Val = any;
export interface Scope { has(k: string): boolean; get(k: string): Val }
export class PyDict { constructor(public m: Map<Val, Val> = new Map()) {} }
export class PyTuple { constructor(public a: Val[]) {} }

type Node =
  | { k: 'lit'; v: Val } | { k: 'name'; n: string }
  | { k: 'bin'; op: string; l: Node; r: Node } | { k: 'un'; op: string; e: Node }
  | { k: 'bool'; op: string; l: Node; r: Node } | { k: 'cmp'; first: Node; rest: [string, Node][] }
  | { k: 'if'; c: Node; a: Node; b: Node } | { k: 'attr'; o: Node; n: string }
  | { k: 'idx'; o: Node; i: Node } | { k: 'slice'; o: Node; a?: Node; b?: Node }
  | { k: 'call'; f: Node; args: Node[]; kw: [string, Node][] }
  | { k: 'list' | 'tuple'; e: Node[] } | { k: 'dict'; e: [Node, Node][] }
  | { k: 'comp'; e: Node; v: string[]; it: Node; c?: Node }
  | { k: 'lambda'; p: string[]; e: Node };

const TOK = /\s*(?:((?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(\*\*|\/\/|<<|>>|[<>=!]=|[-+*\/%()\[\]{},:.<>=&|^~]))/y;
interface Tok { t: 'num' | 'name' | 'str' | 'op' | 'end'; s: string }
function lex(s: string): Tok[] {
  const out: Tok[] = [];
  let p = 0;
  s = s.trim();
  while (p < s.length) {
    TOK.lastIndex = p;
    const m = TOK.exec(s);
    if (!m) throw new Error(`invalid syntax near "${s.slice(p)}"`);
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
  need(s: string) { if (!this.eat(s)) throw new Error(`invalid syntax: expected "${s}"`); }
  top(): Node {
    const e = this.exprList();
    if (this.t[this.i].t !== 'end') throw new Error(`invalid syntax near "${this.t[this.i].s}"`);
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
      const p: string[] = [];
      while (!this.is(':')) {
        const t = this.t[this.i++];
        if (t.t !== 'name') throw new Error(`invalid syntax near "${t.s}"`);
        p.push(t.s);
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
        if (t.t !== 'name') throw new Error('invalid syntax after "."');
        o = { k: 'attr', o, n: t.s };
      } else if (this.eat('[')) {
        const a = this.is(':') ? undefined : this.expr();
        if (this.eat(':')) {
          const b = this.is(']') ? undefined : this.expr();
          o = { k: 'slice', o, a, b };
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
    this.need('for');
    const v: string[] = [];
    do { v.push(this.t[this.i++].s); } while (this.eat(','));
    this.need('in');
    const it = this.or();
    return { k: 'comp', e, v, it, c: this.eat('if') ? this.or() : undefined };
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
      if (['if', 'else', 'for', 'in', 'and', 'or', 'lambda', 'is'].includes(t.s)) throw new Error(`invalid syntax near "${t.s}"`);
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
    throw new Error(t.t === 'end' ? 'unexpected end of expression' : `invalid syntax near "${t.s}"`);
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
const lt = (a: Val, b: Val) => {
  if (typeof a === 'string' && typeof b === 'string') return a < b;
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
const STR: Record<string, (s: string, ...a: Val[]) => Val> = {
  lower: s => s.toLowerCase(), upper: s => s.toUpperCase(), strip: s => s.trim(),
  startswith: (s, p) => s.startsWith(p), endswith: (s, p) => s.endsWith(p),
  replace: (s, a, b) => s.split(a).join(b), split: (s, d) => d === undefined ? s.trim().split(/\s+/) : s.split(d),
  join: (s, a) => iter(a).join(s), find: (s, x) => s.indexOf(x), capitalize: s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(),
  format: (s, ...a) => { let n = 0; return s.replace(/\{(\d*)\}/g, (_, i) => pyStr(a[i === '' ? n++ : +i])); },
};
function attr(o: Val, n: string): Val {
  if (n.startsWith('__')) throw new Error(`Use of invalid name(s): ${n}`);
  if (typeof o === 'string' && Object.hasOwn(STR, n)) return (...a: Val[]) => STR[n](o, ...a);
  if (o instanceof PyDict) {
    if (o.m.has(n)) return o.m.get(n);
    if (n === 'keys') return () => [...o.m.keys()];
    if (n === 'values') return () => [...o.m.values()];
    if (n === 'items') return () => [...o.m].map(e => new PyTuple(e));
    if (n === 'get') return (k: Val, d: Val = null) => o.m.has(k) ? o.m.get(k) : d;
    throw new Error(`The dictionary has no key '${n}'`);
  }
  if (Array.isArray(o)) {
    if (n === 'index') return (v: Val) => o.findIndex(x => eq(x, v));
    if (n === 'count') return (v: Val) => o.filter(x => eq(x, v)).length;
  }
  if (o && typeof o.get === 'function' && typeof o.has === 'function' && o.has(n)) return o.get(n);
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
      const o = run(e.o, s), a = e.a && num(run(e.a, s)), b = e.b && num(run(e.b, s));
      return typeof o === 'string' ? o.slice(a, b) : iter(o).slice(a, b);
    }
    case 'call': {
      const f = run(e.f, s);
      if (typeof f !== 'function') throw new Error(`${pyStr(f)} is not callable`);
      const args = e.args.map(a => run(a, s));
      if (e.kw.length) args.push(new Kw(e.kw.map(([k, n]) => [k, run(n, s)])));
      return f(...args);
    }
    case 'lambda': return (...a: Val[]) => {
      if (a.length !== e.p.length || a.some(x => x instanceof Kw)) throw new Error(`lambda needs ${e.p.length} positional argument(s): ${e.p.join(', ')}`);
      return run(e.e, { has: k => e.p.includes(k) || s.has(k), get: k => e.p.includes(k) ? a[e.p.indexOf(k)] : s.get(k) });
    };
    case 'list': return e.e.map(x => run(x, s));
    case 'tuple': return new PyTuple(e.e.map(x => run(x, s)));
    case 'dict': return new PyDict(new Map(e.e.map(([k, v]) => [run(k, s), run(v, s)])));
    case 'comp': {
      const out: Val[] = [];
      for (const v of iter(run(e.it, s))) {
        const vals = e.v.length > 1 ? iter(v) : [v];
        const inner: Scope = { has: k => e.v.includes(k) || s.has(k), get: k => e.v.includes(k) ? vals[e.v.indexOf(k)] : s.get(k) };
        if (!e.c || truthy(run(e.c, inner))) out.push(run(e.e, inner));
      }
      return out;
    }
  }
}
export class Kw { constructor(public kv: [string, Val][]) {} }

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
  const pick = (d: number) => (...a: Val[]) => (a.length === 1 ? iter(a[0]) : a).reduce((x, y) => (d < 0 ? lt(y, x) : lt(x, y)) ? y : x);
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
    dict: (...a: Val[]) => new PyDict(new Map(a.flatMap(x => x instanceof Kw ? x.kv : x instanceof PyDict ? [...x.m] : iter(x).map(p => iter(p) as [Val, Val])))),
    map: (f: Val, v: Val) => iter(v).map(x => f(x)), sum: (v: Val) => iter(v).reduce((a, b) => bin('+', a, b), 0),
    range: (a: Val, b?: Val, c: Val = 1) => {
      const [s, e, st] = b === undefined ? [0, num(a), 1] : [num(a), num(b), num(c)];
      if (!st) throw new Error('range() step must not be zero');
      const n = Math.max(0, Math.ceil((e - s) / st));
      if (n > 1e5) throw new Error('range() is too large');
      return Array.from({ length: n }, (_, i) => s + i * st);
    },
    sorted: (v: Val) => [...iter(v)].sort((a, b) => lt(a, b) ? -1 : lt(b, a) ? 1 : 0), reversed: (v: Val) => [...iter(v)].reverse(),
    enumerate: (v: Val) => iter(v).map((x, i) => new PyTuple([i, x])), zip: (...a: Val[]) => { const l = a.map(iter); return l[0].slice(0, Math.min(...l.map(x => x.length))).map((_, i) => new PyTuple(l.map(x => x[i]))); },
    any: (v: Val) => iter(v).some(truthy), all: (v: Val) => iter(v).every(truthy),
  };
  return new Map<string, Val>([...math.m, ...Object.entries(py), ['math', math], ['python', new PyDict(new Map(Object.entries(py)))]]);
}
