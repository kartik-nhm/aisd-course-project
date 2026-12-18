import os from 'node:os';

function getLanOrigins() {
  const origins = new Set([
    'localhost',
    '127.0.0.1',
    '*.local',
    '**.local',
    '*.*.*.*',
  ]);

  const hostname = os.hostname();
  if (hostname) {
    origins.add(hostname);
    if (!hostname.endsWith('.local')) {
      origins.add(`${hostname}.local`);
    }
  }

  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        origins.add(entry.address);
      }
    }
  }

  return Array.from(origins);
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  allowedDevOrigins: getLanOrigins(),
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
