# Measuring native NPCs

Use [the analysis tool](../tools/npc/analyze.mjs) to compare a model with appearances from an installed SWG client. It runs the [TRE importer](../src/npc/treLibrary.ts) and reads the resulting GLB in an isolated browser page. It prints JSON to standard output. It leaves the archives untouched and writes no game assets.

## Run a local analysis

Use the project’s Node.js version and the same browser setup as the Playwright tests. Run these commands from the repository root.

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 5297 --strictPort
```

In a second terminal, replace the quoted directory with the folder containing your client’s TRE files. Use a trusted local development server. The tool imports the TypeScript module through Vite.

```sh
node tools/npc/analyze.mjs "D:/Games/SWG" http://127.0.0.1:5297/
```

Add `--details` for the resolved LMG, MGN, shader, palette and texture paths, with each DDS header’s dimensions, format and mip count. The tool reads the selected directory’s immediate `.tre` files. Include matching art, core and patch archives. Check `warnings`, `unavailable` and any per-appearance `error` before comparing counts. The command returns a nonzero status if no curated appearances were found or a selected appearance failed to decode.

## What the importer produced

The local Pre-CU run indexed **208,575 files in 16 archives**. The first twelve entries are the curated reference set. The CZ protocol droid is an additional check for opaque materials that store a specular mask in their alpha channel. Each filename below is relative to `appearance/`.

| SAT | Vertices | Triangles | Bones | Morph names | Morph slots | Surfaces | Color maps | Tinted surfaces |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `protocol_droid.sat` | 3,174 | 2,914 | 39 | 0 | 0 | 2 | 2 | 1 |
| `bantha.sat` | 2,998 | 3,872 | 54 | 0 | 0 | 3 | 3 | 0 |
| `rod_m.sat` | 2,093 | 3,240 | 50 | 25 | 53 | 5 | 3 | 5 |
| `pit_droid.sat` | 4,206 | 3,402 | 28 | 0 | 0 | 2 | 2 | 1 |
| `rancor.sat` | 2,223 | 3,228 | 45 | 0 | 0 | 1 | 1 | 0 |
| `wke_m.sat` | 2,014 | 3,094 | 53 | 25 | 78 | 5 | 4 | 4 |
| `kaadu.sat` | 1,056 | 1,698 | 33 | 0 | 0 | 2 | 1 | 0 |
| `tauntaun.sat` | 1,508 | 2,110 | 36 | 0 | 0 | 4 | 4 | 0 |
| `dewback.sat` | 1,240 | 1,960 | 45 | 0 | 0 | 1 | 1 | 1 |
| `hum_m.sat` | 1,820 | 2,822 | 53 | 27 | 111 | 7 | 5 | 5 |
| `hum_f.sat` | 2,024 | 3,254 | 53 | 28 | 124 | 8 | 6 | 5 |
| `massiff.sat` | 2,058 | 2,696 | 37 | 0 | 0 | 1 | 1 | 1 |
| `cz_protocol_droid.sat` | 2,351 | 2,430 | 39 | 0 | 0 | 1 | 1 | 1 |

The GLB uses the first available detail level for each mesh generator. Vertices count the position accessor entries used by the rendered primitives, including duplicates at UV and normal seams. Bones are unique joint nodes across the skins. Morph names count distinct native blend names. Morph slots count all targets on all primitives, so one facial control can appear on several surfaces. Color maps count the decoded MAIN textures used by the preview. Tints count materials with a valid native MAIN palette.

## Linked native files

An LMG groups detail levels. The MGN, shader and DDS columns include referenced lower levels and variants, even when the GLB displays just the first level. For example, the Wookiee shaders reference many alternate fur patterns. These appear in the DDS count even though only four color maps are present in the preview. Dimensions and mip counts are distinct values across the linked texture files. RGB32 indicates an uncompressed 32-bit RGB header.

| SAT | LMG | MGN | SHT | PAL | DDS | Dimensions in pixels | Formats | Mip counts |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| `protocol_droid.sat` | 1 | 4 | 3 | 1 | 6 | 128×128, 256×256, 512×256 | DXT3, DXT5 | 8, 9, 10 |
| `bantha.sat` | 2 | 14 | 5 | 0 | 5 | 32×16, 256×256, 512×256, 512×512 | RGB32, DXT1, DXT5 | 6, 9, 10 |
| `rod_m.sat` | 4 | 16 | 5 | 3 | 9 | 64×64, 64×128, 128×128, 256×256, 256×512 | RGB32, DXT3, DXT5 | 7, 8, 9, 10 |
| `pit_droid.sat` | 1 | 4 | 3 | 1 | 7 | 64×64, 128×128, 256×256, 512×512 | RGB32, DXT3, DXT5 | 7, 8, 9, 10 |
| `rancor.sat` | 1 | 5 | 2 | 0 | 3 | 128×128, 512×512 | RGB32, DXT1 | 8, 10 |
| `wke_m.sat` | 2 | 8 | 5 | 3 | 82 | 32×32, 32×64, 128×128, 256×512, 512×512 | DXT1, DXT5 | 6, 7, 8, 10 |
| `kaadu.sat` | 1 | 4 | 4 | 0 | 3 | 128×64, 512×256 | DXT1, DXT5 | 8, 10 |
| `tauntaun.sat` | 1 | 4 | 4 | 0 | 4 | 256×256, 512×512 | DXT1 | 9, 10 |
| `dewback.sat` | 1 | 5 | 2 | 1 | 3 | 128×128, 512×512 | RGB32, DXT5 | 8, 10 |
| `hum_m.sat` | 4 | 16 | 8 | 3 | 16 | 32×32, 32×64, 64×64, 64×128, 128×256, 256×256, 256×512 | RGB32, DXT1, DXT5 | 6, 7, 8, 9, 10 |
| `hum_f.sat` | 4 | 16 | 9 | 2 | 18 | 32×32, 32×64, 64×32, 64×64, 64×128, 128×128, 128×256, 256×256, 256×512 | RGB32, DXT1, DXT3, DXT5 | 6, 7, 8, 9, 10 |
| `massiff.sat` | 1 | 4 | 2 | 1 | 4 | 128×128, 512×512 | DXT5 | 8, 10 |
| `cz_protocol_droid.sat` | 1 | 4 | 2 | 2 | 5 | 128×64, 128×128, 256×256, 512×512 | DXT1, DXT5 | 8, 9, 10 |

## Matching the client’s style

- **Start with a comparable rig.** The four humanoid examples use 50–53 bones, 2–4 mesh groups and 25–28 distinct shape controls. Check joint names, rest transforms and the head attachment before fitting clothes or adding facial poses. A separate face skeleton may supply the jaw, eyelids and brows.
- **Spend geometry on the silhouette.** At the highest available detail these examples range from 1,698 to 3,872 triangles. Use the closest character type as a visual reference. Keep extra loops where joints bend, then compare the lower detail levels from a distance. The numbers here describe this sample and impose no client-wide limits.
- **Match the texture’s job.** The linked maps have power-of-two dimensions and include rectangular layouts. Check the actual source dimensions before painting. Preserve UV seams and mip levels. Verify cutout edges on hair or fur, and keep opaque armor solid when its alpha channel carries specular data.
- **Keep customization editable.** Use the palette specified by the shader and its actual default index. The Rodian’s skin uses `palette/pc_skin_rod.pal` entry 0, `#495526`. Use **Source files → Save base rig · GLB** to retain the imported primary tint and named blend targets. **Pack NPC** applies the current face shape to the geometry. Secondary tint masks, alternative patterns, reflections, client animation selection and game-specific occlusion still depend on the native renderer.
- **Compare against the native appearance before delivery.** Rancor, dewback and massiff contain vertices with more than four bone influences. The editor normalizes the strongest four for Three.js. The original native files preserve all weights. Use the original SAT option for the unmodified game appearance. For edits, inspect the exported rig, textures and motion in the intended client.
