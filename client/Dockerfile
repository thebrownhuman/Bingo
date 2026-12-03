# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Activate the Kendo UI license from a BuildKit secret (compose `build.secrets`
# -> telerik_license, sourced from the gitignored telerik-license.txt at the
# repo root). The secret is only mounted for this one RUN and never lands in an
# image layer; the final nginx stage only receives the built bundle. Without
# it the build still succeeds but every visitor sees Kendo's
# "License key missing" banner.
RUN --mount=type=secret,id=telerik_license,required=false \
    if [ -s /run/secrets/telerik_license ]; then \
      TELERIK_LICENSE="$(cat /run/secrets/telerik_license)" npx kendo-ui-license activate; \
    else \
      echo "WARNING: no telerik_license build secret - bundle will show the Kendo license banner" >&2; \
    fi \
 && npm run build -- --configuration production \
 && node scripts/csp-hashes.mjs dist/client/browser/index.html /app/csp.conf

FROM nginx:1.27-alpine
COPY --from=build /app/dist/client/browser /usr/share/nginx/html/bingo
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY nginx/security-headers.conf nginx/cloudflare-realip.conf /etc/nginx/snippets/
COPY --from=build /app/csp.conf /etc/nginx/snippets/csp.conf
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1
