// Decides which Navidrome addresses the backend may talk to.
//
// The web app makes requests on behalf of whoever is logging in, so without
// limits the login form could be used to probe the host's own network.
//
//   NAVIDROME_URL set    only that server
//   ALLOWED_SERVERS set  only the listed servers
//   neither              any public address; private and local ones refused
//
// Link-local (which includes cloud metadata services), multicast and the
// unspecified address are refused for servers nobody vouched for.
//
// The desktop app runs on the listener's own computer, where reaching their home
// server is the point. It passes allowLocal, which permits private networks but
// keeps refusing the addresses above.

import { lookup as dnsLookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';

export class AddressError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AddressError';
  }
}

const never = new BlockList();
never.addSubnet('0.0.0.0', 8, 'ipv4');
never.addSubnet('169.254.0.0', 16, 'ipv4');
never.addSubnet('224.0.0.0', 4, 'ipv4');
never.addSubnet('240.0.0.0', 4, 'ipv4');
never.addAddress('::', 'ipv6');
never.addSubnet('fe80::', 10, 'ipv6');
never.addSubnet('ff00::', 8, 'ipv6');

const local = new BlockList();
local.addSubnet('127.0.0.0', 8, 'ipv4');
local.addSubnet('10.0.0.0', 8, 'ipv4');
local.addSubnet('172.16.0.0', 12, 'ipv4');
local.addSubnet('192.168.0.0', 16, 'ipv4');
local.addSubnet('100.64.0.0', 10, 'ipv4');
local.addSubnet('192.0.0.0', 24, 'ipv4');
local.addSubnet('198.18.0.0', 15, 'ipv4');
local.addAddress('::1', 'ipv6');
local.addSubnet('fc00::', 7, 'ipv6');
local.addSubnet('64:ff9b::', 96, 'ipv6');
local.addSubnet('2002::', 16, 'ipv6');

export function classifyAddress(address) {
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  if (never.check(address, family)) return 'blocked';
  if (local.check(address, family)) return 'local';
  return 'public';
}

/** Normalises what someone typed into a base URL with no trailing slash. */
export function parseServerUrl(input) {
  let text = String(input ?? '').trim();
  if (!text) throw new AddressError('Enter the address of your Navidrome server.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new AddressError('That is not a valid server address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AddressError('The server address must start with http:// or https://.');
  }
  if (url.username || url.password) {
    throw new AddressError('Leave the username and password out of the server address.');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

const hostOf = (url) => new URL(url).hostname.replace(/^\[|\]$/g, '');

const isUnder = (base, candidate) => {
  const a = new URL(base);
  const b = new URL(candidate);
  return a.origin === b.origin && `${b.pathname}/`.startsWith(`${a.pathname.replace(/\/+$/, '')}/`);
};

export function createAddressPolicy({ lockedUrl = '', allowed = [], allowLocal = false } = {}) {
  const locked = lockedUrl ? parseServerUrl(lockedUrl) : '';
  const list = allowed.filter(Boolean).map(parseServerUrl);

  /** True when the operator named this server, so local addresses are fine. */
  function isVouchedFor(url) {
    if (locked) return hostOf(url) === hostOf(locked);
    return list.some((entry) => isUnder(entry, url));
  }

  function assertPermitted(url) {
    if (locked && !isVouchedFor(url)) {
      throw new AddressError('This installation only connects to its own Navidrome server.');
    }
    if (!locked && list.length && !isVouchedFor(url)) {
      throw new AddressError('That server is not on this installation’s allowed list.');
    }
  }

  function checkAddress(address, vouched) {
    if (vouched) return;
    const kind = classifyAddress(address);
    if (kind === 'public' || (kind === 'local' && allowLocal)) return;
    throw new AddressError(
      kind === 'local'
        ? 'That address is on a private network. The person running Coax needs to add it to NAVIDROME_URL or ALLOWED_SERVERS.'
        : 'That address cannot be used.',
    );
  }

  return {
    locked,

    /**
     * Returns a DNS lookup function for the request to `url`, after checking the
     * URL itself. The check happens on the address actually connected to, so a
     * name cannot resolve to something harmless first and local afterwards.
     */
    guard(url) {
      assertPermitted(url);
      const vouched = isVouchedFor(url);
      const host = hostOf(url);
      // Literal IP addresses never reach the lookup function.
      if (isIP(host)) checkAddress(host, vouched);

      return (hostname, options, callback) => {
        dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
          if (error) return callback(error);
          try {
            for (const { address } of addresses) checkAddress(address, vouched);
          } catch (refused) {
            return callback(refused);
          }
          if (options.all) return callback(null, addresses);
          return callback(null, addresses[0].address, addresses[0].family);
        });
      };
    },
  };
}
