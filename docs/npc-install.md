# Install and test an SWG NPC

Start with a **test copy** of the client. The export creates a download. The editor leaves your client files and server untouched. A server operator must configure the creature and spawn it before it appears in a networked game.

## Choose the output

| Goal | Option |
| --- | --- |
| Keep a character’s installed appearance | Select an imported SAT and choose **Original SAT · use the installed appearance**. The new shared object and English name point to the existing SAT. Keep its original TREs available, including meshes, LODs, shaders, textures and animation tables. This option ignores mesh and material edits. |
| Keep or assemble an outfit | A dressed mobile template reuses the installed CDF. **Build outfit** on a base SAT writes a new CDF with the selected wearable generators. Use **Original SAT** and keep their original mesh and material archives available. Custom dye settings and effects can differ in preview. |
| Change native materials | On a base SAT, use **Native materials** for a color, native palette swatch, replacement color map or shader. The package copies changed dependencies up through the SAT. Original skeleton, shapes, hardpoints, level meshes and animations remain native. This mode ignores geometry and motion edits. |
| Use your edited model | Choose **Edited model · rebuild the rig and materials**. Review idle, walk and run under motions. The editor writes a new SAT, skeleton, mesh groups, textures, shaders and animation files. |
| Try a native client | Choose **Client install kit**. Give the NPC a unique file name such as `npc_outpost_guide`. Choose **Build install kit**. |
| Integrate with an existing build | **New TRE** creates a separate archive. **Add to a TRE** writes a new copy and can replace matching paths inside that copy. **Loose files** creates a ZIP for your packing tools. |
| Use a glTF client | Choose **GLB, no TRE**. It includes the edited mesh, skin and role-named clips. The client needs to play the appropriate clips. It can read loop and speed hints from the scene’s `extras.swg_character`. |

Use a new file name of up to 40 lower-case letters, digits and underscores. The display name is independent. Keep the editable project, then check the downloaded kit’s `VALIDATION.txt`. It lists the shared object path, CRC, client dependencies, checks performed and any held poses.

### Replace one native texture

Select a SAT from a linked client library. Choose a DDS used by that appearance and supply a replacement with matching width, height, DXT format and mip count. Keep every source art archive available so the editor can check the lower detail levels as well. Use a unique NPC name.

The editor copies the replacement and only the texture renderer, shader, mesh, LOD and SAT records that link back to that texture. Other NPCs keep their original files. The original skeleton, animation tables, other textures, palette variables and unchanged detail levels still come from the installed archives. Customization colors or masks can affect how the replacement appears. Check it in game at several distances.

### Check a humanoid face

Open the SAT at LOD 0 from the linked client folder. Under **Source files**, check for a `.trt` entry with its texture layer count. The base face DDS is only one layer. The native texture renderer can combine it with brows, lips and other features. The eye shader may use the texture’s alpha channel to separate the iris from the whites.

- To change skin tone, pick **Native palette** on the face or body. Inspect the neck, ears and face together. Choose **Native materials** to retain the client’s layers and animated face rig. The variant uses a private palette so the face renderer and body agree even when the renderer starts at swatch zero. A character’s own customization settings can override those defaults.
- For one painted detail, use **Replace DDS** on the corresponding layer. Preserve the mask. Check both close and distant views because distant meshes can use separate maps.
- **Edited model** bakes the preview using the default layer selections. It does not export an interactive character customization screen. If a saved project still shows an old face, reopen the source from the TRE library. Existing projects keep their embedded preview. Re-export older builds to pick up the facial draw order fix for eyes and teeth during spawn.

## Template registration

The native client can receive a shared object’s numeric CRC from the server. To resolve it, the **active** `misc/object_template_crc_string_table.iff` must contain the path `object/mobile/shared_npc_outpost_guide.iff`.

- **With a linked registry**, load the full matching client archive set, including any compatibility patch. Select the registry option in **Client install kit**. The editor checks the existing entries and adds the new path in CRC order. It refuses a collision. The resulting table contains your client’s existing entries. Use the kit only with that same client build and patch set.
- **Without a linked registry**, the kit contains no replacement table. Send the report to the server operator so they can register the template in their build. This is also the path for multiple NPCs or clients that already use a registry patch.

