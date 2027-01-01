# SWG Tools

Work from the `live` branch of [SWG-Tools/swg.tools](https://github.com/SWG-Tools/swg.tools). The public launcher lives at [swg.tools](https://swg.tools/). World Builder, 3D Studio and Scene Builder use `world`, `3d` and `scene` under `swg.studio`. Use `src/links.ts` for navigation. Keep the library, editor, packagers and agent tools aligned. Read the [user guide](README.md), [native install guide](docs/npc-install.md) and [agent workflow](docs/agent.md). Use the local swg-asset-authoring skill for native art and client verification when available.

1. Use **Help → Connect Agent** for a private invite. Keep the link out of source files, logs and screenshots. Call `get_scene` and identify the selected model root. Recheck IDs after opening an asset.
2. Use `list_character_options` with the linked TREs and `add_avatar` with the exact path. Start from Whole models. A mesh may represent only one body part or LOD.
3. Check `get_object` for native dependencies and verify the target skeleton. Never infer game compatibility from a GLB preview. For edits, inspect the scene and preview again. Keep source archives unchanged.
4. Use **Pack NPC** for skeletal appearances or **Pack asset** for props and weapons. The agent tool `prepare_swg_package` stages a rig ZIP only. Use the correct source, edited or patch mode. Verify the emitted archive on the intended client and record untested features.

Run `npm run build`, `npm run test:swg` and the tests in tools/npc. Set NPC_TRE_DIR and NPC_ORIGINAL_TRE_DIR to the matching local client folders for archive coverage. Keep TREs, local test evidence, private files and staged SWGWeb out of Git.
