/** Finds ROS packages by scanning for package.xml. Works on plain folders; sourced ROS environments are only a bonus. */
import * as fs from 'fs';
import * as path from 'path';
import type { Host } from './xacro';

const SKIP = new Set(['node_modules', 'build', 'install', 'log', '__pycache__', 'venv', 'site-packages']);
export class PackageIndex {
  private byRoot = new Map<string, Map<string, string>>();
  constructor(public roots: string[]) {}
  reset() { this.byRoot.clear(); }
  private scan(root: string): Map<string, string> {
    let m = this.byRoot.get(root);
    if (m) return m;
    this.byRoot.set(root, m = new Map());
    const seen = new Set<string>();
    let budget = 20000;
    const walk = (d: string, depth: number) => {
      if (depth > 8 || --budget < 0) return;
      let es: fs.Dirent[];
      try { const real = fs.realpathSync(d); if (seen.has(real)) return; seen.add(real); es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      if (es.some(e => e.name === 'COLCON_IGNORE') && depth) return;
      if (es.some(e => e.name === 'package.xml')) {
        const n = pkgName(d);
        if (n && !m!.has(n)) m!.set(n, d);
      }
      for (const e of es) if ((e.isDirectory() || e.isSymbolicLink()) && e.name[0] !== '.' && !SKIP.has(e.name)) walk(path.join(d, e.name), depth + 1);
    };
    walk(root, 0);
    return m;
  }
  find(name: string, from: string): string | undefined {
    // 1. the package the file itself lives in, and the source folder around it
    let src: string | undefined;
    for (let d = path.dirname(from); ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, 'package.xml')) && pkgName(d) === name) return d;
      if (path.basename(d) === 'src' && !src) src = d;
      if (path.basename(d) === name && fs.existsSync(d)) return d;
      if (d === path.dirname(d)) break;
    }
    for (const r of [...this.roots, ...(src ? [src] : [])]) { const p = this.scan(r).get(name); if (p) return p; }
    // 2. installed packages
    const prefixes = (process.env.AMENT_PREFIX_PATH ?? '').split(':').filter(Boolean);
    try { prefixes.push(...fs.readdirSync('/opt/ros').map(d => `/opt/ros/${d}`)); } catch { /* no ROS installed */ }
    for (const p of prefixes) { const d = path.join(p, 'share', name); if (fs.existsSync(d)) return d; }
    for (const p of (process.env.ROS_PACKAGE_PATH ?? '').split(':').filter(Boolean)) { const d = this.scan(p).get(name); if (d) return d; }
    return undefined;
  }
}
const pkgName = (d: string) => { try { return /<name>\s*([^<\s]+)\s*<\/name>/.exec(fs.readFileSync(path.join(d, 'package.xml'), 'utf8'))?.[1]; } catch { return undefined; } };

export function nodeHost(roots: string[], overlay?: (f: string) => string | undefined, index = new PackageIndex(roots)): Host {
  return {
    read: f => overlay?.(f) ?? fs.readFileSync(f, 'utf8'),
    exists: f => fs.existsSync(f),
    list: d => { try { return fs.readdirSync(d); } catch { return []; } },
    findPackage: (n, from) => index.find(n, from),
  };
}

/** For a fragment like links.xacro, find the top-level file(s) that include it. */
export function findRoots(file: string, read: (f: string) => string): string[] {
  let top = path.dirname(file);
  for (let d = top, i = 0; i < 6; i++, d = path.dirname(d)) if (fs.existsSync(path.join(d, 'package.xml'))) { top = d; break; }
  const files: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 5 || files.length > 500) return;
    let es: fs.Dirent[] = [];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isDirectory()) { if (e.name[0] !== '.' && !SKIP.has(e.name)) walk(path.join(d, e.name), depth + 1); }
      else if (/\.(xacro|urdf)$/.test(e.name)) files.push(path.join(d, e.name));
    }
  };
  walk(top, 0);
  const inc = new Map<string, string[]>();
  for (const f of files) {
    let t = ''; try { t = read(f).replace(/<!--[\s\S]*?-->/g, ''); } catch { /* unreadable */ }
    inc.set(f, [...t.matchAll(/<xacro:include[^>]*?filename\s*=\s*["']([^"']+)["']/g)].map(m => m[1]));
  }
  const parents = (f: string) => files.filter(p => p !== f && inc.get(p)!.some(i => {
    const tail = i.replace(/^.*(\$\([^)]*\)|\$\{[^}]*\})\/?/, '');
    return tail === i ? path.resolve(path.dirname(p), i) === f : tail !== '' && f.endsWith(path.sep + tail);
  }));
  const seen = new Set([file]), roots: string[] = [];
  for (let q = [file]; q.length;) {
    const f = q.shift()!, ps = parents(f);
    if (!ps.length && f !== file) roots.push(f);
    for (const p of ps) if (!seen.has(p)) { seen.add(p); q.push(p); }
  }
  return roots;
}
