/**
 * The client IP of a socket, read the way Express reads `req.ip` with
 * `trust proxy` set to 1 (see app.ts): the right-most X-Forwarded-For entry,
 * the one the single trusted proxy hop appended, or the peer address when
 * there is no header. Entries further left come from the client and are never
 * trusted.
 */
export function socketClientIp(handshake: { address: string; headers: Record<string, string | string[] | undefined> }): string {
  const header = handshake.headers['x-forwarded-for'];
  const raw = Array.isArray(header) ? header.join(',') : header;
  const hops = (raw ?? '')
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean);
  return hops.at(-1) ?? handshake.address;
}
