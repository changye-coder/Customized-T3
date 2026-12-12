import * as NodeDns from "node:dns";
import * as NodeNet from "node:net";

import * as Effect from "effect/Effect";
import type * as Undici from "undici";

import { loadUndici } from "../outboundHttp.ts";

const normalizeHostname = (hostname: string): string => {
  const unbracketed =
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  return unbracketed.toLowerCase().replace(/\.+$/u, "");
};

const extractMappedIpv4 = (host: string): string | undefined => {
  const dotted = /^(?:::|(?:0{1,4}:){5})ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(host);
  if (dotted && NodeNet.isIPv4(dotted[1]!)) return dotted[1]!;
  // Node's WHATWG URL parser canonicalizes `::ffff:127.0.0.1` into `::ffff:7f00:1`.
  const hex = /^(?:::|(?:0{1,4}:){5})ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(host);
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

export type NonLoopbackDnsLookup = (
  hostname: string,
  options: NodeDns.LookupAllOptions,
  callback: (error: NodeJS.ErrnoException | null, addresses: Array<NodeDns.LookupAddress>) => void,
) => void;

export const defaultNonLoopbackDnsLookup: NonLoopbackDnsLookup = (hostname, options, callback) => {
  NodeDns.lookup(hostname, options, callback);
};

export const LOOPBACK_DESTINATION_REFUSED_CODE = "ELOOPBACK_REFUSED";

export const createLoopbackDestinationError = (hostname: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`Refused loopback or unspecified destination: ${hostname}`), {
    name: "LoopbackDestinationError",
    code: LOOPBACK_DESTINATION_REFUSED_CODE,
  });

/**
 * Socket-level DNS lookup that validates every resolved address right before TCP connect,
 * preventing DNS rebinding between URL validation and the actual connection.
 */
export const createNonLoopbackLookup =
  (resolve: NonLoopbackDnsLookup = defaultNonLoopbackDnsLookup): NodeNet.LookupFunction =>
  (hostname, options, callback) => {
    if (isLocalHostAddress(hostname)) {
      callback(createLoopbackDestinationError(hostname), "");
      return;
    }
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null || !Array.isArray(addresses) || addresses.length === 0) {
        callback(
          error ?? Object.assign(new Error(`Could not resolve ${hostname}`), { code: "ENOTFOUND" }),
          "",
        );
        return;
      }
      if (addresses.some((record) => isLocalHostAddress(record.address))) {
        callback(createLoopbackDestinationError(hostname), "");
        return;
      }
      if (options.all === true) {
        callback(null, [...addresses]);
        return;
      }
      const first = addresses[0]!;
      callback(null, first.address, first.family);
    });
  };

/** Checks whether a hostname is or resolves to a loopback/unspecified host address. */
export const resolvesToLocalHost = (
  hostname: string,
  resolve: NonLoopbackDnsLookup = defaultNonLoopbackDnsLookup,
): Effect.Effect<boolean> => {
  const host = normalizeHostname(hostname);
  if (isLocalHostAddress(host)) return Effect.succeed(true);
  if (NodeNet.isIP(host) !== 0) return Effect.succeed(false);
  return Effect.callback<boolean>((resume) => {
    resolve(host, { all: true }, (error, records) => {
      if (error !== null || !Array.isArray(records)) {
        resume(Effect.succeed(false));
        return;
      }
      resume(Effect.succeed(records.some((record) => isLocalHostAddress(record.address))));
    });
  });
};

/** Whether Node's global dispatcher routes `protocol` through an explicit env proxy. */
export const usesEnvProxyForProtocol = (
  protocol: string,
  undici: typeof Undici = loadUndici(),
  env: NodeJS.ProcessEnv = process.env,
): boolean => {
  if (undici.getGlobalDispatcher().constructor.name !== "EnvHttpProxyAgent") return false;
  return protocol === "https:"
    ? Boolean(env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY)
    : Boolean(env.http_proxy || env.HTTP_PROXY);
};

/**
 * Direct undici fetch whose sockets validate every resolved address through `lookup`.
 * Uses undici's own fetch because Node's built-in fetch rejects a foreign undici dispatcher.
 */
export const makeNonLoopbackFetch = (
  lookup: NodeNet.LookupFunction = createNonLoopbackLookup(),
  agentOptions?: Omit<Undici.Agent.Options, "connect" | "allowH2"> & {
    readonly connect?: Omit<NonNullable<Undici.Agent.Options["connect"]>, "lookup">;
  },
) => {
  const undici = loadUndici();
  const dispatcher = new undici.Agent({
    ...agentOptions,
    allowH2: false,
    connect: { ...agentOptions?.connect, lookup },
  });
  const fetch = ((input, init) =>
    undici.fetch(
      input as Undici.RequestInfo,
      { ...init, dispatcher } as Undici.RequestInit,
    )) as typeof globalThis.fetch;
  return { fetch, close: () => dispatcher.destroy() };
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
