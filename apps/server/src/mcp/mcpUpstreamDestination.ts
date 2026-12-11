import * as NodeDnsPromises from "node:dns/promises";
import * as NodeNet from "node:net";

import * as Effect from "effect/Effect";

const normalizeHostname = (hostname: string): string => {
  const unbracketed =
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  return unbracketed.toLowerCase().replace(/\.+$/u, "");
};

const extractMappedIpv4 = (host: string): string | undefined => {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(host);
  if (dotted && NodeNet.isIPv4(dotted[1]!)) return dotted[1]!;
  // Node's WHATWG URL parser canonicalizes `::ffff:127.0.0.1` into `::ffff:7f00:1`.
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(host);
  if (!hex) return undefined;
  const hi = Number.parseInt(hex[1]!, 16);
  const lo = Number.parseInt(hex[2]!, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
};

export const isLoopbackHost = (hostname: string): boolean => {
  const host = normalizeHostname(hostname);
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (NodeNet.isIPv4(host)) return host.startsWith("127.");
  if (NodeNet.isIPv6(host)) {
    if (host === "::1" || /^(?:0{1,4}:){7}0{0,3}1$/u.test(host)) return true;
    const mapped = extractMappedIpv4(host);
    if (mapped !== undefined) return mapped.startsWith("127.");
  }
  return false;
};

export const isUnspecifiedHost = (hostname: string): boolean => {
  const host = normalizeHostname(hostname);
  if (host === "0.0.0.0") return true;
  if (NodeNet.isIPv6(host)) {
    if (host === "::" || /^(?:0{1,4}:){7}0{1,4}$/u.test(host)) return true;
    const mapped = extractMappedIpv4(host);
    if (mapped !== undefined) return mapped === "0.0.0.0";
  }
  return false;
};

export const isLocalHostAddress = (hostname: string): boolean =>
  isLoopbackHost(hostname) || isUnspecifiedHost(hostname);

/** Checks whether a hostname is or resolves to a loopback/unspecified host address. */
export const resolvesToLocalHost = (hostname: string): Effect.Effect<boolean> => {
  const host = normalizeHostname(hostname);
  if (isLocalHostAddress(host)) return Effect.succeed(true);
  if (NodeNet.isIP(host) !== 0) return Effect.succeed(false);
  return Effect.tryPromise({
    try: () => NodeDnsPromises.lookup(host, { all: true }),
    catch: () => "lookup_failed" as const,
  }).pipe(
    Effect.map((records) => records.some((record) => isLocalHostAddress(record.address))),
    Effect.orElseSucceed(() => false),
  );
};

/**
 * Where T3 may send an upstream credential: HTTPS anywhere, plain HTTP only to this machine.
 * A URL with userinfo is refused, since fetch would turn it into another credential.
 * Pass `{ allowLoopback: false }` for discovery-supplied endpoints of a non-loopback server
 * so a remote MCP server cannot redirect OAuth requests onto localhost services.
 */
export const parseCredentialDestination = (
  text: string,
  options?: { readonly allowLoopback?: boolean },
): URL | undefined => {
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  if (url.username !== "" || url.password !== "") return undefined;
  if (options?.allowLoopback === false && isLocalHostAddress(url.hostname)) return undefined;
  if (url.protocol === "https:") return url;
  return url.protocol === "http:" && isLoopbackHost(url.hostname) ? url : undefined;
};
