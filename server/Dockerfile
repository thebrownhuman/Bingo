# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
# tini as PID 1: forwards SIGTERM to node and reaps zombies, so
# `docker compose stop` shuts the server down cleanly instead of after 10s.
RUN apk add --no-cache tini
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Player data (and live room snapshots, data/rooms, which the server also
# creates itself as `node` on first save) lives in the `bingo-data` volume
# mounted at /app/data. Creating
# it here owned by `node` means a FRESH named volume is initialised with that
# ownership. A volume created by an older (root) image keeps root ownership —
# see README "Upgrading an existing volume" for the one-time chown.
RUN mkdir -p /app/data/players /app/data/rooms && chown -R node:node /app/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
