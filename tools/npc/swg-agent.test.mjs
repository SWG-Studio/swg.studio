import test from 'node:test'
import assert from 'node:assert/strict'
import { prepare, tools } from '../../agent/tools.mjs'
import { names } from '../../agent/workflows.mjs'

test('the SWG agent only advertises the game workspace and supported authoring workflows', () => {
  assert.deepEqual(prepare('switch_workspace', { workspace: 'swg' }), { workspace: 'swg' })
  for (const workspace of ['avatar', 'character', 'assets']) {
    assert.throws(() => prepare('switch_workspace', { workspace }))
  }
  assert.deepEqual(names, ['part_language', 'match_reference', 'swg_npc'])
  const catalog = new Set(tools.map(tool => tool.name))
  for (const name of ['list_character_options', 'list_swg_states', 'assign_swg_state', 'list_swg_animations', 'assign_swg_animation', 'add_avatar', 'set_swg_shader', 'set_swg_events', 'prepare_swg_package']) {
    assert.ok(catalog.has(name), name)
  }
  for (const name of ['apply_motion','create_character','set_camera_motion','image_to_3d','set_avatar_parameters']) {
    assert.throws(() => prepare(name, {}), /Unknown tool/)
  }
})
