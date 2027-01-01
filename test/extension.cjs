// Runs the built extension against a small stand-in for VS Code: mesh changes, and the ROS fallback.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), Module = require('module');
const watchers = [], none = () => ({ dispose() {} }), posts = []; let receive, shown;
const uri = p => ({ fsPath: p, path: p, scheme: 'file', toString: () => p });
class Range { constructor(...a) { this.a = a; } }
class Position extends Range { constructor(line, character) { super(line, character); this.line = line; this.character = character; } }
const cursorMoved = [], applied = [], docs = [];
class WorkspaceEdit { list = []; replace(u, r, t) { this.list.push([u.fsPath, r.a[0], r.a[1], t]); } }
const vscode = { WorkspaceEdit, TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 }, TextEditorRevealType: {},
  Uri: { file: uri, joinPath: (u, ...p) => uri(path.join(u.fsPath, ...p)) }, Range, Position, Selection: Range, RelativePattern: class { constructor(b) { this.dir = b.fsPath; } },
  Diagnostic: class { constructor(r, m) { this.message = m; } }, DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 }, ViewColumn: { One: 1, Beside: -2 },
  languages: { createDiagnosticCollection: () => ({ set() {}, delete() {}, dispose() {} }) }, commands: { registerCommand: none },
  workspace: { isTrusted: true, textDocuments: docs, applyEdit: async x => { applied.push(x.list); return true; }, openTextDocument: async u => { const t = fs.readFileSync(u.fsPath, 'utf8'); let d = docs.find(x => x.uri.fsPath === u.fsPath); if (!d) docs.push(d = { uri: u, getText: () => t, positionAt: i => i }); return d; }, workspaceFolders: [], getConfiguration: () => ({ get: (k, d) => k === 'delay' ? 10 : d }), onDidChangeTextDocument: none, onDidChangeConfiguration: none, asRelativePath: p => p,
    createFileSystemWatcher: p => { const w = { dir: p.dir, onDidChange: f => { w.change = f; }, onDidCreate: f => { w.create = f; }, onDidDelete() {}, dispose() {} }; watchers.push(w); return w; } },
  window: { activeTextEditor: undefined, visibleTextEditors: [], showTextDocument: async u => shown = { document: { uri: u, languageId: 'xacro', fileName: u.fsPath }, revealRange() {} }, onDidChangeTextEditorSelection: f => { cursorMoved.push(f); return none(); }, showInformationMessage() {}, createWebviewPanel: () => ({ webview: { asWebviewUri: u => u.fsPath, cspSource: '', onDidReceiveMessage: f => { receive = f; }, postMessage: m => { posts.push(m); } }, onDidDispose() {}, reveal() {} }) },
};
const load = Module._load; Module._load = (r, ...a) => r === 'vscode' ? vscode : load(r, ...a);
const store = { get: (k, d) => d, update: async () => {} };
const until = async (f, what) => { for (let i = 0; i < 200; i++) { if (f()) return; await new Promise(r => setTimeout(r, 50)); } throw new Error('timeout: ' + what); };
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-ext-')), mesh = path.join(dir, 'meshes'); fs.mkdirSync(mesh); fs.mkdirSync(path.join(dir, 'urdf'));
  try {
    const core = require('../dist/core.js'), api = require('../dist/extension.js').activate({ subscriptions: [], extensionUri: uri(path.join(__dirname, '..')), workspaceState: store, globalState: store });
    const f = path.join(dir, 'urdf/r.urdf'), stl = path.join(mesh, 'a.stl'), later = path.join(mesh, 'b.stl');
    fs.writeFileSync(stl, 'old'); fs.writeFileSync(f, `<robot name="r"><link name="l">${[stl, later].map(p => `<visual><geometry><mesh filename="${p}"/></geometry></visual>`).join('')}</link></robot>`);
    const p = await api.open(uri(f)), w = watchers.find(x => x.dir === mesh), key = () => p.model.links[0].visuals.map(v => v.geom.key);
    assert.ok(w, 'the mesh folder is watched');
    const k = key(); let n = p.updates; fs.writeFileSync(stl, 'new'); fs.utimesSync(stl, 1, 1); w.change(uri(stl)); await until(() => p.updates > n, 'mesh change'); assert.notEqual(key()[0], k[0], 'changed mesh is loaded again');
    n = p.updates; fs.writeFileSync(later, 'x'); w.create(uri(later)); await until(() => p.updates > n, 'new mesh'); assert.ok(key()[1], 'a missing mesh appears once it is exported');
    n = p.updates; w.change(uri(path.join(mesh, 'other.stl'))); await new Promise(r => setTimeout(r, 60)); assert.equal(p.updates, n, 'unrelated files are ignored');
    // Valid Python that the preview does not support
    const x = path.join(dir, 'urdf/r.xacro'), text = v => `<robot name="r" xmlns:xacro="http://www.ros.org/wiki/xacro"><link name="${v}"/></robot>`;
    fs.writeFileSync(x, text("${'a b c'.split(' ', 1)[0]}")); const q = await api.open(uri(x)), ros = !!core.findRos(); await receive({ type: 'ready' });
    const e = posts.filter(m => m.type === 'error').pop(); assert.equal(e.ros, ros); assert.equal(q.model, undefined);
    if (ros) {
      await receive({ type: 'useRos' }); await until(() => q.model, 'ROS xacro'); assert.equal(q.model.links[0].name, 'a'); assert.match(q.model.note, /ROS/); assert.equal(q.error, undefined);
      n = q.updates; fs.writeFileSync(x, text('own')); q.update(); assert.equal(q.model.links[0].name, 'own'); assert.equal(q.model.note, undefined, 'back to the built-in engine as soon as it can read the file');
    }
    // Clicking a link moves the code cursor; only the user's own moves select from the code.
    {
      const m = path.join(dir, 'urdf/m.urdf'); fs.writeFileSync(m, '<robot name="m">\n<link name="one"/>\n</robot>'); await api.open(uri(m)); await receive({ type: 'ready' }); const count = () => posts.filter(x => x.type === 'cursor').length, at = (line, character) => ({ line, character }), n0 = count();
      await receive({ type: 'reveal', src: { file: m, line: 2, endLine: 2 } }); const move = (kind, p) => { const s = { active: p }; shown.selection = s; cursorMoved.forEach(f => f({ kind, textEditor: shown, selections: [s] })); };
      move(3, at(1, 0)); assert.equal(count(), n0, 'own move'); move(2, at(1, 0)); assert.ok(count() > n0, 'mouse'); const n1 = count(); move(3, at(1, 3)); assert.ok(count() > n1, 'go to a symbol');
    }
    // Inertia: opening, editing and checking change nothing; pressing Fix asks VS Code for exactly the inertia numbers.
    const b = path.join(dir, 'urdf/b.urdf'), code = '<robot name="b"><link name="l"><inertial><mass value="12"/><inertia ixx="9" ixy="0" ixz="0" iyy="5" iyz="0" izz="2"/></inertial></link></robot>';
    fs.writeFileSync(b, code); await api.open(uri(b)); await receive({ type: 'ready' }); assert.equal(applied.length, 0, 'nothing changes without pressing Fix');
    await receive({ type: 'fixInertia', link: 'l', targets: { l: { ixx: 13, ixy: 0, ixz: 0, iyy: 10, iyz: 0, izz: 5 } } });
    assert.equal(applied.length, 1); assert.deepEqual(applied[0].map(x => [code.slice(x[1], x[2]), x[3]]), [['9', '13'], ['5', '10'], ['2', '5']]);
    assert.equal(posts.filter(m => m.type === 'fixed').pop().ok, true); assert.equal(fs.readFileSync(b, 'utf8'), code, 'the file on disk is left alone until the user saves');
    await receive({ type: 'fixInertia', link: 'nope', targets: {} }); assert.equal(applied.length, 1); assert.equal(posts.filter(m => m.type === 'fixed').pop().ok, false);
    console.log('extension test passed'); process.exit(0);
  } catch (e) { console.error(e); process.exit(1); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})();
