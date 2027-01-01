import * as THREE from 'three';
import type { El, Src } from '../xml';
import type { Diag, Joint, Model } from '../urdf';
import { KEYS as TERMS } from '../inertia';
import { changes } from './diff';
import { Icon, icon } from './icons';
import { ColorMode, dofs, equivalentSize, Layer, pairKey, ramp, Viewer } from './viewer';

declare const __VERSION__: string;
declare function acquireVsCodeApi(): { postMessage(m: any): void; getState(): any; setState(s: any): void };
const vscode = acquireVsCodeApi();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Kid = Node | string | undefined | false;
function h(tag: string, props: Record<string, any> = {}, ...kids: Kid[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in e && k !== 'style' ? (e as any)[k] = v : e.setAttribute(k, v);
  e.append(...kids.filter((k): k is Node | string => !!k));
  return e;
}
const saved = vscode.getState() ?? {};
const ui = { tab: 'joints', deg: true, base: '', tip: '', layers: {} as Partial<Record<Layer, boolean>>, inertia: 'box', color: 'none', marker: 1, side: true, inside: false, width: 340, closed: [] as string[], ...saved };
const save = () => vscode.setState(ui);

// ---- file access through the extension ----
let nextId = 0;
const waiting = new Map<number, (b: ArrayBuffer | null) => void>();
window.addEventListener('error', e => { if (!(window as any).viewer) { const s = $('status'); s.hidden = false; s.className = 'error'; s.textContent = `The 3D view could not start: ${e.message}. Check that hardware acceleration (WebGL) is enabled in VS Code.`; } });
const viewer = new Viewer($('view'), path => new Promise(res => { const id = ++nextId; waiting.set(id, res); vscode.postMessage({ type: 'readFile', id, path }); }));
(window as any).viewer = viewer;
Object.assign(viewer.layers, ui.layers);
viewer.inside = ui.inside; viewer.inertiaShape = ui.inertia; viewer.colorMode = ui.color as ColorMode; viewer.markerScale = ui.marker;

let model: Model | undefined, selected: { kind: 'link' | 'joint'; name: string } | undefined;
/** Kept per robot by the extension; never written to the robot's code. */
let store: { poses: { name: string; q: Record<string, number[]> }[]; ignored: string[] } = { poses: [], ignored: [] };
let since = '';
const reveal = (src: Src) => vscode.postMessage({ type: 'reveal', src });
const persist = () => vscode.postMessage({ type: 'store', data: store });
const fmt = (n: number, d = 4) => !isFinite(n) ? '–' : n !== 0 && Math.abs(n) < 1e-3 ? n.toExponential(2) : String(+n.toFixed(d));
const angular = (j: Joint, i = 0) => j.type === 'floating' ? i > 2 : j.type === 'planar' ? i === 2 : j.type !== 'prismatic';
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---- toolbar ----
const LAYERS: [Layer, string, string, Icon][] = [
  ['visual', 'Visual', 'Visual geometry', 'cuboid'], ['collision', 'Collision', 'Collision geometry', 'shield'], ['inertia', 'Inertia', 'Equivalent inertia shape (red = impossible values)', 'scale'],
  ['com', 'Mass / COM', 'Centre of mass per link (yellow) and of the whole robot (pink)', 'weight'], ['axes', 'Joints', 'Joint axes and limits', 'rotate'], ['frames', 'Frames', 'Link frames: x red, y green, z blue', 'axis'],
  ['labels', 'Names', 'Link names', 'tag'], ['sensors', 'Sensors', 'Camera and lidar ranges', 'radar'], ['grid', 'Grid', 'Ground grid', 'grid'],
];
function toggleLayer(k: Layer) { viewer.layers[k] = !viewer.layers[k]; ui.layers[k] = viewer.layers[k]; save(); viewer.applyLayers(); toolbar(); }
function togglePanel() { ui.side = !ui.side; save(); document.body.classList.toggle('noside', !ui.side); toolbar(); }
function openTab(t: string) { ui.tab = t; if (!ui.side) togglePanel(); save(); panel(); }
function zeroAll() { sweeping = undefined; viewer.resetJoints(); panel(); }
function toggleCheck() { viewer.setChecking(!viewer.checking); if (viewer.checking) openTab('checks'); else panel(); toolbar(); }
function startCompare() { since = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); viewer.setBefore(model); }
function toggleCompare() { if (viewer.before) viewer.setBefore(); else { startCompare(); openTab('checks'); } panel(); toolbar(); }

// ---- hiding links ----
/** Kept in place instead of redrawing the panel, so that closed branches of the tree stay closed. */
let eyes: (() => void)[] = [];
function hide(names: string[], on: boolean) { viewer.setHidden(names, on); footer(); eyes.forEach(f => f()); checkers.forEach(f => f()); }
const showAll = () => hide([...viewer.hidden], false);
const isHidden = (n: string) => viewer.hidden.has(n);
/** The tick box in the tree: hiding a link takes the links after it along. Not stored: ticked again whenever the preview is opened. */
let withChildren = true;
function toggleLink(n: string) {
  const on = !isHidden(n), all = withChildren ? viewer.branch(n) : [n], what = all.length > 1 ? `${n} and ${plural(all.length - 1, 'link')} after it: ` : `${n}: `;
  hide(all, on); hint(what + (on ? 'hidden. H shows again, A shows all.' : 'visible.'));
}
function toggleChildren(n: string) {
  const after = viewer.branch(n).slice(1), on = after.some(x => !isHidden(x));
  if (!after.length) { hint(`${n} has no links after it.`); return; }
  hide(after, on); hint(`${plural(after.length, 'link')} after ${n}: ${on ? 'hidden. E shows again, A shows all.' : 'visible.'}`);
}
function toggleOnly(n: string) {
  const others = model!.links.map(l => l.name).filter(x => x !== n), only = !isHidden(n) && others.every(isHidden);
  if (only) showAll(); else { showAll(); hide(others, true); }
  hint(only ? 'All links are visible.' : `Only ${n} is visible. S or A shows all.`);
}
/** Runs f for the selected link, or the link that the selected joint moves. */
const withLink = (f: (n: string) => void) => () => {
  const n = selected?.kind === 'joint' ? model?.joints.find(j => j.name === selected!.name)?.child : selected?.name;
  if (n && model?.links.some(l => l.name === n)) f(n); else hint('Select a link first: click it in the 3D view or in the tree.');
};
let hinting = 0;
function hint(text: string) { if (error) return; const s = $('status'); s.className = ''; s.textContent = text; s.hidden = false; clearTimeout(hinting); hinting = window.setTimeout(status, 3000); }

