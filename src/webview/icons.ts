// Icons: Lucide (https://lucide.dev), ISC licence.
import cuboid from 'lucide-static/icons/cuboid.svg';
import shield from 'lucide-static/icons/shield.svg';
import scale from 'lucide-static/icons/scale-3d.svg';
import weight from 'lucide-static/icons/weight.svg';
import rotate from 'lucide-static/icons/rotate-3d.svg';
import axis from 'lucide-static/icons/axis-3d.svg';
import tag from 'lucide-static/icons/tag.svg';
import radar from 'lucide-static/icons/radar.svg';
import grid from 'lucide-static/icons/grid-3x3.svg';
import fit from 'lucide-static/icons/maximize.svg';
import camera from 'lucide-static/icons/camera.svg';
import panel from 'lucide-static/icons/panel-right.svg';
import compare from 'lucide-static/icons/git-compare.svg';
import collide from 'lucide-static/icons/boxes.svg';
import error from 'lucide-static/icons/circle-alert.svg';
import warning from 'lucide-static/icons/triangle-alert.svg';
import info from 'lucide-static/icons/info.svg';
import play from 'lucide-static/icons/play.svg';
import stop from 'lucide-static/icons/square.svg';
import reset from 'lucide-static/icons/rotate-ccw.svg';
import shuffle from 'lucide-static/icons/shuffle.svg';
import plus from 'lucide-static/icons/plus.svg';
import trash from 'lucide-static/icons/trash-2.svg';
import check from 'lucide-static/icons/check.svg';
import show from 'lucide-static/icons/eye.svg';
import keyboard from 'lucide-static/icons/keyboard.svg';
import hide from 'lucide-static/icons/eye-off.svg';
const all = { cuboid, shield, scale, weight, rotate, axis, tag, radar, grid, fit, camera, panel, compare, collide, error, warning, info, play, stop, reset, shuffle, plus, trash, check, hide, show, keyboard };
export type Icon = keyof typeof all;
export function icon(n: Icon): HTMLElement {
  const s = document.createElement('span');
  s.className = `icon i-${n}`; s.setAttribute('aria-hidden', 'true'); s.innerHTML = all[n].replace(/<!--.*?-->/s, '');
  return s;
}
