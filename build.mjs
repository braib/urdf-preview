import { build } from 'esbuild';
import fs from 'fs';
const o = { bundle: true, minify: process.argv.includes('--minify'), logLevel: 'warning', loader: { '.svg': 'text' }, define: { __VERSION__: JSON.stringify(JSON.parse(fs.readFileSync('package.json', 'utf8')).version) } };
await Promise.all([
  build({ ...o, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', target: 'node18', external: ['vscode'] }),
  build({ ...o, entryPoints: ['src/core.ts'], outfile: 'dist/core.js', platform: 'node', target: 'node18' }),
  build({ ...o, entryPoints: ['src/webview/main.ts'], outfile: 'dist/webview.js', target: 'chrome120', format: 'iife' }),
]);
