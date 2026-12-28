/** Turns an expanded URDF tree into a plain model for the viewer and checks it for mistakes. */
import * as fs from 'fs';
import * as path from 'path';
import type { El, Src } from './xml';
import type { ArgInfo, Host } from './xacro';

export type V3 = [number, number, number];
export interface Pose { xyz: V3; rpy: V3 }
export interface Geom { type: 'box' | 'cylinder' | 'sphere' | 'capsule' | 'mesh' | 'none'; size?: V3; radius?: number; length?: number; scale?: V3; uri?: string; path?: string; key?: string }
export interface Mat { name?: string; color?: [number, number, number, number]; texture?: string }
export interface Shape { origin: Pose; geom: Geom; mat?: Mat; src: Src }
export interface Inertial { origin: Pose; mass: number; I: { ixx: number; ixy: number; ixz: number; iyy: number; iyz: number; izz: number }; bad?: string }
export interface Contact { [k: string]: number }
export interface Link { name: string; el: El; inertial?: Inertial; visuals: Shape[]; collisions: Shape[]; contact: Contact; extra: El[] }
export interface Joint {
  name: string; type: string; el: El; parent: string; child: string; origin: Pose; axis: V3;
  limit?: { lower: number; upper: number; effort?: number; velocity?: number };
  soft?: { lower: number; upper: number }; calibration?: { rising?: number; falling?: number };
  damping?: number; friction?: number; mimic?: { joint: string; multiplier: number; offset: number }; extra: El[];
}
export interface Sensor { name: string; type: string; link: string; pose: Pose; hfov?: number; aspect?: number; near?: number; far?: number; min?: number; max?: number; src: Src }
export type Severity = 'error' | 'warning' | 'info';
export interface Diag { severity: Severity; message: string; src: Src }
export interface Model { name: string; file: string; root: string; links: Link[]; joints: Joint[]; sensors: Sensor[]; other: El[]; args: ArgInfo[]; diags: Diag[]; /** Meshes and textures, including missing ones */ assets: string[]; note?: string }

const TYPES = ['revolute', 'continuous', 'prismatic', 'fixed', 'floating', 'planar'];
const kid = (e: El | undefined, t: string) => e?.children.find(c => c.tag === t);
const kids = (e: El, t: string) => e.children.filter(c => c.tag === t);
export function* walk(e: El): Generator<El> { yield e; for (const c of e.children) yield* walk(c); }

