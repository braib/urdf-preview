import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Src } from './xml';
import { ArgInfo, processXacro } from './xacro';
import { findRoots, nodeHost, PackageIndex } from './packages';
import { buildModel, Model } from './urdf';
import { findRos, rosXacro } from './ros';
import { planInertia } from './fix';
import type { Tensor } from './inertia';

const isRobot = (d?: vscode.TextDocument) => !!d && d.uri.scheme === 'file' && /\.(urdf|xacro)$/i.test(d.fileName);
const READABLE = /\.(stl|dae|obj|mtl|glb|gltf|png|jpe?g|bmp|gif|webp|tga|tiff?)$/i;

export function activate(ctx: vscode.ExtensionContext) {
  const diags = vscode.languages.createDiagnosticCollection('urdf-preview');
  const previews = new Map<string, Preview>();
  const open = async (uri?: vscode.Uri) => {
    const file = uri?.fsPath ?? vscode.window.activeTextEditor?.document.uri.fsPath;
    if (!file || !/\.(urdf|xacro)$/i.test(file)) { vscode.window.showInformationMessage('Open a .urdf or .xacro file first.'); return; }
    const root = await chooseRoot(file);
    if (!root) return;
    const old = previews.get(root);
    if (old) { old.panel.reveal(undefined, true); return old; }
    const p = new Preview(ctx, root, diags, () => previews.delete(root));
    previews.set(root, p);
    return p;
  };
  ctx.subscriptions.push(diags, vscode.commands.registerCommand('urdfPreview.open', open));
  // Used by the automated test only.
  return { open, previews };
}
export function deactivate() {}

const readNow = (f: string) => {
  const d = vscode.workspace.textDocuments.find(x => x.uri.scheme === 'file' && x.uri.fsPath === f);
  return d ? d.getText() : undefined;
};
/** links.xacro alone is not a robot, so preview the top-level file that includes it. */
async function chooseRoot(file: string): Promise<string | undefined> {
  if (!/\.xacro$/i.test(file)) return file;
  const roots = findRoots(file, f => readNow(f) ?? fs.readFileSync(f, 'utf8'));
  if (roots.length < 2) return roots[0] ?? file;
  const pick = await vscode.window.showQuickPick([...roots, file].map(f => ({ label: path.basename(f), description: vscode.workspace.asRelativePath(f), f })), { placeHolder: `${path.basename(file)} is used by several robots. Which one should be previewed?` });
  return pick?.f;
}

class Preview {
  panel: vscode.WebviewPanel;
  model?: Model;
  error?: string;
  updates = 0;
  private args: Record<string, string>;
  private files = new Set<string>();
  private marked = new Set<string>();
  private timer?: NodeJS.Timeout;
  private ready = false;
  private subs: vscode.Disposable[] = [];
  private watchers = new Map<string, vscode.Disposable>();
  private index = new PackageIndex([]);
  private last?: any;
  private lastError?: any;
  /** Turned on by the user, and only used when the built-in engine cannot read the file. */
  private useRos = false;
  private run = 0;
  private column: vscode.ViewColumn | undefined;

  constructor(private ctx: vscode.ExtensionContext, readonly file: string, private diags: vscode.DiagnosticCollection, onClose: () => void) {
    this.args = ctx.workspaceState.get(`args:${file}`, {});
    this.column = vscode.window.activeTextEditor?.viewColumn;
    const media = vscode.Uri.joinPath(ctx.extensionUri, 'media'), dist = vscode.Uri.joinPath(ctx.extensionUri, 'dist');
    this.panel = vscode.window.createWebviewPanel('urdfPreview', `Preview ${path.basename(file)}`, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media, dist] });
    this.panel.iconPath = vscode.Uri.joinPath(media, 'icon.png');
    const w = this.panel.webview;
    w.onDidReceiveMessage(m => this.receive(m), undefined, this.subs);
    w.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob: data: ${w.cspSource}; connect-src blob: data:; style-src ${w.cspSource} 'unsafe-inline'; script-src ${w.cspSource}">
