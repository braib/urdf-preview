/** Standalone xacro processor. Follows the ROS 2 `xacro` python package, but tracks source lines and needs no ROS. */
import * as path from 'path';
import * as YAML from 'yaml';
import { El, Src, SourceError, parseXml } from './xml';
import { builtins, evalExpr, Flt, PyDict, pyStr, truthy, Unsupported, Val } from './pyexpr';

export interface Host {
  read(file: string): string;
  exists(file: string): boolean;
  list(dir: string): string[];
  findPackage(name: string, from: string): string | undefined;
}
export interface ArgInfo { name: string; default: string; value: string; src: Src }
export interface XacroResult { root: El; args: ArgInfo[]; files: string[]; warnings: { message: string; src: Src }[]; /** The files as written, before expansion */ docs: Map<string, El> }

class Table {
  vals = new Map<string, Val>();
  lazy = new Set<string>();
  resolving = new Set<string>();
  constructor(public parent: Table | null, public px: Processor, public ns = false) {}
  has(k: string): boolean { return this.vals.has(k) || (this.parent ? this.parent.has(k) : this.px.globals.has(k)); }
  get(k: string): Val {
    if (!this.vals.has(k)) return this.parent ? this.parent.get(k) : this.px.globals.get(k);
    if (this.lazy.has(k)) {
      if (this.resolving.has(k)) throw new Error(`circular property definition: ${[...this.resolving, k].join(' -> ')}`);
      this.resolving.add(k);
      try { this.vals.set(k, literal(this.px.text(this.vals.get(k), this))); this.lazy.delete(k); }
      finally { this.resolving.delete(k); }
    }
    return this.vals.get(k);
  }
  set(k: string, v: Val, lazy: boolean) {
    v = literal(v);
    this.vals.set(k, v);
    if (lazy && typeof v === 'string') this.lazy.add(k); else this.lazy.delete(k);
  }
  remove(k: string) { for (let t: Table | null = this; t; t = t.parent) { t.vals.delete(k); t.lazy.delete(k); } }
  top(): Table { let t: Table = this; while (t.parent) t = t.parent; return t; }
}
interface Macro { name: string; body: El; params: string[]; defaults: Map<string, { fwd: boolean; def?: string }>; file: string }
class Macros {
  m = new Map<string, Macro | Macros>();
  constructor(public parent: Macros | null) {}
  get(k: string): Macro | Macros | undefined { return this.m.get(k) ?? this.parent?.get(k); }
}
interface Block { els: El[]; evaluated: boolean; text: string }

function literal(v: Val): Val {
  if (typeof v !== 'string') return v;
  if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return v.slice(1, -1);
  if (v.includes('_')) return v;
  const t = v.trim();
  if (/^[+-]?\d+$/.test(t)) return Number(t);
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return new Flt(Number(t));
  if (/^[+-]?(inf|infinity|nan)$/i.test(t)) return new Flt(/nan/i.test(t) ? NaN : t[0] === '-' ? -Infinity : Infinity);
  if (v === 'true' || v === 'True') return true;
  if (v === 'false' || v === 'False') return false;
  return v;
}
function bool(v: Val, cond: string): boolean {
  if (typeof v !== 'string') return truthy(v);
  if (v === 'true' || v === 'True') return true;
  if (v === 'false' || v === 'False') return false;
  if (v.trim() && !isNaN(Number(v))) return Number(v) !== 0;
  throw new Error(`Condition "${cond}" evaluated to "${v}", which is not true or false`);
}
const yamlVal = (v: any): Val =>
  typeof v === 'number' ? v : Array.isArray(v) ? v.map(yamlVal)
  : v && typeof v === 'object' && !(v instanceof Flt) ? new PyDict(new Map(Object.entries(v).map(([k, x]) => [k, yamlVal(x)]))) : v;

const DEF = String.raw`\$\{.*?\}|\$\(.*?\)|(?:'.*?'|".*?"|[^\s'"]+)+|`;
const MACRO_ARG = new RegExp(String.raw`^\s*([^\s:=]+?)\s*:?=\s*(\^\|?)?(${DEF})(?:\s+|$)([\s\S]*)`);