The client loads one complete table. Compare the source byte count and MD5 in the validation report with the active unpacked table, or ask the operator to verify them. The installer checks the configuration layout but cannot determine whether the supplied table belongs to this build. Stacking separate table patches can hide entries. Rebuild against the latest active table after a game update. Coordinate a single merged registry with the operator for multiple characters. If the client has a higher-priority table than the kit, it will win.

## Install on the PRE-CU test client

1. Close the game and launcher. Extract the ZIP outside the game folder. Keep its contents together.
2. Check `client.cfg` includes both `precu_live.cfg` and `user.cfg`. The supported layout has `[SharedFile]` with `maxSearchPriority=50`, runtime at 50 and compatibility at 40. The kit uses **49**. Verify that no other patch, including an extra config include, uses it.
3. Inspect the supplied PowerShell script. From its extracted folder run the preview first. Replace the example folder with your test client folder.

```powershell
.\Install-Npc.ps1 -ClientFolder 'C:\Games\PreCU-Client' -WhatIf
.\Install-Npc.ps1 -ClientFolder 'C:\Games\PreCU-Client'
```

The script saves a byte-for-byte backup of `user.cfg`, copies one new TRE beside `client.cfg`, and appends a marked search entry. It refuses an existing target or backup. To undo, close the game and use the same extracted kit.

```powershell
.\Install-Npc.ps1 -ClientFolder 'C:\Games\PreCU-Client' -Remove
```

If the installed TRE or configuration has changed, the removal script stops. Review the changes and remove only your own entry and archive manually.

### Manual installation

Use this path when your execution policy blocks scripts or your configuration differs. Back up your active configuration. Copy the new TRE to the game folder. For the example layout above, append these lines to `user.cfg`, using the exact TRE name from your ZIP.

```ini
[SharedFile]
searchTree_00_49=studio_npc_outpost_guide.tre
```

The client checks search priorities up to and including `maxSearchPriority`. A higher number wins. Choose an unused priority appropriate to your build. Preserve the runtime and base archive order. To undo, remove only the added lines and that TRE.

## Server operator checklist

1. Create or compile the matching server creature template, for example `object/mobile/npc_outpost_guide.iff`. Point it at the exact shared path in the report. Keep server data separate from the client TRE.
2. Register the server template and update the matching client CRC table in your deployment pipeline. Assign appearance-specific collision dimensions, scripts, stats, faction, AI, loot and spawn rules for your server branch. A shared template alone provides no server behavior.
3. Deliver the same client assets and registration to every tester. In staging, verify name, spawn, rest pose, feet, scale, movement, attacks and visibility from several distances. Check client logs for missing dependencies and unresolved template CRCs.

### Armed humanoids on the Reborn PRE-CU server

The server resolves an armed NPC through several tables. Check each lookup with the deployed data. Keep the edited rows in your own server build.

1. Give the mobile and weapon separate server and shared templates. Register their exact paths in the server registry and both shared paths in one merged client registry. Restart the test server after changing its cached registry.
2. For layered clothing, **Original SAT** keeps the installed body’s zones. For a rebuilt bare body, open **Pack NPC → Edited model → Game details → Clothing occlusion**. Keep imported masks for unchanged topology or fit from the matching bare SAT in the linked archives. Match skeleton, proportions, scale and bind pose first. The fit transfers the nearest body region to each triangle. Split triangles spanning cuffs or seams before fitting. Check exposed skin, sleeves, waist and boots at every distance while running and fighting. Masks hide covered triangles and cannot correct an ill-fitting garment.
3. Set `primary_weapon` in `datatables/mob/creatures.iff` to the server weapon path or a registered AI weapon. Initialize the NPC using that creature row, set its movement speeds and equip the primary weapon. Check the weapon ID again during combat. The AI can replace a manually equipped item when it enters combat.
4. Add the server weapon path to `datatables/combat/precu_weapon_ham_costs.iff` with the intended health, action and mind costs. A missing row can return `ACTION_TOO_TIRED` even with full pools. Check the actual attack result and confirm the attacker, weapon, defender and damage in both directions.
5. For a walk-up test, use a clear ground path ending several meters from the player. Long-distance follow can teleport a follower to its target. Check each LOD along the approach, then walk into the stationary NPC. A ray hit alone does not verify player blocking.

