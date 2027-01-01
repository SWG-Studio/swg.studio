# Deploy SWG Tools and the Studio apps on Coolify

Deploy the launcher and editors from [the Git repository](https://github.com/SWG-Tools/swg.tools). The [Dockerfile](../Dockerfile) builds the production bundle with Node.js 24. An unprivileged Nginx process serves it on port 8080. Projects, rendering and archive processing run in each visitor’s browser. The default launcher needs no database. Private World Builder servers use the optional account registry described below. It also relays calls between an agent and the visitor who shared a link with it, and edits between the people in a live session.

## Configure the application

1. In the target Coolify project and environment, select **+ New**, connect the repository and select the branch to deploy. Choose **Dockerfile** as the build pack. Coolify uses the checkout as the build context. [Dockerfile deployment guide](https://coolify.io/docs/applications/builds/dockerfile)
2. Apply the settings below. Use **Add domain** once per hostname to attach the launcher and app domains to this application. Preserve the Host header. For self-hosted previews, use one base domain and its `world`, `3d` and `scene` subdomains.

| Setting | Value |
| --- | --- |
| Branch | `live` |
| Base Directory | `/` |
| Dockerfile Location | `/Dockerfile` |
| Ports Exposes | `8080` |
| Launcher | `https://swg.tools` |
| Studio apps | `https://world.swg.studio`, `https://3d.swg.studio`, `https://scene.swg.studio` |
| Host port mappings, volumes, build arguments and environment variables | Leave empty |

3. Point `swg.tools` and the three Studio app hostnames at your Coolify proxy. Keep `https://swg.studio` on the same container for old bookmarks. The browser sends launcher visits to `swg.tools` and direct editor links to `3d.swg.studio`, preserving the query and fragment. If using `www.swg.tools`, attach it to the same container too. Configure DNS for each attached host and make ports 80 and 443 reachable for a public TLS certificate. Enable HTTP to HTTPS redirection. The proxy terminates HTTPS and forwards HTTP to container port 8080. Keep port 8080 internal. [Coolify domains and HTTPS](https://coolify.io/docs/core/networking/domains)
4. Leave the dashboard health check disabled to retain the image’s built-in check. If the dashboard manages checks, configure an HTTP GET to `http://127.0.0.1:8080/healthz` inside the container and expect status 200. A dashboard check replaces the image setting. [Coolify health checks](https://coolify.io/docs/applications/configuration/health-checks)
5. Select **Deploy**, wait for a healthy status, then visit `https://swg.tools/healthz` and confirm it returns `ok`. Open [SWG Tools](https://swg.tools/) and check that each workspace opens on its Studio hostname. In 3D Studio, open the library. Choose your local archives and open an appearance. Check **Pack NPC** and build a test kit. The editor prevents iframe embedding.

**Scene Builder** and **World Builder** serve the scene loader under `/assetviewer/scene/` on their respective subdomains. The container needs outbound HTTPS and DNS to reach `cuemu.galaxiesreborn.com`. Game archives stream on demand and stay out of the image. For a compatible mirror, set Docker build argument `SCENE_HOST` to its hostname, or set the same environment variable for Vite. Use a trusted origin because its loader scripts execute on the scene subdomain. Visit both locations in a WebGPU browser to verify rendering.

**Offline play requires the staged Webclient.** The Git branch excludes the compiled client and all game files. For a full deployment, [stage SWGWeb](swgweb.md#host-setup) on the trusted build host before building the Dockerfile. Deploy that image using Coolify’s image source. Alternatively mount the staged public/swgweb directory read-only at `/srv/studio/swgweb` in a Git-based deployment. Confirm `/swgweb/swg-studio.json` serves the adapter marker. Never mount the game install or archive folder into the site.

The editor is accessible to anyone who can reach the domain. If access is restricted to a team, configure authentication at the proxy. Each browser keeps its own autosave for that exact origin. Save a separate `.swgs` project before changing domains or clearing site data.

## Keep artwork private

[.dockerignore](../.dockerignore) allows only the build files, browser source, server configuration and named public assets into the build context. The runtime serves the resulting `dist/` files. Keep personal projects and art under ignored `private/` outside the application sources. Never commit them to the repository that Coolify checks out. Review the allowlist before adding a new public runtime asset.

The [Nginx configuration](../deploy/nginx.conf) serves WebAssembly as `application/wasm`, lets the browser revalidate the entry page and caches fingerprinted assets. Keep these content types and cache headers intact at the proxy. The editor loads its tracker locally and allows camera video only after browser permission.

## Agent links

The image also runs the [agent service](agent.md), so **Connect Agent** gives each visitor a private link such as `https://3d.swg.studio/agent/…`. There is nothing to configure. Nginx forwards `/agent/` to the service on loopback port 47831 inside the container. It has no storage. Scene data and previews pass through memory only while a call runs.

If a proxy adds a sign-in page or access rules to the domain, exempt `/agent/` so that agents can reach it. Each link carries its own 160-bit key. If the proxy limits request time, allow at least 60 seconds. If it writes access logs, exclude `/agent/` because the address contains the key.

## Test the production image locally

From the repository root, build and start a disposable container on loopback. The read-only filesystem uses a small temporary volume for Nginx.

```sh
docker build -t swg-studio:local .
docker run --rm -d --name swg-studio-local --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m --cap-drop ALL --security-opt no-new-privileges -p 127.0.0.1:8080:8080 swg-studio:local
curl -fsS http://127.0.0.1:8080/healthz
```

Open [the launcher](http://localhost:8080/) or [3D Studio](http://3d.localhost:8080/). With the checkout’s npm dependencies and a supported browser installed, run the NPC, agent link and SWG export tests against the container. The suite also checks cache headers, camera permissions, upload rejection and exclusion of private project paths.

```sh
npx playwright test --config deploy/playwright.config.ts
docker stop swg-studio-local
```

For a different host port, change the first `8080` in the Docker mapping, set `SWG_CONTAINER_PORT` to the same value for Playwright and update the health URL. The container still listens on port 8080.

The [web container workflow](../.github/workflows/web.yml) repeats the build, health check and browser tests for relevant pull requests or a manual GitHub Actions run. It uses the public test fixture and has no deployment credentials.

## Optional private servers

Live pairing requires the dashboard and [individual World Builder grants](private-worlds.md#create-an-account-and-assign-servers). Upgrading from environment-only enrollment requires provisioning accounts. Existing verified servers start with no user assignments. Offline workspaces need no setup.

For the [server dashboard](private-worlds.md#deploy-the-admin-dashboard), add `admin.swg.studio` as a CNAME and `https://admin.swg.studio` as another domain on the same container. Set `SWG_ADMIN_ORIGIN=https://admin.swg.studio` and `SWG_WORLD_ADMINS` at runtime. Mount persistent storage at `/var/lib/swg-studio` writable by UID 101. Use one replica with no overlapping deployments. The registry and detailed audit log live on this volume. Keep it outside the web root and back it up.

Forward WebSocket upgrades for `/live/world`, preserve Host and overwrite the forwarded protocol at the TLS proxy. Keep all companion keys on the private realm. Leave the admin variables, `SWG_WORLD_DB` and `SWG_WORLD_TRUST` unset to disable server pairing and administration.
