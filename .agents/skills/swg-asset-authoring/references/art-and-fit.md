# Native art and fit

## Study the target

Build a small comparison sheet from the user's local assets. In SWG Studio the local analysis tool is described in docs/npc-analysis.md. Use the active client's actual archive priority for final comparisons. A neutral render of the assembled appearance is more useful than a loose texture or an unlit mesh.

For each peer record the following evidence in working notes.

| Inspect | What to compare |
| --- | --- |
| Form | Head-to-height ratio, shoulder slope, stance, taper, negative space, thickness, boots against the ground and total silhouette |
| Geometry | Actual triangle counts per level, section count, material breaks, seam locations, normal splits, silhouette retained across transitions |
| Material | Texture dimensions, texel density, UV islands, mirrored areas, palette and mask channels, value range, highlight size, seams and wear |
| Motion | Bind pose, joint names and influences, skeleton attachment, hardpoints and movement envelope |
| Readability | What is visible at play distance, what vanishes first and what still reads in low light |

Derive budgets from those peers. Measure the game render and the source texture separately. Light grayscale textures may rely on palette multiplication. A bright material preview or a nearly white diffuse map is a poor color target by itself.

## How to revise a design

Start with silhouette. Compare a grayscale view at gameplay size. A cropped pilot jacket needs an open front, shaped lapels and convincing shoulder construction before it needs a badge. Use geometry for the outer edge and folds that affect silhouette. Use material detail for small puckers, stitching, faded edges and grime. Avoid uniformly smooth tubes, inflated shoulders, repeated procedural noise, broad plastic highlights and isolated colors that disappear in shadow.

Use directional material cues. Cloth stretches between anchors and compresses at bends. Leather creases near elbows and ankles. A boot needs a sole, toe, shaft and believable contact. A single insignia needs a unique UV region or one separately skinned element. Check left and right after coordinate conversion. Inspect both sides under oblique light for floating pins, inverted shells and z-fighting.

### Characters, hair and small attachments

- Study the matching species and sex template. Use native head morphs and facial channels when they suit the brief. For a custom head preserve the neck seam and compatible head, jaw, eyelid, eye and expression bindings. Inspect neutral, blink, speech, smile and a profile. A forced pose tests geometry; confirm timing separately.
- Trace face texture renderers, palettes and customization variables. A runtime compositor may replace a diffuse texture. Scope any replacement palette or renderer to the character. Keep skin tone coherent across head, neck, hands and exposed panels.
- Fit bangs and buns to the skull in profile as well as from the front. Avoid intersecting bands and repeated stripes. Check alpha edges against sky and dark interiors. Bind jewelry to the appropriate region. Test nod, turn, raised arms and seated motion.
- Test a weapon in both relaxed and combat poses. Trace the actual weapon attachment through the hand joint and weapon grip. Compare against the same weapon on a native body. Correct the binding, local transform or mesh that is wrong. Moving the whole hand to hide one screenshot's gap can break every other grip.

### Wearables

- A dressed NPC can use several mesh generators in one appearance. A separate inventory item also needs its own templates, slot arrangement, mappings and standalone geometry. Put wrist trim on the glove when it must come off with the glove. Verify order by removing and replacing layers.
- Check the wearer-specific appearance lookup, body morphs, base class and slot descriptors. A jacket and shirt may occupy different chest slots while long gloves conflict with bracer slots. Read the actual template chain. Keep species exclusions unless new fits have been made and tested.
- Preserve the local zone namespace at each LOD. Inspect which zones are covered, which triangles respond, and which combinations hide a whole object. A rolled sleeve may need the original forearm visible. A tall boot must hide the right section of pants. Recompute triangle labels after topology changes.
- Compare bare body, shirt alone, jacket alone and full combination. Check the neck, armpits, elbows, cuffs, fingers, waist, crotch, knees and boot tops. Inspect both ends of supported body sliders. A fixed human skin shader can help diagnose a missing viewer proxy but may give another species human skin. Retain the native wearer proxy or provide verified variants.
- For a black opening, check whether the actor supplies a body material to the proxy shader before modifying skin geometry. Disabling all coverage can replace a gap with skin protruding in motion. Missing panels, reversed winding and incorrect masks require different fixes.

### Weapons, props, creatures and mounts

- Compare weapon scale against an equipped native weapon. Check grip, muzzle, tracer origin, holster and effects. For melee weapons inspect contact and swing clearance. Keep visual reach and server reach consistent with the design.
- Use a matching locomotion family and animation tables for creatures. Check feet on slopes, jaw, tail, ear and wing motion, collision envelope and turning radius. For mounts verify saddle, passenger transforms, rider scale, mount, travel and dismount.
- For scenery and buildings inspect pivots, walkable floors, collision, portals, cells, visibility and interior lighting as applicable. Check collision in both directions and look for disappearing submeshes at boundaries. Render geometry alone does not establish traversability.

## Example from a pre-CU local study

For a cropped pilot jacket, compare jacket_s02, jacket_s12 and jacket_s36, then inspect the compatible shirt and real cuffs. In one client the s36 base supplied native folds and sleeve weighting, while its forearm coverage was wrong for rolled sleeves. A fitted shirt used an OPST body proxy. A viewer without the wearer material showed a black neckline. These are diagnostic examples specific to that client. Recheck names, zones, visuals and shader behavior in the current build.