## Native detail and collision

Choose **Detail level** in the library to open a particular LOD. LOD 0 is the closest view. A lower level can have fewer joints, different shaders or fewer visible garments. The editor opens one level at a time. Native preservation applies supported edits across the original hierarchy. Rebuild starts with the selected geometry, so choose LOD 0 before rebuilding if you want maximum detail.

### Existing objects

**Pack asset → Preserve native levels, collision and shaders** copies the original appearance hierarchy under new file names. It retains each LOD distance table, native vertex attributes, component transforms, extents and hardpoints. Changes to linked shaders use private copies. Keep the original TREs installed for unchanged shaders, textures and other dependencies. The export report identifies files still needed.

Move, rotate or scale the object as a whole. The editor updates vertex positions, normals, tangents, bounds, attachment transforms and supported collision forms together. Some operations cannot preserve an exact native shape. For example, rotating a box collider off its axes or applying unequal scales to a sphere needs a new collider. An externally linked floor also needs separate work when the asset moves. For these changes, independent part edits or topology changes, choose **Rebuild** and check the result in a test client.

Some rigid shaders, including `a_specmap_aniso`, ignore a material’s diffuse color. The editor tints a private copy of the MAIN texture for those shaders and leaves other samplers on the original map. Check the tint, specular highlights and cutouts at a distance as well as up close.

### New and rebuilt objects

**Game geometry** generates a full mesh and up to five smaller meshes. The first switch distance is in meters and subsequent switches double it. Blank uses the model radius. The editor skips duplicate levels when it cannot reduce further. A direct MSH replacement can hold one level. Use a new appearance or replace a linked APT to include an LOD group.

| Setting | What to check |
| --- | --- |
| Collision | **Solid** keeps the triangles and adds a simple shape for movement. **Mesh only** supports ray hits but lets PRE-CU players walk through. **Box** and **Sphere** use the model bounds. **None** omits the collision shape. |
| Hardpoints | A weapon facing +Z gets muzzle, scope and stock estimates. A prop gets a base attachment. Imported markers or GLB nodes named `hp_muzzle` and similar take precedence. Enter final native positions in meters and XYZ rotations in degrees. SWG X is opposite editor X. Check equipped alignment and shot origin in game. |
| Shader | Automatic chooses opaque or alpha cutout. Rebuild writes SHTs and DDS mip chains. Use native preservation to retain special effects, masks, secondary texture stages and authored UV layouts. |

PRE-CU checks movement against simple shapes. The editor’s **Solid** export combines the full mesh and a fitted shape in a native component extent. Check doors, hollow props and walkways carefully. A fitted shape can fill an opening or register a ray before the visible surface. Use native preservation for existing compound shapes. Check that the object template enables collision and that the model base sits on the walking surface. Terrain and city floors can have different elevations.

### New and rebuilt actors

In **Pack NPC → Edited model → Game details**, choose up to four skeletal levels. The editor reduces the mesh groups together and keeps the same joint hierarchy at each generated level. Fully constrained or very small meshes can yield fewer distinct levels. The client tests hits against skinned triangles. Movement collision uses fields on the shared mobile template. Auto follows the matching mobile template and its parent chain for native dimensions. It estimates missing values from the bind pose. Review the radius and offsets separately from skinned hits. Choose inherited settings to use the parent mobile template. Confirm the footprint against the server configuration.

Matching source attachments keep their joint-relative poses. A rebuilt actor bakes active morph offsets into static hardpoint poses. New recognizable wrist or hand joints can receive `hold_l` and `hold_r` if those slots are absent. Review equipment and earring placement on a moving character. Use an original appearance or a native material variant to retain dynamic morph attachments.

### Verify in the target client

1. Review the report for level counts, files and dependencies. Reopen the TRE alongside the original game folder and inspect every selectable level. Check silhouettes, textures and cutouts.
2. In a staging client, move the camera through each transition. Test movement and ray hits separately. For a weapon, equip it and test the shot origin. For an actor, check animation, attachments, appearance customization and the server collision dimensions.
3. Verify that the game logs show no missing mesh, shader, texture, floor or template references. Remove the separate patch to restore the original appearance.