const VIEWS: [string, string, number[], string][] = [['Front', 'Look from +X', [1, 0, 0.001], 'x'], ['Side', 'Look from +Y', [0, 1, 0.001], 'y'], ['Top', 'Look from +Z', [-0.001, 0, 1], 'u']];
const look = (d: number[]) => viewer.fit(new THREE.Vector3(...d).normalize());
function saveImage() { if (viewer.mode === 'none') { hint('There is no picture to save.'); return; } viewer.draw(true); vscode.postMessage({ type: 'png', data: viewer.renderer.domElement.toDataURL('image/png') }); }
function toggleInside() { ui.inside = !viewer.inside; save(); viewer.setInside(ui.inside); if (!viewer.checking) toggleCheck(); else openTab('checks'); }
// Single keys, only while the preview itself is focused. Anything with Ctrl/Alt/Shift/Meta is left to VS Code. Nothing here changes the robot's code.
const ACTIONS: [string, [string, string, () => void][]][] = [
  ['Selected link', [['h', 'Hide or show it', withLink(toggleLink)], ['e', 'Keep it, hide or show the links after it', withLink(toggleChildren)], ['s', 'Show only this link', withLink(toggleOnly)], ['a', 'Show all links', () => { showAll(); hint('All links are visible.'); }], ['v', 'Zoom to it', withLink(n => viewer.fit(undefined, n))]]],
  ['View', [['f', 'Fit the visible links in view', () => viewer.fit()], ...VIEWS.map(([t, title, d, k]) => [k, `${t} view: ${title.toLowerCase().replace('x', 'X').replace('y', 'Y').replace('z', 'Z')}`, () => look(d)] as [string, string, () => void]), ['g', 'Save image', saveImage], ['p', 'Side panel', togglePanel]]],
  ['Tools', [['z', 'All joints to zero', zeroAll], ['c', 'Self-collision', toggleCheck], ['n', 'Self-collision inside links', toggleInside], ['b', 'Compare before and after', toggleCompare], ['d', 'Degrees or radians', () => { ui.deg = !ui.deg; save(); panel(); }]]],
  ['Tabs', [['j', 'Joints', () => openTab('joints')], ['i', 'Inspect', () => openTab('inspect')], ['t', 'Tree', () => openTab('tree')], ['o', 'Pose', () => openTab('pose')], ['k', 'Checks', () => openTab('checks')], ['r', 'Robot', () => openTab('robot')]]],
];
const KEYS = new Map(ACTIONS.flatMap(([, list]) => list.map(([k, , f]) => [k, f] as const)));
function toggleHelp() {
  const old = document.getElementById('keys'); if (old) { old.remove(); return; }
  const row = (k: string, t: string) => h('div', { className: 'key' }, h('kbd', {}, k.toUpperCase()), h('span', {}, t));
  $('view').append(h('div', { id: 'keys', role: 'dialog', ariaLabel: 'Keys' }, h('div', { className: 'head' }, h('b', {}, 'Keys'), h('span', { className: 'dim' }, 'Click the preview first. ? or Esc closes this list.'), h('button', { className: 'mini', ariaLabel: 'Close', title: 'Close', onclick: toggleHelp }, '✕')),
    h('div', { className: 'cols' }, ...ACTIONS.map(([t, list]) => h('div', {}, h('h4', {}, t), ...list.map(([k, text]) => row(k, text)))), h('div', {}, h('h4', {}, 'Show or hide'), ...LAYERS.map(([, t], i) => row(String(i + 1), t))))));
}
window.addEventListener('keydown', e => {
  if (e.ctrlKey || e.altKey || e.metaKey || (e.shiftKey && e.key !== '?') || e.repeat) return;
  const t = e.target as HTMLElement;
  if (t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox')) return;
  const k = e.key.toLowerCase(), layer = /^[1-9]$/.test(k) ? LAYERS[+k - 1] : undefined;
  if (layer) toggleLayer(layer[0]); else if (k === '?' || (k === 'escape' && document.getElementById('keys'))) toggleHelp(); else if (model && KEYS.has(k)) KEYS.get(k)!(); else return;
  e.preventDefault();
});
function tool(ic: Icon, name: string, title: string, on: () => void, state?: boolean, label = false) {
  return h('button', { className: 'tool' + (state ? ' on' : ''), title, ariaLabel: name, ...(state === undefined ? {} : { ariaPressed: String(state) }), onclick: on }, icon(ic), label && h('span', { className: 'text' }, name));
}
const sep = () => h('span', { className: 'sep' });
function toolbar() {
  const bar = $('bar'), focus = document.activeElement?.getAttribute('aria-label'); bar.textContent = '';
  bar.append(h('div', { className: 'group' }, ...LAYERS.map(([k, text, title, ic], i) => tool(ic, text, `${title} (${i + 1})`, () => toggleLayer(k), viewer.layers[k], true))), sep(),
    h('div', { className: 'group' }, tool('collide', 'Self-collision', 'Mark links whose collision shapes overlap (C)', toggleCheck, viewer.checking), tool('compare', 'Compare', 'Compare with the robot as it is now while you edit (B)', toggleCompare, !!viewer.before)), sep());
  bar.append(h('div', { className: 'group' }, tool('fit', 'Fit', 'Fit the visible links in view (F)', () => viewer.fit()), ...VIEWS.map(([t, title, d, k]) => h('button', { className: 'tool txt', title: `${title} (${k.toUpperCase()})`, ariaLabel: t, onclick: () => look(d) }, t))), h('span', { className: 'gap' }));
  if (viewer.layers.inertia) bar.append(select([['box', 'Inertia: box'], ['ellipsoid', 'Inertia: ellipsoid']], viewer.inertiaShape, 'Inertia shape', v => { viewer.inertiaShape = ui.inertia = v as any; save(); viewer.decorate(); viewer.applyLayers(); }));
  const modes: [string, string][] = [['none', 'Colour: normal'], ['mass', 'Colour: mass'], ['damping', 'Colour: joint damping'], ['friction', 'Colour: joint friction'], ['effort', 'Colour: max effort'], ['velocity', 'Colour: max velocity'], ['mu1', 'Colour: contact mu1'], ['mu2', 'Colour: contact mu2']];
  bar.append(select(modes, viewer.colorMode, 'Colour links by value', v => { viewer.colorMode = v as ColorMode; ui.color = v; save(); viewer.tint(); legend(); }));
  if (viewer.layers.com || viewer.layers.axes || viewer.layers.frames || viewer.layers.labels || viewer.layers.sensors)
    bar.append(h('input', { type: 'range', min: '0.2', max: '3', step: '0.1', value: String(viewer.markerScale), title: 'Marker size', ariaLabel: 'Marker size', className: 'small', oninput: (e: any) => { viewer.markerScale = ui.marker = +e.target.value; save(); viewer.decorate(); viewer.applyLayers(); } }));
  bar.append(tool('camera', 'Save image', 'Save the 3D view as a PNG image (G)', saveImage),
    tool('keyboard', 'Keys', 'Show all keys (?)', toggleHelp),
    tool('panel', 'Panel', 'Show or hide the side panel (P)', togglePanel, ui.side));
  if (focus) bar.querySelector<HTMLElement>(`[aria-label="${CSS.escape(focus)}"]`)?.focus();
}
function select(opts: (string | [string, string])[], value: string, title: string, on: (v: string) => void) {
  const s = h('select', { title, ariaLabel: title }, ...opts.map(o => { const [v, t] = typeof o === 'string' ? [o, o] : o; return h('option', { value: v }, t); })) as HTMLSelectElement;
  s.value = value; s.onchange = () => on(s.value); return s;
}
function legend() {
  const l = $('legend'), r = viewer.range(); l.textContent = ''; l.hidden = viewer.colorMode === 'none';
  if (l.hidden) return;
  if (!r) { l.append('No link has this value'); return; }
  const c = (t: number) => '#' + ramp(t).getHexString();
  if (r[0] === r[1]) l.append(h('i', { className: 'dot', style: `background:${c(0.5)}` }), `${fmt(r[0])} everywhere it is set`);
  else l.append(fmt(r[0]), h('i', { style: `background:linear-gradient(90deg,${[0, .25, .5, .75, 1].map(c).join(',')})` }), fmt(r[1]));
  l.append(h('i', { className: 'dot none' }), h('span', { className: 'dim' }, 'not set'));
}
function footer() {
  const f = $('foot'); f.textContent = '';
  if (!model) return;
  const e = model.diags.filter(d => d.severity === 'error').length, w = model.diags.filter(d => d.severity === 'warning').length;
  const item = (title: string, t: string, ...k: Kid[]) => h('button', { className: 'stat', title, onclick: () => openTab(t) }, ...k);
  f.append(item('Robot details', 'robot', model.name || 'Unnamed robot'), item('Problems in this robot', 'checks', icon('error'), String(e), icon('warning'), String(w)));
  const odds = model.links.filter(l => odd(l.name)).length;
  if (odds) f.append(item(`${plural(odds, 'link')}: inertia does not match mass and volume. Shown with a star in the tree.`, 'tree', star(), String(odds)));
  if (viewer.checking) { const n = viewer.hits.length + viewer.innerHits.length; const b = item('Self-collision', 'checks', icon(n ? 'collide' : 'check'), n ? plural(n, 'collision') : 'No collisions'); if (n) b.classList.add('alert'); f.append(b); }
  const gone = viewer.hiddenNow().length;
  if (gone) f.append(h('button', { className: 'stat', title: 'Click to show all links (A)', onclick: showAll }, icon('hide'), `${gone} hidden`));
  if (viewer.before) f.append(item('Changes since comparing started', 'checks', icon('compare'), plural(changes(viewer.before, model).length, 'change')));
  if (viewer.mode !== 'gpu') f.append(h('button', { className: 'stat', title: 'The graphics card cannot be used in this window. Click to try again.', onclick: tryGpu }, icon('warning'), viewer.mode === 'cpu' ? 'CPU drawing' : 'No 3D picture'));
  f.append(h('span', { className: 'gap' }));
  if (selected) f.append(h('span', { className: 'stat' }, selected.name));
  f.append(h('span', { className: 'stat' }, plural(model.links.length, 'link')), h('span', { className: 'stat' }, plural(model.joints.length, 'joint')), h('span', { className: 'stat' }, `${fmt(viewer.totals().mass, 3)} kg`), h('span', { className: 'stat dim', title: 'Version of this preview' }, `v${__VERSION__}`));
}

// ---- panel ----
const TABS: [string, string][] = [['joints', 'Joints'], ['inspect', 'Inspect'], ['tree', 'Tree'], ['pose', 'Pose'], ['checks', 'Checks'], ['robot', 'Robot']];
function tabs() {
  const t = $('tabs'); t.textContent = '';
  const bad = (model?.diags.filter(d => d.severity !== 'info').length ?? 0) + viewer.failed.length + (viewer.checking ? viewer.hits.length + viewer.innerHits.length : 0);
  for (const [k, text] of TABS) t.append(h('button', { className: ui.tab === k ? 'on' : '', role: 'tab', ariaSelected: String(ui.tab === k), onclick: () => openTab(k) }, text, k === 'checks' && bad ? h('b', { className: 'badge' }, String(bad)) : undefined));
}
let syncers: (() => void)[] = [], checkers: (() => void)[] = [];
let timer = 0;
function panel() {
  tabs(); footer(); syncers = []; checkers = []; eyes = [];
  const p = $('panel'), top = p.dataset.tab === ui.tab ? p.scrollTop : 0;
  p.dataset.tab = ui.tab; p.textContent = '';
  if (!model) return;
  ({ joints: jointsTab, inspect: inspectTab, tree: treeTab, pose: poseTab, checks: checksTab, robot: robotTab } as Record<string, (p: HTMLElement, m: Model) => void>)[ui.tab](p, model);
  p.scrollTop = top;
}
viewer.onChange = () => syncers.forEach(f => f());
let lastHits = '';
viewer.onCheck = () => { const k = viewer.hits.join() + '/' + viewer.innerHits.map(h => h.a + h.b).join(); if (k !== lastHits) { lastHits = k; tabs(); footer(); } checkers.forEach(f => f()); };
/** Collapsible section with a VS Code style header. */
function section(title: string, count: string | number | undefined, ...kids: Kid[]) {
  const d = h('details', { className: 'section', open: !ui.closed.includes(title) }, h('summary', {}, h('span', {}, title), count !== undefined && h('span', { className: 'count' }, String(count))), h('div', { className: 'body' }, ...kids)) as HTMLDetailsElement;
  d.ontoggle = () => { ui.closed = ui.closed.filter((x: string) => x !== title); if (!d.open) ui.closed.push(title); save(); };
  return d;
}
const act = (ic: Icon, title: string, on: () => void, cls = '') => h('button', { className: 'mini ' + cls, title, ariaLabel: title, onclick: on }, icon(ic));
const note = (t: string) => h('p', { className: 'note' }, t);
const fact = (k: string, v: string | Node, cls = '') => h('div', { className: 'fact ' + cls }, h('span', { className: 'dim' }, k), h('span', { className: 'val' }, v));

let sweeping: { name: string; t: number } | undefined;
function range(j: Joint, i: number): [number, number] {
  if ((j.type === 'revolute' || j.type === 'prismatic') && j.limit && j.limit.upper > j.limit.lower && (j.type === 'prismatic' || j.limit.upper - j.limit.lower < 100)) return [j.limit.lower, j.limit.upper];
  return angular(j, i) ? [-Math.PI, Math.PI] : [-viewer.size, viewer.size];
}
function sweep() {
  if (!sweeping) return;
  const j = viewer.joints.get(sweeping.name)?.j;
  if (!j || !dofs(j).length) { sweeping = undefined; return; }
  const [a, b] = range(j, 0);
  sweeping.t += 0.015;
  viewer.setJoint(j.name, 0, a + (b - a) * (0.5 - 0.5 * Math.cos(sweeping.t)));
  requestAnimationFrame(sweep);
}
const show = (j: Joint, i: number, v: number) => angular(j, i) ? ui.deg ? `${fmt(v * 180 / Math.PI, 1)}°` : `${fmt(v)} rad` : `${fmt(v)} m`;
let filter = '', naming = false;
function posesSection() {
  const add = () => { naming = true; panel(); $('panel').querySelector<HTMLInputElement>('.posename')?.focus(); };
  const input = h('input', { type: 'text', className: 'posename', placeholder: 'Name, then Enter', ariaLabel: 'Pose name', maxLength: 60 }) as HTMLInputElement;
  let done = false;
  const finish = (keep: boolean) => {
    if (done) return; done = true; naming = false;
    const name = input.value.trim();
    if (keep && name) { store.poses = [...store.poses.filter(x => x.name !== name), { name, q: Object.fromEntries([...viewer.q].filter(([, v]) => v.length).map(([k, v]) => [k, [...v]])) }]; persist(); }
    panel();
  };
  input.onkeydown = e => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); };
  input.onblur = () => finish(true);
  return section('Saved poses', store.poses.length || undefined,
    ...store.poses.map(p => h('div', { className: 'item' }, h('button', { className: 'grow', title: 'Move the robot to this pose', onclick: () => { sweeping = undefined; viewer.setPoseValues(p.q); } }, p.name), act('trash', `Delete pose ${p.name}`, () => { store.poses = store.poses.filter(x => x !== p); persist(); panel(); }, 'quiet'))),
    naming ? input : h('button', { className: 'item add', onclick: add }, icon('plus'), 'Save current pose'));
}
function jointsTab(p: HTMLElement, m: Model) {
  const moving = m.joints.filter(j => j.type !== 'fixed');
  if (!moving.length) { p.append(note('This robot has no moving joints.')); return; }
  const list = h('div');
  const head = h('div', { className: 'tools' }, act('reset', 'All joints to zero (Z)', zeroAll), act('shuffle', 'Random pose', () => { sweeping = undefined; for (const j of moving) if (!j.mimic) dofs(j).forEach((_, i) => { const [a, b] = range(j, i); viewer.q.get(j.name)![i] = a + Math.random() * (b - a); }); viewer.applyJoints(); viewer.updateTotal(); viewer.onChange(); }),
    h('span', { className: 'gap' }), h('div', { className: 'seg' }, ...[true, false].map(d => h('button', { className: ui.deg === d ? 'on' : '', ariaPressed: String(ui.deg === d), onclick: () => { ui.deg = d; save(); panel(); } }, d ? 'deg' : 'rad'))));
  if (moving.length > 10) {
    const f = h('input', { type: 'text', className: 'filter', placeholder: 'Filter joints', ariaLabel: 'Filter joints', value: filter }) as HTMLInputElement;
    f.oninput = () => { filter = f.value; draw(); };
    head.insertBefore(f, head.children[2]);
  } else filter = '';
  const draw = () => { syncers = []; list.textContent = ''; for (const j of moving) if (j.name.toLowerCase().includes(filter.toLowerCase())) list.append(jointRow(j)); if (!list.children.length) list.append(note('No joint matches the filter.')); };
  draw();
  p.append(posesSection(), section('Joints', moving.length, head, list));
}
function jointRow(j: Joint) {
  const box = h('div', { className: 'joint' + (selected?.name === j.name ? ' sel' : '') });
  const play = dofs(j).length === 1 && act(sweeping?.name === j.name ? 'stop' : 'play', sweeping?.name === j.name ? 'Stop' : 'Move through the full range', () => { const on = sweeping?.name === j.name; sweeping = undefined; if (!on) { const [a, b] = range(j, 0), v = viewer.value(j.name); sweeping = { name: j.name, t: Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (v - a) / (b - a || 1)))) }; requestAnimationFrame(sweep); } panel(); });
  box.append(h('div', { className: 'row' }, h('button', { className: 'name', title: 'Show this joint and its code', onclick: () => pickJoint(j.name) }, j.name), h('span', { className: 'type' }, j.mimic ? 'mimic' : j.type), play));
  if (j.mimic) { const v = h('span', { className: 'val' }), f = () => v.textContent = show(j, 0, viewer.value(j.name)); f(); syncers.push(f); box.append(h('div', { className: 'meta' }, `${j.mimic.joint} × ${fmt(j.mimic.multiplier)}${j.mimic.offset ? ` + ${fmt(j.mimic.offset)}` : ''} = `, v)); }
  dofs(j).forEach((d, i) => {
    const [a, b] = range(j, i), k = ui.deg && angular(j, i) ? 180 / Math.PI : 1;
    const s = h('input', { type: 'range', min: String(a), max: String(b), step: 'any', ariaLabel: `${j.name} ${d}`, title: `${show(j, i, a)} to ${show(j, i, b)}` }) as HTMLInputElement;
    const n = h('input', { type: 'number', step: k > 1 ? '1' : '0.01', ariaLabel: `${j.name} ${d} value` }) as HTMLInputElement;
    const f = () => { const v = viewer.q.get(j.name)?.[i] ?? 0; s.value = String(v); s.style.setProperty('--p', `${Math.max(0, Math.min(1, (v - a) / (b - a || 1))) * 100}%`); if (document.activeElement !== n) n.value = String(+(v * k).toFixed(k > 1 ? 1 : 3)); const e = (b - a) * 0.02, lim = j.type === 'revolute' || j.type === 'prismatic'; s.classList.toggle('edge', lim && (v <= a + e || v >= b - e)); s.classList.toggle('soft', !!j.soft && j.soft.upper > j.soft.lower && (v < j.soft.lower || v > j.soft.upper)); };
    s.oninput = () => { sweeping = undefined; viewer.setJoint(j.name, i, +s.value); };
    n.onchange = () => { sweeping = undefined; viewer.setJoint(j.name, i, viewer.clamp(j, (+n.value || 0) / k)); };
    f(); syncers.push(f);
    box.append(h('div', { className: 'row slide' }, d && h('span', { className: 'dof' }, d), s, n, h('span', { className: 'unit' }, angular(j, i) ? (ui.deg ? '°' : 'rad') : 'm')));
  });
  const facts = [j.damping !== undefined && `damping ${fmt(j.damping)}`, j.friction !== undefined && `friction ${fmt(j.friction)}`, j.limit?.effort !== undefined && `effort ${fmt(j.limit.effort)}`, j.limit?.velocity !== undefined && `velocity ${fmt(j.limit.velocity)}`].filter(Boolean).join('  ·  ');
  if (facts) box.append(h('div', { className: 'meta' }, facts));
  return box;
}

