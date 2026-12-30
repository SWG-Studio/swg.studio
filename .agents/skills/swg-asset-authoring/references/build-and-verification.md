# Build and verification

## Project entry points

In the local SWG Studio checkout, read AGENTS.md, docs/npc-install.md and docs/npc-analysis.md. Confirm the actual checkout path and branch before editing. Useful source entry points include src/tre.ts, src/swgImport.ts, src/swgCharacter.ts, src/npc/validation.ts, src/npc/skeletalDetails.ts, src/npc/clothing.ts and src/npc/fitClothing.ts. Use docs/swgweb.md for offline staging. For changes to the editor follow its current test instructions.

Use the target client and server sources to resolve uncertain behavior. Verify the local SIE and pre-CU source versions before using them as references. Inspect the target loader, native sample and writer together when formats disagree.

## Trace and preserve the actual dependency chain

| Scope | Evidence |
| --- | --- |
| Skeletal | Shared object → SAT and optional CDF → LMG → MGN per level, skeleton references and attachment points, LAT and animation clips |
| Static | Shared object → actual APT, LOD, CMP or mesh chain → shader primitives, extents, collision and hardpoints |
| Appearance | Shader → effects, texture stages, palettes, normal and specular maps, masks and texture renderers |
| Gameplay | Server object → shared object, slot descriptors and permissions, name table, CRC registry, appearance mappings and relevant creature, equipment, weapon or mount data |

Some references are implicit or looked up at runtime. Resolve them by observing the client. An archive path existing in an older or lower-priority TRE is insufficient if another entry wins.

### Native format precautions

- Keep a template copy and decode each affected version. Preserve unknown forms, chunk order, sizes, endianness and string termination. Rebuild offsets and lengths after edits. Use parsed nodes for replacements. Avoid substring edits that change record boundaries.
- Compare bind transforms and mesh bounds through the same import and export convention. Verify handedness, winding, normal and tangent directions, texture orientation, joint order, normalized weights, and valid bone names on reduced skeletons.
- When merging MGN sections, remap position, normal, joint, shader and triangle indices. Check tangent data, sparse blend deltas and occlusion indices separately. Existing morph records do not automatically fit new lapels or cuffs. Check extremes. Keep actual LOD counts and transition behavior appropriate to the asset.
- For native materials preserve the texture stages, effect inputs, palette control, alpha semantics, UV sets, tangent requirements, mip chain and compression of a known peer. Inspect specular response in motion. A simplified shader can discard material behavior even with the correct diffuse.
- For each changed dependency copy the required parents through the selected root. Use unique lowercase game paths, bound path lengths and forward slashes. Reopen the exported binary and verify its selected root resolves to the new children. Keep an itemized override list.

## Read-only preflight

Run from a trusted SWG Studio checkout with its dependencies installed. The helper imports that checkout's src/tre.ts. It was tested with Node 24. Use the actual path to this skill when installed elsewhere.

~~~powershell
node .agents/skills/swg-asset-authoring/scripts/audit.mjs proof/SGAP-Tailored/SGAP.tre proof/live-client/precu_live.cfg
~~~

Additional arguments may be individual base TREs. The helper reads direct searchTree_N_N entries relative to each named config. Supply included configs separately. It checks archive parsing, nonempty entries, normalized paths, CRCs, decompressed lengths, selected FORM headers, DDS headers, conflicts with base names and common null-terminated references. It writes a JSON report to stdout and exits nonzero on detected failures or unresolved references. Check each report manually. An expected shared table override still needs review.

It does not emulate search precedence, included configs, deletions, loose files, runtime substitution, all IFF versions, or server behavior. A missing dependency may mean an incomplete baseline. Compare originals before blaming the patch. Test compressed payload bytes against the build outputs separately. For unsupported formats use the target loader.

## Integration

1. Compile matching shared and server templates with the target compiler and the correct template definitions and base chain. Preserve directory layout. Check names, template registry entries, wearable mappings, localization and server paths. Use separate client and server inputs. No hardcoded test actor IDs.
2. Diff and merge global tables against the active build. Never blindly replace another patch's registry or appearance table. Preserve unrelated entries and document priority. Keep revision-specific inputs, compile commands and a manifest with the output hash.
3. Stage into an isolated client. Keep the original config and files recoverable. For server operations confirm authorization, the intended instance and test accounts, and avoid interrupting other players. Record rollback before changes. Stop on unexpected template conflicts, unrelated data changes or an occupied server requiring restart. Continue independent offline work.
4. Use an isolated test actor or controlled inventory. Remove only test-owned objects afterwards. Restore configuration and tables, verify hashes, check server health and readiness, and record what remains installed. Keep private archives, credentials and captures out of source control.

## Evidence matrix

| Check | Record |
| --- | --- |
| Package | Build ID, source and output hashes, dependencies, byte comparison, override diff and unresolved warnings |
| Native viewer | Stock control, candidate, same pose, front and side, near and far, transition both ways, actual level IDs, lighting and clipping checks |
| Game client | Installed hash, selected appearance, location and lighting, movement, interactions, equipped state, client warnings and server result |
| Wearable | Actual grant, equip, unequip, layer changes, relog and persistence for the supported body families and representative slider extremes |
| Combat or mounting | Weapon in hand, effects and hit behavior or rider placement and movement, with collision and transition checks |
| Handoff | Raw frames, comparison, reproduction steps, limitations and rollback |

A manual SAT assembly can validate skinning without exercising CDF resolution or inventory rules. A forced pose can validate eyelid closure without proving an automatic blink. A successful process exit and a distance log alone do not prove image quality. Inspect visible results and rerun the failed case after a fix.