<link rel="stylesheet" href="${w.asWebviewUri(vscode.Uri.joinPath(media, 'style.css'))}"></head>
<body>${fs.readFileSync(vscode.Uri.joinPath(media, 'body.html').fsPath, 'utf8')}
<script src="${w.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.js'))}"></script></body></html>`;
    this.subs.push(
      vscode.workspace.onDidChangeTextDocument(e => { if (e.contentChanges.length && this.files.has(e.document.uri.fsPath)) this.schedule(); }),
      vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('urdfPreview')) { this.index.reset(); this.schedule(); } }),
      vscode.window.onDidChangeTextEditorSelection(e => { if (e.kind !== undefined && isRobot(e.textEditor.document) && !this.ownMove(e)) this.cursor(e.textEditor); }),
    );
    this.panel.onDidDispose(() => {
      this.run++; clearTimeout(this.timer); this.subs.forEach(s => s.dispose()); this.watchers.forEach(s => s.dispose());
      this.clearMarks(); onClose();
    });
    this.files.add(file);
    this.update();
  }
  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.update(), vscode.workspace.getConfiguration('urdfPreview').get('delay', 250));
  }
  private clearMarks() { for (const f of this.marked) this.diags.delete(vscode.Uri.file(f)); this.marked.clear(); }

  private update() {
    const run = ++this.run;
    const extra = vscode.workspace.getConfiguration('urdfPreview').get<string[]>('packagePaths', []).map(p => p.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
    this.index.roots = [...extra, ...(vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath)];
    const host = nodeHost([], readNow, this.index);
    const items: { severity: string; message: string; src: Src }[] = [];
    let args: ArgInfo[] = [];
    try {
      const r = processXacro(this.file, host, this.args);
      args = r.args;
      this.model = buildModel(r.root, this.file, host, args);
      this.watch([...r.files, ...this.model.assets]);
      this.error = undefined;
      items.push(...this.model.diags, ...r.warnings.map(w => ({ severity: 'warning', ...w })));
      this.last = { type: 'model', model: this.model };
      this.post(this.last);
    } catch (e: any) {
      this.watch([...(e.files ?? []), ...this.files]);
      const ros = !!e.unsupported && vscode.workspace.isTrusted && !!findRos();
      if (ros && this.useRos) { void this.updateWithRos(run, host, e.args ?? []); return; }
      const src: Src = e.src ?? { file: this.file, line: 1, endLine: 1 };
      this.error = e.message;
      items.push({ severity: 'error', message: e.message, src });
      this.lastError = { type: 'error', message: e.message, src, ros };
      this.post(this.lastError);
    }
    this.mark(items);
    this.updates++;
  }
  private async updateWithRos(run: number, host: ReturnType<typeof nodeHost>, args: ArgInfo[]) {
    let items: { severity: string; message: string; src: Src }[] = [];
    try {
      const root = await rosXacro(this.file, this.args);
      if (run !== this.run) return;
      this.model = buildModel(root, this.file, host, args);
      this.model.note = 'Read with ROS xacro. Save your files to update; jumping to the code is off.';
      // The built-in engine stopped early, so it does not know every included file.
      const near = [...new Set([...this.files].filter(f => /\.xacro$/.test(f)).map(f => path.dirname(f)))].flatMap(d => host.list(d).filter(n => /\.(xacro|ya?ml)$/.test(n)).map(n => path.join(d, n)));
      this.watch([...this.files, ...near, ...this.model.assets]);
      this.error = undefined;
      items = this.model.diags;
      this.last = { type: 'model', model: this.model };
      this.post(this.last);
    } catch (e: any) {
      if (run !== this.run) return;
      const src: Src = { file: this.file, line: 1, endLine: 1 };
      this.error = e.message; items = [{ severity: 'error', message: e.message, src }];
      this.lastError = { type: 'error', message: e.message, src: undefined };
      this.post(this.lastError);
    }
    this.mark(items);
    this.updates++;
  }
  private mark(items: { severity: string; message: string; src: Src }[]) {
    this.clearMarks();
    const by = new Map<string, vscode.Diagnostic[]>();
    const sev: Record<string, vscode.DiagnosticSeverity> = { error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning, info: vscode.DiagnosticSeverity.Information };
    const lines = new Map<string, string[]>();
    for (const d of items) {
      const f = d.src.file;
      if (!lines.has(f)) { let t = ''; try { t = readNow(f) ?? fs.readFileSync(f, 'utf8'); } catch { /* file is gone */ } lines.set(f, t.split(/\r?\n/)); }
      const l = Math.max(0, d.src.line - 1), text = lines.get(f)![l] ?? '';
      const x = new vscode.Diagnostic(new vscode.Range(l, text.search(/\S|$/), l, text.trimEnd().length), d.message, sev[d.severity]);
      x.source = 'URDF Preview';
      by.set(f, [...(by.get(f) ?? []), x]);
    }
    for (const [f, ds] of by) { this.diags.set(vscode.Uri.file(f), ds); this.marked.add(f); }
  }
  /** Watch the folders of all files involved, including ones outside of the workspace. */
  private watch(files: string[]) {
    this.files = new Set([this.file, ...files]);
    const dirs = new Set([...this.files].map(f => path.dirname(f)));
    for (const d of dirs) if (!this.watchers.has(d)) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(d), '*'));
      const f = (u: vscode.Uri) => { if (this.files.has(u.fsPath)) this.schedule(); };
      w.onDidChange(f); w.onDidCreate(f); w.onDidDelete(f);
      this.watchers.set(d, w);
    }
  }
  /** The only place that changes the user's code. Runs when "Fix inertia in code" is pressed. Files stay unsaved, so the change can be undone. */
  private async fixInertia(link: string, targets: Record<string, Tensor>) {
    const answer = (ok: boolean, text: string) => this.post({ type: 'fixed', link, ok, text });
    try {
      const plan = () => planInertia(this.file, nodeHost([], readNow, this.index), this.args, link, targets);
      let p = plan();
      if ('edits' in p) {
        // Open the files first and plan again, so the positions belong to exactly what the editor holds.
        for (const f of new Set(p.edits.map(e => e.file))) await vscode.workspace.openTextDocument(vscode.Uri.file(f));
        p = plan();
      }
      if ('problem' in p) return answer(false, `Nothing was changed: ${p.problem}.`);
      const edit = new vscode.WorkspaceEdit();
      for (const e of p.edits) {
        const d = vscode.workspace.textDocuments.find(x => x.uri.fsPath === e.file);
        if (!d) return answer(false, `Nothing was changed: ${path.basename(e.file)} could not be opened.`);
        edit.replace(d.uri, new vscode.Range(d.positionAt(e.start), d.positionAt(e.end)), e.text);
      }
      if (!await vscode.workspace.applyEdit(edit)) return answer(false, 'Nothing was changed: VS Code refused the edit.');
      const at = [...new Set(p.edits.map(e => `${path.basename(e.file)}:${e.line}`))].join(', ');
      answer(true, `Changed ${at}.${p.also.length ? ` This also updates ${p.also.join(', ')}, which use the same code.` : ''} Not saved yet: press Ctrl+Z in that file to undo, or save to keep it.`);
      await this.receive({ type: 'reveal', src: { file: p.edits[0].file, line: p.edits[0].line, endLine: p.edits[0].line } });
    } catch (e: any) { answer(false, `Nothing was changed: ${e.message}`); }
  }
  private post(m: any) { if (this.ready) this.panel.webview.postMessage(m); }

  private revealed = '';
  /** Clicking a link moves the cursor to its code. That must not select another link made by the same macro. */
  private ownMove(e: vscode.TextEditorSelectionChangeEvent) {
    const K = vscode.TextEditorSelectionChangeKind, p = e.selections[0].active;
    return e.kind !== K.Mouse && e.kind !== K.Keyboard && this.revealed === `${e.textEditor.document.uri.fsPath}:${p.line}:${p.character}`;
  }
  /** Highlight whatever the cursor is in: directly, or through the macro call that made it. */
  private cursor(ed: vscode.TextEditor) {
    if (!this.model) return;
    const f = ed.document.uri.fsPath, line = ed.selection.active.line + 1;
    if (!this.files.has(f)) return;
    const inside = (s: Src) => s.file === f && line >= s.line && line <= s.endLine;
    const hit = (e: { el: { src: Src; via?: Src[] }; extra: { src: Src }[] }) => inside(e.el.src) || e.extra.some(x => inside(x.src)) || !!e.el.via?.some(inside);
    this.post({ type: 'cursor', links: this.model.links.filter(hit).map(l => l.name), joints: this.model.joints.filter(hit).map(j => j.name) });
  }
  private async receive(m: any) {
    switch (m.type) {
      case 'ready':
        this.ready = true;
        this.post({ type: 'stored', data: this.ctx.globalState.get(`robot:${this.file}`) });
        if (this.last) this.post(this.last);
        if (this.error) this.post(this.lastError);
        break;
      case 'readFile': {
        let data: Uint8Array | null = null;
        if (typeof m.path === 'string' && READABLE.test(m.path)) try { data = new Uint8Array(await fs.promises.readFile(m.path)); } catch { /* reported as missing */ }
        this.panel.webview.postMessage({ type: 'file', id: m.id, data });
        break;
      }
      case 'reveal': {
        if (!(m.src?.line > 0)) break;
        const s: Src = m.src, pos = new vscode.Position(Math.max(0, s.line - 1), 0);
        const shown = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath === s.file);
        const ed = await vscode.window.showTextDocument(vscode.Uri.file(s.file), { viewColumn: shown?.viewColumn ?? this.column ?? vscode.ViewColumn.One, preserveFocus: true });
        this.revealed = `${s.file}:${pos.line}:${pos.character}`;
        ed.selection = new vscode.Selection(pos, pos);
        ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        break;
      }
      case 'fixInertia': await this.fixInertia(String(m.link), m.targets ?? {}); break;
      case 'useRos': this.useRos = true; this.update(); break;
      case 'store': await this.ctx.globalState.update(`robot:${this.file}`, m.data); break;
      case 'setArg':
        if (m.value === undefined) delete this.args[m.name]; else this.args[m.name] = m.value;
        await this.ctx.workspaceState.update(`args:${this.file}`, this.args);
        this.update();
        break;
      case 'png': {
        const to = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(this.file.replace(/(\.urdf)?\.\w+$/, '.png')), filters: { Image: ['png'] } });
        if (to) await vscode.workspace.fs.writeFile(to, Buffer.from(String(m.data).split(',')[1], 'base64'));
        break;
      }
    }
  }
}