/** Every tag and attribute, exactly as written after xacro. Clicking jumps to its line. */
function xmlView(e: El, depth = 0): HTMLElement {
  const at = (line: number) => () => reveal({ ...e.src, line, endLine: line });
  const attrs = Object.entries(e.attrs).map(([k, v]) => h('button', { className: 'attr', title: `Go to line ${e.attrLines[k] ?? e.src.line}`, onclick: at(e.attrLines[k] ?? e.src.line) }, h('span', { className: 'k' }, k), h('span', { className: 'v' }, v)));
  const t = e.text.trim();
  return h('div', { className: depth ? 'xml in' : 'xml' }, h('button', { className: 'tag', title: `Go to line ${e.src.line}`, onclick: at(e.src.line) }, e.tag), t && h('span', { className: 'v only' }, t), ...attrs, ...e.children.map(c => xmlView(c, depth + 1)));
}
function inspectTab(p: HTMLElement, m: Model) {
  if (!selected) { p.append(note('Click a part of the robot, or put the cursor in a link or joint in the code.')); return; }
  const l = selected.kind === 'link' ? m.links.find(x => x.name === selected!.name) : undefined, j = selected.kind === 'joint' ? m.joints.find(x => x.name === selected!.name) : undefined;
  const it = l ?? j;
  if (!it) { p.append(note(`${selected.name} is no longer in the robot.`)); return; }
  p.append(h('div', { className: 'title' }, h('span', {}, it.name), h('span', { className: 'type' }, selected.kind)));
  const jl = (n: string) => h('a', { onclick: () => pickJoint(n) }, n), ll = (n: string) => h('a', { onclick: () => pickLink(n) }, n), span = (...k: Kid[]) => h('span', {}, ...k);
  const f: HTMLElement[] = [];
  if (l) {
    const pj = m.joints.find(x => x.child === l.name), cj = m.joints.filter(x => x.parent === l.name), i = l.inertial;
    f.push(fact('Parent joint', pj ? jl(pj.name) : 'none (root)'));
    if (cj.length) f.push(fact('Child joints', span(...cj.flatMap((x, n) => [n ? ', ' : '', jl(x.name)]))));
    if (i) {
      f.push(fact('Mass', `${fmt(i.mass)} kg`), fact('Centre of mass', i.origin.xyz.map(x => fmt(x)).join('  ')));
      if (i.mass > 0) f.push(fact('Inertia as box', equivalentSize(i, 'box').size.map(x => fmt(x, 3)).join(' × ') + ' m'));
      if (i.bad) f.push(fact('Inertia', i.bad, 'bad'));
    } else f.push(fact('Mass', 'no <inertial>'));
    f.push(fact('Shapes', `${l.visuals.length} visual, ${l.collisions.length} collision`));
    for (const [k, v] of Object.entries(l.contact)) f.push(fact(`Contact ${k}`, fmt(v)));
  } else if (j) {
    f.push(fact('Connects', span(ll(j.parent), ' → ', ll(j.child))), fact('Type', j.type));
    if (j.type !== 'fixed') {
      f.push(fact('Axis', j.axis.map(x => fmt(x, 3)).join('  ')));
      if (j.limit && j.type !== 'continuous') f.push(fact('Range', `${show(j, 0, j.limit.lower)} to ${show(j, 0, j.limit.upper)}`));
      f.push(fact('Max effort', j.limit?.effort === undefined ? 'not set' : `${fmt(j.limit.effort)} ${angular(j) ? 'N·m' : 'N'}`), fact('Max velocity', j.limit?.velocity === undefined ? 'not set' : `${fmt(j.limit.velocity)} ${angular(j) ? 'rad/s' : 'm/s'}`),
        fact('Damping', j.damping === undefined ? 'not set' : fmt(j.damping)), fact('Friction', j.friction === undefined ? 'not set' : fmt(j.friction)));
      if (j.soft) f.push(fact('Soft limits', `${show(j, 0, j.soft.lower)} to ${show(j, 0, j.soft.upper)}`));
    }
  }
  const check = l && inertiaSection(m, l.name);
  p.append(section('Summary', undefined, ...f), ...(check ? [check] : []), section('All values', undefined, xmlView(it.el), ...it.extra.map(e => xmlView(e))));
}
const odd = (l: string) => !!viewer.inertiaCheck(l)?.bad;
const star = () => h('span', { className: 'star', title: 'Inertia does not match the mass and volume of the shape' }, '★');
let fixed: { link: string; ok: boolean; text: string } | undefined;
/** Hint only. The code changes when the user presses Fix, and never otherwise. */
function inertiaSection(m: Model, name: string): HTMLElement | undefined {
  const c = viewer.inertiaCheck(name), i = m.links.find(l => l.name === name)?.inertial;
  if (!i || !c) return undefined;
  const msg = fixed?.link === name && h('div', { className: 'diag' }, icon(fixed.ok ? 'check' : 'warning'), h('span', {}, fixed.text));
  if (!c.want) return section('Inertia check', undefined, note(`Not checked: ${c.why}.`), ...(msg ? [msg] : []));
  const w = c.want, num = (x: number) => String(+x.toPrecision(4)), tiny = 1e-6 * Math.max(w.ixx, w.iyy, w.izz);
  const kids: Kid[] = [c.bad ? h('p', { className: 'verdict' }, star(), ` Does not match its mass and volume (${fmt(c.diff! * 100, 0)}% off)`) : h('p', { className: 'verdict' }, icon('check'), ' Matches its mass and volume'),
    fact('Volume', `${fmt(c.volume! * 1e6, 2)} cm³`), fact('Average density', `${fmt(i.mass / c.volume!, 0)} kg/m³`)];
  if (c.comOff) kids.push(note(`The centre of mass in your code is ${fmt(c.comOff * 1000, 1)} mm away from the centre of the shape, so the weight is not spread evenly and the calculated values are probably not right for this part.`));
  if (c.bad) {
    kids.push(h('div', { className: 'cmp' }, ...['', 'In your code', 'Calculated'].map(t => h('span', { className: 'dim' }, t)), ...TERMS.flatMap(k => [h('span', { className: 'dim' }, k), h('span', {}, num(i.I[k])), h('span', {}, Math.abs(w[k]) < tiny ? '0' : num(w[k]))])),
      note(`Calculated for one solid material.${c.shapes! > 1 ? ' Shapes that overlap are counted twice.' : ''} Keep your values if they come from CAD, or if there is a motor or battery inside.`));
    if (!m.note) kids.push(h('button', { className: 'primary', title: 'Writes the calculated inertia into your code', onclick: () => {
      const targets = Object.fromEntries(m.links.flatMap(l => { const t = viewer.inertiaCheck(l.name)?.want; return t ? [[l.name, t]] : []; }));
      vscode.postMessage({ type: 'fixInertia', link: name, targets });
    } }, 'Fix inertia in code'));
  }
  return section('Inertia check', undefined, ...kids, msg);
}
function treeTab(p: HTMLElement, m: Model) {
  const kids = new Map<string, Joint[]>();
  for (const j of m.joints) kids.set(j.parent, [...(kids.get(j.parent) ?? []), j]);
  const childs = new Set(m.joints.map(j => j.child)), box = h('div', { className: 'tree' });
  const is = (k: string, n: string) => selected?.kind === k && selected.name === n ? ' sel' : '';
  const node = (l: string, via?: Joint): HTMLElement => {
    const js = kids.get(l) ?? [];
    const eye = h('button', { className: 'mini eye', onclick: (e: Event) => { e.preventDefault(); toggleLink(l); } });
    const name = h('button', { className: 'name' + is('link', l), onclick: (e: Event) => { e.preventDefault(); pickLink(l); } }, l);
    const draw = () => { const off = isHidden(l), text = `${off ? 'Show' : 'Hide'} ${l}`; eye.replaceChildren(icon(off ? 'hide' : 'show')); eye.classList.toggle('off', off); name.classList.toggle('off', off); eye.title = `${text}${withChildren && viewer.branch(l).length > 1 ? ' and all links after it' : ''} (H)`; eye.ariaLabel = text; };
    draw(); eyes.push(draw);
    const line = [eye, name, odd(l) && star(), via && h('button', { className: 'type' + is('joint', via.name), title: `Joint ${via.name}`, onclick: (e: Event) => { e.preventDefault(); pickJoint(via.name); } }, via.type)];
    return js.length ? h('details', { open: true }, h('summary', {}, ...line), h('div', { className: 'in' }, ...js.map(j => node(j.child, j)))) : h('div', { className: 'leaf' }, ...line);
  };
  for (const l of m.links) if (!childs.has(l.name)) box.append(node(l.name));
  const all = h('button', { className: 'item add', onclick: showAll }), draw = () => { const n = viewer.hiddenNow().length; all.hidden = !n; all.replaceChildren(icon('show'), `Show all links (${n} hidden)`); };
  draw(); eyes.push(draw);
  const tick = h('label', { className: 'tick', title: 'For the eye and the H key' }, h('input', { type: 'checkbox', checked: withChildren, onchange: (e: any) => { withChildren = e.target.checked; eyes.forEach(f => f()); } }), ' Hide children too');
  p.append(h('div', { className: 'treetop' }, tick), all, box);
}
function poseTab(p: HTMLElement, m: Model) {
  const names = m.links.map(l => l.name), parents = new Set(m.joints.map(j => j.parent));
  const leaf = names.filter(n => !parents.has(n));
  const tip = names.includes(ui.tip) ? ui.tip : leaf.find(n => /tcp|tool|ee|end_?eff|grip/i.test(n)) ?? leaf[leaf.length - 1] ?? m.root, base = names.includes(ui.base) ? ui.base : m.root;
  if (!names.length) return;
  const out = h('div');
  const f = () => {
    const r = viewer.relPose(base, tip); out.textContent = '';
    if (!r) return;
    out.append(fact('xyz (m)', r.p.toArray().map(x => fmt(x)).join('  ')), fact('rpy (rad)', r.rpy.map(x => fmt(x)).join('  ')), fact('rpy (°)', r.rpy.map(x => fmt(x * 180 / Math.PI, 2)).join('  ')), fact('Quaternion xyzw', r.q.toArray().map(x => fmt(x)).join('  ')));
  };
  p.append(section('Pose between links', undefined, note('Position of one link seen from another, at the current joint positions.'),
    fact('Link', select(names, tip, 'Link', v => { ui.tip = v; save(); panel(); })), fact('Relative to', select(names, base, 'Relative to', v => { ui.base = v; save(); panel(); })), h('hr'), out));
  f(); syncers.push(f);
}
const where = (s: Src) => h('span', { className: 'where' }, `${s.file.split('/').pop()}:${s.line}`);
function checksTab(p: HTMLElement, m: Model) {
  const order = { error: 0, warning: 1, info: 2 }, ds = [...m.diags].sort((a: Diag, b: Diag) => order[a.severity] - order[b.severity]);
  p.append(section('Problems', ds.length + viewer.failed.length || undefined, ...ds.map(d => h('button', { className: 'diag', onclick: () => reveal(d.src) }, icon(d.severity), h('span', {}, d.message, ' ', where(d.src)))),
    ...viewer.failed.map(x => h('div', { className: 'diag' }, icon('error'), h('span', {}, `Mesh could not be shown: ${x}`))), !ds.length && !viewer.failed.length && note('No problems found.')));

  const box = h('div');
  const draw = () => {
    box.textContent = '';
    if (!viewer.checking) { box.append(note('Marks links red when their collision shapes overlap while you move the joints.'), h('button', { className: 'primary', onclick: toggleCheck }, 'Check self-collision')); return; }
    const none = m.links.filter(l => !l.collisions.length && l.visuals.length).length, link = (n: string) => h('a', { onclick: () => pickLink(n) }, isHidden(n) ? `${n} (hidden)` : n);
    const ignore = (a: string, b: string) => act('hide', a === b ? `Ignore inside ${a}` : `Ignore ${a} and ${b}`, () => { store.ignored.push(pairKey(a, b)); viewer.ignored = new Set(store.ignored); persist(); viewer.queueCheck(); }, 'quiet');
    const row = (a: string, b: string, ...kids: Kid[]) => h('div', { className: 'diag' }, icon('collide'), h('span', { className: 'grow' }, ...kids), ignore(a, b));
    box.append(h('label', { className: 'tick' }, h('input', { type: 'checkbox', checked: viewer.inside, onchange: (e: any) => { ui.inside = e.target.checked; save(); viewer.setInside(ui.inside); } }), ' Also check inside links'));
    if (!m.links.some(l => l.collisions.length)) box.append(note('This robot has no collision shapes, so there is nothing to check.'));
    else if (!viewer.hits.length) box.append(h('div', { className: 'diag' }, icon('check'), h('span', {}, 'No collisions between links in this pose')));
    for (const [a, b] of viewer.hits) box.append(row(a, b, link(a), ' and ', link(b)));
    if (viewer.inside) {
      box.append(note(viewer.innerHits.length ? 'Inside links (the same in every pose; shapes are numbered in code order):' : 'No overlap inside links.'));
      for (const { a, b, shapes } of viewer.innerHits) box.append(a === b ? row(a, b, link(a), `: shapes ${shapes.map(([x, y]) => `${x + 1} and ${y + 1}`).join(', ')}`) : row(a, b, link(a), ' and ', link(b), ' (fixed together)'));
    }
    if (store.ignored.length) box.append(h('button', { className: 'item add', onclick: () => { store.ignored = []; viewer.ignored = new Set(); persist(); viewer.queueCheck(); draw(); } }, icon('reset'), `Check ${plural(store.ignored.length, 'ignored pair')} again`));
    if (viewer.atRest.length) box.append(note(`Overlap at the joint is normal, so where these already overlap with all joints at zero is not reported: ${viewer.atRest.map(x => x.join(' + ')).join(', ')}.`));
    if (none) box.append(note(`${plural(none, 'visible link')} ${none === 1 ? 'has' : 'have'} no collision shape.`));
  };
  draw(); checkers.push(draw);
  p.append(section('Self-collision', undefined, box));

  if (!viewer.before) p.append(section('Compare', undefined, note('Remembers the robot as it is now. When you edit the code, the old position and shape stay visible in amber.'), h('button', { className: 'primary', onclick: toggleCompare }, 'Start comparing')));
  else {
    const cs = changes(viewer.before, m);
    p.append(section('Compare', cs.length || undefined, h('div', { className: 'tools' }, h('span', { className: 'dim' }, `Since ${since}`), h('span', { className: 'gap' }), h('button', { className: 'secondary', title: 'Use the current robot as the new starting point', onclick: () => { startCompare(); panel(); } }, 'Restart'), h('button', { className: 'secondary', onclick: toggleCompare }, 'Stop')),
      !cs.length && note('No changes yet.'), ...cs.slice(0, 200).map(c => h('button', { className: 'change', disabled: !c.src, onclick: () => c.src && reveal(c.src) }, h('span', {}, c.name, h('span', { className: 'dim' }, ` ${c.what}`)), (c.from !== undefined || c.to !== undefined) && h('span', { className: 'val' }, h('del', {}, c.from ?? 'not set'), ' → ', h('ins', {}, c.to ?? 'removed')))), cs.length > 200 && note(`${cs.length - 200} more changes not shown.`)));
  }
}
function robotTab(p: HTMLElement, m: Model) {
  const c = h('div'), f = () => { const t = viewer.totals(); c.textContent = ''; c.append(fact('Total mass', `${fmt(t.mass)} kg`), fact('Centre of mass', t.com ? t.com.toArray().map(x => fmt(x)).join('  ') : '–')); };
  f(); syncers.push(f);
  const mv = m.joints.filter(j => j.type !== 'fixed' && !j.mimic).length;
  p.append(h('div', { className: 'title' }, h('span', {}, m.name || 'Unnamed robot')), section('Summary', undefined, fact('File', m.file), fact('Links', String(m.links.length)), fact('Joints', `${m.joints.length} (${mv} movable)`), fact('Sensors', String(m.sensors.length)), c));
  if (m.args.length) {
    const send = (n: string, v?: string) => vscode.postMessage({ type: 'setArg', name: n, value: v });
    p.append(section('Xacro arguments', m.args.length, note('Changes here only affect this preview.'), ...m.args.map(a => {
      const tf = /^(true|false)$/i.test(a.default), i = tf ? h('input', { type: 'checkbox', ariaLabel: a.name, checked: /^true$/i.test(a.value), onchange: (e: any) => send(a.name, e.target.checked ? 'true' : 'false') }) : h('input', { type: 'text', ariaLabel: a.name, value: a.value, onchange: (e: any) => send(a.name, e.target.value) });
      return h('div', { className: 'fact' }, h('button', { className: 'name', onclick: () => reveal(a.src), title: `Default: ${a.default}` }, a.name), h('span', { className: 'val' }, i), a.value !== a.default && act('reset', `Back to default: ${a.default}`, () => send(a.name)));
    })));
  }
  if (m.other.length) p.append(section('Other tags', m.other.length, ...m.other.map(e => h('details', { className: 'other' }, h('summary', {}, e.tag, h('span', { className: 'type' }, e.attrs.name ?? e.attrs.reference ?? e.children[0]?.tag ?? '')), xmlView(e)))));
}

