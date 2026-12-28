/** Inertia of a solid, evenly filled body, worked out from its shape and mass. */
import type { Geom, Inertial, Pose, V3 } from './urdf';

/** Volume, centre, and central second moments (xx xy xz yy yz zz) for a density of 1. */
export interface Solid { volume: number; com: V3; C: number[]; open: boolean }
export type Tensor = Inertial['I'];
export const KEYS = ['ixx', 'ixy', 'ixz', 'iyy', 'iyz', 'izz'] as const;
const PAIR = [[0, 0], [0, 1], [0, 2], [1, 1], [1, 2], [2, 2]], SLOT = [[0, 1, 2], [1, 3, 4], [2, 4, 5]];

/** Sums the tetrahedra between a reference point and every triangle, in the coordinates of the mesh itself. */
export function meshSolid(get: (vertex: number, axis: number) => number, corners: number, index?: ArrayLike<number> | null): Solid | undefined {
  if (corners < 12) return undefined;
  const at = (i: number) => index ? index[i] : i, ref = [0, 1, 2].map(k => get(at(0), k)), p = new Float64Array(9), m = [0, 0, 0], S = [0, 0, 0, 0, 0, 0], A = [0, 0, 0];
  let V = 0, area = 0;
  for (let t = 0; t + 2 < corners; t += 3) {
    for (let c = 0; c < 3; c++) { const v = at(t + c); for (let k = 0; k < 3; k++) p[c * 3 + k] = get(v, k) - ref[k]; }
    const d = p[0] * (p[4] * p[8] - p[5] * p[7]) - p[1] * (p[3] * p[8] - p[5] * p[6]) + p[2] * (p[3] * p[7] - p[4] * p[6]);
    V += d / 6;
    for (let k = 0; k < 3; k++) m[k] += d / 24 * (p[k] + p[3 + k] + p[6 + k]);
    for (let q = 0; q < 6; q++) { const i = PAIR[q][0], j = PAIR[q][1]; S[q] += d / 120 * ((p[i] + p[3 + i] + p[6 + i]) * (p[j] + p[3 + j] + p[6 + j]) + p[i] * p[j] + p[3 + i] * p[3 + j] + p[6 + i] * p[6 + j]); }
    const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2], vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2], nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    A[0] += nx; A[1] += ny; A[2] += nz; area += Math.sqrt(nx * nx + ny * ny + nz * nz);
  }
  if (!isFinite(V) || !(area > 0) || Math.abs(V) < 1e-9 * area ** 1.5) return undefined;
  const c = m.map(x => x / V), s = Math.sign(V); // inside-out meshes give a negative volume
  // The surface vectors of a closed body cancel out. If they do not, there is a hole.
  return { volume: V * s, com: c.map((x, k) => x + ref[k]) as V3, C: S.map((x, q) => (x - V * c[PAIR[q][0]] * c[PAIR[q][1]]) * s), open: Math.hypot(...A) > 1e-3 * area };
}
/** Moves, turns, scales or mirrors a solid. `m` is a column-major 4x4 matrix. */
export function transform(s: Solid, m: ArrayLike<number>): Solid {
  const a = (i: number, j: number) => m[j * 4 + i];
  const det = Math.abs(a(0, 0) * (a(1, 1) * a(2, 2) - a(1, 2) * a(2, 1)) - a(0, 1) * (a(1, 0) * a(2, 2) - a(1, 2) * a(2, 0)) + a(0, 2) * (a(1, 0) * a(2, 1) - a(1, 1) * a(2, 0)));
  const C = PAIR.map(([i, j]) => { let v = 0; for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) v += a(i, k) * s.C[SLOT[k][l]] * a(j, l); return v * det; });
  return { volume: s.volume * det, com: [0, 1, 2].map(i => a(i, 0) * s.com[0] + a(i, 1) * s.com[1] + a(i, 2) * s.com[2] + m[12 + i]) as V3, C, open: s.open };
}
export function matrix({ xyz, rpy: [r, p, y] }: Pose): number[] {
  const cr = Math.cos(r), sr = Math.sin(r), cp = Math.cos(p), sp = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y);
  return [cy * cp, sy * cp, -sp, 0, cy * sp * sr - sy * cr, sy * sp * sr + cy * cr, cp * sr, 0, cy * sp * cr + sy * sr, sy * sp * cr - cy * sr, cp * cr, 0, ...xyz, 1];
}
export function primitiveSolid(g: Geom, pose: Pose): Solid | undefined {
  const r = g.radius ?? 0, l = g.length ?? 0, ball = 4 / 3 * Math.PI * r ** 3, rod = Math.PI * r * r * l;
  let volume = 0, x = 0, y = 0, z = 0;
  if (g.type === 'box') { volume = g.size![0] * g.size![1] * g.size![2]; [x, y, z] = g.size!.map(s => volume * s * s / 12); }
  else if (g.type === 'sphere') { volume = ball; x = y = z = ball * r * r / 5; }
  else if (g.type === 'cylinder') { volume = rod; x = y = rod * r * r / 4; z = rod * l * l / 12; }
  else if (g.type === 'capsule') { volume = rod + ball; x = y = rod * r * r / 4 + ball * r * r / 5; z = rod * l * l / 12 + ball * (r * r / 5 + l * l / 4 + 3 / 8 * l * r); }
  return volume > 0 ? transform({ volume, com: [0, 0, 0], C: [x, 0, 0, y, 0, z], open: false }, matrix(pose)) : undefined;
}
export function combine(parts: Solid[]): Solid | undefined {
  const volume = parts.reduce((a, p) => a + p.volume, 0);
  if (!(volume > 0)) return undefined;
  const com = [0, 1, 2].map(k => parts.reduce((a, p) => a + p.volume * p.com[k], 0) / volume) as V3;
  return { volume, com, open: parts.some(p => p.open), C: PAIR.map(([i, j], q) => parts.reduce((a, p) => a + p.C[q] + p.volume * (p.com[i] - com[i]) * (p.com[j] - com[j]), 0)) };
}
/** Inertia about the centre of mass, along the axes of the <inertial> frame. */
export function inertiaOf(s: Solid, mass: number, rpy: V3): Tensor {
  const m = matrix({ xyz: [0, 0, 0], rpy }), back = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
  const [xx, xy, xz, yy, yz, zz] = transform(s, back).C.map(x => x * mass / s.volume);
  return { ixx: yy + zz, ixy: -xy, ixz: -xz, iyy: xx + zz, iyz: -yz, izz: xx + yy };
}
/** Largest difference, relative to the largest calculated moment. */
export const mismatch = (now: Tensor, want: Tensor) => Math.max(...KEYS.map(k => Math.abs(now[k] - want[k]))) / Math.max(want.ixx, want.iyy, want.izz);
export const TOLERANCE = 0.1;
