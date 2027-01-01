import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ViewHelper } from 'three/examples/jsm/helpers/ViewHelper.js';
import { MeshBVH } from 'three-mesh-bvh';
import { SoftRenderer } from './soft';
import { combine, inertiaOf, meshSolid, mismatch, primitiveSolid, Solid, Tensor, TOLERANCE, transform } from '../inertia';
import type { Geom, Inertial, Joint, Link, Mat, Model, Pose, Shape } from '../urdf';

export type Layer = 'visual' | 'collision' | 'com' | 'inertia' | 'frames' | 'axes' | 'labels' | 'sensors' | 'grid';
export type ColorMode = 'none' | 'mass' | 'damping' | 'friction' | 'effort' | 'velocity' | 'mu1' | 'mu2';
export type ReadFile = (path: string) => Promise<ArrayBuffer | null>;

interface JointNode { j: Joint; motion: THREE.Group; marker: THREE.Group; needle?: THREE.Object3D; origin: THREE.Group }
interface LinkNode { l: Link; g: THREE.Group; layers: Record<'visual' | 'collision' | 'com' | 'inertia' | 'frames' | 'labels' | 'sensors', THREE.Group>; meshes: THREE.Mesh[] }

export const dofs = (j: Joint): string[] => j.type === 'fixed' || j.mimic ? [] : j.type === 'floating' ? ['x', 'y', 'z', 'roll', 'pitch', 'yaw'] : j.type === 'planar' ? ['x', 'y', 'yaw'] : [''];
const setPose = (o: THREE.Object3D, p: Pose) => { o.position.set(...p.xyz); o.quaternion.setFromEuler(new THREE.Euler(...p.rpy, 'ZYX')); };
const overlay = (color: THREE.ColorRepresentation, opacity = 1, extra: THREE.MeshBasicMaterialParameters = {}) =>
  new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthTest: false, depthWrite: false, ...extra });
const srgb = (c: number[]) => new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
const dirname = (p: string) => p.slice(0, p.lastIndexOf('/') + 1);
const normalize = (p: string) => { const o: string[] = []; for (const s of p.split('/')) if (s === '..') o.pop(); else if (s !== '.') o.push(s); return o.join('/'); };

export class Viewer {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(45, 1, 0.001, 1000);
  /** What draws the 3D view: the graphics card, this computer's processor, or nothing if neither works. */
  mode: 'gpu' | 'cpu' | 'none' = 'none';
  onMode: () => void = () => {};
  renderer: { domElement: HTMLCanvasElement } = { domElement: document.createElement('canvas') };
  gpu?: THREE.WebGLRenderer;
  soft?: SoftRenderer;
  /** Holds the canvas and gets the mouse events, so that the canvas can be exchanged. */
  private surface = document.createElement('div');
  controls: OrbitControls;
  robot = new THREE.Group();
  layers: Record<Layer, boolean> = { visual: true, collision: false, com: false, inertia: false, frames: false, axes: false, labels: false, sensors: false, grid: true };
  inertiaShape: 'box' | 'ellipsoid' = 'box';
  colorMode: ColorMode = 'none';
  markerScale = 1;
  q = new Map<string, number[]>();
  links = new Map<string, LinkNode>();
  joints = new Map<string, JointNode>();
  model?: Model;
  selected?: string;
  highlighted = new Set<string>();
  size = 1;
  pending = 0;
  failed: string[] = [];
  onPick: (link: string | undefined) => void = () => {};
  onLoaded: () => void = () => {};
  onChange: () => void = () => {};
  /** Self-collision check between collision shapes (geometry only). */
  checking = false;
  ignored = new Set<string>();
  hits: [string, string][] = [];
  /** Links that are not drawn. Only the view changes: masses and the collision check still count them. */
  hidden = new Set<string>();
  /** Also check the shapes of one link, and of links fixed together, against each other. */
  inside = false;
  innerHits: InnerHit[] = [];
  /** Links joined by a joint whose shapes already overlap with all joints at zero: that overlap is not reported. */
  atRest: [string, string][] = [];
  private rest?: { skip: Set<string>; inner?: InnerHit[] };
  checkMs = 0;
  onCheck: () => void = () => {};
  /** The robot as it was when comparing started. */
  before?: Model;
  private ghost = new THREE.Group();
  private ghostLinks = new Map<string, { g: THREE.Group; sig: string; shapes: THREE.Group }>();
  private ghostJoints: { j: Joint; motion: THREE.Group }[] = [];
  private ghostGen = 0;
  private gizmo: ViewHelper;
  private checkQueued = false;
  private gen = 0;
  private dirty = true;
  private fitted = false;
  private cache = new Map<string, Promise<THREE.Object3D>>();
  private textures = new Map<string, Promise<THREE.Texture | null>>();
  private grid = new THREE.Group();
  private total = new THREE.Group();