function pick(kind: 'link' | 'joint', n: string) {
  if (selected?.name !== n) fixed = undefined;
  selected = { kind, name: n };
  const j = kind === 'joint' ? model?.joints.find(x => x.name === n) : undefined, src = j?.el.src ?? model?.links.find(x => x.name === n)?.el.src;
  viewer.select(kind === 'joint' ? j?.child : n);
  if (src) reveal(src);
  if (ui.tab !== 'tree') ui.tab = 'inspect';
  panel();
}
const pickLink = (n: string) => pick('link', n), pickJoint = (n: string) => pick('joint', n);
viewer.onPick = n => { if (n) pickLink(n); else { selected = undefined; viewer.select(); panel(); } };
viewer.onLoaded = () => { status(); legend(); panel(); };

let error: { message: string; src?: Src; ros?: boolean } | undefined;
let cpuSeen = false;
const again = () => h('a', { onclick: tryGpu }, 'Try GPU again');
function tryGpu() { if (!viewer.useGpu()) hint('Still no graphics card in this window. Restarting VS Code may help.'); }
viewer.onMode = () => { status(); footer(); };
function status() {
  const s = $('status'); s.textContent = ''; s.className = '';
  if (error) {
    s.className = 'error';
    s.append(icon('error'), h('span', {}, h('b', {}, model ? 'Showing the last working version. ' : 'Cannot show this file. '), error.message, error.src ? h('a', { onclick: () => reveal(error!.src!) }, ` ${error.src.file.split('/').pop()}:${error.src.line}`) : '', error.ros ? h('a', { title: 'Runs the xacro program of your ROS installation on this file', onclick: () => vscode.postMessage({ type: 'useRos' }) }, ' Try with ROS xacro') : ''));
  } else if (viewer.pending) s.append('Loading meshes…');
  else if (viewer.failed.length) { s.className = 'warn'; s.append(icon('warning'), h('span', {}, `${plural(viewer.failed.length, 'mesh').replace('meshs', 'meshes')} could not be loaded. `, h('a', { onclick: () => openTab('checks') }, 'Show details'))); }
  else if (model?.note) s.append(icon('info'), h('span', {}, model.note));
  else if (viewer.mode === 'none') { s.className = 'warn'; s.append(icon('warning'), h('span', {}, 'The 3D picture cannot be drawn: neither the graphics card nor the CPU works in this window. The tabs still work. ', again())); }
  else if (viewer.mode === 'cpu' && !cpuSeen) s.append(icon('info'), h('span', {}, 'No graphics card: using CPU, slower. ', again()), h('button', { className: 'mini', title: 'Close', ariaLabel: 'Close', onclick: () => { cpuSeen = true; status(); } }, '✕'));
  s.hidden = !s.textContent;
}

