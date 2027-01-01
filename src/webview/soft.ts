import * as THREE from 'three';

// Draws the scene on the CPU, for when there is no WebGL. Only what this preview uses: meshes, lines and labels.
// While something moves, big meshes are drawn in a lighter version; once it stands still, all triangles are drawn in small steps.

/** Triangles as they are in the mesh, or a lighter version. `mat` is the material number of each triangle, `src` the original triangle (for vertex colours). */
interface Tris { pos: ArrayLike<number>; index?: ArrayLike<number>; count: number; mat?: Uint8Array; src?: Uint32Array; root?: Tris }
interface Paint { r: number; g: number; b: number; er: number; eg: number; eb: number; a: number; lit: boolean; test: boolean; write: boolean; front: boolean; colors?: THREE.BufferAttribute }
interface Item { order: number; dist: number; clear: boolean; m: Float64Array; n: Float64Array; paints: Paint[]; tris?: Tris; line?: THREE.Line }
interface Target { w: number; h: number; scale: number; canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; img: ImageData; px: Uint32Array; z: Float32Array }

const LEVELS = [96, 48, 24, 12], SMALL = 3000, MAX_PIXELS = 8e6;
/** Linear light 0..1 to the 0..255 of the screen. */
const SRGB = Uint8Array.from({ length: 4097 }, (_, i) => { const x = i / 4096; return Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)); });
const byte = (x: number) => SRGB[x >= 1 ? 4096 : x <= 0 ? 0 : (x * 4096) | 0];
const unit = (x: number, y: number, z: number) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
const SUN = unit(2, -3, 5), BACK = unit(-3, 2, 1);

const canvas2d = (w = 1, h = 1) => {
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('this window cannot draw pictures');
  return { canvas, ctx };
};

