FROM node:24-bookworm-slim AS build
WORKDIR /studio
COPY package.json package-lock.json ./
# Vite needs dev dependencies. Skip native tooling install hooks.
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts ./
COPY desktop/policy.ts ./desktop/
COPY agent/ ./agent/
COPY branding/ ./branding/
COPY src/ ./src/
COPY public/ ./public/
RUN npm run build

# The agent service needs a Node.js build for the same Linux as Nginx.
FROM node:24-alpine AS node

FROM nginxinc/nginx-unprivileged:stable-alpine
USER root
RUN apk add --no-cache libstdc++
RUN mkdir -p /var/lib/swg-studio && chown 101:101 /var/lib/swg-studio && chmod 700 /var/lib/swg-studio
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --chmod=755 deploy/agent.sh /docker-entrypoint.d/50-agent.sh
COPY --from=build /studio/agent/ /srv/agent/
COPY --from=build /studio/node_modules/ws/ /srv/agent/node_modules/ws/
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
ARG SCENE_HOST=cuemu.galaxiesreborn.com
RUN echo "$SCENE_HOST" | grep -Eq '^[a-zA-Z0-9.-]+$' && \
    sed -i "s/SCENE_UPSTREAM/$SCENE_HOST/g" /etc/nginx/conf.d/default.conf
COPY --from=build /studio/dist/ /srv/studio/
USER 101:101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -T 3 -O /dev/null http://127.0.0.1:8080/healthz || exit 1
