[![SWG Tools](branding/swg-tools.png)](https://swg.tools/)

# SWG Tools

[SWG Tools](https://swg.tools/) is a collection of open-source tools for Star Wars Galaxies. Choose a workspace on the homepage to get started. The 3D editor also runs on desktop.

Start with your game folder, a GLB conversion source or an SWG Tools rig ZIP. Game archives and starter characters are excluded from the distribution.

## Workspaces

In any editor, select the **SWG Studio** logo in the upper left to switch apps or return to **SWG Tools**. Links open in a new tab so your current work stays open. The check mark identifies the active app. Use the arrow keys to move through the links and **Esc** to close the menu. In 3D Studio, choose **TRE library** in the toolbar to reopen your game files.

One Docker image serves the launcher on `swg.tools` and all three apps on subdomains of `swg.studio`. Preserve the Host header. See the [Coolify configuration](docs/coolify.md). For local development use `localhost` and its subdomains on the Vite port.

- **[3D Studio](https://3d.swg.studio/)** opens the editor and local TRE library described below.
- **[World Builder](https://world.swg.studio/)** edits a full planet snapshot and opens linked 3D regions.
- **[Scene Builder](https://scene.swg.studio/)** opens Theed starport on Naboo or Mos Eisley on Tatooine. Switch between Standard, Standard + PBR and HD + PBR, adjust the time of day and orbit the subject. The viewer requires WebGPU.
- **Editable sandbox** uses the local archive reader and world decoder. Select a complete pre-CU TRE set, or select matching TREs with a JSON or CFG archive profile and any required TOCs. Choose a planet, click the map, then choose **Load region**. Use arrow keys to adjust the target. Click the loaded terrain or Alt-click a structure to place a prop or imported GLB. Shift-click a snapshot object to select it for copying. The editable view uses Three.js with a single ground texture and static snapshot meshes. It omits animated actors, water and foliage. Save a scene before changing regions.
- **[Add your tool](tools/addons)** explains kit and feature PRs, the standalone Docker contract and agent instructions.

SWG Tools project files use `.swgs`. The 3D editor also accepts `.swgstudio` and `.etek` files containing compatible project JSON.

Opening a workspace through [swg.tools](https://swg.tools/) keeps you on its existing `swg.studio` subdomain, so the same browser can reuse saved projects, materials and game folder permissions. If you move a workspace to a different domain, export your projects and materials first. Reopen your saved files and choose your game folder once on the new site.

In the editable sandbox, choose an object category or search by item name, file path or several words in any order. Try “house”, “rifle” or “red shirt”. Named color matches appear before optional clothing tints. The picker indexes standalone TRE directories, shows English labels when available and marks reference files separately. TOC-only volumes can supply scene data without exposing a searchable directory. Some templates lack a standalone model or require additional client files.

### World Builder

Choose **Scan game folder** and select the folder that directly contains your TREs. You can also use **Find snapshots → Select TREs** to scan specific archives. The editor checks the local TRE directories, skips subfolders and lists each available planet alongside the archive supplying its snapshot, terrain and map. Click a planet to open it. Switch planets from the toolbar without scanning again.

After you open a planet from a game folder, World Builder remembers the folder and planet in this browser. On your next visit it reopens the original snapshot automatically if the browser still grants access. Otherwise choose **Reconnect** or reselect the folder. The editor checks filenames, sizes and modification times and reuses the index for unchanged archives. **Find snapshots → Forget folder** clears the saved reference and index without closing your current world. Save edits before leaving the page. The index contains no game files or unsaved edits.

Only `snapshot/<planet>.ws` is required to edit objects. The editor also loads `terrain/<planet>.trn` and `texture/ui_map_<planet>.dds` when available. Keep the rest of the client archives selected for 3D models and textures. The scan uses 3D Studio’s patch order for standalone TREs. For a custom load order or TOC-based client, choose the planet first and use **Open files** with the archives, profile and any required TOCs.

**Open files** also accepts a loose `.ws` or `.trn`, or a TRE containing the selected planet snapshot or terrain. **Start empty** creates a new planet snapshot. Exporting it will replace an entire planet if installed, so open the original world to retain existing content.

- Search by template or network ID, filter by layer, and select a row to frame it. Click empty space to center the map. Pan by dragging the background, zoom with the wheel and press **F** to frame the selection. The center square marks the 128 m region.
- Drag a selected point to move it or use the inspector for absolute coordinates, rotation and visibility radius. Inspect nested cells and contents under their parent. Use a shared template path to place a root. Ctrl/Cmd+D duplicates, Delete removes, Ctrl/Cmd+Z undoes and Ctrl/Cmd+Shift+Z redoes.
- Choose **3D region** and load matching local TREs. **Load region** opens the map coordinates. **Apply to world** merges snapshot-compatible edits into the planet as one undo step. Repeat at other locations. Save working regions as `.swgs` or use the regional TRE exporter for generated props.
- **Save .ws** and **Export TRE** download the current planet snapshot, alone or packaged at `snapshot/<planet>.ws`. The main TRE export includes edited terrain alongside the snapshot. When only terrain is open, it writes a terrain-only patch. Keep the base archives and any external assets mounted.

The planet editor supports WSNP 0001 files up to 16 MB with 32-bit IDs. Use [private server pairing](docs/private-worlds.md) for approved Core3, SWG Source and Bevy prop layers. Live access is disabled until an administrator enrolls the server.

#### Sculpt terrain and paint surfaces

Open a planet’s `.trn` or select its client archives and choose **Terrain**. The relief view follows the planet map center. Use East and North to jump to world coordinates and the span menu to zoom. The terrain sampler runs locally using the same decoder as the 3D region.

- Click or drag to apply a brush. **Raise** and **Lower** adjust the current elevation by the height change in meters. **Flatten** uses an absolute elevation. Shift-click to sample a target elevation. **Smooth** reduces differences between neighboring heights using weighted corrections. Brush radius controls the area. Feather controls the edge of height and paint strokes. A stroke records up to 64 stamps, or 8 for smoothing. Undo and redo work across object and terrain changes.
- **Paint** uses a shader family already defined in the terrain file. The relief map shows paint in family colors. In **3D region**, matching TREs supply the surface textures. Partial archives can fall back to a single ground texture.
- **Water tables** controls the global plane and existing local polygon or rectangle levels. Choose **Locate water** to center a local table. Global water must be enabled to take effect. When the original global shader is blank, enter an installed shader basename or use the suggested local shader. The blue overlay estimates coverage from terrain elevation. Rivers and water geometry are unchanged.
- **Save .trn** writes a standalone file. **Terrain TRE patch** contains only `terrain/<planet>.trn`. Use **Export TRE** from the world toolbar for a combined patch. Keep originals and test the new patch at higher priority on a local client.

Terrain editing supports PTAT 0014 and 0015 with SGRP 0006, up to 16 MB. Brushes append procedural layers. Existing generator data and baked maps are retained. The editor does not regenerate baked flora, collision or map textures. Large numbers of layers can exceed the decoder’s preview budget.

### Edit and save a scene

Click an existing snapshot object or a new placement, or choose it in **Placed objects**. Entries marked **[No mesh]** remain editable by ID when their geometry is unavailable. A snapshot root keeps its original scale. Moving or rotating it preserves its ID. Duplicating it assigns new IDs to the entire subtree, and deleting it removes its nested records. Exports preserve untouched nodes. Snapshot edits in `.swgs` require the exact original snapshot to reopen.

 Use **Move**, **Rotate** or **Scale** to drag the handles, or edit individual values below the viewport. Move uses east, up and north in meters from the region center. Rotation uses XYZ degrees and scale uses XYZ multipliers. **Duplicate** creates a separate copy two meters east. **Delete** removes the selection. **Undo** covers the last 50 edits in this region. Return to **Place** to add more objects.

Ctrl-click or Cmd-click to toggle placements, or open the selection checklist. **Group** combines selected objects. **Ungroup** keeps them selected for further editing. Move, rotate and scale around the last selected object. **Snap to grid** rounds each selected east and north offset to the specified interval. **Snap to terrain** moves each pivot to the ground below it. Save the scene to retain groups, selection and grid spacing.

**Export snapshot .ws** adds unscaled shared object templates to the mounted planet snapshot. **Export TRE patch** packages the resulting `snapshot/<planet>.ws` and generates static props for kit items, custom rigid meshes, tints and scaled objects. Generated props use the local static item template and 3D Studio mesh exporter. These exports target WSNP 0001 with 32-bit node IDs. They include the original planet data. Keep them local and test against the same client files with the patch taking precedence. Check IDs against server allocations before deploying. Existing nested cell records travel with the root. Creating new portal layouts, server objects and behavior scripts is outside the export. Keep the .swgs for further edits.

**Save scene .swgs** downloads a Scene Builder project containing the planet, region, camera, render mode, selection, asset references and object transforms. It contains no TRE or GLB bytes. In a fresh tab, link the same archives, wait for the catalog and add the original local GLBs before choosing **Open scene .swgs**. GLB references use file contents, so renaming a GLB is safe. Snapshot copies require matching regional geometry. If a referenced asset cannot be restored, the current scene stays open. The sandbox supports up to 1,000 placements per scene and project files up to 1.5 MB. **Export PNG** hides the editing handles.

Use [Connect Agent](docs/agent.md) in the active workspace to share a private link. Scene Builder supports catalog searches, object placement, undo and previews.

## Create your first NPC

1. Choose **TRE library → Choose game folder**. Pick the folder directly containing your client’s `.tre` files. The editor reads the archive index locally. Use **Choose TRE archives** for a manual selection. For a new design, choose **Design a character**.
2. In **Whole models**, search by name or path. Pick an NPC with **Outfit** to include installed clothing, or a base SAT and **Build outfit** to combine pieces. Choose **Open in editor**. Check **Source files** for meshes, skeletons, shape controls, textures and preview limits.
3. Choose **Edit NPC**. In **Rigging**, expand a surface and open **Native palette** when available. Change a color, edit a pose or modify a shape. Save the project as `.swgs` to keep editing later. Reconnect matching archives after reloading to access the original files.
4. Choose **Pack NPC**. Give the character a unique file name. Select a delivery format and, for SWG, an appearance option below.
5. With **Client install kit** or **New TRE**, keep the results panel open and choose **Test offline in SWGWeb**. [Walk around the NPC](docs/swgweb.md) with a local game folder. Review the kit’s validation report before following the [install and removal guide](docs/npc-install.md).

| Goal | Choose | What the client uses |
| --- | --- | --- |
| Keep the installed look and animation | Original SAT | The existing client’s full appearance, LODs and animation tables. Only the shared template and display name change. |
| Recolor an installed actor | Native materials | A private copy of the affected shader and mesh links. Original detail levels, skeleton, hardpoints and animations stay intact. |
| Repaint without rebuilding geometry | Replace DDS | One replacement texture and the affected native reference chain. Other resources stay linked to the game. |
| Use an edited or new rig | Edited model | Rebuilt mesh, skeleton, materials, textures and role-based animation. Review idle, walk and run. |
| Keep the imported shape controls | Source files → Save base rig · GLB | Rig and preview materials before scene edits or generated motions. |
| Use a glTF-based client | GLB, no TRE | The edited model with skin and motion clips, plus speed and looping hints. |
| Exchange a mesh and skeleton with another tool | Export → SWG rig · MGN + SKT | A [rig ZIP](docs/swg.md), distinct from the install kit. |

**Original SAT** and **Replace DDS** ignore scene edits. Rebuilt actors generate up to four detail levels, up to four weights per vertex, fitted mobile collision and standard shaders. Review **Game details** before exporting. Active face shapes become geometry in Pack NPC. Native shader effects, combat states, wearables and secondary motion may differ. Check for held poses and approximate creature gaits.

The importer targets standalone TRE 0004/0005 archives and supported skeletal layouts. A volume that depends on an external TOC cannot be indexed by itself. Network play requires matching client and server templates, registration and server-side spawns. A validated archive and an offline preview cannot guarantee a particular server or native client build.

## Preview and assign native motion

1. Choose **TRE library → Animations** to browse all linked ANS files, including clips outside the usual animation folder. The list respects patch priority and deletions. Only the chosen clip is decoded.
2. Open a whole model and choose **Browse animations** or the **Animations** tab beside Rigging. Choose the target rig. **Model table** filters to concrete clips referenced by its SAT and LAT files. **All** also includes other species and skeletons.
3. Search by words such as `pistol run`. Click a result to preview it, drag the frame slider, loop it or change preview speed. Enable **Travel** to include root movement. Stop restores the timeline pose. Check skipped joints before using a partial match.
4. **Assign to timeline** replaces the matching bone position and rotation tracks from frame zero and the rig’s event list. Undo restores the previous edit. Select a bone to refine its keys. Save an editable project or choose **Pack NPC → Edited model** and select **Timeline** for the desired motion role. Original SAT keeps the installed animation tables.

Clips supports CKAT 0001 and KFAT 0003 skeletal clips. Switch to **State machine** for transitions and selectors. For older projects, reopen the appearance from the game folder to import its native joint orientations.

## Play a state machine

Open a whole skeletal appearance (SAT) or a dressed NPC with your game archives linked. Choose **Animations → State machine**. The panel reads the SAT controller list, logical animation tables (LAT) and state hierarchies (ASH). Leave **All controllers** selected to run body and face together or isolate one table to diagnose a missing action.

1. Pick the destination state. The current state is where the next transition starts. Use **Play transition** to follow native links or **Play state** to audition the current loop. For a humanoid, try `root/kneeling` and then `root`.
2. Set movement speed in metres per second, direction and turn. Native selectors such as mood, gender and rider pose appear when the tables provide them. Review their values on custom skeletons. Filter the action list, choose an action and play it. A clip can have different variants when moving.
3. Leave looping on to repeat the destination loop after the transition and action. Where available, **Automatic idle actions** uses the generator's delay range and action weights during preview. **Resolved files and events** shows the native sources and frame messages.
4. **Assign to timeline** samples the current sequence into editable bone tracks and an event list. It keeps one cycle of the destination loop. This does not store the whole graph in a baked clip. Edit the original graph with All files to change client behavior.

The preview handles proxy, time scale, string, yaw, direction, speed, priority blend and action generator nodes. It uses the pre-CU defaults of 0.15 seconds for blending between actions and 0.25 seconds for changes in joint priority. The outgoing state continues during the deferred loop change. Additive rotations apply before the base rotation. A request to hide held items temporarily hides objects attached to the rig’s hand sockets during preview.

**Last event** shows the latest animation message during playback. The preview and timeline dispatch `swg:animation-message` on the editor window. Its detail includes `name`, `frame`, `root`, `source` and `elapsedFrames`. Locomotion priority chooses which track supplies messages. Additive tracks also contribute messages. Scrubbing is silent.

The editor samples at the project frame rate. Check blending, attachment placement and event timing in the target client. Network events, damage, inventory changes, audio, effects and playback scripts require the game runtime. Never execute an animation message as a command.

## Edit a native file

Choose **TRE library → All files**, filter by file type and select the original. Open the fields section. Find a name or current value, change it, then choose **Apply field**. Repeat for other fields, then **Add to patch** before switching files. Use **Update in patch** for further changes. The state panel can audition queued animation edits without repacking. **Download patch TRE** writes and reopens a separate patch. Check the archive load order before testing it.

| File family | Structured controls |
| --- | --- |
| ASH, LAT, SAT, ANS, masks, priority map | Loop and action bindings, movement variants, flags, transition clips, controller paths, selector values, rates, generator settings, priorities and trigger frames |
| STF, DTII 0001, PAL | Localized Unicode strings by ID and key, typed row values and palette colors |
| Appearance, LOD, collision, skeleton, layout | Recognized references, detail ranges, bounding volumes, components, joint positions, floor vertices, footprints and interior transforms |
| Shader, effect, terrain, sound, lightsaber, sprite | Recognized resource paths, colors, factors, families, bounds, dimensions and embedded shader source. Compiled shader bytecode is preserved |
| Quest and UI markup | Quoted attributes. Use XML entities for special characters |
| DDS and TGA | Multiply color channels on supported DXT and uncompressed textures, adjust luminance or height data, edit TGA origins. Color changes apply to all mip levels. Keep an original for normal maps and packed channels. |
| WAV, BIK and FFE | Change PCM or float playback rate, Bink frame rate and DirectInput effect gain, period or duration. Timing changes preserve the compressed payload and can affect A/V sync. |
| CFG, VSH and INC | Configuration values, shader defines, includes and source statements |
| Other IFF chunks | Choose a chunk, offset and numeric type. Only use this with a known layout |

Fields update existing records. Compound edits such as vertex changes can require new collision trees or bounds. A changed reference may affect every consumer of a shared file. Prefer private copies and retarget their parents when modifying one NPC. Opaque media, unsupported versions and unrecognized payloads retain the file replacement and byte tools. Structural checks cannot validate every cross-file dependency or recompile shaders.

## Browse and build game assets

**Only seeing mesh parts or missing a skeleton?** In the original client, `data_skeletal_mesh_00.tre` holds geometry. Choose **Add archives** and include `data_other_00.tre` for model definitions and skeletons, plus matching textures and patches for clothing. A full game folder handles these links together. For example, search **Ackbar** in Whole models to choose the base appearance or the dressed NPC. **Mesh parts** is for working on individual components and detail levels.

| Library view | How to work with it |
| --- | --- |
| Whole models, Mounts, Creatures | Open a rig, inspect its source, edit materials or joints and choose **Pack NPC**. Mount and creature filters use appearance names and skeleton families. Server configuration decides which creatures can be ridden. |
| Outfits | Choose **Edit outfit** on a dressed NPC to change its clothing, or open an individual garment. To dress a base actor, use **Whole models → Build outfit**, select compatible pieces, then **Open dressed model**. **Original SAT · include fitted outfit** creates a CDF with references to the installed garments. Use **Edited model** for combined, rebuilt geometry. |
| Weapons, Props | Open a supported APT, LOD, CMP or MSH, or choose **Build a prop or weapon**. Select the object in the scene and choose **Pack asset** for a TRE or ZIP. **Save GLB** exports the scene. |
| Animations | Browse the effective ANS catalog. Select a rig, preview a clip, then assign editable keys and events. |
| All files | Filter by game file type, search the indexed paths, inspect IFF structure, follow recognized links to indexed game files, preview supported DDS images and save originals. Use **Previous file** to return or **Preview original in Animations** to audition an archived ANS. Edit text or bytes, choose a replacement or add a new game path. Use **Add to patch → Download patch TRE** before disconnecting or refreshing. |

The [asset installation guide](docs/npc-install.md#props-weapons-and-file-patches) explains how to assign an appearance, replace a model and test a patch. Some formats only have file-level editing. Effects, particles, interior cells, sounds, scripts and server gameplay have no dedicated visual editor.

## Detail levels, collision and hardpoints

In the library, **Detail level** selects the geometry to edit. LOD 0 is the nearest view. Open **Source files** to inspect available levels, switching distances, collision and hardpoint names. Save your project and reconnect the same client archives when resuming native work.

- **Existing weapon or prop** — **Pack asset → Preserve native levels, collision and shaders** keeps the original distance meshes, component hierarchy, attachment transforms and shader links. Whole-object transforms apply across levels. The editor stops if the change would invalidate an authored shape or external floor.
- **New or reshaped object** — **Game geometry** creates up to six detail levels with adjustable distances. Choose mesh, box, sphere or no collision. **Place or override hardpoints** shows the automatic positions. Select **Edit** to adjust one before export.
- **Actor** — Use **Original SAT**, **Native materials** or **Replace DDS** to retain the installed rig. **Edited model** builds new LODs, bakes the current shape and generates a mobile collision footprint and attachment points where possible.

See [native asset export and testing](docs/npc-install.md#native-detail-and-collision) for what each path preserves, when to rebuild and how to test a patch.

## Work in SWG Tools

Use **TRE library** for a complete actor or asset. **Model from parts** starts a prop or weapon. **Inspector** edits the selection and **Rigging** exposes bones, native shaders and animation events. Open **Source files** to review dependencies and the current LOD.

**File → Save project** keeps an editable local project. Use the selected asset’s **Pack NPC** or **Pack asset** action for native output. GLB is an interchange format. Use **Help → Connect Agent** for [agent-assisted edits](docs/agent.md) and **F1** for the editor guide.

## Match native artwork

Compare your design with the [measurements from 13 client appearances](docs/npc-analysis.md). Keep the silhouette clear at game distance, preserve the native skeleton and UV seams when possible, and check armor edges, hair cutouts and tint masks in motion.

- **SIE** helped identify the SMAT and SKMG layouts, customization factors and palette records. The editor has its own browser readers. SIE binaries and libraries are not required.
- For a repaint, choose **Replace DDS → Save original DDS**. Use the [Blender DDS add-on](https://github.com/Galaxies-Reborn/Blender-DDS-Addon) or another texture editor. Match the original dimensions, DXT1/3/5 format and full mip chain. Preserve alpha when it stores a shine mask. Choose **Replacement DDS**, then build the kit.
- For Maya, use **Source files → Save original files**. Preserve the tree under a local extract root. The [SWG Maya plug-in guide](https://github.com/janglesworthy/SWGMayaPlugin/blob/master/docs/HELP.md) covers SAT and MGN/LMG imports. Supply unresolved dependencies from the same client. Bring back a skinned GLB or [supported rig ZIP](docs/swg.md). A source ZIP contains original client data and is intended for local use.

## Run from source

Use Node.js 24.2 or newer and a browser with WebGL 2 or WebGPU. Use WebGPU for offline gameplay.

```sh
git clone -b live https://github.com/SWG-Tools/swg.tools.git
cd swg.tools
npm ci
npm run dev -- --host 127.0.0.1 --port 5297
```

For the offline client, run `npm run stage:swgweb -- "/path/to/Webclient/web"` before building. A plain checkout supports authoring and export and explains how to enable offline play. See [SWGWeb setup](docs/swgweb.md) and [deployment and subdomains](docs/coolify.md). Keep all client TREs outside the site and Docker build.

## Desktop builds

Use Node 24.2 or newer, stable Rust and the Tauri 2 prerequisites for the target platform. Run `npm run desktop` for development or `npm run desktop:dist` to package. Desktop builds stage the local agent helper in an ignored resource directory.

## Verify a build

```sh
npm run build
npm run test:swg
node --test tools/npc/swg*.test.mjs
```

Set `NPC_TRE_DIR` to the matching local Pre-CU client folder for real import, rendering and export checks. The installer test runs against a temporary Windows fixture. [SWGWeb testing](docs/swgweb.md) covers the additional local client requirements.
