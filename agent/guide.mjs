// What an agent reads when someone pastes a studio link into a chat.
import { instructions, tools, workspaceGuide, workspaceTools } from './tools.mjs'

function signature({ name, description, inputSchema: { properties, required } }) {
  const args = Object.entries(properties).map(([key, rule]) => {
    const kind = rule.enum?.join('|') ?? (rule.type === 'array' ? `[${rule.items?.type ?? 'any'}${rule.maxItems <= 3 ? ` x${rule.maxItems}` : ''}]` : [rule.type].flat().join('|'))
    return `${key}${required.includes(key) ? '' : '?'}: ${kind}`
  })
  return `- \`${name}(${args.join(', ')})\` ${description}`
}

export function guide(link, { open, live, workspace }) {
  if(workspace)return [
    workspace==='home'?'# SWG Tools':'# SWG Studio',workspaceGuide(workspace),
    'GET '+link+'/get_scene',
    'Send POST requests with a JSON object to '+link+'/<tool>. Preview responses contain PNG bytes.',
    ...workspaceTools(workspace).map(signature),
    'HD texture guide https://github.com/SWG-Tools/hd-rerender#readme'
  ].join('\n\n')
  const as = live ? '?as=Claude' : ''
  const quote = tool => live ? `'${link}/${tool}${as}'` : `${link}/${tool}`
  const local = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(link)
  return `# SWG Studio

${instructions}

${live ? `This is a live session. Several people and agents may be working on this scene at the same time, and they all see your edits as you make them.
Say who you are by adding \`?as=YourName\` to every address below, so they know who is editing. You have your own selection, camera, playhead and undo history, so you don't disturb anyone.
Before you change something that a person has selected, check with your user. \`get_scene\` lists \`people\` with their selections, which also tells you what "this one" means.

` : ''}The studio is ${open ? '**open and ready** right now.' : live ? '**not open** right now. Ask the user to open this link in a browser.' : '**not open** right now. Ask the user to open it. If it is already open, ask them for a new link from Connect Agent.'}
Treat this link like a password. Anyone who has it can see and edit the open scene, so don't repeat it in files, commits or public places.
${local ? 'This link only works on the user\'s own computer. If you run somewhere else, tell the user.\n' : ''}
## Start now

You can use the studio straight away with plain HTTP. Send a tool's arguments as JSON.

\`\`\`sh
curl -sS -X POST ${quote('get_scene')}
curl -sS -X POST ${quote('get_workflow')} -H 'Content-Type: application/json' -d '{"name":"swg_npc"}'
curl -sS -X POST ${quote('get_preview')} -o preview.png
\`\`\`

\`get_preview\`, \`preview_head_turn\`, \`compare_reference\`, \`compare_character\` and \`get_character_sheet\` with a slot return a PNG. Open the file to look at it. Other tools return JSON. A failed call returns \`{"error": "..."}\` with a reason you can act on.

Use \`list_character_options\` with an optional search to find appearances in the local TRE library. After the user picks a model, call \`add_avatar\` with its path and check the root with \`get_object\`. Call \`list_swg_animations\` with the model id to see its referenced clips, or omit id for all linked clips. Use \`assign_swg_animation\` with the target id and an exact ANS path to edit the timeline. The user can choose Pack NPC to build a client kit and test offline in SWGWeb.

GLB files are conversion sources and interchange previews. Use the native packager for the game.

\`\`\`sh
curl -sS -X POST '${link}/import_model?name=My%20model${as.replace('?', '&')}' -H 'Content-Type: model/gltf-binary' --data-binary @model.glb
curl -sS -X POST ${quote('export_model')} -o scene.glb
curl -sS -X POST ${quote('set_reference')} -H 'Content-Type: image/jpeg' --data-binary @photo.jpg
\`\`\`

When you have connected, call \`share_update\` with what your user asked for, so the studio can show it. Then call \`get_scene\`, tell the user what is open and ask what they would like to do.

## Keep it for next time

This same link is an MCP server (Streamable HTTP, no sign-in). Offer to add it if the user wants to use the studio again. It loads in their next session, so carry on with HTTP in this one.

- Claude Code: \`claude mcp add --transport http --scope user swg-studio ${link}\`
- Codex: \`codex mcp add swg-studio --url ${link}\`
- Others, in the MCP settings: \`{"mcpServers": {"swg-studio": {"type": "http", "url": "${link}"}}}\`

## Tools

Positions are in meters with Y up. Rotations are in degrees. Frames are whole numbers.

${tools.map(signature).join('\n')}
`
}