class Processor {
  globals = builtins();
  args = new Map<string, string>();
  argInfo: ArgInfo[] = [];
  files: string[] = [];
  warnings: { message: string; src: Src }[] = [];
  stack: string[] = [];
  calls: Src[] = [];
  parsed = new Map<string, El>();
  count = 0;
  /** Set when the failure is a limit of this preview, so the real xacro may do better. */
  unsupported = false;

  constructor(public host: Host, public overrides: Record<string, string>) {
    for (const [k, v] of Object.entries(overrides)) this.args.set(k, v);
    const x: Record<string, Val> = {
      load_yaml: (f: Val) => this.yaml(pyStr(f)), abs_filename: (f: Val) => this.abs(pyStr(f)), dotify: (d: Val) => d,
      arg: (n: Val) => this.arg(pyStr(n)), message: () => '', warning: () => '', error: () => '', print_location: () => '',
      fatal: (...a: Val[]) => { throw new Error(a.map(v => pyStr(v)).join(' ')); },
      tokenize: (s: Val) => pyStr(s).split(/[,; ]+/).filter(Boolean),
    };
    this.globals.set('xacro', new PyDict(new Map(Object.entries(x))));
    this.globals.set('load_yaml', x.load_yaml);
  }
  get file() { return this.stack[this.stack.length - 1]; }
  abs(f: string) { return path.isAbsolute(f) ? f : path.join(path.dirname(this.file), f); }
  arg(n: string) {
    if (!this.args.has(n)) throw new Error(`Undefined substitution argument "${n}"`);
    return this.args.get(n)!;
  }
  yaml(f: string): Val {
    f = this.abs(f);
    this.files.push(f);
    const rad = (tag: string, k: number) => ({ tag, resolve: (s: string) => new Flt(num2(s) * k) });
    const num2 = (s: string) => Number(evalNum(s));
    const evalNum = (s: string) => { const v = evalExpr(s, this.globals); return v instanceof Flt ? v.v : v; };
    const doc = YAML.parse(this.readFile(f), { version: '1.1', customTags: (t: any) => t.concat([
      rad('!radians', 1), rad('!degrees', Math.PI / 180), rad('!meters', 1), rad('!millimeters', 0.001), rad('!foot', 0.3048), rad('!inches', 0.0254)] as any) });
    return yamlVal(doc);
  }
  readFile(f: string): string {
    try { return this.host.read(f); } catch { throw new Error(`File not found: ${f}`); }
  }
  load(f: string): El {
    if (!this.parsed.has(f)) { this.files.push(f); this.parsed.set(f, parseXml(this.readFile(f), f)); }
    return this.parsed.get(f)!;
  }
  find(p: string) {
    const d = this.host.findPackage(p, this.file);
    if (!d) throw new Error(`Package "${p}" was not found. Open its folder in the workspace or add it to "urdfPreview.packagePaths"`);
    return d;
  }
  ext(s: string): string {
    const [cmd, ...rest] = s.trim().split(/\s+/);
    switch (cmd) {
      case 'arg': return this.arg(rest[0]);
      case 'find': return this.find(rest[0]);
      case 'dirname': return path.dirname(this.file);
      case 'cwd': return path.dirname(this.stack[0]);
      case 'env': if (process.env[rest[0]] === undefined) throw new Error(`Environment variable "${rest[0]}" is not set`); return process.env[rest[0]]!;
      case 'optenv': return process.env[rest[0]] ?? rest.slice(1).join(' ');
      case 'anon': return `${rest[0]}_preview`;
      case 'eval': {
        const fns: Record<string, Val> = { arg: (n: Val) => literal(this.arg(n)), find: (n: Val) => this.find(n), env: (n: Val) => process.env[n] ?? '', dirname: () => path.dirname(this.file) };
        return pyStr(evalExpr(s.trim().slice(4), {
          has: k => k in fns || this.args.has(k) || this.globals.has(k),
          get: k => k in fns ? fns[k] : this.args.has(k) ? literal(this.args.get(k)) : this.globals.get(k),
        }));
      }
      default: throw new Error(`Unsupported substitution $(${s})`);
    }
  }
  text(t: Val, sym: Table): Val {
    if (typeof t !== 'string' || !t.includes('$')) return t;
    const out: Val[] = [];
    let lit = '', p = 0;
    const flush = () => { if (lit) { out.push(lit); lit = ''; } };
    while (p < t.length) {
      if (t[p] !== '$') { const n = t.indexOf('$', p), e = n < 0 ? t.length : n; lit += t.slice(p, e); p = e; continue; }
      let d = p; while (t[d] === '$') d++;
      const open = t[d];
      if (d - p > 1 && (open === '{' || open === '(')) { lit += t.slice(p + 1, d + 1); p = d + 1; continue; }
      if (open !== '{' && open !== '(') { lit += t.slice(p, d); p = d; continue; }
      const e = t.indexOf(open === '{' ? '}' : ')', d);
      if (e < 0) throw new Error(`invalid expression: ${t.slice(p)}`);
      flush();
      const inner = pyStr(this.text(t.slice(d + 1, e), sym));
      if (open === '{') {
        try { out.push(evalExpr(inner, sym)); }
        catch (x: any) { if (x instanceof Unsupported) this.unsupported = true; throw new Error(x.message.includes('when evaluating') ? x.message : `${x.message}, when evaluating "${inner}"`); }
      } else out.push(this.ext(inner));
      p = e + 1;
    }
    flush();
    return out.length === 1 ? out[0] : out.map(v => pyStr(v)).join('');
  }
  str(t: string, sym: Table) { return pyStr(this.text(t, sym)); }

