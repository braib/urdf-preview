# URDF / Xacro Preview

Live 3D preview of URDF and xacro robots inside VS Code. Works without ROS. It only reads your code. The single exception is the **Fix inertia in code** button, and only when you press it.

**Open it:** open a `.urdf` or `.xacro`, then press `Ctrl+Alt+U` or the preview button at the top right of the editor. If you open a fragment such as `links.xacro`, the robot that includes it is shown.

- **Toolbar:** visual, collision, inertia, mass/COM, joints, frames, names, sensors, grid; colour links by mass, damping, friction, effort, velocity or contact friction.
- **Joints:** sliders with limits. **Inspect:** every value of a link or joint. **Tree:** structure. **Pose:** one link relative to another. **Checks:** problems, self-collision, compare. **Robot:** totals, xacro arguments, other tags.
- **Saved poses** (Joints tab): store joint positions under a name. Kept by VS Code per robot, never written to your code.
- **Self-collision:** marks links red when their collision shapes overlap. Geometry only. Links joined by one joint are skipped; pairs can be ignored.
- **Inertia check:** a small ★ marks links whose inertia does not match a solid part of the same shape and mass. *Fix inertia in code* (Inspect tab) writes the calculated values; the file stays unsaved, so you can undo. Keep your own values if they come from CAD or the part has a motor inside.
- **Compare:** remembers the robot as it is now; after edits the old version stays visible in amber and every changed value is listed.
- Click a part to jump to its code. Put the cursor in a link, joint or macro call to highlight it in 3D.
- Problems are underlined in the editor. While the code is broken, the last working robot stays visible.

**Keys while the preview is focused** (click it first): `1` visual, `2` collision, `3` inertia, `4` mass/COM, `5` joints, `6` frames, `7` names, `8` sensors, `9` grid, `F` fit, `Z` zero all joints, `C` self-collision, `B` compare (before/after), `P` side panel. To change `Ctrl+Alt+U`, search for "Open Robot Preview" in VS Code's Keyboard Shortcuts.

**Settings:** `urdfPreview.delay` (ms after typing), `urdfPreview.packagePaths` (extra folders to search for ROS packages).

**Limits:** no physics; SRDF, SDF and MJCF are not supported. `$(command ...)` is not run. Expressions support most, not all, of the Python that xacro allows; if one is not supported and ROS is installed, the error offers to read the file with the real `xacro` instead.

Icons: [Lucide](https://lucide.dev) (ISC). 3D: three.js and three-mesh-bvh (MIT).

## Development
`npm install`, `npm run build`, `npm test`, `npm run package` (creates the `.vsix`).
`PLAYWRIGHT_DIR=<folder with playwright> npm test` also tests the 3D window in a headless browser.
`node test/xacro.oracle.mjs <folder>` compares the xacro engine with the ROS `xacro` command.
