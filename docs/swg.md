# SWG skeletal asset export

For a native client, start with [Pack NPC](npc-install.md). For original assets, use **TRE library → Open in editor → Save original files**. The interchange ZIP described below handles the editable mesh and skeleton.

## Import a Studio or Blender package

Choose **File → Import SWG package…** and select a Studio-generated ZIP. The importer appends an editable rig to the scene. Undo removes it. Save an `.swgstudio` project to keep further edits.

For a Blender handoff, put one SKMG 0004 `.mgn` and one SLOD 0000 / SKTM 0002 `.skt` in a ZIP. Studio can read them without a manifest. The MGN skeleton reference must match the SKT filename. Use up to 128 shader groups, one two-dimensional UV set per group, indexed triangles and one to four normalized joint weights per position. Vertex groups map to bones by name, so their order may differ. Studio expands face corners to preserve UV seams and hard normals. Re-export can therefore increase the vertex count. Additional detail levels and occlusion primitives are unsupported.

Use the output filename `two_surfaces.zip` to generate the two-material variant with paint on the sides and trim on the caps. The original two-joint fixture in `tests/fixtures/hinge.zip` was built with Blender 5.2.1 and the reference add-on. To regenerate it in a new background process, run the following command from the repository root.

```sh
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python blender/swg_fixture.py -- /path/to/io_scene_swg_msh tests/fixtures/hinge.zip
```

Studio reconstructs one skinned mesh, a skeleton and optional animation from the manifest, MGN, SKT and ANS files. Each shader group becomes an editable surface. Studio reads vertex colors and stores shader paths but does not load external shaders, game textures, object definitions or controller logic. Choose object and playback options again at export. The clip is sampled at the current project frame rate. This importer supports Studio's single-detail mesh layout with either KFAT 0003 or compressed CKAT 0001 joint tracks.

For a Blender pair, include one optional `.ans` file in the ZIP. Animation entries match joints by name regardless of case or ordering. Omitted joints stay at bind. Sparse channels must start at frame zero and use increasing frame numbers. Studio interpolates rotations with quaternion slerp and translations linearly, holding the last value through the end of the clip. Re-export bakes the result to uncompressed KFAT at the project frame rate. Original compression parameters are not retained.

Limits include a 64 MiB ZIP, 96 MiB of selected uncompressed data, 500,000 vertices and 500,000 joint-frames.

## Edit locomotion

Imported travel and turning appear on the **SWG locomotion** group in the scene hierarchy. Edit that group’s position and rotation tracks to move the whole rig independently of its bones. Studio exports these tracks by default as LOCT and LOCR. It recalculates average speed from the sampled path length and clip duration.

For a new rig, key position or rotation on the top-level model and enable **Use top-level model keys for locomotion** in the SWG export dialog. This replaces any imported locomotion for that export. Leave the option off to keep ordinary scene placement out of the clip. Scale animation is unsupported.

## Edit animation messages

In **Rigging → SWG events**, move the playhead to the trigger frame, enter a message name and choose **Add**. Click a listed message to seek to its frame. Remove and add it again to retime it. Undo restores removed events. Save an `.swgstudio` project to retain edits.

Studio imports MSGS records from KFAT and CKAT, converts their times to project frames and writes them into the exported KFAT. Two different messages may share a frame. A duplicate name at the same frame is invalid. Use up to 4,096 triggers across 1,024 names. Avoid three consecutive frames with the same name because the client can discard repeated triggers. Events are metadata. Studio does not execute game actions or play sounds.

## Export a rig

Choose a TRE appearance or a skinned GLB. In **Rigging**, rotate a joint to check its weights. The edited mesh uses up to four influences per vertex.

In **SWG → Rigging**, expand a surface under **SWG rig**. Enter an installed shader path such as `shader/custom/alloy.sht` and click **Apply**. Clear the field and apply to bake vertex colors for just that surface. **Reset shader** restores the original assignment. Assignments support undo and project saves. The viewport previews the model material. External shaders load in the game client.

Leave the export shader blank and keep assigned shaders enabled to combine external references and generated colors. The ZIP includes only the generated shader. The manifest lists external dependencies in `requires`. A global shader overrides every surface for this export.

Select the imported rig in the scene and choose **Export → SWG rig · MGN + SKT**. Enter a unique asset stem. For a new rig, leave the shader field blank to generate a shader for the client effect `effect/a_vertcoloronly.eft`. This mode bakes each mesh’s base color into vertex colors and requires one material per mesh. Texture maps are ignored. To reuse an installed shader, enter its basename without the extension. Studio outputs a ZIP with the following paths.

- `appearance/<asset>.sat` is the SMAT 0003 entry point for the skeleton and optional animation controller.
- `appearance/mesh/<asset>.lmg` references one mesh detail level.
- `appearance/mesh/<asset>_l0.mgn` contains SKMG 0004 geometry, normals, normalized weights, UVs and optional ARGB vertex colors.
- `appearance/skeleton/<asset>.skt` contains one SLOD level with the SKTM 0002 hierarchy and bind transforms.
- `shader/<asset>_vertex.sht` contains an SSHT 0001 material in generated mode.
- `animation/<asset>.ans` contains a KFAT 0003 clip for keyed motion or a held pose away from bind.
- `animation/<asset>.ash` defines the root state. `animation/<asset>.lat` maps its default animation to the ANS clip. Studio includes these files only when looping is enabled and a clip exists.
- `manifest.json` lists the material, external dependency, joint names and geometry counts.

