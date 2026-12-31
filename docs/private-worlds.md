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

## Deploy the admin dashboard

Use the same container as World Builder. Open the dashboard on its own hostname, for example [admin.swg.studio](https://admin.swg.studio). There is also a **Server admin** link in World Builder → Live server. The administrator page has no agent controls. A World Builder pairing or agent invite gives no administrative access.

1. Generate a separate high-entropy token for each administrator on a trusted workstation. From the checkout run `node tools/world/admin-token.mjs alex`. Move the token from the indicated private file into a password manager and remove the file when done. Keep the plaintext token off the relay, out of logs and out of all build variables.
2. Configure the following runtime variables. The generator prints the JSON for the second variable. Combine the entries for all administrators into one JSON object with distinct names and digests. To replace or remove credentials, change this variable and restart the relay.

| Variable | Value |
| --- | --- |
| `SWG_ADMIN_ORIGIN` | Exact origin such as `https://admin.swg.studio` without a trailing slash. The world host uses the same domain and port with the first label changed to `world`. |
| `SWG_WORLD_ADMINS` | JSON object mapping each administrator's name to their 64-character lowercase SHA-256 token digest. |
| `SWG_WORLD_DB` | Optional absolute SQLite file path. The Docker default is `/var/lib/swg-studio/servers.sqlite`. |

3. Mount a **persistent volume** at `/var/lib/swg-studio` writable by UID 101. For a local Node deployment, choose a private directory outside the site and give it only to the relay account. Use one relay process per database. Stop the old instance before starting the new one. Back up the directory while stopped or use a SQLite-aware backup. Monitor disk space. Audit records include object paths and transforms and have no automatic deletion.
4. Route both hostnames to the container, preserving Host and overwriting the forwarded protocol at the HTTPS proxy. Restrict the admin hostname to trusted networks when possible. Suppress authorization headers and request bodies in logs. The dashboard requires the exact configured browser origin and token. Local testing supports `http://admin.localhost:8080` alongside `http://world.localhost:8080`.
5. On initial database creation only, Studio imports valid existing `SWG_WORLD_TRUST` grants. After confirming migration, **remove that variable** so losing the database or disabling dashboard mode cannot reintroduce old grants. A normal restart keeps revocations and audit history.

## Review a request

Run `node /path/to/studio/tools/world/server.mjs request` on the private game server. This submits a signed request to the configured World Builder and prints a DNS TXT challenge. Publish it for verification. For offline submission, the operator can instead share the public JSON from `enrollment` with an administrator who selects **Import request** and returns the challenge.

1. Sign in with your personal token. Open **Requests → Review**. Compare the hostname, engine, planet and public key with the operator through a separate, trusted channel. Require evidence of an isolated test realm. Reject known communities and aliases, including Legends, Restoration, CUEmu, SWGEmu and SWGNFS. DNS control alone cannot establish private use.
2. Keep read-only access unless writes are necessary. Approve agent access separately. Confirm the deployment is private and select **Verify DNS and approve**. The relay checks the live TXT record for that request. Requests expire in 48 hours and approved grants in seven days. Remove the TXT record after approval. For a denial, select **Deny** and enter the reason.
3. In **Verified servers**, open **Details** to inspect or change write and agent permissions. Changing access ends the current session and preserves the original expiry. **Revoke** ends access entirely. Both actions require a reason. A save already sent to the game may still finish. Check the layer directly for uncertain outcomes. Sign out when finished.

## Inspect changes

Open **Audit log** or select **Details → View audit log** on a server. Filter by exact hostname or actor and open an entry for timestamps, revisions and before/after values for each affected object. Administrator actions use the configured name. Operator submissions use a public key fingerprint. World Builder identifies user and agent activity by session ID and the editor's reported action path. These labels do not authenticate individual people or agent models.

For easier attribution, the operator can run `pair --editor=alex` with a short, non-secret editor alias. The companion signs that label along with the session permissions. Agent actions share the editor label and session ID but have a separate actor category.

The relay records requests and outcomes separately. Only `save.completed` confirms the companion acknowledged a new revision. A request without a final outcome requires checking the server. Drafts describe supported prop edits on a connected map, including applied 3D region changes as a batch. Unsaved local projects, offline edits, previews and unrelated game activity stay outside this log. A modified client could mislabel or omit draft activity. The relay computes actual save differences against the loaded layer. Protect the database from changes by anyone with local file access.

## Legacy enrollment without a dashboard

When the dashboard variables are absent, the following environment-only workflow still works. It has no persistent audit history or dashboard revocation.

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
