# URDF / Xacro Preview

Live 3D preview of URDF and xacro robots inside VS Code. Works without ROS. It only reads your code. The single exception is the **Fix inertia in code** button, and only when you press it.

**Open it:** open a `.urdf` or `.xacro`, then press `Ctrl+Alt+U` or the preview button at the top right of the editor. If you open a fragment such as `links.xacro`, the robot that includes it is shown.

- **Toolbar:** visual, collision, inertia, mass/COM, joints, frames, names, sensors, grid; colour links by mass, damping, friction, effort, velocity or contact friction.
- **Joints:** sliders with limits. **Inspect:** every value of a link or joint. **Tree:** structure. **Pose:** one link relative to another. **Checks:** problems, self-collision, compare. **Robot:** totals, xacro arguments, other tags.
- **Saved poses** (Joints tab): store joint positions under a name. Kept by VS Code per robot, never written to your code.
- **Self-collision:** marks links red when their collision shapes overlap. Geometry only; shapes that just touch do not count. Links joined by a joint are checked too, except where their shapes already overlap with all joints at zero (the panel names them). Tick **Also check inside links** for the shapes of one link, and links fixed together, against each other. Pairs can be ignored.
- **Inertia check:** a small ★ marks links whose inertia does not match a solid part of the same shape and mass. *Fix inertia in code* (Inspect tab) writes the calculated values; the file stays unsaved, so you can undo. Keep your own values if they come from CAD or the part has a motor inside.
- **Compare:** remembers the robot as it is now; after edits the old version stays visible in amber and every changed value is listed.
- Click a part to jump to its code. Put the cursor in a link, joint or macro call to highlight it in 3D.
- **No graphics card?** If VS Code cannot use the graphics card, the preview draws on the CPU by itself: a lighter picture while you move, all details once it stands still, average colours in place of textures. Everything else works the same. *Try GPU again* switches back.
- Problems are underlined in the editor. While the code is broken, the last working robot stays visible.

**Hiding links:** in the Tree tab, click the eye of a link to hide or show it. **Hide children too** is ticked whenever the preview is opened: all links after it are hidden with it. Untick it to hide single links. Nothing of this is stored. This only changes the view: masses and the collision check still count hidden links.

## Shortcut keys

`Ctrl+Alt+U` (Mac: `Cmd+Alt+U`) opens the preview from a `.urdf` or `.xacro` file. All other keys work while the preview is focused, so click it first. No key changes the robot's code.

**Selected link (click a link first)**

| Key | What it does |
|---|---|
| `H` | Hide or show it. The links after it go too, unless you untick **Hide children too** in the Tree tab |
| `E` | Keep it, hide or show the links after it |
| `S` | Show only this link; press again to show all |
| `V` | Zoom to it |
| `A` | Show all links (nothing needs to be selected) |

**View**

| Key | What it does |
|---|---|
| `F` | Fit the visible links in view |
| `X` | Front view |
| `Y` | Side view |
| `U` | Top view |
| `G` | Save image |
| `P` | Show or hide the side panel |

**Show or hide on all links**

| Key | What it does |
|---|---|
| `1` | Visual |
| `2` | Collision |
| `3` | Inertia |
| `4` | Mass / COM |
| `5` | Joints |
| `6` | Frames |
| `7` | Names |
| `8` | Sensors |
| `9` | Grid |

**Tools**

| Key | What it does |
|---|---|
| `Z` | All joints to zero |
| `C` | Self-collision check |
| `N` | Self-collision check inside links |
| `B` | Compare before and after |
| `D` | Degrees or radians |

**Tabs**

| Key | What it does |
|---|---|
| `J` | Joints |
| `I` | Inspect |
| `T` | Tree |
| `O` | Pose |
| `K` | Checks |
| `R` | Robot |

**Help**

| Key | What it does |
|---|---|
| `?` | Show or close the list of keys |
| `Esc` | Close the list of keys |

To change `Ctrl+Alt+U`, search for "Open Robot Preview" in VS Code's Keyboard Shortcuts.

**Settings:** `urdfPreview.delay` (ms after typing), `urdfPreview.packagePaths` (extra folders to search for ROS packages).

**Limits:** no physics; SRDF, SDF and MJCF are not supported. `$(command ...)` is not run. Expressions support most, not all, of the Python that xacro allows; if one is not supported and ROS is installed, the error offers to read the file with the real `xacro` instead.

Icons: [Lucide](https://lucide.dev) (ISC). 3D: three.js and three-mesh-bvh (MIT).

## Development
`npm install`, `npm run build`, `npm test`, `npm run package` (creates the `.vsix`).
`PLAYWRIGHT_DIR=<folder with playwright> npm test` also tests the 3D window in a headless browser.
`node test/xacro.oracle.mjs <folder>` compares the xacro engine with the ROS `xacro` command.