  /** Evaluate one element (not xacro-specific) into a fresh copy. */
  element(el: El, mac: Macros, sym: Table, tag = el.tag): El {
    const out: El = { tag, attrs: {}, attrLines: el.attrLines, children: [], text: '', src: el.src };
    if (this.calls.length) out.via = [...this.calls].reverse();
    for (const [k, v] of Object.entries(el.attrs)) {
      if (k.startsWith('xacro:') || k === 'xmlns:xacro') continue;
      out.attrs[k] = this.at(el, () => this.str(v, sym));
    }
    out.text = this.at(el, () => this.str(el.text, sym));
    this.children(el, mac, sym, out);
    return out;
  }
  at<T>(el: El, f: () => T): T {
    try { return f(); } catch (e: any) {
      if (e instanceof SourceError && e.src) throw e;
      if (e instanceof RangeError) throw new SourceError('Macros or expressions are nested too deeply (endless recursion?)', el.src);
      throw new SourceError(e.message, el.src);
    }
  }
  children(el: El, mac: Macros, sym: Table, out: El) { for (const c of el.children) this.at(c, () => this.node(c, mac, sym, out)); }

  req(el: El, a: string): string {
    if (el.attrs[a] === undefined) throw new Error(`<${el.tag}> needs the attribute "${a}"`);
    return el.attrs[a];
  }
  node(c: El, mac: Macros, sym: Table, out: El): void {
    if (++this.count > 500000) throw new Error('The xacro produces too many elements (endless recursion?)');
    if (!c.tag.startsWith('xacro:')) { out.children.push(this.element(c, mac, sym)); return; }
    switch (c.tag.slice(6)) {
      case 'property': return this.property(c, sym);
      case 'arg': {
        const n = this.str(this.req(c, 'name'), sym), d = this.req(c, 'default');
        let def = '';
        if (!this.args.has(n)) this.args.set(n, def = this.str(d, sym));
        else try { def = this.str(d, sym); } catch { def = d; this.unsupported = false; }
        if (!this.argInfo.some(a => a.name === n)) this.argInfo.push({ name: n, default: def, value: this.args.get(n)!, src: c.src });
        return;
      }
      case 'macro': return this.macro(c, mac);
      case 'include': return this.include(c, mac, sym, out);
      case 'if': case 'unless': {
        const v = this.req(c, 'value');
        if (bool(this.text(v, sym), v) === (c.tag === 'xacro:if')) { out.text += this.str(c.text, sym); this.children(c, mac, sym, out); }
        return;
      }
      case 'insert_block': {
        const n = this.str(this.req(c, 'name'), sym);
        const key = sym.has('**' + n) ? '**' + n : sym.has('*' + n) ? '*' + n : '';
        if (!key) throw new Error(`Undefined block "${n}"`);
        const b: Block = sym.get(key);
        out.text += b.evaluated ? b.text : this.str(b.text, sym);
        if (b.evaluated) out.children.push(...b.els);
        else for (const e of b.els) this.at(e, () => this.node(e, mac, sym, out));
        return;
      }
      case 'element': {
        const n = this.str(this.req(c, 'xacro:name'), sym);
        out.children.push(this.element(c, mac, sym, n));
        return;
      }
      case 'attribute': {
        const n = this.str(this.req(c, 'name'), sym);
        out.attrs[n] = this.str(this.req(c, 'value'), sym);
        out.attrLines = { ...out.attrLines, [n]: c.src.line };
        return;
      }
      default: return this.call(c, mac, sym, out);
    }
  }
  property(c: El, sym: Table) {
    const a = c.attrs, name = this.str(this.req(c, 'name'), sym);
    if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error(`Property names must be valid python identifiers: ${name}`);
    if (name.startsWith('__')) throw new Error(`Property names must not start with a double underscore: ${name}`);
    const remove = bool(this.text(a.remove ?? 'false', sym), a.remove);
    if (+(a.value !== undefined) + +(a.default !== undefined) + +remove > 1) throw new Error(`Property "${name}": value, default and remove cannot be combined`);
    if (remove && sym.has(name)) return sym.remove(name);
    let value: Val = a.value;
    if (a.default !== undefined) { if (sym.has(name)) return; value = a.default; }
    let key = name;
    if (value === undefined) { key = '**' + name; value = { els: c.children, evaluated: false, text: c.text } as Block; }
    let lazy = bool(this.text(a.lazy_eval ?? 'true', sym), a.lazy_eval), target = sym;
    if (a.scope === 'global') { target = sym.top(); lazy = false; }
    else if (a.scope === 'parent') {
      if (!sym.parent) { this.warnings.push({ message: `${name}: there is no parent scope here`, src: c.src }); return; }
      target = sym.parent; lazy = false;
      if (!sym.ns) while (target.ns && target.parent) target = target.parent;
    }
    if (!lazy && typeof value === 'string') value = this.text(value, sym);
    if (target.px.globals.has(name)) this.warnings.push({ message: `Property "${name}" hides a built-in name`, src: c.src });
    target.set(key, value, lazy);
  }
  macro(c: El, mac: Macros) {
    const name = this.req(c, 'name').replace(/^xacro:/, '');
    if (name === 'call' || name.includes('.')) throw new Error(`Invalid macro name "${name}"`);
    const m: Macro = { name, body: c, params: [], defaults: new Map(), file: this.file };
    let s = c.attrs.params ?? '';
    while (s.trim()) {
      const r = MACRO_ARG.exec(s);
      if (r) { m.params.push(r[1]); m.defaults.set(r[1], { fwd: !!r[2], def: r[3] || undefined }); s = r[4]; }
      else { const [h] = s.trim().split(/\s+/); m.params.push(h); s = s.trim().slice(h.length); }
    }
    mac.m.set(name, m);
  }
  include(c: El, mac: Macros, sym: Table, out: El) {
    const f = this.abs(this.str(this.req(c, 'filename'), sym));
    if (c.attrs.ns) {
      const ns = this.str(c.attrs.ns, sym), nm = new Macros(null), nt = new Table(sym, this, true);
      mac.m.set(ns, nm); sym.vals.set(ns, nt);
      mac = nm; sym = nt;
    }
    let files = [f];
    if (/[*?[]/.test(f)) {
      const re = new RegExp('^' + path.basename(f).replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      files = this.host.list(path.dirname(f)).filter(n => re.test(n)).sort().map(n => path.join(path.dirname(f), n));
      if (!files.length) this.warnings.push({ message: `Include "${f}" matched no files`, src: c.src });
    }
    for (const file of files) {
      if (!this.host.exists(file)) {
        if (c.attrs.optional && bool(c.attrs.optional, c.attrs.optional)) continue;
        this.files.push(file);
        throw new Error(`Included file not found: ${file}`);
      }
      if (this.stack.length > 100) throw new Error(`Files include each other in a loop: ${path.basename(file)}`);
      this.stack.push(path.normalize(file));
      try {
        const root = this.load(this.file);
        for (const [k, v] of Object.entries(root.attrs)) if (k.startsWith('xmlns:') && k !== 'xmlns:xacro') out.attrs[k] ??= v;
        this.children(root, mac, sym, out);
      } finally { this.stack.pop(); }
    }
  }
  call(c: El, mac: Macros, sym: Table, out: El) {
    let full = c.tag.slice(6);
    const attrs = { ...c.attrs };
    if (full === 'call') { full = this.str(this.req(c, 'macro'), sym); delete attrs.macro; }
    let m = mac.get(full), ms = mac, ss = sym;
    if (!m && full.includes('.')) {
      const parts = full.split('.'), last = parts.pop()!;
      for (const p of parts) {
        const n = ms.get(p);
        if (!(n instanceof Macros)) throw new Error(`Unknown macro <${c.tag}>`);
        ms = n; ss = ss.get(p);
      }
      m = ms.get(last);
    }
    if (!m || m instanceof Macros) throw new Error(`Unknown macro <xacro:${full}>`);
    const scope = new Table(ss, this), left = new Set(m.params);
    for (const [k, v] of Object.entries(attrs)) {
      if (!left.delete(k)) throw new Error(`Macro "${m.name}" has no parameter "${k}"`);
      scope.set(k, this.text(v, sym), false);
    }
    const holder: El = { tag: '', attrs: {}, attrLines: {}, children: [], text: '', src: c.src };
    this.children(c, mac, sym, holder);
    const blocks = holder.children;
    for (const p of m.params) {
      if (!left.has(p)) continue;
      if (p[0] === '*') {
        const b = blocks.shift();
        if (!b) throw new Error(`Macro "${m.name}" needs a block for "${p}"`);
        scope.vals.set(p, (p.startsWith('**') ? { els: b.children, evaluated: true, text: b.text } : { els: [b], evaluated: true, text: '' }) as Block);
        left.delete(p);
      }
    }
    if (blocks.length) throw new Error(`Macro "${m.name}" does not use the block <${blocks[0].tag}>`);
    for (const p of [...left]) {
      const d = m.defaults.get(p);
      if (!d || (!d.fwd && d.def === undefined)) continue;
      if (d.fwd && sym.has(p)) scope.set(p, sym.get(p), false);
      else if (d.def !== undefined) scope.set(p, this.text(d.def, sym), false);
      else throw new Error(`Undefined property to forward: ${p}`);
      left.delete(p);
    }
    if (left.size) throw new Error(`Macro "${m.name}" is missing: ${[...left].join(', ')}`);
    this.calls.push(c.src);
    try { out.text += this.str(m.body.text, scope); this.children(m.body, new Macros(ms), scope, out); }
    finally { this.calls.pop(); }
  }
}

export function processXacro(file: string, host: Host, args: Record<string, string> = {}): XacroResult {
  const p = new Processor(host, args);
  p.stack.push(file);
  try {
    const doc = p.load(file);
    const root = p.at(doc, () => p.element(doc, new Macros(null), new Table(null, p)));
    return { root, args: p.argInfo, files: [...new Set(p.files)], warnings: p.warnings, docs: p.parsed };
  } catch (e: any) {
    // Let callers keep watching the files involved, so fixing any of them refreshes the preview.
    e.files = [...new Set(p.files)];
    e.args = p.argInfo;
    e.unsupported = p.unsupported;
    throw e;
  }
}
