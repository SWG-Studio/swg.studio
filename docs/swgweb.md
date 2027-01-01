# Test an NPC in SWGWeb

**Test offline in SWGWeb** opens the Galaxies Reborn Webclient in a new tab. The browser passes the generated TRE to that tab in memory. The client loads your game files locally and places a temporary resident about three metres in front of your player at the starting location. No account, installation changes or Core3 server are needed.

## Try a package

1. In SWG Tools, open **Pack and test NPC**. Give the character a unique file name. Build a **Client install kit** or **New TRE**. Keep the results panel open.
2. Select **Test offline in SWGWeb**. Allow this site to open a new tab. Wait for the client to say it received the NPC.
3. In SWGWeb, choose **Open folder** and select your installed Pre-CU game folder. For custom patch order, first select **Load profile** and choose your JSON or SharedFile CFG. The client adds the generated TRE separately. Leave your original game folder as it is.
4. After **Game files ready**, pick the **Offline planet** and select **Play offline**. Name your temporary player and choose **Enter** for that planet.
5. Look for the NPC by name close to the arrival point. Walk around it to inspect its proportions, pose, materials and idle movement. SWG Tools reports a successful load only after the Webclient accepts the actor. Close the game tab to end the test.

The temporary resident stays at the starting point. Server spawns, behavior, combat and dialogue require a separate [installation and server test](npc-install.md). A preview can use a new shared template directly before its CRC is registered for network play.

## Troubleshooting

| Symptom | Next step |
| --- | --- |
| The test button is disabled | Check that the export contains a TRE and the host staged the offline client. Use HTTPS or localhost. A playtest accepts a TRE up to 128 MiB. |
| SWGWeb does not respond | Open a new playtest from the results panel. Refreshing SWGWeb discards the in-memory package. Use a current desktop browser with WebGPU and hardware acceleration. |
| The game files fail to mount | Choose the folder with all 50 original Pre-CU TREs or load a matching profile. Leave room for the NPC in the 128-volume limit. Select a smaller folder if more than 512 archives are present. |
| A template or appearance fails to load | Check the exact shared path and avoid reusing an installed template name. An original SAT needs the corresponding installed geometry, animation and material files. Check the validation report. The reader limits each decoded payload to 16 MiB. |
| The NPC looks different from the editor | Original SAT mode uses the installed model. To include edits, rebuild the appearance and rig. Verify the chosen idle, walk and run clips. The Webclient supports a subset of game shaders and skeletal layouts. |

## Host setup

Use a trusted, locally built **Galaxies Reborn Webclient**. Its web folder needs the stock entry page, JavaScript and CSS plus the browser renderer, world reader and archive worker in `pkg/`. Follow the Webclient build instructions, including the world build. The adapter targets the module layout at revision `f5cc713` and checks the integration points before writing. A different fork or a static glTF viewer does not provide these interfaces.

From the SWG Tools repository, use Node.js 24.2 or newer.

```sh
npm ci
node tools/npc/stage-swgweb.mjs "/path/to/Webclient/web"
npm run build
```

Run staging before building the Docker image too. The normal web build copies the ignored `public/swgweb/` into `dist/swgweb/`. Keep it on the same origin as SWG Tools at `/swgweb/` with JavaScript and WebAssembly MIME types. The source checkout and game installation stay untouched. Omit staging to use SWG Tools without an offline client. Keep the Webclient build private unless you have permission to distribute it. Never include a game folder in public files or an image.

The adapter disables the live gateway, keeps the browser's normal archive verification and checks that the new template resolves from the received TRE. It uses an ephemeral, same-origin BroadcastChannel. The fragment identifies the channel and is removed once the client opens. The editor sends the NPC archive, its display name and shared template path only. The game folder is selected separately in the client.

## Verification for maintainers and agents

Run `node --test tools/npc/swgweb.test.mjs` for isolated tests. Set `SWG_NO_CLIENT=1` to include the browser check for a production build without the optional client.

Set `SWG_ARCHIVES` to a folder containing the original Pre-CU TREs to run both browser checks. The private integration test runs a loopback test server and uses the actual Webclient archive worker to load a stock appearance and a generated rig. Set `SWG_RENDER=1` to also enter a planet and verify the in-game resident upload. It needs WebGPU. The test blocks external browser requests.

```powershell
$env:SWG_ARCHIVES = 'C:\Games\PreCU'
$env:SWG_RENDER = '1'
node --test tools/npc/swgweb.test.mjs
```

Keep transfer, indexing and renderer results separate when reporting a playtest. A mounted archive confirms the shared template was found. A loaded resident confirms its actor was accepted. Neither verifies a server spawn.

For an additional check with a full rebuilt character, set `NPC_TRE_DIR` to the folder containing the matching art, patch and core TREs and `NPC_TEST_PORT` to your trusted local SWG Tools port. With `SWG_ARCHIVES` and `SWG_RENDER=1` set as above, rerun the test. It opens the editor on loopback, changes a Rodian palette color, builds the client kit and verifies that SWGWeb accepts the new actor in the offline world.
