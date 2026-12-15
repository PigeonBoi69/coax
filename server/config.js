import { join, resolve } from 'node:path';

function trustProxy(value) {
  if (!value || value === 'false') return false;
  if (value === 'true') return 1;
  return /^\d+$/.test(value) ? Number(value) : value;
}

export function loadConfig(env = process.env) {
  const dataDir = resolve(env.DATA_DIR || join(process.cwd(), 'data'));
  return {
    port: Number(env.PORT || 8787),
    host: env.HOST || '0.0.0.0',
    dataDir,
    navidromeUrl: (env.NAVIDROME_URL || '').trim(),
    allowedServers: (env.ALLOWED_SERVERS || '').split(',').map((s) => s.trim()).filter(Boolean),
    // The address people outside would use, if a guest link should not be built from the host's own address.
    publicUrl: (env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    secretKey: env.SECRET_KEY || '',
    trustProxy: trustProxy(env.TRUST_PROXY),
    sessionDays: Number(env.SESSION_DAYS || 90),
  };
}