export function buildModel(robot: El, file: string, host: Host, args: ArgInfo[] = []): Model {
  const diags: Diag[] = [], assets = new Set<string>();
  const say = (severity: Severity, message: string, el: El, attr?: string) => {
    const line = attr ? el.attrLines[attr] : undefined;
    const src = line ? { ...el.src, line, endLine: line } : { ...el.src, endLine: el.src.line };
    if (!diags.some(d => d.message === message && d.src.line === src.line && d.src.file === src.file)) diags.push({ severity, message, src });
  };
  const num = (el: El | undefined, a: string): number | undefined => {
    const s = el?.attrs[a];
    if (s === undefined) return undefined;
    const v = Number(s);
    if (s.trim() === '' || isNaN(v)) { say('error', `${a}="${s}" in <${el!.tag}> is not a number`, el!, a); return undefined; }
    return v;
  };
  const vec = (el: El | undefined, a: string, def: V3): V3 => {
    const s = el?.attrs[a];
    if (s === undefined) return [...def];
    const v = s.trim().split(/\s+/).map(Number);
    if (v.length !== 3 || v.some(isNaN)) { say('error', `${a}="${s}" in <${el!.tag}> must be three numbers`, el!, a); return [...def]; }
    return v as V3;
  };
  const pose = (e?: El): Pose => { const o = kid(e, 'origin'); return { xyz: vec(o, 'xyz', [0, 0, 0]), rpy: vec(o, 'rpy', [0, 0, 0]) }; };
  const resolve = (uri: string, el: El, attr: string): string | undefined => {
    const pkg = /^(?:package|model):\/\/([^/]+)\/?(.*)$/.exec(uri);
    let p: string;
    if (pkg) {
      const d = host.findPackage(pkg[1], el.src.file) ?? host.findPackage(pkg[1], file);
      if (!d) { say('error', `Package "${pkg[1]}" was not found (needed for ${uri})`, el, attr); return undefined; }
      p = path.join(d, pkg[2]);
    } else if (/^https?:/.test(uri)) { say('warning', `Web meshes are not loaded: ${uri}`, el, attr); return undefined; }
    else {
      p = uri.replace(/^file:\/\//, '');
      if (!path.isAbsolute(p)) p = path.resolve(path.dirname(file), p);
    }
    assets.add(p);
    if (!host.exists(p)) { say('error', `File not found: ${p}`, el, attr); return undefined; }
    return p;
  };

  if (robot.tag !== 'robot') say('error', `The root element should be <robot>, not <${robot.tag}>`, robot);
  const mats = new Map<string, Mat>();
  const material = (e: El): Mat => {
    const m: Mat = { name: e.attrs.name }, c = kid(e, 'color'), t = kid(e, 'texture');
    if (c) {
      const v = (c.attrs.rgba ?? '').trim().split(/\s+/).map(Number);
      if (v.length !== 4 || v.some(isNaN)) say('error', 'rgba must be four numbers', c, 'rgba');
      else { m.color = v as any; if (v.some(x => x < 0 || x > 1)) say('warning', 'rgba values should be between 0 and 1', c, 'rgba'); }
    }
    if (t?.attrs.filename) m.texture = resolve(t.attrs.filename, t, 'filename');
    return m;
  };
  for (const e of kids(robot, 'material')) if (e.attrs.name) mats.set(e.attrs.name, material(e));
  for (const l of kids(robot, 'link')) for (const v of kids(l, 'visual')) {
    const m = kid(v, 'material');
    if (m?.attrs.name && m.children.length && !mats.has(m.attrs.name)) mats.set(m.attrs.name, material(m));
  }

  const geom = (e: El, what: string): Geom => {
    const g = kid(e, 'geometry'), s = g?.children[0];
    if (!s) { say('error', `<${what}> has no geometry`, g ?? e); return { type: 'none' }; }
    const pos = (a: string) => {
      const v = num(s, a);
      if (v === undefined) { if (s.attrs[a] === undefined) say('error', `<${s.tag}> needs "${a}"`, s); return 0.01; }
      if (v <= 0) say('warning', `<${s.tag}> ${a} should be greater than zero`, s, a);
      return Math.abs(v) || 1e-6;
    };
    switch (s.tag) {
      case 'box': {
        if (!s.attrs.size) say('error', '<box> needs "size"', s);
        const v = vec(s, 'size', [0.01, 0.01, 0.01]);
        if (v.some(x => x <= 0)) say('warning', 'Box size should be greater than zero', s, 'size');
        return { type: 'box', size: v };
      }
      case 'cylinder': case 'capsule': return { type: s.tag, radius: pos('radius'), length: pos('length') };
      case 'sphere': return { type: 'sphere', radius: pos('radius') };
      case 'mesh': {
        const uri = s.attrs.filename;
        if (!uri) { say('error', '<mesh> needs "filename"', s); return { type: 'none' }; }
        const p = resolve(uri, s, 'filename');
        let key = p; try { if (p) key = `${p}?${fs.statSync(p).mtimeMs}`; } catch { /* reported above */ }
        return { type: 'mesh', uri, path: p, key, scale: vec(s, 'scale', [1, 1, 1]) };
      }
      default: say('warning', `Unknown geometry <${s.tag}>`, s); return { type: 'none' };
    }
  };

  const links: Link[] = [], byLink = new Map<string, Link>();
  for (const e of kids(robot, 'link')) {
    const name = e.attrs.name;
    if (!name) { say('error', '<link> needs a name', e); continue; }
    if (byLink.has(name)) { say('error', `Link "${name}" is defined twice (first on line ${byLink.get(name)!.el.src.line})`, e, 'name'); continue; }
    const l: Link = { name, el: e, visuals: [], collisions: [], contact: {}, extra: [] };
    for (const v of kids(e, 'visual')) {
      const me = kid(v, 'material');
      let mat: Mat | undefined;
      if (me) {
        mat = me.children.length ? material(me) : mats.get(me.attrs.name);
        if (!mat) say('warning', `Material "${me.attrs.name}" is not defined`, me, 'name');
      }
      l.visuals.push({ origin: pose(v), geom: geom(v, 'visual'), mat, src: v.src });
    }
    for (const c of kids(e, 'collision')) l.collisions.push({ origin: pose(c), geom: geom(c, 'collision'), src: c.src });
    const i = kid(e, 'inertial');
    if (i) {
      const me = kid(i, 'mass'), t = kid(i, 'inertia'), mass = num(me, 'value');
      if (mass === undefined) say('error', `Link "${name}": <inertial> has no valid mass`, me ?? i);
      if (!t) say('error', `Link "${name}": <inertial> has no <inertia>`, i);
      const v = (k: string) => { const x = num(t, k); if (t && t.attrs[k] === undefined) say('warning', `<inertia> is missing ${k}`, t); return x ?? 0; };
      const I = { ixx: v('ixx'), ixy: v('ixy'), ixz: v('ixz'), iyy: v('iyy'), iyz: v('iyz'), izz: v('izz') };
      const inr: Inertial = { origin: pose(i), mass: mass ?? 0, I };
      if (mass !== undefined && mass <= 0) say('warning', `Link "${name}": mass is ${mass}; simulators need a mass greater than zero`, me!, 'value');
      if (t) {
        inr.bad = inertiaProblem(I);
        if (inr.bad) say('warning', `Link "${name}": impossible inertia, ${inr.bad}`, t);
      }
      l.inertial = inr;
    }
    const ct = kid(e, 'contact');
    if (ct) for (const c of ct.children) { const x = num(c, 'value'); if (x !== undefined) l.contact[c.tag] = x; }
    links.push(l); byLink.set(name, l);
  }

  const joints: Joint[] = [], byJoint = new Map<string, Joint>();
  for (const e of kids(robot, 'joint')) {
    const name = e.attrs.name, type = e.attrs.type;
    if (!name) { say('error', '<joint> needs a name', e); continue; }
    if (byJoint.has(name)) { say('error', `Joint "${name}" is defined twice (first on line ${byJoint.get(name)!.el.src.line})`, e, 'name'); continue; }
    if (!TYPES.includes(type)) say('error', `Joint "${name}": unknown type "${type ?? ''}"`, e, 'type');
    const pe = kid(e, 'parent'), ce = kid(e, 'child');
    const parent = pe?.attrs.link ?? '', child = ce?.attrs.link ?? '';
    if (!parent) say('error', `Joint "${name}" has no parent link`, pe ?? e);
    else if (!byLink.has(parent)) say('error', `Joint "${name}": parent link "${parent}" does not exist`, pe!, 'link');
    if (!child) say('error', `Joint "${name}" has no child link`, ce ?? e);
    else if (!byLink.has(child)) say('error', `Joint "${name}": child link "${child}" does not exist`, ce!, 'link');
    const ax = kid(e, 'axis'), moving = ['revolute', 'continuous', 'prismatic', 'planar'].includes(type);
    let axis = vec(ax, 'xyz', [1, 0, 0]);
    const n = Math.hypot(...axis);
    if (n < 1e-9) { if (moving) say('error', `Joint "${name}": the axis is zero`, ax!, 'xyz'); axis = [1, 0, 0]; }
    else { if (moving && Math.abs(n - 1) > 1e-3) say('warning', `Joint "${name}": the axis is not a unit vector (length ${n.toFixed(3)})`, ax!, 'xyz'); axis = axis.map(x => x / n) as V3; }
    const j: Joint = { name, type, el: e, parent, child, origin: pose(e), axis, extra: [] };
    const le = kid(e, 'limit');
    if (le) {
      const lower = num(le, 'lower') ?? 0, upper = num(le, 'upper') ?? 0;
      j.limit = { lower, upper, effort: num(le, 'effort'), velocity: num(le, 'velocity') };
      if (type === 'revolute' || type === 'prismatic') {
        if (lower > upper) say('error', `Joint "${name}": lower limit ${lower} is above upper limit ${upper}`, le);
        else if (lower === upper) say('warning', `Joint "${name}" cannot move: both limits are ${lower}`, le);
        const big = Math.max(Math.abs(lower), Math.abs(upper));
        if (type === 'revolute' && big > 12.6 && big <= 720) say('warning', `Joint "${name}": limits look like degrees, URDF uses radians`, le);
      }
      if (moving) for (const k of ['effort', 'velocity'] as const) {
        const v = j.limit[k];
        if (v === undefined) say('warning', `Joint "${name}": <limit> has no ${k}`, le);
        else if (v < 0) say('error', `Joint "${name}": ${k} limit is negative`, le, k);
        else if (v === 0) say('warning', `Joint "${name}": ${k} limit is zero, so it cannot move in simulation`, le, k);
      }
    } else if (type === 'revolute' || type === 'prismatic') say('error', `Joint "${name}" is ${type} and needs a <limit>`, e);
    const d = kid(e, 'dynamics');
    if (d) {
      j.damping = num(d, 'damping'); j.friction = num(d, 'friction');
      if ((j.damping ?? 0) < 0) say('error', `Joint "${name}": damping is negative`, d, 'damping');
      if ((j.friction ?? 0) < 0) say('error', `Joint "${name}": friction is negative`, d, 'friction');
    }
    const s = kid(e, 'safety_controller');
    if (s) {
      j.soft = { lower: num(s, 'soft_lower_limit') ?? 0, upper: num(s, 'soft_upper_limit') ?? 0 };
      if (j.limit && (j.soft.lower < j.limit.lower || j.soft.upper > j.limit.upper)) say('warning', `Joint "${name}": soft limits go beyond the hard limits`, s);
    }
    const c = kid(e, 'calibration');
    if (c) j.calibration = { rising: num(c, 'rising'), falling: num(c, 'falling') };
    const m = kid(e, 'mimic');
    if (m) j.mimic = { joint: m.attrs.joint ?? '', multiplier: num(m, 'multiplier') ?? 1, offset: num(m, 'offset') ?? 0 };
    joints.push(j); byJoint.set(name, j);
  }
  for (const j of joints) if (j.mimic) {
    const me = kid(j.el, 'mimic')!;
    if (!byJoint.has(j.mimic.joint)) { say('error', `Joint "${j.name}" mimics "${j.mimic.joint}", which does not exist`, me, 'joint'); j.mimic = undefined; continue; }
    const seen = new Set([j.name]);
    for (let k: Joint | undefined = byJoint.get(j.mimic.joint); k; k = k.mimic && byJoint.get(k.mimic.joint)) {
      if (seen.has(k.name)) { say('error', `Joint "${j.name}": mimic joints form a loop`, me); j.mimic = undefined; break; }
      seen.add(k.name);
    }
  }

  // Tree checks. Joints that would break the tree are dropped from the picture but still reported.
  const parentOf = new Map<string, Joint>();
  const tree = joints.filter(j => {
    if (!byLink.has(j.parent) || !byLink.has(j.child)) return false;
    const p = parentOf.get(j.child);
    if (p) { say('error', `Link "${j.child}" has two parents: joints "${p.name}" and "${j.name}"`, j.el); return false; }
    for (let l: string | undefined = j.parent; l; l = parentOf.get(l)?.parent) if (l === j.child) { say('error', `Joint "${j.name}" makes a loop in the robot tree`, j.el); return false; }
    parentOf.set(j.child, j);
    return true;
  });
  const roots = links.filter(l => !parentOf.has(l.name));
  if (!links.length) say('warning', 'This file produces no links', robot);
  for (const r of roots.slice(1)) say('error', `Link "${r.name}" is not connected to "${roots[0].name}" by any joint`, r.el, 'name');
  for (const j of tree) if (j.type !== 'fixed' && !byLink.get(j.child)!.inertial && ['revolute', 'continuous', 'prismatic'].includes(j.type))
    say('info', `Link "${j.child}" moves but has no <inertial>; simulators may ignore or reject it`, byLink.get(j.child)!.el, 'name');

  // Simulator and control extras
  const sensors: Sensor[] = [], other: El[] = [];
  const tnum = (e: El | undefined): number | undefined => { const v = e && e.text.trim() !== '' ? Number(e.text) : NaN; return isNaN(v) ? undefined : v; };
  const deep = (e: El, ...p: string[]) => p.reduce<El | undefined>((x, t) => kid(x, t), e);
  const CONTACT: Record<string, string> = { mu1: 'mu1', mu2: 'mu2', kp: 'kp', kd: 'kd', minDepth: 'minDepth', maxVel: 'maxVel', mu: 'mu1' };
  for (const e of robot.children) {
    if (['link', 'joint', 'material'].includes(e.tag)) continue;
    if (e.tag === 'gazebo' && e.attrs.reference) {
      const ref = e.attrs.reference, l = byLink.get(ref), j = byJoint.get(ref);
      if (!l && !j) { say('warning', `<gazebo> refers to "${ref}", which does not exist`, e, 'reference'); other.push(e); continue; }
      (l ?? j)!.extra.push(e);
      if (!l) continue;
      for (const c of walk(e)) {
        const k = CONTACT[c.tag], v = k && tnum(c);
        if (k && v !== undefined && v !== '') { l.contact[k] = v as number; if ((v as number) < 0) say('error', `Contact value ${c.tag} is negative`, c); }
        else if (k && c.attrs.value !== undefined) { const x = num(c, 'value'); if (x !== undefined) l.contact[k] = x; }
      }
      for (const s of [...walk(e)].filter(c => c.tag === 'sensor')) {
        const p = (kid(s, 'pose')?.text ?? '').trim().split(/\s+/).map(Number);
        const cam = kid(s, 'camera'), ray = kid(s, 'ray') ?? kid(s, 'lidar') ?? kid(s, 'gpu_ray');
        const w = tnum(deep(s, 'camera', 'image', 'width')), h = tnum(deep(s, 'camera', 'image', 'height'));
        sensors.push({
          name: s.attrs.name ?? s.tag, type: s.attrs.type ?? '', link: ref, src: s.src,
          pose: p.length === 6 && !p.some(isNaN) ? { xyz: p.slice(0, 3) as V3, rpy: p.slice(3) as V3 } : { xyz: [0, 0, 0], rpy: [0, 0, 0] },
          hfov: tnum(kid(cam, 'horizontal_fov')), aspect: w && h ? w / h : undefined,
          near: tnum(deep(s, 'camera', 'clip', 'near')) ?? tnum(kid(kid(ray, 'range'), 'min')), far: tnum(deep(s, 'camera', 'clip', 'far')) ?? tnum(kid(kid(ray, 'range'), 'max')),
          min: tnum(kid(kid(kid(ray, 'scan'), 'horizontal'), 'min_angle')), max: tnum(kid(kid(kid(ray, 'scan'), 'horizontal'), 'max_angle')),
        });
      }
      continue;
    }
    other.push(e);
    if (e.tag === 'ros2_control' || e.tag === 'transmission') for (const c of kids(e, 'joint')) {
      const j = byJoint.get(c.attrs.name);
      if (j) j.extra.push(e.tag === 'transmission' ? e : c);
      else say('warning', `<${e.tag}> uses joint "${c.attrs.name ?? ''}", which does not exist`, c, 'name');
    }
  }
  return { name: robot.attrs.name ?? '', file, root: roots[0]?.name ?? '', links, joints: tree, sensors, other, args, diags, assets: [...assets] };
}

/** Principal moments must be positive and satisfy the triangle inequality. */
export function inertiaProblem(I: Inertial['I']): string | undefined {
  const { ixx: a, ixy: d, ixz: f, iyy: b, iyz: e, izz: c } = I;
  if (![a, b, c, d, e, f].some(x => x !== 0)) return 'all values are zero';
  if (a <= 0 || b <= 0 || c <= 0) return 'ixx, iyy and izz must be greater than zero';
  const q = (a + b + c) / 3, p1 = d * d + e * e + f * f;
  const p = Math.sqrt(((a - q) ** 2 + (b - q) ** 2 + (c - q) ** 2 + 2 * p1) / 6);
  let ev = [q, q, q];
  if (p > 1e-300) {
    const A = (a - q) / p, B = (b - q) / p, C = (c - q) / p, D = d / p, E = e / p, F = f / p;
    const r = Math.max(-1, Math.min(1, (A * (B * C - E * E) - D * (D * C - E * F) + F * (D * E - B * F)) / 2));
    const t = Math.acos(r) / 3, x = q + 2 * p * Math.cos(t), z = q + 2 * p * Math.cos(t + 2 * Math.PI / 3);
    ev = [x, 3 * q - x - z, z];
  }
  if (ev[2] <= 0) return 'the matrix is not positive definite (products of inertia are too large)';
  if (ev[1] + ev[2] < ev[0] * (1 - 1e-3)) return 'one principal moment is larger than the other two together';
  return undefined;
}