  constructor(public host: HTMLElement, private read: ReadFile) {
    this.surface.className = 'surface'; host.appendChild(this.surface);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(1.5, -1.5, 1);
    this.controls = new OrbitControls(this.camera, this.surface);
    this.controls.addEventListener('change', () => this.touch());
    this.gizmo = new ViewHelper(this.camera, this.surface); this.gizmo.setLabels('X', 'Y', 'Z');
    const sun = new THREE.DirectionalLight(0xffffff, 1.25); sun.position.set(2, -3, 5);
    const back = new THREE.DirectionalLight(0xffffff, 0.5); back.position.set(-3, 2, 1);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x777788, 0.35), sun, back, this.robot, this.ghost, this.grid, this.total);
    if (!this.useGpu()) this.useCpu();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    let down: [number, number] | undefined;
    const el = this.surface;
    el.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    el.addEventListener('pointerup', e => { if (down && e.button === 0 && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) this.pick(e); down = undefined; });
    const loop = () => { requestAnimationFrame(loop); if (this.dirty) { this.dirty = false; this.draw(); } else this.guard(() => this.soft?.refine(12)); };
    loop();
  }
  touch() { this.dirty = true; }
  /** Tries the graphics card. If there is none, everything stays as it is. */
  useGpu(): boolean {
    let r: THREE.WebGLRenderer;
    try { r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); } catch { return false; }
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    const light = () => { const pm = new THREE.PMREMGenerator(r); this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; this.scene.environmentIntensity = 0.55; pm.dispose(); };
    // After a driver crash the browser often gives the card back at once. If not, go on without it.
    let timer = 0;
    r.domElement.addEventListener('webglcontextlost', () => { if (this.gpu === r) timer = window.setTimeout(() => { if (this.gpu === r) this.useCpu(); }, 1500); });
    r.domElement.addEventListener('webglcontextrestored', () => { clearTimeout(timer); if (this.gpu === r) { light(); this.touch(); } });
    light(); this.swap('gpu', r, r); return true;
  }
  useCpu() {
    try { const s = new SoftRenderer(); this.swap('cpu', s, undefined, s); }
    catch { this.swap('none', { domElement: document.createElement('canvas') }); }
  }
  private swap(mode: Viewer['mode'], r: { domElement: HTMLCanvasElement }, gpu?: THREE.WebGLRenderer, soft?: SoftRenderer) {
    const old = this.gpu;
    this.mode = mode; this.renderer = r; this.gpu = gpu; this.soft = soft;
    this.surface.replaceChildren(r.domElement); old?.dispose(); this.resize(); this.onMode();
  }
  /** An error while drawing must not stop the rest of the preview. */
  private guard(f: () => void) { try { f(); } catch (e) { console.warn('CPU drawing failed', e); this.swap('none', { domElement: document.createElement('canvas') }); } }
  /** With `full`, the CPU also draws all details before this returns. */
  draw(full = false) {
    if (this.gpu) {
      this.gpu.render(this.scene, this.camera);
      this.gpu.autoClear = false; this.gizmo.render(this.gpu); this.gpu.autoClear = true;
    } else if (this.soft) this.guard(() => { if (!this.soft!.quick(this.scene, this.camera)) this.touch(); if (full) this.soft!.finish(); });
  }
  resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    (this.gpu ?? this.soft)?.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.touch();
  }

  setModel(m: Model) {
    const gen = ++this.gen;
    this.free(this.robot);
    this.model = m; this.links.clear(); this.joints.clear(); this.failed = []; this.rest = undefined; this.hits = []; this.innerHits = []; this.atRest = [];
    for (const l of m.links) {
      const mk = () => new THREE.Group();
      const n: LinkNode = { l, g: mk(), meshes: [], layers: { visual: mk(), collision: mk(), com: mk(), inertia: mk(), frames: mk(), labels: mk(), sensors: mk() } };
      n.g.name = l.name; n.g.add(...Object.values(n.layers));
      this.links.set(l.name, n);
    }
    for (const j of m.joints) {
      const origin = new THREE.Group(), motion = new THREE.Group(), marker = new THREE.Group();
      setPose(origin, j.origin);
      origin.add(marker, motion);
      motion.add(this.links.get(j.child)!.g);
      this.links.get(j.parent)!.g.add(origin);
      this.joints.set(j.name, { j, motion, marker, origin });
    }
    for (const n of this.links.values()) if (!n.g.parent) this.robot.add(n.g);
    const jobs: Promise<void>[] = [];
    for (const n of this.links.values()) {
      for (const s of n.l.visuals) jobs.push(this.shape(n, s, 'visual', gen));
      n.l.collisions.forEach((s, i) => jobs.push(this.shape(n, s, 'collision', gen, i)));
    }
    this.pending = jobs.length;
    // Keep joint positions across edits, but never outside of the new limits.
    for (const j of m.joints) { const d = dofs(j); const old = this.q.get(j.name); this.q.set(j.name, d.map((_, i) => old && old.length === d.length ? this.clamp(j, old[i]) : this.home(j))); }
    this.applyJoints(); this.measure(); this.decorate(); this.applyLayers();
    Promise.all(jobs).then(() => {
      if (gen !== this.gen) return;
      this.pending = 0;
      this.measure(); this.decorate(); this.applyLayers();
      if (!this.fitted && m.links.length) { this.fit(); this.fitted = true; }
      this.pruneCache(m); this.queueCheck();
      this.onLoaded();
    });
  }
  private pruneCache(m: Model) {
    const used = new Set([...m.links, ...(this.before?.links ?? [])].flatMap(l => [...l.visuals, ...l.collisions]).map(s => s.geom.key));
    if (this.cache.size > used.size + 50) for (const k of this.cache.keys()) if (!used.has(k)) this.cache.delete(k);
  }
  /** Dispose everything that is not shared through the mesh cache. */
  private free(g: THREE.Object3D) {
    g.traverse(o => {
      const m = o as THREE.Mesh;
      if (m.geometry && !m.geometry.userData.shared) m.geometry.dispose();
      for (const x of m.material ? [m.material].flat() : []) { if (x.userData.ownMap) (x as any).map?.dispose(); x.dispose(); }
    });
    g.clear();
  }

  // ---- shapes and meshes ----
  private async shape(n: LinkNode, s: Shape, layer: 'visual' | 'collision', gen: number, index = 0) {
    let o: THREE.Object3D | undefined, own = false;
    const g = s.geom;
    if (g.type === 'mesh') {
      if (!g.path) { if (g.uri) this.failed.push(g.uri); return; }
      try {
        o = (await this.cached(g)).clone(true);
      } catch (e: any) {
        if (gen === this.gen) { this.failed.push(`${g.path} (${e?.message ?? e})`); }
        return;
      }
      own = !!o.userData.hasMaterials;
      const w = new THREE.Group(); w.add(o); w.scale.set(...g.scale!); o = w;
    } else o = primitive(g);
    if (!o) return;
    const tex = layer === 'visual' && s.mat?.texture ? await this.texture(s.mat.texture) : null;
    if (gen !== this.gen) return;
    const c = s.mat?.color;
    o.traverse(x => {
      const m = x as THREE.Mesh;
      if (!m.isMesh) return;
      const fresh = () => layer === 'collision'
        ? new THREE.MeshStandardMaterial({ color: 0xff9f1c, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide })
        : new THREE.MeshStandardMaterial({ color: c ? srgb(c) : tex ? 0xffffff : 0xb8bcc4, map: tex, transparent: !!c && c[3] < 1, opacity: c ? c[3] : 1, roughness: 0.65, metalness: 0.1, side: THREE.DoubleSide });
      m.material = own && layer === 'visual' ? (Array.isArray(m.material) ? m.material.map(y => y.clone()) : m.material.clone()) : fresh();
      m.userData = { link: n.l.name, layer, index, mats: [m.material].flat().map((y: any) => ({ color: y.color?.clone(), map: y.map ?? null, emissive: y.emissive?.clone(), vc: y.vertexColors })) };
      n.meshes.push(m);
    });
    const p = new THREE.Group(); setPose(p, s.origin); p.add(o);
    n.layers[layer].add(p);
    this.tint(); this.touch();
  }
  private cached(g: Geom) {
    let p = this.cache.get(g.key!);
    if (!p) { p = this.load(g); this.cache.set(g.key!, p); p.catch(() => this.cache.delete(g.key!)); }
    return p;
  }
  private async load(g: Geom): Promise<THREE.Object3D> {
    const buf = await this.read(g.path!);
    if (!buf) throw new Error('cannot be read');
    const ext = g.path!.split('.').pop()!.toLowerCase(), dir = dirname(g.path!), text = () => new TextDecoder().decode(buf);
    let o: THREE.Object3D, has = false;
    // Side files (textures) are fetched first and handed over as blob URLs.
    const manager = new THREE.LoadingManager(), urls: string[] = [];
    const side = async (names: string[]) => {
      const map = new Map<string, string>();
      await Promise.all([...new Set(names)].map(async n => {
        const b = await this.read(normalize(dir + decodeURIComponent(n.replace(/^file:\/\//, '').replace(/\\/g, '/'))));
        if (b) { const u = URL.createObjectURL(new Blob([b])); urls.push(u); map.set(n.replace(/^\.\//, ''), u); }
      }));
      manager.setURLModifier(u => u.startsWith('blob:') || u.startsWith('data:') ? u : map.get(u.replace(/^\.\//, '')) ?? 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==');
    };
    if (ext === 'stl') {
      const geo = new STLLoader().parse(buf);
      if (!geo.attributes.position?.count) throw new Error('is not a valid STL file');
      geo.computeVertexNormals();
      o = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    } else if (ext === 'dae') {
      const t = text();
      await side([...t.matchAll(/<init_from>\s*([^<]+?)\s*<\/init_from>/g)].map(m => m[1]).filter(n => /\.\w{3,4}$/.test(n)));
      const r = new ColladaLoader(manager).parse(t, '');
      if (!r) throw new Error('is not a valid Collada file');
      // Like RViz, ignore the file's up-axis: URDF meshes are used in their own coordinates.
      r.scene.rotation.set(0, 0, 0);
      const drop: THREE.Object3D[] = [];
      r.scene.traverse((x: any) => { if (x.isLight || x.isCamera) drop.push(x); });
      drop.forEach(x => x.removeFromParent());
      o = r.scene; has = /<(instance_)?effect/.test(t);
    } else if (ext === 'obj') {
      const t = text(), loader = new OBJLoader(manager), lib = /^mtllib\s+(.+?)\s*$/m.exec(t)?.[1];
      const mb = lib ? await this.read(normalize(dir + lib)) : null;
      if (mb) {
        const mt = new TextDecoder().decode(mb);
        await side([...mt.matchAll(/^\s*(?:map_\w+|bump|norm|disp)\s+(?:.*\s)?(\S+)\s*$/gim)].map(m => m[1]));
        const ml = new MTLLoader(manager).parse(mt, ''); ml.preload(); loader.setMaterials(ml); has = true;
      }
      o = loader.parse(t);
    } else if (ext === 'glb' || ext === 'gltf') {
      o = (await new GLTFLoader(manager).parseAsync(ext === 'glb' ? buf : text(), '')).scene; has = true;
    } else throw new Error(`has the unsupported format .${ext}`);
    o.traverse(x => { const m = x as THREE.Mesh; if (m.geometry) m.geometry.userData.shared = true; });
    if (urls.length) setTimeout(() => urls.forEach(URL.revokeObjectURL), 20000);
    const w = new THREE.Group(); w.add(o); w.userData.hasMaterials = has;
    return w;
  }
  private texture(p: string) {
    let t = this.textures.get(p);
    if (!t) this.textures.set(p, t = this.read(p).then(async b => {
      if (!b) return null;
      const tx = new THREE.Texture(await createImageBitmap(new Blob([b]), { imageOrientation: 'flipY' }));
      tx.flipY = false; tx.colorSpace = THREE.SRGBColorSpace; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.needsUpdate = true;
      return tx;
    }).catch(() => null));
    return t;
  }

  // ---- joints ----
  home(j: Joint) { const l = j.limit; return l && (j.type === 'revolute' || j.type === 'prismatic') && l.lower <= l.upper ? Math.min(l.upper, Math.max(l.lower, 0)) : 0; }
  clamp(j: Joint, v: number) { const l = j.limit; return l && (j.type === 'revolute' || j.type === 'prismatic') && l.lower <= l.upper ? Math.min(l.upper, Math.max(l.lower, v)) : v; }
  value(name: string, depth = 0): number {
    const j = this.joints.get(name)?.j;
    if (!j) return 0;
    return j.mimic && depth < 50 ? this.value(j.mimic.joint, depth + 1) * j.mimic.multiplier + j.mimic.offset : this.q.get(name)?.[0] ?? 0;
  }
  setJoint(name: string, i: number, v: number) { const q = this.q.get(name); if (q) { q[i] = v; this.applyJoints(); this.updateTotal(); this.onChange(); } }
  applyJoints() {
    for (const { j, motion, needle } of this.joints.values()) {
      const v = this.value(j.name);
      moveJoint(motion, j, v, this.q.get(j.name) ?? []);
      if (j.type === 'prismatic') needle?.position.set(0, 0, v); else needle?.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), v);
    }
    this.robot.updateMatrixWorld(true);
    this.updateGhost(); this.queueCheck();
    this.touch();
  }
  resetJoints() { for (const { j } of this.joints.values()) this.q.set(j.name, dofs(j).map(() => this.home(j))); this.applyJoints(); this.updateTotal(); this.onChange(); }

  setPoseValues(p: Record<string, number[]>) {
    for (const { j } of this.joints.values()) { const d = dofs(j), v = p[j.name]; if (v && v.length === d.length) this.q.set(j.name, v.map(x => this.clamp(j, x))); }
    this.applyJoints(); this.updateTotal(); this.onChange();
  }

  // ---- before/after ----
  setBefore(m?: Model) {
    const gen = ++this.ghostGen;
    this.free(this.ghost); this.ghostLinks.clear(); this.ghostJoints = []; this.before = m;
    if (m) {
      for (const l of m.links) { const g = new THREE.Group(), shapes = new THREE.Group(); g.add(shapes); this.ghostLinks.set(l.name, { g, shapes, sig: looks(l) }); }
      for (const j of m.joints) { const o = new THREE.Group(), motion = new THREE.Group(); setPose(o, j.origin); o.add(motion); motion.add(this.ghostLinks.get(j.child)!.g); this.ghostLinks.get(j.parent)!.g.add(o); this.ghostJoints.push({ j, motion }); }
      for (const n of this.ghostLinks.values()) if (!n.g.parent) this.ghost.add(n.g);
      for (const l of m.links) for (const s of l.visuals) (async () => {
        const o = s.geom.type === 'mesh' ? s.geom.path ? (await this.cached(s.geom)).clone(true) : undefined : primitive(s.geom);
        if (!o || gen !== this.ghostGen) return;
        o.traverse(x => { const y = x as THREE.Mesh; if (y.isMesh) { y.material = new THREE.MeshStandardMaterial({ color: 0xffa62b, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }); y.renderOrder = 5; } });
        const p = new THREE.Group(), k = new THREE.Group(); setPose(p, s.origin); if (s.geom.scale) k.scale.set(...s.geom.scale); k.add(o); p.add(k); this.ghostLinks.get(l.name)!.shapes.add(p); this.touch();
      })().catch(() => { /* a mesh that failed to load is reported for the robot itself */ });
    }
    this.updateGhost(); this.touch();
  }
  /** Show only the links that moved, changed shape or were removed; the rest would just hide the robot. */
  ghostShown: string[] = [];
  private updateGhost() {
    this.ghostShown = [];
    if (!this.before) return;
    const js = new Map(this.ghostJoints.map(x => [x.j.name, x.j]));
    const val = (n: string, d = 0): number => { const j = js.get(n); return j?.mimic && d < 50 ? val(j.mimic.joint, d + 1) * j.mimic.multiplier + j.mimic.offset : this.q.get(n)?.[0] ?? 0; };
    for (const { j, motion } of this.ghostJoints) moveJoint(motion, j, val(j.name), this.q.get(j.name) ?? []);
    this.ghost.updateMatrixWorld(true);
    for (const [n, x] of this.ghostLinks) {
      const now = this.links.get(n), a = x.g.matrixWorld.elements, b = now?.g.matrixWorld.elements;
      x.shapes.visible = !this.hidden.has(n) && (!now || x.sig !== looks(now.l) || a.some((v, i) => Math.abs(v - b![i]) > 1e-6));
      if (x.shapes.visible) this.ghostShown.push(n);
    }
  }

  // ---- self-collision ----
  setChecking(on: boolean) { this.checking = on; this.hits = []; this.innerHits = []; if (on) this.queueCheck(); this.tint(); this.onCheck(); }
  queueCheck() {
    if (!this.checking || this.checkQueued) return;
    this.checkQueued = true;
    requestAnimationFrame(() => { this.checkQueued = false; if (this.checking) { this.check(); this.tint(); this.onCheck(); } });
  }
  setInside(on: boolean) { this.inside = on; this.queueCheck(); }
  /** Links joined by fixed joints act as one body. */
  private bodies() {
    const up = new Map<string, string>();
    for (const j of this.model!.joints) if (j.type === 'fixed') up.set(j.child, j.parent);
    return (n: string) => { let x = n; while (up.has(x)) x = up.get(x)!; return x; };
  }
  private parts(): Part[] {
    const body = this.bodies();
    this.robot.updateMatrixWorld(true);
    return [...this.links.values()].flatMap(n => n.meshes.filter(x => x.userData.layer === 'collision' && x.geometry.attributes.position?.count).map(x => {
      if (!x.geometry.boundingBox) x.geometry.computeBoundingBox();
      return { link: n.l.name, index: x.userData.index as number, body: body(n.l.name), x, box: x.geometry.boundingBox!.clone().applyMatrix4(x.matrixWorld) };
    }));
  }
  private joined() {
    const body = this.bodies();
    return new Set(this.model!.joints.filter(j => j.type !== 'fixed').map(j => pairKey(body(j.parent), body(j.child))));
  }
  /** Neighbours overlap at their joint by design. What overlaps with all joints at zero is that design; anything else is a collision. */
  private findRest(near: Set<string>) {
    const skip = new Set<string>(), seen = new Map<string, [string, string]>();
    for (const { j, motion } of this.joints.values()) moveJoint(motion, j, this.restValue(j), dofs(j).map(() => this.home(j)));
    const parts = this.parts();
    for (const { j, motion } of this.joints.values()) moveJoint(motion, j, this.value(j.name), this.q.get(j.name) ?? []);
    for (let i = 0; i < parts.length; i++) for (let k = i + 1; k < parts.length; k++) {
      const a = parts[i], b = parts[k];
      if (a.body === b.body || !near.has(pairKey(a.body, b.body)) || !a.box.intersectsBox(b.box) || !overlaps(a.x, b.x)) continue;
      skip.add(partKey(a, b)); seen.set(pairKey(a.link, b.link), [a.link, b.link]);
    }
    this.atRest = [...seen.values()];
    this.robot.updateMatrixWorld(true);
    return { skip, inner: undefined as InnerHit[] | undefined };
  }
  private restValue(j: Joint, depth = 0): number {
    const of = j.mimic && depth < 50 ? this.joints.get(j.mimic.joint)?.j : undefined;
    return of ? this.restValue(of, depth + 1) * j.mimic!.multiplier + j.mimic!.offset : this.home(j);
  }
  /** Shapes that never move relative to each other, so this is done once per robot. */
  private findInner(): InnerHit[] {
    const parts = this.parts(), found = new Map<string, InnerHit>();
    for (let i = 0; i < parts.length; i++) for (let k = i + 1; k < parts.length; k++) {
      const a = parts[i], b = parts[k];
      // One mesh file can hold several pieces; together they are one shape.
      if (a.body !== b.body || (a.link === b.link && a.index === b.index) || !a.box.intersectsBox(b.box)) continue;
      const key = pairKey(a.link, b.link), h = found.get(key) ?? { a: a.link, b: b.link, shapes: [] };
      if (h.shapes.some(s => s[0] === a.index && s[1] === b.index) || !overlaps(a.x, b.x)) continue;
      h.shapes.push([a.index, b.index]); found.set(key, h);
    }
    return [...found.values()];
  }
  check() {
    const t = performance.now(), m = this.model;
    this.hits = []; this.innerHits = [];
    if (!m || this.pending) return; // checked again when all shapes are loaded
    const near = this.joined(), rest = this.rest ??= this.findRest(near), parts = this.parts(), done = new Set<string>();
    for (let i = 0; i < parts.length; i++) for (let k = i + 1; k < parts.length; k++) {
      const a = parts[i], b = parts[k];
      if (a.body === b.body || !a.box.intersectsBox(b.box)) continue;
      const key = pairKey(a.link, b.link);
      if (done.has(key) || this.ignored.has(key) || (near.has(pairKey(a.body, b.body)) && rest.skip.has(partKey(a, b))) || !overlaps(a.x, b.x)) continue;
      done.add(key); this.hits.push([a.link, b.link]);
    }
    if (this.inside) this.innerHits = (rest.inner ??= this.findInner()).filter(h => !this.ignored.has(pairKey(h.a, h.b)));
    this.checkMs = performance.now() - t;
  }

  // ---- overlays ----
  bounds(only?: Set<string>): THREE.Box3 {
    const nodes = [...this.links.values()].filter(n => !only || only.has(n.l.name));
    const b = new THREE.Box3();
    this.robot.updateMatrixWorld(true);
    for (const n of nodes) for (const m of n.meshes) if (m.userData.layer === 'visual') b.expandByObject(m);
    if (b.isEmpty()) for (const n of nodes) { for (const m of n.meshes) b.expandByObject(m); b.expandByPoint(n.g.getWorldPosition(new THREE.Vector3())); }
    return b;
  }
  measure() {
    const b = this.bounds(), s = b.isEmpty() ? 1 : b.getSize(new THREE.Vector3()).length();
    this.size = Number.isFinite(s) && s > 1e-6 ? s : 1;
    this.free(this.grid);
    const step = 10 ** Math.floor(Math.log10(this.size)), n = 20, g = new THREE.GridHelper(step * n, n, 0x8a8f98, 0x8a8f98);
    (g.material as THREE.Material).transparent = true; (g.material as THREE.Material).opacity = 0.3;
    g.rotation.x = Math.PI / 2; g.position.z = b.isEmpty() ? 0 : Math.min(0, b.min.z);
    this.grid.add(g);
  }
  decorate() {
    const u = this.size * 0.06 * this.markerScale;
    const maxMass = Math.max(1e-9, ...[...this.links.values()].map(n => n.l.inertial?.mass ?? 0));
    for (const n of this.links.values()) {
      for (const k of ['com', 'inertia', 'frames', 'labels', 'sensors'] as const) this.free(n.layers[k]);
      n.layers.frames.add(triad(u));
      const lb = label(n.l.name, u * 0.5); lb.position.set(0, 0, u * 0.45); n.layers.labels.add(lb);
      const i = n.l.inertial;
      if (i) {
        const c = new THREE.Group(); setPose(c, i.origin);
        c.add(comBall(u * 0.35 * Math.max(0.35, Math.cbrt(Math.max(0, i.mass) / maxMass)), i.mass > 0 ? 0xffd400 : 0xff3030));
        n.layers.com.add(c);
        const s = inertiaMesh(i, this.inertiaShape);
        if (s) n.layers.inertia.add(s);
      }
      for (const s of this.model!.sensors) if (s.link === n.l.name) { const g = sensorMesh(s, this.size, u); setPose(g, s.pose); n.layers.sensors.add(g); }
    }
    for (const n of this.joints.values()) { this.free(n.marker); n.needle = undefined; if (n.j.type !== 'fixed') this.jointMarker(n, u); }
    this.applyJoints(); this.updateTotal(); this.tint();
  }
  private jointMarker(n: JointNode, u: number) {
    const { j, marker } = n, col = j.mimic ? 0xc77dff : 0x00c2ff;
    marker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...j.axis));
    if (j.type === 'floating') return;
    marker.add(arrow(u * 1.7, u * 0.05, col));
    const l = j.limit, arc = (a: number, b: number, r: number, w: number, c: number, o: number) => {
      const m = new THREE.Mesh(new THREE.RingGeometry(r - w, r, 48, 1, a, Math.max(1e-3, Math.min(b - a, Math.PI * 2))), overlay(c, o, { side: THREE.DoubleSide }));
      m.renderOrder = 10; return m;
    };
    if (j.type === 'revolute' || j.type === 'continuous') {
      const [a, b] = j.type === 'revolute' && l && l.upper - l.lower < 100 ? [l.lower, l.upper] : [0, Math.PI * 2];
      marker.add(arc(a, b, u, u * 0.25, col, 0.45));
      if (j.soft && j.soft.upper > j.soft.lower) marker.add(arc(j.soft.lower, j.soft.upper, u * 0.72, u * 0.12, 0x59d98e, 0.8));
      for (const c of [j.calibration?.rising, j.calibration?.falling]) if (c !== undefined) marker.add(arc(c - 0.02, c + 0.02, u * 1.15, u * 0.4, 0xffffff, 0.9));
      const nd = new THREE.Group(), bar = new THREE.Mesh(new THREE.BoxGeometry(u * 1.1, u * 0.05, u * 0.05), overlay(0xff4d6d)); bar.position.x = u * 0.55; bar.renderOrder = 11;
      nd.add(bar); marker.add(nd); n.needle = nd;
    } else if (j.type === 'prismatic' && l) {
      const len = Math.max(1e-6, l.upper - l.lower), t = u * 0.1;
      const rail = new THREE.Mesh(new THREE.BoxGeometry(t, t, len), overlay(col, 0.45)); rail.position.z = (l.lower + l.upper) / 2; rail.renderOrder = 10;
      const nd = new THREE.Mesh(new THREE.BoxGeometry(t * 3, t * 3, t * 0.8), overlay(0xff4d6d)); nd.renderOrder = 11;
      marker.add(rail, nd); n.needle = nd;
    }
  }
  totals() {
    let m = 0; const c = new THREE.Vector3();
    for (const n of this.links.values()) if (n.l.inertial && n.l.inertial.mass > 0) {
      const p = new THREE.Vector3(...n.l.inertial.origin.xyz).applyMatrix4(n.g.matrixWorld);
      m += n.l.inertial.mass; c.addScaledVector(p, n.l.inertial.mass);
    }
    return { mass: m, com: m ? c.divideScalar(m) : undefined };
  }
  private meshSolids = new WeakMap<THREE.BufferGeometry, { s?: Solid }>();
  private checks = new WeakMap<Link, InertiaCheck>();
  /** Compares the inertia in the code with a solid body of the same shape and mass. */
  inertiaCheck(link: string): InertiaCheck | undefined {
    const n = this.links.get(link), i = n?.l.inertial;
    if (!n || !i || this.pending) return undefined;
    const old = this.checks.get(n.l); if (old) return old;
    const layer = n.l.visuals.length ? 'visual' : 'collision', shapes = n.l.visuals.length ? n.l.visuals : n.l.collisions;
    const done = (c: InertiaCheck) => { this.checks.set(n.l, c); return c; }, skip = (why: string) => done({ why });
    if (!shapes.length) return skip('this link has no shape');
    if (!(i.mass > 0)) return skip('the mass is not greater than zero');
    if (n.layers[layer].children.length < shapes.length) return skip('not every shape could be loaded');
    const parts: Solid[] = shapes.flatMap(s => s.geom.type === 'mesh' ? [] : primitiveSolid(s.geom, s.origin) ?? []), toLink = n.g.matrixWorld.clone().invert();
    for (const m of n.meshes) if (m.userData.layer === layer && m.geometry.userData.shared) {
      let c = this.meshSolids.get(m.geometry);
      if (!c) { const a = m.geometry.attributes.position, x = m.geometry.index, raw = (a as any).isInterleavedBufferAttribute || a.normalized ? undefined : a.array; this.meshSolids.set(m.geometry, c = { s: meshSolid(raw ? (v, k) => raw[v * 3 + k] : (v, k) => a.getComponent(v, k), x ? x.count : a.count, x?.array) }); }
      if (!c.s) return skip('the volume of the mesh cannot be calculated');
      if (c.s.open) return skip('the mesh has holes, so its volume is not reliable');
      parts.push(transform(c.s, toLink.clone().multiply(m.matrixWorld).elements));
    }
    const s = combine(parts);
    if (!s) return skip('the volume cannot be calculated');
    const want = inertiaOf(s, i.mass, i.origin.rpy), size = Math.cbrt(s.volume), off = Math.hypot(...s.com.map((x, k) => x - i.origin.xyz[k])), diff = mismatch(i.I, want);
    return done({ want, volume: s.volume, diff, bad: diff > TOLERANCE, comOff: off > 0.1 * size ? off : undefined, shapes: shapes.length });
  }
  updateTotal() {
    this.free(this.total);
    const { com } = this.totals();
    if (com && this.layers.com) {
      const u = this.size * 0.06 * this.markerScale, floor = this.grid.children[0]?.position.z ?? 0;
      const b = comBall(u * 0.5, 0xff2fb3); b.position.copy(com);
      const g = new THREE.BufferGeometry().setFromPoints([com, new THREE.Vector3(com.x, com.y, floor)]);
      const ln = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xff2fb3, depthTest: false, transparent: true })); ln.renderOrder = 12;
      this.total.add(b, ln);
    }
    this.touch();
  }
  applyLayers() {
    for (const n of this.links.values()) for (const [k, g] of Object.entries(n.layers)) g.visible = this.layers[k as Layer] && !this.hidden.has(n.l.name);
    for (const n of this.joints.values()) n.marker.visible = this.layers.axes && !this.hidden.has(n.j.child);
    this.grid.visible = this.layers.grid;
    this.updateGhost(); this.updateTotal(); this.touch();
  }

  /** Hides or shows links; the links attached to them are not affected. */
  setHidden(names: string[], hide: boolean) { for (const n of names) if (hide) this.hidden.add(n); else this.hidden.delete(n); this.applyLayers(); }
  hiddenNow() { return [...this.hidden].filter(n => this.links.has(n)); }
  /** A link and everything attached after it. */
  branch(link: string): string[] {
    const out = new Set([link]);
    for (const l of out) for (const j of this.model?.joints ?? []) if (j.parent === l) out.add(j.child);
    return [...out];
  }

  // ---- colour and selection ----
  metric(link: string): number | undefined {
    const l = this.links.get(link)?.l, j = this.model?.joints.find(x => x.child === link);
    switch (this.colorMode) {
      case 'mass': return l?.inertial?.mass;
      case 'damping': case 'friction': return j && j.type !== 'fixed' ? j[this.colorMode] : undefined;
      case 'effort': case 'velocity': return j && j.type !== 'fixed' ? j.limit?.[this.colorMode] : undefined;
      case 'mu1': return l?.contact.mu1 ?? l?.contact.lateral_friction;
      case 'mu2': return l?.contact.mu2;
      default: return undefined;
    }
  }
  range(): [number, number] | undefined {
    const v = [...this.links.keys()].map(k => this.metric(k)).filter((x): x is number => x !== undefined && isFinite(x));
    return v.length ? [Math.min(...v), Math.max(...v)] : undefined;
  }
  tint() {
    const r = this.range(), hit = new Set(this.checking ? this.hits.flat() : []);
    const inner = new Set(this.checking ? this.innerHits.flatMap(h => h.shapes.flatMap(([x, y]) => [`${h.a}#${x}`, `${h.b}#${y}`])) : []);
    for (const n of this.links.values()) {
      const v = this.metric(n.l.name), hot = this.selected === n.l.name || this.highlighted.has(n.l.name);
      for (const m of n.meshes) {
        const bad = hit.has(n.l.name) || (m.userData.layer === 'collision' && inner.has(`${n.l.name}#${m.userData.index}`));
        const mats = [m.material].flat() as any[];
        mats.forEach((x, i) => {
          const o = m.userData.mats[i];
          const on = this.colorMode !== 'none' && m.userData.layer === 'visual';
          if (x.color && o.color) x.color.copy(on ? (v === undefined || !r ? new THREE.Color(0x5b5f66) : ramp(r[1] > r[0] ? (v - r[0]) / (r[1] - r[0]) : 0.5)) : o.color);
          const map = on || bad ? null : o.map, vc = on ? false : o.vc;
          if (x.map !== map || x.vertexColors !== vc) { x.map = map; x.vertexColors = vc; x.needsUpdate = true; }
          if (bad && x.color) x.color.set(0xe5342b);
          if (x.emissive && o.emissive) { if (hot && !bad && x.color) { x.color.lerp(new THREE.Color(0x2f7fe8), 0.65); x.emissive.set(0x0a2a5c); } else if (hot) x.emissive.set(0x5a1030); else x.emissive.copy(o.emissive); }
        });
      }
    }
    this.touch();
  }
  select(link?: string, others: string[] = []) { this.selected = link; this.highlighted = new Set(others); this.tint(); }
  private pick(e: PointerEvent) {
    const b = this.surface.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2), this.camera);
    const layer = this.layers.visual ? 'visual' : 'collision';
    if (!this.layers[layer]) return;
    const hit = rc.intersectObjects([...this.links.values()].flatMap(n => this.hidden.has(n.l.name) ? [] : n.meshes.filter(m => m.userData.layer === layer)), false)[0];
    this.onPick(hit?.object.userData.link);
  }
  /** Fits the visible links, or one link, in view. */
  fit(dir?: THREE.Vector3, link?: string) {
    const b = this.bounds(new Set(link ? [link] : [...this.links.keys()].filter(n => !this.hidden.has(n))));
    if (b.isEmpty()) return;
    const s = b.getBoundingSphere(new THREE.Sphere()), r = Math.max(s.radius, link ? this.size * 0.02 : 1e-4);
    const d = dir ?? this.camera.position.clone().sub(this.controls.target).normalize();
    const half = THREE.MathUtils.degToRad(this.camera.fov / 2), dist = r / Math.sin(Math.min(half, Math.atan(Math.tan(half) * this.camera.aspect))) * 1.05;
    this.controls.target.copy(s.center);
    this.camera.position.copy(s.center).addScaledVector(d, dist);
    this.camera.near = r / 500; this.camera.far = r * 500; this.camera.updateProjectionMatrix();
    this.controls.update(); this.touch();
  }
  relPose(base: string, target: string) {
    const a = this.links.get(base)?.g, b = this.links.get(target)?.g;
    if (!a || !b) return undefined;
    const m = a.matrixWorld.clone().invert().multiply(b.matrixWorld), p = new THREE.Vector3(), q = new THREE.Quaternion();
    m.decompose(p, q, new THREE.Vector3());
    const e = new THREE.Euler().setFromQuaternion(q, 'ZYX');
    return { p, q, rpy: [e.x, e.y, e.z] as [number, number, number] };
  }
}

