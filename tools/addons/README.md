# Add your tool

Contribute a kit item or feature directly to [SWG Studio](https://github.com/SWG-Studio/swg.studio), or propose a standalone web tool. [Open a pull request against live](https://github.com/SWG-Studio/swg.studio/compare/live?expand=1) from your fork. For early ideas, [start an issue](https://github.com/SWG-Studio/swg.studio/issues/new).

## Pick a route

- **Kit item or feature** — change the existing workspace, add a focused test and update the relevant guide. Use the shared Dockerfile.
- **Standalone tool** — start with the [starter](starter) as your repository root. Submit a PR here adding `tools/addons/<slug>/README.md` with a name, description, maintainer, source URL, immutable commit, license, screenshot, run instructions and test results. Use lowercase letters, digits and hyphens for the slug. Include any requested hostname, storage and network needs. Maintainers review and deploy tools separately. Submitting a PR does not grant runtime access.

## Required for standalone repositories

1. Include a root `Dockerfile`, `.dockerignore`, `README.md`, `AGENTS.md` and license. Use the [Unlicense](../../LICENSE) for contributions to Studio. Document dependencies and third-party asset licenses.
2. Build from a clean checkout with the commands below. Lock package versions. Run as a non-root user on `0.0.0.0:8080`. Serve the tool at `/` and return HTTP 200 with `ok` at `/healthz`. Support a read-only filesystem with temporary writes under `/tmp`.
3. Keep user files local and originals unchanged. Exclude game archives, extracted game data, private projects, agent links and secrets from commits, builds and logs. No privileged containers, Docker socket, host mounts or mandatory credentials.
4. Use relative URLs for local assets. Document any outside requests. Provide keyboard controls, useful errors and a repeatable test with synthetic or freely distributable input. Describe what was tested and any limits.
5. Document the [agent workflow](../../docs/agent.md). For an interactive workspace, provide a private, revocable **Connect Agent** link. Advertise only supported commands, start with read-only state inspection and validate edits against the same rules as the UI. Test disconnection and unavailable actions. The static starter supplies the container only.

## Check the container

Run from the standalone repository root. From this checkout, change to `tools/addons/starter` first.

```sh
docker build -t studio-addon .
docker run -d --rm --name studio-addon-test --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -p 127.0.0.1:18080:8080 studio-addon
curl --retry 5 --retry-connrefused -fsS http://127.0.0.1:18080/healthz
curl -fsS http://127.0.0.1:18080/
docker stop studio-addon-test
```

[Agent guide](starter/AGENTS.md) · [Studio source and test instructions](../../README.md)
