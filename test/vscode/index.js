// Runs inside a real VS Code. Works on a temporary copy of a robot package.
const vscode = require('vscode'), assert = require('assert'), path = require('path'), fs = require('fs');
exports.run = async () => {
  const out = process.env.TEST_OUT, log = m => fs.appendFileSync(out, m + '\n');
  try {
    const pkg = process.env.TEST_PKG, main = path.join(pkg, 'urdf/so101.urdf.xacro'), links = path.join(pkg, 'urdf/links.xacro');
    const until = async (f, what) => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise(r => setTimeout(r, 100)); } throw new Error('timeout: ' + what); };
    const api = await vscode.extensions.getExtension('local.urdf-xacro-preview').activate();
    const doc = await vscode.workspace.openTextDocument(links); const ed = await vscode.window.showTextDocument(doc);
    log('language ' + doc.languageId);
    const p = await vscode.commands.executeCommand('urdfPreview.open');
    assert.equal(p.file, main, 'fragment opens its parent robot'); log('fragment -> ' + path.basename(p.file));
    await until(() => p.model && p.ready, 'webview ready'); log(`webview ready, ${p.model.links.length} links`);
    const errs = () => vscode.languages.getDiagnostics(doc.uri).map(d => `${d.severity}:${d.range.start.line + 1}:${d.message}`);
    // unsaved edit updates the model
    const replace = async (a, b) => { const t = doc.getText(), i = t.indexOf(a); assert.ok(i >= 0, a); let n = p.updates; await ed.edit(e => e.replace(new vscode.Range(doc.positionAt(i), doc.positionAt(i + a.length)), b)); await until(() => p.updates > n, 'update'); };
    const base = () => p.model.links.find(l => l.name === 'base_link').inertial.mass, m0 = base();
    const mass = /<mass value="[^"]+"/.exec(doc.getText())[0];
    await replace(mass, '<mass value="-2"'); assert.equal(base(), -2); assert.ok(doc.isDirty); assert.ok(errs().some(e => /mass is -2/.test(e))); log('unsaved edit live; warning: ' + errs()[0]);
    await replace('<mass value="-2"', mass); assert.equal(base(), m0); assert.deepEqual(errs(), []);
    // broken code: error shown on its line, old model kept
    await replace('<inertial>', '<inertial'); assert.ok(p.error); assert.equal(base(), m0); log('broken code: ' + errs()[0]);
    await replace('<inertial', '<inertial>'); assert.equal(p.error, undefined); assert.deepEqual(errs(), []);
    // change on disk by another program
    const j = path.join(pkg, 'urdf/joints.xacro'), n = p.updates; fs.appendFileSync(j, '\n'); await until(() => p.updates > n, 'disk change'); log('disk change picked up');
    // click-to-code
    const s = p.model.joints[2].el.src; await p.receive({ type: 'reveal', src: s });
    const v = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath === s.file); assert.equal(v.selection.active.line + 1, s.line); log(`reveal ${path.basename(s.file)}:${s.line}`);
    await p.receive({ type: 'store', data: { poses: [{ name: 'a', q: {} }], ignored: [] } }); const before = fs.readFileSync(main, 'utf8') + doc.getText();
    p.panel.dispose(); const again = await vscode.commands.executeCommand('urdfPreview.open'); assert.equal(again.ctx.globalState.get('robot:' + main).poses[0].name, 'a'); assert.equal(fs.readFileSync(main, 'utf8') + doc.getText(), before); log('saved poses survive closing the preview'); again.panel.dispose(); assert.equal(api.previews.size, 0); assert.deepEqual(vscode.languages.getDiagnostics(doc.uri), []); log('PASS');
  } catch (e) { log('FAIL ' + e.stack); throw e; }
};
