/** Optional helper: runs the real ROS `xacro`. Only used after the user asks for it. */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { El, parseXml } from './xml';

const has = (f: string) => fs.existsSync(f);
/** The setup file of an installed ROS that has xacro, or undefined. */
export function findRos(): string | undefined {
  let all: string[] = [];
  try { all = fs.readdirSync('/opt/ros').sort().reverse(); } catch { /* no ROS */ }
  const d = [process.env.ROS_DISTRO ?? '', ...all].find(x => x && has(`/opt/ros/${x}/bin/xacro`) && has(`/opt/ros/${x}/setup.bash`));
  return d && `/opt/ros/${d}/setup.bash`;
}
/** The colcon workspace around the file, so that $(find my_package) works. */
function overlay(file: string): string {
  for (let d = path.dirname(file); d !== path.dirname(d); d = path.dirname(d)) if (has(path.join(d, 'install/setup.bash'))) return path.join(d, 'install/setup.bash');
  return '';
}
export function rosXacro(file: string, args: Record<string, string>): Promise<El> {
  const setup = findRos();
  if (!setup) return Promise.reject(new Error('ROS xacro is not installed'));
  const script = 'for s in "$1" "$2"; do [ -n "$s" ] && source "$s" >/dev/null 2>&1; done; shift 2; exec xacro "$@"';
  return new Promise((ok, no) => execFile('bash', ['-c', script, 'bash', setup, overlay(file), file, ...Object.entries(args).map(([k, v]) => `${k}:=${v}`)], { timeout: 20000, maxBuffer: 1e8 }, (e, out, err) => {
    if (e) return no(new Error(`ROS xacro: ${err.trim().split('\n').slice(0, 3).join(' ') || e.message}`));
    try {
      const root = parseXml(out, file);
      // Lines of the expanded text say nothing about the user's files. Line 0 means "unknown".
      const clear = (x: El) => { x.src = { file, line: 0, endLine: 0 }; x.attrLines = {}; x.children.forEach(clear); };
      clear(root); ok(root);
    } catch (x) { no(x); }
  }));
}
