# Pair a private World Builder server

Use an isolated development realm with no players or production data. Live access starts disabled. SWG Tools never opens a socket to a game address. A companion running alongside the game opens an outbound connection to your trusted SWG Tools deployment. No game ports need to be published.

## Set up the realm

Use Node 22 or later and run `npm ci --ignore-scripts` in a checkout of SWG Tools. From the **game process working directory**, run the following with the correct path, engine, private hostname and planet.

```sh
node /path/to/studio/tools/world/server.mjs init core3 dev.example.org tatooine
```

Keep the generated `studio-world/` outside web roots, version control and build contexts. Restrict access to the game and companion accounts. Never share `identity.pem`. Set the World Builder origin and approved props in `studio-world/config.json`. Replace the sample mapping with an inert prop that actually exists on your server.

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

Start the engine. The add-on maintains a separate layer of at most 500 approved props. It recreates the layer when the revision changes, so runtime entity IDs may change. Stable SWG Tools IDs live in `objects.txt`. Do not use props with scripts, inventories or persistent side effects. The editor reads the layer file after the game acknowledges its revision. It does not enumerate the game database, track runtime physics changes or edit existing player objects. Test your fork and inspect the result in a private client before relying on it.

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
5. On initial database creation only, SWG Tools imports valid existing `SWG_WORLD_TRUST` grants. After confirming migration, **remove that variable** so losing the database or disabling dashboard mode cannot reintroduce old grants. A normal restart keeps revocations and audit history.

## Review a request

Run `node /path/to/studio/tools/world/server.mjs request` on the private game server. This submits a signed request to the configured World Builder and prints a DNS TXT challenge. Publish it for verification. For offline submission, the operator can instead share the public JSON from `enrollment` with an administrator who selects **Import request** and returns the challenge.

1. Sign in with your personal token. Open **Requests → Review**. Compare the hostname, engine, planet and public key with the operator through a separate, trusted channel. Require evidence of an isolated test realm. Reject known communities and aliases, including Legends, Restoration, CUEmu, SWGEmu and SWGNFS. DNS control alone cannot establish private use.
2. Keep read-only access unless writes are necessary. Approve agent access separately. Confirm the deployment is private and select **Verify DNS and approve**. The relay checks the live TXT record for that request. Requests expire in 48 hours and approved grants in seven days. Remove the TXT record after approval. For a denial, select **Deny** and enter the reason.
3. In **Verified servers**, open **Details** to inspect or change write and agent permissions. Changing access ends the current session and preserves the original expiry. **Revoke** ends access entirely. Both actions require a reason. A save already sent to the game may still finish. Check the layer directly for uncertain outcomes. Sign out when finished.

## Create an account and assign servers

Live editing requires the dashboard and an individual account. Local archives and offline editing work without an account. Existing server approvals do not grant any user access automatically. After upgrading, provision the users who should have access. A deployment with only `SWG_WORLD_TRUST` must enable the dashboard and import its server approvals before pairing.

1. In **Users → Create user**, enter a unique username. The relay normalizes names to lowercase. Give each person their own account. The administrator's dashboard token does not sign anyone into the editor.
2. Send the one-time activation code to that person over a private channel. It expires after 30 minutes. If it expires or is lost, select **Manage** and reset the account to issue a new code. Resetting invalidates the old password and sessions.
3. Choose **Users → Manage → Grant server access**, select the verified server and enter a reason. A grant starts read-only. Enable writes and connected agents independently, within the server's maximum permissions. Use **Edit** or **Revoke** on that grant to end a live connection immediately without affecting other servers. Disabling an account ends access to every server. Re-enabling retains its grants. Removing or expiring a server removes its user grants. Later approval starts with an empty access list.
4. In **World Builder → Live server → Activate account** enter the username and code and choose a password of 12–128 characters. Use **Sign in** on later visits. Use **Refresh access** to see updated assignments. The relay stores salted scrypt password hashes. Browser sessions stay in memory and expire after eight hours or a relay restart. Signing out or leaving the editor ends the account's sessions. Save your work first. The editor clears the loaded private layer on sign-out.

## Inspect changes

Open **Audit log** or select **Details → View audit log** on a server. Filter by hostname, actor, exact username or agent ID. Open a row for the account, session, agent invite, timestamps, revisions and object changes. Personal dashboard credentials identify administrators. Operator submissions use a public key fingerprint. The signed-in account takes precedence over the operator's optional `--editor` label. Older records retain their original session attribution.

Sign in **before** opening **Connect Agent**. Create a fresh private invite for each agent and record the displayed public agent ID. Give the private link to just that agent. Disconnect and retire the link before switching agents. A change of account retires the previous link. World Builder does not reuse saved links. Each agent command that modifies a live layer must match a delivered command for the correct tool and login session. A command can be claimed only once. Audit entries identify the credential used. They cannot distinguish two clients sharing the same link, or identify the person operating a shared account.

The relay logs supported drafts separately from confirmed saves. 3D region events list affected placement IDs. Applying the region records a map diff. A save records the entire difference from the last acknowledged layer and the identity that submitted it. Only `save.completed` confirms the companion acknowledged a new revision. If a session ends during a save, check the server directly. Offline activity and unrelated game changes stay outside the log. An editor can omit its own unsaved drafts. Keep registry files private and use one administrator token per person.

## Pair and edit

1. Sign in to **World Builder → Live server**, confirm the server is assigned and select **Request pairing**. Share the code only with the intended operator over an authenticated channel. It is single-use and expires in three minutes.
2. The operator confirms the editor's identity, runs `node /path/to/studio/tools/world/server.mjs pair` and enters the code. Access defaults to read-only with agents disabled. Add `--write` and/or `--agents` explicitly for each session within the enrolled limits. The session is limited to the intersection of the server grant, user permissions and operator approval. Review existing invites first.
3. The companion checks a fresh game receipt and signs a new relay challenge. Check the verified host, engine, planet and rights. **Load server objects** replaces the open workspace. Save local work first. Edit the approved templates on the planet map. **Save to server** replaces the entire managed layer including deletions. Terrain, scaled objects and nested structures are outside the live format.
4. Disconnect in SWG Tools or stop the companion with Ctrl+C. Sessions last up to 30 minutes. A write already in progress may finish. After any interruption check the game and reload before continuing.

The companion serializes writes with `editing.lock`, rejects stale revisions and backs up the previous file to `previous.txt`. A missing game confirmation triggers a rollback attempt. If status is uncertain, stop all writers, inspect the files and game state, and restore a known good backup before clearing any abandoned lock. Keep independent backups.

For local integration tests run `node --test tools/world/server.test.mjs` and `node tools/world/check.mjs IMAGE` with a locally built SWG Tools image and Playwright. The latter uses loopback port 18095, an ephemeral test registry and simulated receipts.
