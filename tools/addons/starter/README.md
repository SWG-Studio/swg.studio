# SWG Tools add-on starter

Run `docker build -t studio-addon .` and `docker run --rm --read-only --tmpfs /tmp -p 127.0.0.1:18080:8080 studio-addon`. Open http://127.0.0.1:18080/ and verify that /healthz returns ok.

This static starter uses no user data, persistent storage or external services. Replace the sample page and update the Docker allowlist, this guide, license and tests. Follow the [submission rules](https://github.com/SWG-Tools/swg.tools/tree/live/tools/addons).