### PRE-CU client stuck at skeletal LOD 2

If a stock four-level actor and its rebuild both stop at LOD 2, inspect `SkeletalAppearance2.cpp` in the client. Some PRE-CU builds use a negative sentinel for the last band’s lower limit. Subtracting that sentinel makes the overlap so wide that LOD 2 never yields to LOD 3. After computing the widths and before applying overlap, use the visible range down to zero for the last band.

```cpp
lodWidth[cs_maxLodCount - 1] = s_lodInfoArray[cs_maxLodCount - 1].maxScreenFraction;
```

Rebuild that client with its matching renderer and check both appearances at increasing and decreasing distances. Changing the TRE alone cannot fix the client’s level selection.

## Compatibility limits

Native references preserve the client’s existing appearance and animations. Rebuilt actors use up to four influences per vertex, DXT1 or DXT5 textures and the client’s `a_simple.eft` or `a_punchout.eft` effects. Current morph edits are baked into the geometry. Exporting an edited character does not preserve every source customization rule or native shader feature.

Where source clips are absent, the editor can retarget motions to recognized bipeds or calculate an approximate gait for supported quadrupeds. Unrecognized rigs can produce held poses. Review the validation report and assign compatible clips before distribution.

Offline validation checks the archive’s index and stored payloads, model structure and links. It cannot certify a particular client build, server configuration or gameplay. Test a native spawn before distributing a patch.

## Props, weapons and file patches

1. In **Weapons** or **Props**, open a model and review **Source files**. The editor follows appearance aliases, opens the selected detail and applies component transforms. To build from scratch, choose **Build a prop or weapon**. For a new weapon use a file name starting with `wp_` so it appears under Weapons.
2. Edit geometry and materials in **Model**. Select the object and choose **Pack asset**. The current transform affects the exported geometry. Use [native preservation](#native-detail-and-collision) for changes that keep the original topology. Choose Rebuild to flatten the visible object and generate new detail meshes, collision, hardpoints and materials.
3. Choose a unique file name. **Save TRE** writes a new appearance, such as `appearance/wp_example.apt`. Assign this path in a compatible object template. **Loose files · ZIP** exports the same files for your build tools. For a supported linked appearance, **Replace this appearance in a separate patch** reuses that path instead. All objects that refer to it will see the replacement when the patch takes priority.
4. For a different resource, open **All files**. Select an existing file or choose **New file** and enter a game-relative path. Inspect it, edit supported text or bytes, or choose a replacement. Add the result to the patch. A patch can hold 256 entries up to 32 MB each and 64 MB total. Executables and scripts are excluded. The queue stays in this browser tab and is separate from the saved project.
5. Download the patch and place it ahead of the original archives in a test client's search order. Verify scale, materials, attachment points and behavior at different distances. Remove the patch from the search order to undo it. The editor verifies saved file bytes and paths for file patches. It cannot validate arbitrary game data or supply server-side equipment rules, abilities, mount setup or weapon stats.

## Refit Aria’s SGAP wrist cuffs

The optional command below updates an existing SGAP wardrobe archive. It requires the six-item Aria release with the original trim shaders and both glove variants. Use Node 24 from the repository root with dependencies installed. Supply the matching client's base TREs in search order, highest priority first. Substitute your own paths.

```powershell
node tools/npc/refit-aria-gloves.mjs .\SGAP.tre .\refitted.tre .\data_skeletal_mesh_00.tre
```

Include additional base archives on the same command line if the client splits the **gloves_s06** and **hum_f_arms** and **hum_m_arms** meshes across TREs. The command needs the male and female MGNs at levels 0 through 3. It uses the matching arm and glove seam at each level, follows the local wrist and ulna weights, and preserves the native grip and finger weights.

The command replaces all eight glove meshes with newly trimmed versions of the native donors. It keeps the SGAP glove material and discards earlier glove geometry edits. It checks the rebuilt contents against the input and refuses to overwrite an existing output path. Keep the original file for rollback.

For a matching six-item installation, use the output as the replacement **SGAP.tre** in a test client. The existing server templates stay the same. Check both hands during idle and movement, inspect weapon grip, and move through all four detail levels. Keep the TREs and client evidence local.