export interface InertiaCheck { why?: string; want?: Tensor; volume?: number; diff?: number; bad?: boolean; comOff?: number; shapes?: number }
/** Shapes (numbered from 0 in their link) that overlap although they cannot move relative to each other. */
export interface InnerHit { a: string; b: string; shapes: [number, number][] }
interface Part { link: string; index: number; body: string; x: THREE.Mesh; box: THREE.Box3 }
const partKey = (a: Part, b: Part) => pairKey(`${a.link}#${a.index}`, `${b.link}#${b.index}`);
export const pairKey = (a: string, b: string) => a < b ? `${a}|${b}` : `${b}|${a}`;
const looks = (l: Link) => JSON.stringify(l.visuals.map(v => [v.origin, v.geom, v.mat?.color, v.mat?.texture]));
function moveJoint(motion: THREE.Object3D, j: Joint, v: number, q: number[]) {
  const ax = new THREE.Vector3(...j.axis);
  motion.position.set(0, 0, 0); motion.quaternion.identity();
  if (j.type === 'revolute' || j.type === 'continuous') motion.quaternion.setFromAxisAngle(ax, v);
  else if (j.type === 'prismatic') motion.position.copy(ax).multiplyScalar(v);
  else if (j.type === 'floating' && q.length === 6) { motion.position.set(q[0], q[1], q[2]); motion.quaternion.setFromEuler(new THREE.Euler(q[3], q[4], q[5], 'ZYX')); }
  else if (j.type === 'planar' && q.length === 3) {
    motion.position.set(q[0], q[1], 0).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), ax)); motion.quaternion.setFromAxisAngle(ax, q[2]);
  }
}
/** Search trees are kept per geometry, so moving joints only costs the overlap tests. */
const trees = new WeakMap<THREE.BufferGeometry, MeshBVH>();
const tree = (g: THREE.BufferGeometry) => { let t = trees.get(g); if (!t) trees.set(g, t = new MeshBVH(g, { indirect: true })); return t; };
export function overlaps(a: THREE.Mesh, b: THREE.Mesh): boolean {
  tree(b.geometry);
  // Shapes that only touch, such as a magnet flush on a foot, do not collide: b is made 0.01 mm smaller on each side.
  const box = b.geometry.boundingBox!, mid = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).multiply(new THREE.Vector3().setFromMatrixScale(b.matrixWorld));
  const less = (v: number) => v > 1e-3 ? 1 - 2e-5 / v : 1, small = new THREE.Matrix4().makeTranslation(mid).scale(new THREE.Vector3(less(size.x), less(size.y), less(size.z))).multiply(new THREE.Matrix4().makeTranslation(mid.clone().negate()));
  const toA = a.matrixWorld.clone().invert().multiply(b.matrixWorld).multiply(small);
  if (tree(a.geometry).intersectsGeometry(b.geometry, toA)) return true;
  // The surfaces do not touch, but one shape may sit completely inside the other.
  const inside = (o: THREE.Mesh, i: THREE.Mesh, m: THREE.Matrix4) => {
    const p = new THREE.Vector3().fromBufferAttribute(i.geometry.attributes.position as THREE.BufferAttribute, 0).applyMatrix4(m);
    return o.geometry.boundingBox!.containsPoint(p) && tree(o.geometry).raycast(new THREE.Ray(p, new THREE.Vector3(0.8123, 0.4871, 0.3207).normalize()), THREE.DoubleSide).length % 2 === 1;
  };
  return inside(a, b, toA) || inside(b, a, toA.clone().invert());
}

