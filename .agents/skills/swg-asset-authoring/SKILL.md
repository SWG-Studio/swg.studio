---
name: swg-asset-authoring
description: Design, adapt, package and verify Star Wars Galaxies assets against a specific client build. Use for SWG NPCs, wearables, hair, weapons, mounts, creatures, props, native materials, TRE patches, template integration and game fidelity reviews, especially SWG Studio and pre-CU. Skip generic GLB or avatar work unless SWG compatibility is requested.
---

# SWG asset authoring

Treat the requested reference as the design brief and the target game's shipped assets as the art direction and technical specification. Keep design fidelity and game compatibility as separate acceptance decisions.

## Establish a baseline

1. Identify the exact client branch, runtime, active archive order, language and matching server dataset. Distinguish pre-CU, CU and later content. A file present in a later art archive can still be incompatible with the active engine. Inspect the actual selected file and its dependencies, including loose overrides. Record where each one came from. Keep original data read-only and use an isolated build directory.
2. Open the whole object from a working shared template. Trace its appearance, client data, attachments, rig, LODs, materials, animations and effects. If only a skeletal mesh archive is present, locate the missing skeleton, shader, art and core archives. Do not silently substitute an unrelated body or skeleton.
3. Choose close native peers by function, era, scale and construction. Compare multiple peers when practical. Capture a stock control under the same camera, lighting, pose, body settings and renderer used for the candidate. Record the paths and distinctive choices that should carry over. For a new asset, study the peers before committing to geometry.
4. Separate fixed identity cues from conventions that should change to fit the game. Write down which features must survive at normal play distance. Pick a near, middle and distant comparison. Use the viewer's actual transition distances when known.

For visual assessment and class-specific pitfalls read [Native art and fit](references/art-and-fit.md). For packaging or testing read [Build and verification](references/build-and-verification.md).

## Build from the evidence

- Choose the smallest native edit that achieves the design. Color changes can keep native material and rig chains. A different cut, silhouette or construction calls for geometry work. Use original attachments or newly modeled panels for asymmetric trim. A palette swap alone cannot turn a different silhouette into the requested one.
- Preserve working formats, shader inputs, coordinate conventions and gameplay contracts. Isolate new files in a project namespace and update the references up to the root. Keep shared stock assets unchanged. If the user wants a replacement, identify exactly what will be overridden.
- Fit one representative asset and render it early. Verify seams, silhouettes, values, materials and moving joints before generating variants. Repeat the same camera and pose after changes. Recheck the assembled result after every material, rig, LOD or coverage change.
- For generated or imported source art, treat the output as construction material. Retopologize, adapt the textures, bind and author native levels. Keep any optional GLB export separate from the game deliverable.

## Decide what passed

- **Art review** requires a side-by-side of the rendered asset and a native peer. Compare with the user's reference too when available. Inspect details in motion. Call out any visible differences that remain. Avoid declaring an identical aesthetic from screenshots alone.
- **Archive review** requires reopening the actual distributed archive, checking references against the target base, listing overrides and verifying the packed bytes. With SWG Studio, use [the read-only audit](scripts/audit.mjs) as one check.
- **Viewer review** requires native rendering. Report the body, camera, pose, detail levels and any forced channels or assembled test appearances. A website preview or GLB render only establishes preview behavior.
- **In-game review** requires the installed target client to load the actual asset in its intended role, with server integration when applicable. Verify the relevant actions in the test matrix. Distinguish a temporary alias, manually attached mesh and real inventory item. Report any blocked checks and why. Never infer live compatibility from an archive or viewer pass.
- Return the versioned artifact, build inputs or recipe, original captures, proposed install steps and rollback. Identify the exact build and hash tested. When the user asks to improve a mismatch, make and retest the correction where possible. Preserve the last known good archive.
