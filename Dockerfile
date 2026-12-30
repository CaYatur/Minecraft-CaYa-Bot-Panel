# Minecraft CaYa Bot Panel for a server or NAS. See docs/docker.md.
FROM node:22-bookworm-slim AS build
WORKDIR /app
# canvas and gl ship ready-made for common systems; the rest is for building them elsewhere
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ pkg-config \
    libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev \
    libxi-dev libxext-dev libgl1-mesa-dev \
  && rm -rf /var/lib/apt/lists/*
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY server/vendor server/vendor
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund && mkdir -p server/node_modules

FROM node:22-bookworm-slim
WORKDIR /app
# X server and Mesa: the bot's screenshots are drawn without a graphics card.
# Java: servers newer than the bots' own protocol are joined through ViaProxy.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates xvfb libgl1 libgl1-mesa-dri libglu1-mesa libxi6 libxext6 \
    libcairo2 libpango-1.0-0 libpangocairo-1.0-0 libjpeg62-turbo libgif7 librsvg2-2 \
    openjdk-17-jre-headless \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data /tmp/.X11-unix && chown node:node /data && chmod 1777 /tmp/.X11-unix
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server/package.json ./server/
COPY --from=build --chown=node:node /app/server/vendor ./server/vendor
COPY --from=build --chown=node:node /app/server/node_modules ./server/node_modules/
COPY --from=build --chown=node:node /app/server/dist ./server/dist
COPY --from=build --chown=node:node /app/web/dist ./web/dist
COPY --chown=root:root --chmod=755 docker/entrypoint.sh /usr/local/bin/caya-entrypoint

ENV NODE_ENV=production \
    CAYA_HOST=0.0.0.0 \
    CAYA_PORT=3001 \
    CAYA_DATA_DIR=/data \
    CAYA_REQUIRE_PASSWORD=1 \
    LIBGL_ALWAYS_SOFTWARE=1
USER node
VOLUME /data
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.CAYA_PORT||3001)+'/api/auth/status').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["caya-entrypoint"]