// ---- little builders ----
export function ramp(t: number) { return new THREE.Color().setHSL(0.62 * (1 - Math.max(0, Math.min(1, t))), 0.85, 0.52); }
function primitive(g: Geom): THREE.Object3D | undefined {
  const m = new THREE.MeshStandardMaterial();
  switch (g.type) {
    case 'box': return new THREE.Mesh(new THREE.BoxGeometry(...g.size!), m);
    case 'sphere': return new THREE.Mesh(new THREE.SphereGeometry(g.radius, 32, 20), m);
    case 'cylinder': return new THREE.Mesh(new THREE.CylinderGeometry(g.radius, g.radius, g.length, 40).rotateX(Math.PI / 2), m);
    case 'capsule': return new THREE.Mesh(new THREE.CapsuleGeometry(g.radius, g.length, 12, 32).rotateX(Math.PI / 2), m);
    default: return undefined;
  }
}
function arrow(len: number, r: number, color: number) {
  const g = new THREE.Group(), mat = overlay(color);
  const s = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len * 0.8, 10).rotateX(Math.PI / 2), mat); s.position.z = len * 0.4;
  const h = new THREE.Mesh(new THREE.ConeGeometry(r * 2.6, len * 0.2, 14).rotateX(Math.PI / 2), mat); h.position.z = len * 0.9;
  s.renderOrder = h.renderOrder = 11; g.add(s, h); return g;
}
function triad(u: number) {
  const g = new THREE.Group();
  const x = arrow(u, u * 0.035, 0xff4040), y = arrow(u, u * 0.035, 0x3ecf4a), z = arrow(u, u * 0.035, 0x3f7dff);
  x.rotation.y = Math.PI / 2; y.rotation.x = -Math.PI / 2; g.add(x, y, z); return g;
}
/** Classic centre-of-mass symbol: a ball with alternating quarters. */
function comBall(r: number, color: number) {
  const geo = new THREE.SphereGeometry(r, 16, 12).toNonIndexed(), p = geo.attributes.position, col = new Float32Array(p.count * 3), a = new THREE.Color(color), b = new THREE.Color(0x111111);
  for (let i = 0; i < p.count; i += 3) {
    const s = [0, 1, 2].map(k => [p.getX(i + k), p.getY(i + k), p.getZ(i + k)]).reduce((x, y) => x.map((v, q) => v + y[q]));
    const c = (s[0] > 0) !== (s[1] > 0) !== (s[2] > 0) ? a : b;
    for (let k = 0; k < 3; k++) col.set([c.r, c.g, c.b], (i + k) * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.Mesh(geo, overlay(0xffffff, 1, { vertexColors: true })); m.renderOrder = 13; return m;
}
/** Eigen decomposition of a symmetric 3x3 matrix (Jacobi rotations). */
export function eigen(I: Inertial['I']): { values: number[]; rot: THREE.Matrix4 } {
  const a = [[I.ixx, I.ixy, I.ixz], [I.ixy, I.iyy, I.iyz], [I.ixz, I.iyz, I.izz]], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 60; it++) {
    let p = 0, q = 1;
    for (const [i, j] of [[0, 2], [1, 2]]) if (Math.abs(a[i][j]) > Math.abs(a[p][q])) [p, q] = [i, j];
    if (Math.abs(a[p][q]) <= 1e-14 * (Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]))) break;
    const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
    for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
  }
  const col = [0, 1, 2].map(i => new THREE.Vector3(v[0][i], v[1][i], v[2][i]));
  if (col[0].clone().cross(col[1]).dot(col[2]) < 0) col[2].negate();
  return { values: [a[0][0], a[1][1], a[2][2]], rot: new THREE.Matrix4().makeBasis(col[0], col[1], col[2]) };
}
/** Full side lengths of the uniform solid with the same mass and inertia. */
export function equivalentSize(i: Inertial, shape: 'box' | 'ellipsoid') {
  const { values: [a, b, c], rot } = eigen(i.I), k = (shape === 'box' ? 6 : 10) / i.mass;
  return { size: [b + c - a, a + c - b, a + b - c].map(x => Math.sqrt(Math.max(0, x * k))), rot };
}
function inertiaMesh(i: Inertial, shape: 'box' | 'ellipsoid') {
  if (i.mass <= 0) return undefined;
  const { size, rot } = equivalentSize(i, shape);
  const max = Math.max(...size);
  if (!(max > 0) || !isFinite(max)) return undefined;
  const s = size.map(x => Math.max(x, max * 0.01)), color = i.bad ? 0xff3030 : 0x9d6bff;
  const geo = shape === 'box' ? new THREE.BoxGeometry(1, 1, 1) : new THREE.SphereGeometry(0.5, 28, 18);
  const m = new THREE.Mesh(geo, overlay(color, 0.28)); m.renderOrder = 8;
  const e = new THREE.LineSegments(shape === 'box' ? new THREE.EdgesGeometry(geo) : new THREE.WireframeGeometry(new THREE.SphereGeometry(0.5, 12, 8)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: shape === 'box' ? 1 : 0.4, depthTest: false })); e.renderOrder = 9;
  const inner = new THREE.Group(); inner.add(m, e); inner.scale.set(s[0], s[1], s[2]); inner.quaternion.setFromRotationMatrix(rot);
  const g = new THREE.Group(); setPose(g, i.origin); g.add(inner); return g;
}
function sensorMesh(s: { type: string; name: string; hfov?: number; aspect?: number; far?: number; min?: number; max?: number }, size: number, u: number) {
  const g = new THREE.Group(), len = Math.min(s.far ?? size, size * 0.7), col = 0x20d3a8;
  const lines = (p: number[][]) => { const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(p.map(x => new THREE.Vector3(...(x as [number, number, number])))), new THREE.LineBasicMaterial({ color: col, depthTest: false, transparent: true })); l.renderOrder = 9; return l; };
  if (/camera/.test(s.type) && s.hfov) {
    const w = len * Math.tan(Math.min(s.hfov, 3) / 2), h = w / (s.aspect ?? 4 / 3), o = [0, 0, 0], c = [[len, w, h], [len, -w, h], [len, -w, -h], [len, w, -h]];
    g.add(lines(c.flatMap((p, i) => [o, p, p, c[(i + 1) % 4]])));
  } else if (/ray|lidar/.test(s.type) && s.min !== undefined && s.max !== undefined) {
    const m = new THREE.Mesh(new THREE.CircleGeometry(len, 64, s.min, Math.max(0.001, s.max - s.min)), overlay(col, 0.18, { side: THREE.DoubleSide })); m.renderOrder = 9; g.add(m);
  } else { const m = new THREE.Mesh(new THREE.BoxGeometry(u * 0.4, u * 0.4, u * 0.4), overlay(col, 0.6)); m.renderOrder = 9; g.add(m); }
  const l = label(s.name, u * 0.45, '#20d3a8'); l.position.z = -u * 0.5; g.add(l); return g;
}
function label(text: string, h: number, color = '#ffffff') {
  const c = document.createElement('canvas'), x = c.getContext('2d'), f = '500 40px system-ui, sans-serif';
  if (!x) return new THREE.Sprite();
  x.font = f; const w = x.measureText(text).width + 24; c.width = w; c.height = 56;
  x.font = f; x.fillStyle = 'rgba(20,22,28,.75)'; x.beginPath(); x.roundRect(0, 0, w, 56, 10); x.fill();
  x.fillStyle = color; x.textBaseline = 'middle'; x.fillText(text, 12, 29);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }); m.userData.ownMap = true;
  const s = new THREE.Sprite(m); s.scale.set(h * w / 56, h, 1); s.renderOrder = 20; return s;
}