The exporter uses the bind pose. Studio samples keyed joints at the project frame rate through the last joint key. Rotations and translations are relative to the bind pose. Unkeyed joints hold their edited pose throughout the clip. A pose without motion uses a one-frame clip. An untouched bind pose with no keys produces no animation. Pivot corrections update the skeleton and compensate child joints. Keep the skeleton root in asset coordinates and animate bones directly. Only the designated locomotion track contributes parent motion. Scale animation is unsupported. **Loop keyed motion as the default animation** connects the SAT to a single looping state. Match the first and last poses for a smooth loop. Clear the checkbox for a bind appearance and separate clip. Use a single shared skeleton with a single root, unit joint scales, ASCII joint names and UVs. With **Keep imported surface shaders when blank** enabled, Studio preserves the shader paths on imported SWG surfaces. The client must provide those shaders. To bake edited colors, clear this option and leave the shader field blank. Entering a shader name combines all visible surfaces under that shader. Rigid scene props, morphs, texture authoring, tangent data and custom state transitions are excluded. The shader must support the exported vertex format. Choose a shader that uses vertex diffuse colors to show the sample finish.

## Export a playable character

Open a character with a skeleton and choose **Pack NPC**. See the [appearance options](npc-install.md#choose-the-output). The following file list describes **Edited model**.

- **Client install kit** bundles a validated TRE, report and reversible PRE-CU setup script.

- **New TRE** is one TRE 0005 archive that holds only this character.
- **Add to a TRE** saves a copy of an archive you choose, with the character added. The original stays as it was. Files with the same path are replaced and everything else is copied byte for byte. Limit: 2 GB.
- **GLB, no TRE** is one file with the model and every motion. The Bevy client loads it with no game installed.
- **Loose files** is a ZIP of the files that go into the TRE.

**Motions** lists what the character can do. Studio matches the model's own clips by name, such as `idle`, `walk`, `run`, `wave` or `death`. Idle, walk and run are required. When a model has none, Studio's built-in motions fill them in. Choose another clip or **Leave out** for any row.

### What the TRE contains

| Path | Content |
| --- | --- |
| `object/mobile/shared_<name>.iff` | Template to spawn, based on the game's `object/mobile/shared_mobile.iff` |
| `appearance/<name>.sat` | Appearance: meshes, skeleton and animation table |
| `appearance/skeleton/<name>.skt` | Skeleton |
| `appearance/mesh/<name>.lmg`, `<name>_l0.mgn` | Skinned mesh. A mesh over 1 MB is split into numbered parts |
| `appearance/animation/<name>_<motion>.ans` | One clip for each motion |
| `appearance/lat/<name>.lat`, `appearance/ash/<name>.ash` | Animation table and states: standing, combat, incapacitated, and actions such as wave |
| `shader/<name>_hair_skin.sht`, `texture/<name>.dds` | Material and DXT texture, up to 1024 pixels square so that it stays under 2 MB |
| `string/en/studio_<name>.stf` | The name players see |

The TRE uses the installed game's `effect/a_simple.eft`, or `effect/a_punchout.eft` for cut-out hair, and its base templates and priority map. A TRE character needs an installed game. Use the GLB when there is none.

### Load it

Try [offline gameplay](swgweb.md) first. Follow the [installation guide](npc-install.md) for search order, registration and removal. A server needs a matching creature template and spawn.

For a GLB, run `poc-client --character <name>.glb` to walk the character around an empty floor. Set `SWG_PLAYER_GLB` to the file to wear it as your own character in the world. Both need a Bevy client that includes GLB characters.

The scene extras describe the motions for any other engine: `swg_character` holds `schema`, `name`, `height` and `motions`, with `loop` and a ground `speed` in metres per second for walk and run.

Not included: facial morphs, dynamic hair and cloth, wearable slots, and extra detail levels.

## Pre-CU tangible objects

**Include Pre-CU tangible object templates** creates a generic tangible prop. The server template points to the shared template, which points to the SAT. The prop inherits its behavior and naming from the base templates. It has no NPC AI, interaction scripts or custom localization.

The ZIP keeps editable TPF files in `integration/dsrc/sku.0/` and compiled IFF files in `integration/data/sku.0/`. Keep the `sys.shared` and `sys.server` trees separate. Use the shared data on the client and server and keep the server data on the server. The robot's server template is `object/tangible/swg_studio/work_unit.iff`. The manifest lists the two required base templates under `objects`.

The binary writer targets Pre-CU shared STOT 10 / SHOT 10 and server TANO 4 / SWOO 11. For another schema, build the provided TPFs with the target project's TemplateCompiler and definitions. Use a separate development overlay, rebuild the project's object template registry as needed and verify the appearance in a development client. Export does not install or spawn objects.

## Check the package

Use a trusted checkout of [io_scene_swg_msh](https://github.com/nostyleguy/io_scene_swg_msh). The interoperability test uses its Python readers inside Blender. The add-on is separate from the Studio application. The tested revision is `99e335a596b820e9b4df40eb96cd384caa831533`.

```sh
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python blender/check_swg.py -- /path/to/io_scene_swg_msh /path/to/work_unit-swg.zip
```

The checker runs the add-on's Python code and reads the mesh and skeleton and compares the LMG and bind SAT against reference exports. For looping appearances the checker adds the expected controller flag and LATX mapping to the reference SAT before comparing bytes in a temporary directory. It checks counts, indices, joint names, shader references and weight sums. The mesh reader runs in isolation and can warn about a missing shader. The checker separately parses a bundled shader and verifies its effect.

To stage an asset, preserve the appearance, animation and shader directories in a separate development overlay. The client still needs the listed external effect or shader and an object definition referencing the SAT. The generated controller covers one idle loop. Locomotion transitions and actions require additional states. Studio does not install anything into a running client or server. Verify those dependencies and test in a development client before distribution.
