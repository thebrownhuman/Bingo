# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build -- --configuration production \
 && node scripts/csp-hashes.mjs dist/client/browser/index.html /app/csp.conf

FROM nginx:1.27-alpine
COPY --from=build /app/dist/client/browser /usr/share/nginx/html/bingo
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY nginx/security-headers.conf nginx/cloudflare-realip.conf /etc/nginx/snippets/
COPY --from=build /app/csp.conf /etc/nginx/snippets/csp.conf
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1
