# Pair a private World Builder server

Use an isolated development realm with no players or production data. Live access starts disabled. Studio never opens a socket to a game address. A companion running alongside the game opens an outbound connection to your trusted Studio deployment. No game ports need to be published.

## Set up the realm

Use Node 22 or later and run `npm ci --ignore-scripts` in a Studio checkout. From the **game process working directory**, run the following with the correct path, engine, private hostname and planet.

```sh
node /path/to/studio/tools/world/server.mjs init core3 dev.example.org tatooine
```

Keep the generated `studio-world/` outside web roots, version control and build contexts. Restrict access to the game and companion accounts. Never share `identity.pem`. Set the Studio origin and approved props in `studio-world/config.json`. Replace the sample mapping with an inert prop that actually exists on your server.

```json
{
  "engine": "core3",
  "host": "dev.example.org",
  "planet": "tatooine",
  "studio": "https://world.example.org",
  "templates": {
    "object/static/item/shared_crate.iff": "object/static/item/crate.iff"
  }
}
```

Install one add-on per working directory. Run both processes against the same local folder. Keep file access limited to this folder when configuring your engine.

| Engine | Installation |
| --- | --- |
| `core3` | Copy [core3.lua](../tools/world/core3.lua) into the screenplay tree. Set its planet and include it once in your screenplay registry. Requires local file I/O and the scene object screenplay API. |
| `source` | Build [studio_world.java](../tools/world/studio_world.java) under `script/content_tools` with your game scripts. Attach `content_tools.studio_world` to one stationary controller on the target planet and initialize it. Use nonpersistent props. |
| `bevy` | Include [studio_world.rs](../tools/world/studio_world.rs) as a module in your Bevy 0.19 authoritative app and register `app.add_plugins(studio_world::StudioWorld("tatooine"))`. Enable scene, asset and glTF support. Map client paths to GLB paths such as `props/crate.glb`. Replicate StudioProp and Transform through your own networking layer. |

Start the engine. The add-on maintains a separate layer of at most 500 approved props. It recreates the layer when the revision changes, so runtime entity IDs may change. Stable Studio IDs live in `objects.txt`. Do not use props with scripts, inventories or persistent side effects. The editor reads the layer file after the game acknowledges its revision. It does not enumerate the game database, track runtime physics changes or edit existing player objects. Test your fork and inspect the result in a private client before relying on it.

## Verify and enroll

1. The operator runs `node /path/to/studio/tools/world/server.mjs enrollment` and shares **only the JSON output** as `request.json` with the Studio administrator.
2. The administrator independently checks the operator, deployment and hostname. Require evidence of an isolated test server. Reject existing communities and aliases, including Legends, Restoration, CUEmu, SWGEmu and SWGNFS. Domain control alone does not establish private use. Never enroll an unknown requester.
3. From a trusted Studio checkout the administrator runs `node tools/world/approve.mjs request.json`. Ask the operator to publish the printed DNS TXT value. Keep the random challenge for this request only.
4. Run `node tools/world/approve.mjs request.json CHALLENGE --confirmed-private` with the printed challenge. Add `--write` or `--agents` only if approved. The command checks the TXT proof bound to the host, key, engine and planet. Remove the TXT record afterwards. Start fresh for renewals.
5. Put the resulting JSON array in **SWG_WORLD_TRUST** on the Studio container at runtime. Combine entries in a single array, one per key. Redeploy. Keep the container behind a trusted HTTPS proxy that overwrites forwarded protocol headers and supports WebSockets on `/live/world`. Entries expire after seven days. Remove an entry and restart to revoke it immediately.

The runtime trusts its administrator's registry. It rejects unknown keys, expired grants and known community names. Name filters cannot identify every alias. Never give editors access to change the registry. A compromised operator, host or Studio deployment can misrepresent a realm.

## Pair and edit

1. In World Builder open **Live server** and select **Request pairing**. Share the code only with the intended operator over an authenticated channel. It is single-use and expires in three minutes.
2. The operator confirms the editor's identity, runs `node /path/to/studio/tools/world/server.mjs pair` and enters the code. Access defaults to read-only with agents disabled. Add `--write` and/or `--agents` explicitly for each session within the enrolled limits. Agent access covers connected Studio agents in that editor. Review existing invites first.
3. The companion checks a fresh game receipt and signs a new relay challenge. Check the verified host, engine, planet and rights. **Load server objects** replaces the open workspace. Save local work first. Edit the approved templates on the planet map. **Save to server** replaces the entire managed layer including deletions. Terrain, scaled objects and nested structures are outside the live format.
4. Disconnect in Studio or stop the companion with Ctrl+C. Sessions last up to 30 minutes. A write already in progress may finish. After any interruption check the game and reload before continuing.

The companion serializes writes with `editing.lock`, rejects stale revisions and backs up the previous file to `previous.txt`. A missing game confirmation triggers a rollback attempt. If status is uncertain, stop all writers, inspect the files and game state, and restore a known good backup before clearing any abandoned lock. Keep independent backups.

For local integration tests run `node --test tools/world/server.test.mjs` and `node tools/world/check.mjs IMAGE` with a locally built Studio image and Playwright. The latter uses loopback port 18095, an ephemeral test registry and simulated receipts.
