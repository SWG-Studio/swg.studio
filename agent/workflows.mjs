// Step-by-step guides that an agent reads with get_workflow. Each one uses the studio's own tools.

const parts = `# Describing a model with parts

build_model takes a list of parts. Every part is one closed solid. Lengths are meters, angles are degrees and Y is up.

A part: {"name", "shape", "steps"?, "material"?, "at"?, "turn"?, "parent"?, "pivot"?}
- at is where the middle of the shape goes (for lathe, tube and hull: where their own 0, 0, 0 goes). turn is [x, y, z] degrees.
- parent is another part's name. at and turn are then measured from the parent's origin, and the part follows when the parent moves. The origin is at, or the pivot if it has one.
- pivot is a point in the shape's own space, such as a hinge. The part turns around it and its origin moves there.
- material: {"name", "color": "#RRGGBB", "metalness": 0-1, "roughness": 0-1, "opacity": 0-1, "glow": 0-10}. Parts with the same material share it.

Shapes, centered unless noted:
- {"kind":"box","size":[x,y,z],"round"?,"wall"?,"open"?}
- {"kind":"cylinder","radius","height","top"?,"round"?,"wall"?,"open"?,"sides"?} stands along Y. top is the upper radius, 0 makes a cone. sides 6 makes a hexagon.
- {"kind":"sphere","radius" or "size":[x,y,z],"wall"?,"open"?}
- {"kind":"capsule","radius","height"} height includes the round ends.
- {"kind":"torus","radius","tube"} lies flat. tube is half the thickness.
- {"kind":"lathe","profile":[[radius,height],...],"smooth"?,"wall"?,"open"?} spins an outline around Y, from bottom to top. Best for bottles, vases, wheels, knobs and lamps.
- {"kind":"extrude","outline":[[x,y],...],"holes"?:[outline],"depth","round"?,"smooth"?,"twist"?,"taper"?,"wall"?,"open"?} is a flat outline facing Z. Its thickness is centered on Z.
- {"kind":"tube","path":[[x,y,z],...],"radius" or "radii":[one per point],"smooth"?,"closed"?} follows a path. Best for handles, cables, frames, horns and branches.
- {"kind":"gear","teeth","radius","height","bore"?} lies flat. Two gears mesh when radius / teeth is equal and their distance is the sum of their radii.
- {"kind":"thread","radius","height","pitch"} is a screw thread along Y.
- {"kind":"hull","points":[[x,y,z],...]} wraps points tightly. Best for wedges, gems and tapered blocks.
wall makes a shape hollow. open removes its cap: "top", "bottom", "both" or "none". smooth curves through the points.

Steps change the part in order:
- {"do":"cut"|"add"|"intersect","shape":{...},"at"?,"turn"?,"places"?:[[x,y,z],...],"around"?:{"count","axis"?}} positions are in the part's own space, before at and turn. places repeats the tool at each point, around spins copies about an axis.
- {"do":"repeat","count","step":[x,y,z]}, {"do":"radial","count","axis"?}, {"do":"mirror","axis"}
- {"do":"bend","degrees","along"?}, {"do":"twist","degrees","along"?}, {"do":"taper","scale","along"?}

Example, a mug with a joined handle:
{"name":"Mug","parts":[{"name":"Mug","at":[0,0.5,0],"shape":{"kind":"cylinder","radius":0.42,"height":1,"wall":0.05,"open":"top","round":0.024},"steps":[{"do":"add","shape":{"kind":"tube","path":[[0.42,0.26,0],[0.7,0.24,0],[0.7,-0.24,0],[0.42,-0.25,0]],"radius":0.055,"smooth":true}}],"material":{"color":"#3f7f8c","roughness":0.22}}]}

The answer reports each part's size, its lowest and highest point in the model, its volume, the number of separate pieces and through holes, and warnings. Read it before you look at a picture:
- More pieces than you meant: something does not touch.
- Fewer holes than you cut: a cut stops short. Make the tool longer than the part.
- "Almost touches": move the part so it overlaps by a little, or leave a clear gap.
Let joined parts overlap by at least a few millimeters. Make cutting tools reach past the surface on both sides.`

export const workflows = {
  part_language: { about: 'The full reference for build_model and edit_model_parts. Read it before your first model.', text: parts },
  match_reference: { about: 'Bring the open scene closer to a reference picture, one measured change at a time.', text: `# Match a reference

1. Set the picture with set_reference. Place the camera with match_view, or by hand with set_view if match_view reports that the subject can't be told from its background.
2. Call compare_reference and look at all three panels. The numbers show whether you are getting closer. Your own eyes decide what matters.
3. Name the single largest difference. The usual order is: framing, silhouette, proportions, large colors, light direction, material finish, small detail.
4. Make one change that addresses it. Compare again with the same camera.
5. Keep the change if the picture is closer. If it is worse, call undo and try something else. Do not stack fixes on a change that did not help.
6. Repeat. Move to the next kind of difference when the current one no longer stands out.
7. Stop when two rounds bring less than 2 points, or when what is left can't be done with the tools. Say plainly what still differs. Never report a match you did not see.` },
  swg_npc: { about: 'Import a client appearance, check edits and prepare an NPC for native SWG or GLB.', text: `# Star Wars Galaxies NPCs

1. Read get_scene. Use switch_workspace with swg. If a rig is selected, verify its root and npcSource with get_object.
2. The user chooses their game folder in TRE library. Use list_character_options with optional search and category (models, outfits, mounts, creatures, weapons, objects, parts). Default to whole models. For dressed actors choose a mobile IFF with SAT and CDF. Call add_avatar with an exact path from avatars. Use import_model for a GLB conversion source.
3. Read get_scene again. Verify the selected root with get_object and inspect npcSource. Read npcSource.levels, detail and nativeInfo. To inspect another level, use its zero-based detail in add_avatar. Rigid props and weapons use Pack asset. Keep native collision and LODs for whole-object transforms. Rebuild after a topology change. For actors confirm swgSource and use get_object on surfaces and joints. Verify the source skeleton before editing any joint or event.
4. For motion, search list_swg_animations with the root id to filter by model table or omit id for every clip. Pass offset for more results. Use assign_swg_animation with id and exact path. Review unmatched joints before setting partial. Set replace only if existing motion keys and the event list should be replaced. Use list_swg_states and assign_swg_state to bake a transition, action and destination loop from native tables. Use get_preview after editing. Check the pose and shape in front and profile views. Keep an editable project.
5. The user chooses Pack NPC. Original SAT keeps the installed appearance, includes a fitted outfit from Build outfit and ignores scene edits. Native materials changes paint while retaining installed detail meshes. Replace DDS changes one native texture. Edited model rebuilds the rig, detail meshes, hardpoints and mobile collision. GLB uses the edited version. For a rig interchange ZIP only, use prepare_swg_package.
6. The user can test a TRE in SWGWeb offline. Server registration, spawns and AI require separate work by the operator.` },
}

export const names = Object.keys(workflows)
export function readWorkflow(name) {
  if (name === undefined) return { workflows: Object.fromEntries(Object.entries(workflows).map(([key, { about }]) => [key, about])), next: 'Call get_workflow again with one of these names.' }
  if (!Object.hasOwn(workflows, name)) throw new Error('Unknown workflow. Use one of ' + names.join(', ') + '.')
  return { name, guide: workflows[name].text }
}