window.addEventListener('message', e => {
  const m = e.data;
  if (m.type === 'file') { waiting.get(m.id)?.(m.data ? toBuffer(m.data) : null); waiting.delete(m.id); }
  else if (m.type === 'stored') { store = { poses: m.data?.poses ?? [], ignored: m.data?.ignored ?? [] }; viewer.ignored = new Set(store.ignored); viewer.queueCheck(); panel(); }
  else if (m.type === 'fixed') { fixed = m; panel(); }
  else if (m.type === 'model') {
    model = m.model as Model; error = undefined;
    viewer.setModel(model); status(); legend(); clearTimeout(timer);
    // Do not pull a control out from under the user while typing in the panel.
    const a = document.activeElement; if (!(a instanceof HTMLInputElement && (a.type === 'number' || a.type === 'text'))) panel(); else timer = window.setTimeout(() => { if (!naming) panel(); }, 500);
  } else if (m.type === 'error') { error = m; status(); }
  else if (m.type === 'cursor' && model) {
    const { links, joints } = m as { links: string[]; joints: string[] };
    if (!links.length && !joints.length) return;
    // The code of a macro stands for several links: keep the one that is selected.
    if (!(selected && (selected.kind === 'link' ? links : joints).includes(selected.name))) selected = links.length ? { kind: 'link', name: links[0] } : { kind: 'joint', name: joints[0] };
    const kids = joints.map(n => model!.joints.find(j => j.name === n)?.child ?? '');
    viewer.select(undefined, [...links, ...kids]);
    if (ui.tab === 'inspect' || ui.tab === 'tree') panel(); else footer();
  }
});
const toBuffer = (d: any): ArrayBuffer => d instanceof ArrayBuffer ? d : ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer : new Uint8Array(d).buffer;

const split = $('split');
const width = () => document.body.style.setProperty('--side', `${ui.width}px`);
split.onpointerdown = e => { split.setPointerCapture(e.pointerId); split.classList.add('drag'); };
split.onpointermove = e => { if (split.classList.contains('drag')) { ui.width = Math.round(Math.max(260, Math.min(innerWidth * 0.6, innerWidth - e.clientX))); width(); } };
split.onpointerup = () => { split.classList.remove('drag'); save(); };
width();
document.body.classList.toggle('noside', !ui.side);
toolbar(); panel();
vscode.postMessage({ type: 'ready' });
