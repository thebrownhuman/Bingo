#!/bin/sh
# Regenerates client/nginx/cloudflare-realip.conf from Cloudflare's published
# edge ranges. Cloudflare changes these rarely; rerun, review the diff, rebuild
# the client image.
set -eu
cd "$(dirname "$0")/.."
out=client/nginx/cloudflare-realip.conf
v4=$(curl -fsS https://www.cloudflare.com/ips-v4)
v6=$(curl -fsS https://www.cloudflare.com/ips-v6)
{
  echo "# Cloudflare edge ranges — only requests arriving FROM these addresses may set the"
  echo "# client IP via CF-Connecting-IP. Anyone else (LAN clients hitting :4011 directly,"
  echo "# or an attacker reaching the origin) is keyed by their real TCP peer address."
  echo "# Source: https://www.cloudflare.com/ips/ — refresh with scripts/update-cloudflare-ips.sh"
  echo "# Last updated: $(date -u +%Y-%m-%d)"
  for r in $v4 $v6; do echo "set_real_ip_from $r;"; done
  echo "real_ip_header CF-Connecting-IP;"
} > "$out"
echo "wrote $out"