/** Joins the points of each cell of a grid; triangles that fall together disappear. */
export function lighter(t: Tris, cells: number): Tris {
  const n = t.count * 3, p = t.pos, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const at = (i: number) => (t.index ? t.index[i] : i) * 3;
  for (let i = 0; i < n; i++) { const o = at(i); for (let k = 0; k < 3; k++) { const v = p[o + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } }
  const cell = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / cells || 1, nx = Math.floor((hi[0] - lo[0]) / cell) + 2, ny = Math.floor((hi[1] - lo[1]) / cell) + 2, nz = Math.floor((hi[2] - lo[2]) / cell) + 2;
  const id = new Int32Array(nx * ny * nz).fill(-1), sum: number[] = [], num: number[] = [], index: number[] = [], mat: number[] = [], src: number[] = [], seen = new Set<number>();
  const point = (i: number) => {
    const o = at(i), x = p[o], y = p[o + 1], z = p[o + 2];
    const c = Math.floor((x - lo[0]) / cell) + nx * (Math.floor((y - lo[1]) / cell) + ny * Math.floor((z - lo[2]) / cell));
    let v = id[c]; if (v < 0) { v = id[c] = num.length; num.push(0); sum.push(0, 0, 0); }
    num[v]++; sum[v * 3] += x; sum[v * 3 + 1] += y; sum[v * 3 + 2] += z; return v;
  };
  for (let i = 0; i < t.count; i++) {
    const a = point(i * 3), b = point(i * 3 + 1), c = point(i * 3 + 2);
    if (a === b || b === c || a === c) continue;
    const s = Math.min(a, b, c), l = Math.max(a, b, c), key = (s * 131072 + (a + b + c - s - l)) * 131072 + l;
    if (l < 131072) { if (seen.has(key)) continue; seen.add(key); }
    index.push(a, b, c); if (t.mat) mat.push(t.mat[i]); src.push(t.src ? t.src[i] : i);
  }
  return { pos: Float32Array.from(sum, (v, i) => v / num[(i / 3) | 0]), index: Uint32Array.from(index), count: index.length / 3, mat: t.mat && Uint8Array.from(mat), src: Uint32Array.from(src), root: t.root ?? t };
}

export class SoftRenderer {
  domElement: HTMLCanvasElement;
  /** Time of the last light frame and of the last full one, and the triangles in them. */
  stats = { quickMs: 0, quickTris: 0, fullMs: 0, fullTris: 0, full: false };
  private ctx: CanvasRenderingContext2D;
  private w = 1; private h = 1;
  private coarse = 3;
  private quickTarget?: Target; private fullTarget?: Target;
  private job?: Generator<void, void>;
  private last?: { scene: THREE.Object3D; camera: THREE.PerspectiveCamera; at: number };
  private whole = new WeakMap<THREE.BufferGeometry, Tris>();
  private light = new WeakMap<THREE.BufferGeometry, Map<number, Tris>>();
  private average = new WeakMap<object, number[]>();
  private drawn = 0;

  constructor() { const c = canvas2d(); this.domElement = c.canvas; this.ctx = c.ctx; }
  setSize(w: number, h: number) {
    const r = Math.min(devicePixelRatio || 1, 2);
    this.w = w; this.h = h; this.domElement.width = Math.round(w * r); this.domElement.height = Math.round(h * r);
    this.domElement.style.width = `${w}px`; this.domElement.style.height = `${h}px`;
    this.job = this.quickTarget = this.fullTarget = undefined;
  }
  /** Draws at once, with lighter meshes. Returns false if some are not ready yet: draw again. */
  quick(scene: THREE.Object3D, camera: THREE.PerspectiveCamera): boolean {
    const t0 = performance.now(), t = this.quickTarget ??= this.target(1), late = { missing: false, until: t0 + 40 };
    this.job = undefined; this.last = { scene, camera, at: t0 }; this.stats.full = false; this.drawn = 0;
    this.clear(t);
    const list = this.list(scene, camera, late);
    for (const i of list) if (i.tris) this.mesh(t, i, 0, i.tris.count); else this.line(t, i);
    this.show(t, scene, camera);
    this.stats.quickTris = this.drawn; this.stats.quickMs = performance.now() - t0; this.last.at = performance.now();
    if (!late.missing) this.coarse = this.stats.quickMs > 45 ? Math.min(14, this.coarse * 1.3) : this.stats.quickMs < 18 ? Math.max(2.5, this.coarse / 1.15) : this.coarse;
    return !late.missing;
  }
  /** Goes on with the full picture for a few milliseconds, once the view has been still for a moment. */
  refine(ms: number) {
    if (!this.last || this.stats.full || performance.now() - this.last.at < 150) return;
    const end = performance.now() + ms; this.job ??= this.steps();
    while (performance.now() < end) if (this.job.next().done) { this.job = undefined; return; }
  }
  /** The full picture now, for saving an image. */
  finish() { if (this.last && !this.stats.full) { const j = this.job ?? this.steps(); this.job = undefined; while (!j.next().done); } }

  private *steps(): Generator<void, void> {
    const { scene, camera } = this.last!, t = this.fullTarget ??= this.target(2); let ms = 0, t0 = performance.now(); this.drawn = 0;
    const pause = () => { ms += performance.now() - t0; }, go = () => { t0 = performance.now(); };
    this.clear(t);
    const list = this.list(scene, camera);
    for (const i of list) {
      if (i.line) this.line(t, i);
      else for (let k = 0; k < i.tris!.count; k += 8192) { this.mesh(t, i, k, Math.min(k + 8192, i.tris!.count)); pause(); yield; go(); }
    }
    this.show(t, scene, camera); pause();
    this.stats.fullMs = ms; this.stats.fullTris = this.drawn; this.stats.full = true;
  }
  private target(scale: number): Target {
    const s = Math.min(scale, Math.sqrt(MAX_PIXELS / (this.w * this.h))), w = Math.max(1, Math.round(this.w * s)), h = Math.max(1, Math.round(this.h * s)), c = canvas2d(w, h), img = c.ctx.createImageData(w, h);
    return { ...c, w, h, scale: s, img, px: new Uint32Array(img.data.buffer), z: new Float32Array(w * h) };
  }
  private clear(t: Target) { t.px.fill(0); t.z.fill(-Infinity); }

  // ---- what to draw ----
  private list(scene: THREE.Object3D, camera: THREE.PerspectiveCamera, late?: { missing: boolean; until: number }): Item[] {
    scene.updateMatrixWorld(); camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), out: Item[] = [], frustum = new THREE.Frustum().setFromProjectionMatrix(vp), eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld), ball = new THREE.Sphere(), mvp = new THREE.Matrix4();
    const walk = (o: THREE.Object3D) => {
      if (!o.visible) return;
      const m = o as THREE.Mesh, line = (o as any).isLine as boolean;
      if ((m.isMesh || line) && m.geometry.attributes.position?.count) {
        const g = m.geometry; if (!g.boundingSphere) g.computeBoundingSphere();
        ball.copy(g.boundingSphere!).applyMatrix4(o.matrixWorld);
        if (frustum.intersectsSphere(ball)) {
          const mats = [m.material].flat() as any[], dist = ball.center.distanceTo(eye), e = o.matrixWorld.elements;
          const tris = line ? undefined : this.pick(g, late, 2 * ball.radius * camera.projectionMatrix.elements[5] * this.h / 2 / Math.max(dist, ball.radius));
          if (line || tris) out.push({ order: o.renderOrder, dist, clear: mats.some(x => x.transparent), m: Float64Array.from(mvp.multiplyMatrices(vp, o.matrixWorld).elements), tris, line: line ? o as THREE.Line : undefined, paints: mats.map(x => this.paint(x, g)),
            // Turns a triangle's own normal into a world normal; right for scaled and mirrored meshes too.
            n: Float64Array.of(e[5] * e[10] - e[6] * e[9], e[2] * e[9] - e[1] * e[10], e[1] * e[6] - e[2] * e[5], e[6] * e[8] - e[4] * e[10], e[0] * e[10] - e[2] * e[8], e[2] * e[4] - e[0] * e[6], e[4] * e[9] - e[5] * e[8], e[1] * e[8] - e[0] * e[9], e[0] * e[5] - e[1] * e[4]) });
        }
      }
      o.children.forEach(walk);
    };
    walk(scene);
    return out.sort((a, b) => +a.clear - +b.clear || a.order - b.order || (a.clear ? b.dist - a.dist : a.dist - b.dist));
  }
  private paint(m: any, g: THREE.BufferGeometry): Paint {
    const c = m.color ?? { r: 1, g: 1, b: 1 }, t = m.map ? this.texture(m.map) : [1, 1, 1], lit = !m.isMeshBasicMaterial && !m.isLineBasicMaterial, e = lit && m.emissive ? m.emissive : { r: 0, g: 0, b: 0 }, k = m.emissiveIntensity ?? 1;
    return { r: c.r * t[0], g: c.g * t[1], b: c.b * t[2], er: e.r * k, eg: e.g * k, eb: e.b * k, a: m.transparent ? m.opacity : 1, lit, test: m.depthTest, write: m.depthWrite, front: m.side === THREE.FrontSide, colors: m.vertexColors ? g.attributes.color as THREE.BufferAttribute : undefined };
  }
  /** Textures are not drawn; a part gets the average colour of its texture. */
  private texture(t: THREE.Texture): number[] {
    const i = t.image as any; if (!i || !(i.width > 0)) return [1, 1, 1];
    let a = this.average.get(i);
    if (!a) {
      a = [1, 1, 1];
      try { const c = canvas2d(16, 16); c.ctx.drawImage(i, 0, 0, 16, 16); const d = c.ctx.getImageData(0, 0, 16, 16).data; let n = 0; const s = [0, 0, 0]; for (let k = 0; k < d.length; k += 4) { n += d[k + 3]; for (let q = 0; q < 3; q++) s[q] += d[k + q] * d[k + 3]; } if (n) { const col = new THREE.Color().setRGB(s[0] / n / 255, s[1] / n / 255, s[2] / n / 255, THREE.SRGBColorSpace); a = [col.r, col.g, col.b]; } } catch { /* a texture that cannot be read counts as white */ }
      this.average.set(i, a);
    }
    return a;
  }
  private all(g: THREE.BufferGeometry): Tris {
    let t = this.whole.get(g);
    if (!t) {
      const p = g.attributes.position as THREE.BufferAttribute, plain = !(p as any).isInterleavedBufferAttribute && p.itemSize === 3 && !p.normalized;
      let pos: ArrayLike<number> = p.array;
      if (!plain) { const f = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) { f[i * 3] = p.getX(i); f[i * 3 + 1] = p.getY(i); f[i * 3 + 2] = p.getZ(i); } pos = f; }
      const count = Math.floor((g.index?.count ?? p.count) / 3); let mat: Uint8Array | undefined;
      if (g.groups.length) { mat = new Uint8Array(count); for (const x of g.groups) mat.fill(x.materialIndex ?? 0, Math.floor(x.start / 3), Math.floor(Math.min(x.start + x.count, count * 3) / 3)); }
      this.whole.set(g, t = { pos, index: g.index?.array, count, mat });
    }
    return t;
  }
  /** All triangles, or while moving the lightest version that still looks right at this size on screen. */
  private pick(g: THREE.BufferGeometry, late: { missing: boolean; until: number } | undefined, pixels: number): Tris | undefined {
    const t = this.all(g); if (!late || t.count <= SMALL) return t;
    let have = this.light.get(g); if (!have) this.light.set(g, have = new Map());
    let want = 0; while (want < LEVELS.length - 1 && LEVELS[want + 1] >= pixels / this.coarse) want++;
    for (let i = 0; i <= want; i++) if (!have.has(i)) {
      if (performance.now() > late.until) { late.missing = true; return have.get(i - 1); }
      have.set(i, lighter(i ? have.get(i - 1)! : t, LEVELS[i]));
    }
    return have.get(want);
  }

  // ---- drawing ----
  private mesh(t: Target, item: Item, from: number, to: number) {
    const { pos, index, mat, src } = item.tris!, m = item.m, n = item.n, W = t.w / 2, H = t.h / 2;
    const m0 = m[0], m4 = m[4], m8 = m[8], m12 = m[12], m1 = m[1], m5 = m[5], m9 = m[9], m13 = m[13], m3 = m[3], m7 = m[7], m11 = m[11], m15 = m[15], NEAR = 1e-6;
    for (let i = from; i < to; i++) {
      const a = (index ? index[i * 3] : i * 3) * 3, b = (index ? index[i * 3 + 1] : i * 3 + 1) * 3, c = (index ? index[i * 3 + 2] : i * 3 + 2) * 3;
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2], bx = pos[b], by = pos[b + 1], bz = pos[b + 2], cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
      const aw = m3 * ax + m7 * ay + m11 * az + m15, bw = m3 * bx + m7 * by + m11 * bz + m15, cw = m3 * cx + m7 * cy + m11 * cz + m15;
      const X0 = m0 * ax + m4 * ay + m8 * az + m12, Y0 = m1 * ax + m5 * ay + m9 * az + m13, X1 = m0 * bx + m4 * by + m8 * bz + m12, Y1 = m1 * bx + m5 * by + m9 * bz + m13, X2 = m0 * cx + m4 * cy + m8 * cz + m12, Y2 = m1 * cx + m5 * cy + m9 * cz + m13;
      const cut = aw < NEAR || bw < NEAR || cw < NEAR;
      if (cut && aw < NEAR && bw < NEAR && cw < NEAR) continue;
      let d0 = 0, d1 = 0, d2 = 0, x0 = 0, y0 = 0, x1 = 0, y1 = 0, x2 = 0, y2 = 0, area: number;
      if (!cut) {
        d0 = 1 / aw; d1 = 1 / bw; d2 = 1 / cw;
        x0 = W + X0 * d0 * W; y0 = H - Y0 * d0 * H; x1 = W + X1 * d1 * W; y1 = H - Y1 * d1 * H; x2 = W + X2 * d2 * W; y2 = H - Y2 * d2 * H;
        // Most triangles of a detailed mesh are smaller than a pixel and cover no pixel centre.
        if (Math.ceil(Math.min(x0, x1, x2) - 0.5) > Math.floor(Math.max(x0, x1, x2) - 0.5) || Math.ceil(Math.min(y0, y1, y2) - 0.5) > Math.floor(Math.max(y0, y1, y2) - 0.5)) continue;
        area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      } else area = -(X0 * (Y1 * cw - Y2 * bw) - Y0 * (X1 * cw - X2 * bw) + aw * (X1 * Y2 - X2 * Y1)); // the same sign, also behind the camera
      if (!area) continue;
      const p = item.paints[mat ? mat[i] : 0] ?? item.paints[0], back = area > 0;
      if (back && p.front) continue;
      let r = p.r, g = p.g, bl = p.b;
      if (p.colors) { const o = item.tris!.root ?? item.tris!, k = (src ? src[i] : i) * 3, v = o.index ? o.index[k] : k; r *= p.colors.getX(v); g *= p.colors.getY(v); bl *= p.colors.getZ(v); }
      if (p.lit) {
        const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az, ox = uy * vz - uz * vy, oy = uz * vx - ux * vz, oz = ux * vy - uy * vx;
        let nx = n[0] * ox + n[1] * oy + n[2] * oz, ny = n[3] * ox + n[4] * oy + n[5] * oz, nz = n[6] * ox + n[7] * oy + n[8] * oz;
        const l = (back ? -1 : 1) / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1); nx *= l; ny *= l; nz *= l;
        const s = nx * SUN[0] + ny * SUN[1] + nz * SUN[2], q = nx * BACK[0] + ny * BACK[1] + nz * BACK[2], light = 0.42 + 0.12 * nz + (s > 0 ? 0.42 * s : 0) + (q > 0 ? 0.16 * q : 0);
        r = r * light + p.er; g = g * light + p.eg; bl = bl * light + p.eb;
      }
      const rgb = byte(r) | byte(g) << 8 | byte(bl) << 16;
      this.drawn++;
      if (!cut) this.fill(t, x0, y0, d0, x1, y1, d1, x2, y2, d2, area, rgb, p);
      else {
        // Cut off what is behind the camera.
        const v = [[X0, Y0, aw], [X1, Y1, bw], [X2, Y2, cw]], o: number[][] = [], near = 1e-5;
        for (let k = 0; k < 3; k++) { const u = v[k], w = v[(k + 1) % 3]; if (u[2] >= near) o.push(u); if (u[2] >= near !== w[2] >= near) { const f = (near - u[2]) / (w[2] - u[2]); o.push([u[0] + (w[0] - u[0]) * f, u[1] + (w[1] - u[1]) * f, near]); } }
        const s = o.map(u => [W + u[0] / u[2] * W, H - u[1] / u[2] * H, 1 / u[2]]);
        for (let k = 2; k < s.length; k++) { const A = s[0], B = s[k - 1], C = s[k], q = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]); if (q) this.fill(t, A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2], q, rgb, p); }
      }
    }
  }
  /** One flat triangle. Depth is 1 / distance, which changes evenly over the screen; more is nearer. */
  private fill(t: Target, x0: number, y0: number, d0: number, x1: number, y1: number, d1: number, x2: number, y2: number, d2: number, area: number, rgb: number, p: Paint) {
    const { w, h, px, z } = t, L = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5)), R = Math.min(w - 1, Math.floor(Math.max(x0, x1, x2) - 0.5)), T = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5)), B = Math.min(h - 1, Math.floor(Math.max(y0, y1, y2) - 0.5));
    if (L > R || T > B) return;
    const k = 1 / area, ax = (y1 - y2) * k, ay = (x2 - x1) * k, bx = (y2 - y0) * k, by = (x0 - x2) * k, X = L + 0.5, Y = T + 0.5, near = p.a < 1 ? 1.00001 : 1, e0 = (d0 - d2) * near, e1 = (d1 - d2) * near, dx = e0 * ax + e1 * bx;
    let ra = ((x1 - X) * (y2 - Y) - (x2 - X) * (y1 - Y)) * k, rb = ((x2 - X) * (y0 - Y) - (x0 - X) * (y2 - Y)) * k;
    const solid = (rgb | 0xff000000) >>> 0, { test, write } = p, clear = p.a < 1;
    for (let y = T; y <= B; y++, ra += ay, rb += by) {
      let a = ra, b = rb, d = d2 * near + e0 * ra + e1 * rb, i = y * w + L;
      for (let x = L; x <= R; x++, i++, a += ax, b += bx, d += dx) {
        if (a < -1e-7 || b < -1e-7 || a + b > 1 + 1e-7 || (test && d < z[i])) continue;
        if (clear) px[i] = over(px[i], rgb, p.a); else px[i] = solid;
        if (write) z[i] = d;
      }
    }
  }
  private line(t: Target, item: Item) {
    const l = item.line!, p = l.geometry.attributes.position, index = l.geometry.index, m = item.m, paint = item.paints[0], n = index?.count ?? p.count, step = (l as any).isLineSegments ? 2 : 1, wide = Math.max(1, Math.round(t.scale)), c = paint.colors, tint = [c?.getX(0) ?? 1, c?.getY(0) ?? 1, c?.getZ(0) ?? 1], solid = byte(paint.r * tint[0]) | byte(paint.g * tint[1]) << 8 | byte(paint.b * tint[2]) << 16;
    const at = (i: number) => { const k = index ? index.getX(i) : i, x = p.getX(k), y = p.getY(k), z = p.getZ(k); return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[3] * x + m[7] * y + m[11] * z + m[15]]; };
    for (let i = 0; i + 1 < n; i += step) {
      let a = at(i), b = at(i + 1); const near = 1e-5;
      if (a[2] < near && b[2] < near) continue;
      const cut = (u: number[], v: number[]) => { const f = (near - u[2]) / (v[2] - u[2]); return [u[0] + (v[0] - u[0]) * f, u[1] + (v[1] - u[1]) * f, near]; };
      if (a[2] < near) a = cut(a, b); else if (b[2] < near) b = cut(b, a);
      const W = t.w / 2, H = t.h / 2, x0 = W + a[0] / a[2] * W, y0 = H - a[1] / a[2] * H, x1 = W + b[0] / b[2] * W, y1 = H - b[1] / b[2] * H, dx = x1 - x0, dy = y1 - y0;
      // Only the part inside of the picture.
      let s = 0, e = 1; for (const [q, r] of [[-dx, x0], [dx, t.w - 1 - x0], [-dy, y0], [dy, t.h - 1 - y0]]) { if (q === 0) { if (r < 0) e = -1; } else if (q < 0) s = Math.max(s, r / q); else e = Math.min(e, r / q); }
      if (s > e) continue;
      const count = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * (e - s))), flat = Math.abs(dx) > Math.abs(dy);
      for (let k = 0; k <= count; k++) {
        const f = s + (e - s) * k / count, d = (1 / a[2] + (1 / b[2] - 1 / a[2]) * f), x = Math.floor(x0 + dx * f), y = Math.floor(y0 + dy * f);
        for (let q = 0; q < wide; q++) {
          const X = flat ? x : x + q, Y = flat ? y + q : y; if (X < 0 || Y < 0 || X >= t.w || Y >= t.h) continue;
          const o = Y * t.w + X; if (paint.test && d < t.z[o]) continue;
          t.px[o] = paint.a < 1 ? over(t.px[o], solid, paint.a) : (solid | 0xff000000) >>> 0;
        }
      }
    }
  }
  /** Puts the picture on screen, with labels and the axes in the corner on top. */
  private show(t: Target, scene: THREE.Object3D, camera: THREE.PerspectiveCamera) {
    const c = this.ctx, W = this.domElement.width, H = this.domElement.height, r = W / this.w;
    t.ctx.putImageData(t.img, 0, 0);
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, W, H); c.imageSmoothingQuality = 'high'; c.drawImage(t.canvas, 0, 0, W, H);
    const labels: { s: THREE.Sprite; p: THREE.Vector3; d: number }[] = [], v = new THREE.Vector3(), size = new THREE.Vector3();
    const walk = (o: THREE.Object3D) => { if (!o.visible) return; const s = o as THREE.Sprite; if (s.isSprite && s.material.map?.image) { const p = v.setFromMatrixPosition(o.matrixWorld).applyMatrix4(camera.matrixWorldInverse).clone(); if (p.z < -camera.near) labels.push({ s, d: -p.z, p: p.applyMatrix4(camera.projectionMatrix) }); } o.children.forEach(walk); };
    walk(scene);
    for (const { s, p, d } of labels.sort((a, b) => b.d - a.d)) {
      size.setFromMatrixScale(s.matrixWorld); const k = camera.projectionMatrix.elements[5] * H / 2 / d, w = size.x * k, h = size.y * k;
      c.globalAlpha = s.material.opacity; c.drawImage(s.material.map!.image as CanvasImageSource, (p.x + 1) * W / 2 - w / 2, (1 - p.y) * H / 2 - h / 2, w, h);
    }
    c.globalAlpha = 1; c.setTransform(r, 0, 0, r, (this.w - 64) * r, (this.h - 64) * r);
    const q = camera.quaternion.clone().invert(), axes = [[1, 0, 0, '#ff4466', 'X'], [0, 1, 0, '#88ff44', 'Y'], [0, 0, 1, '#4488ff', 'Z']] as [number, number, number, string, string][];
    const ends = axes.flatMap(([x, y, z, col, name]) => [1, -1].map(k => ({ e: new THREE.Vector3(x, y, z).multiplyScalar(k * 32).applyQuaternion(q), col, name: k > 0 ? name : '' }))).sort((a, b) => a.e.z - b.e.z);
    c.font = 'bold 11px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineWidth = 2.5;
    for (const { e, col, name } of ends) {
      if (name) { c.strokeStyle = col; c.beginPath(); c.moveTo(0, 0); c.lineTo(e.x, -e.y); c.stroke(); }
      c.globalAlpha = name ? 1 : 0.2; c.fillStyle = name ? col : '#000'; c.beginPath(); c.arc(e.x, -e.y, name ? 8 : 7, 0, 7); c.fill(); c.globalAlpha = 1;
      if (name) { c.fillStyle = '#000'; c.fillText(name, e.x, -e.y + 0.5); }
    }
  }
}
/** A see-through colour over what is there; the background itself is empty. */
function over(dst: number, rgb: number, a: number): number {
  const da = dst >>> 24; if (!da) return (rgb | Math.round(a * 255) << 24) >>> 0;
  const A = a + da / 255 * (1 - a), f = a / A, mix = (s: number) => { const x = dst >>> s & 255; return Math.round(x + ((rgb >>> s & 255) - x) * f); };
  return (mix(0) | mix(8) << 8 | mix(16) << 16 | Math.round(A * 255) << 24) >>> 0;
}
