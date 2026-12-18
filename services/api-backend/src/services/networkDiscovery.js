const os = require('os');
const dgram = require('dgram');
const { spawn } = require('child_process');

const DISCOVERY_PROBE_TOKEN = 'SMART_TELEHEALTH_DISCOVER';
const PREFERRED_IFACE_ORDER = ['en0', 'en1', 'wlan0', 'wlp', 'eth0', 'enp'];

function interfacePriority(name = '') {
  const idx = PREFERRED_IFACE_ORDER.findIndex((prefix) => name.toLowerCase().startsWith(prefix));
  return idx === -1 ? 99 : idx;
}

function getLocalIpv4Interfaces() {
  const nets = os.networkInterfaces();
  const list = [];

  for (const [iface, entries] of Object.entries(nets)) {
    for (const entry of entries || []) {
      const isIpv4 = entry.family === 'IPv4' || entry.family === 4;
      if (!isIpv4 || entry.internal || !entry.address) continue;
      // Skip link-local 169.254.x.x addresses when other interfaces exist, keep metadata
      list.push({
        interface: iface,
        address: entry.address,
        netmask: entry.netmask,
        cidr: entry.cidr || null,
        linkLocal: entry.address.startsWith('169.254.'),
      });
    }
  }

  return list.sort((a, b) => {
    if (a.linkLocal !== b.linkLocal) return a.linkLocal ? 1 : -1;
    return interfacePriority(a.interface) - interfacePriority(b.interface);
  });
}

function getMdnsHostname() {
  const raw = (os.hostname() || 'localhost').trim();
  if (!raw || raw === 'localhost') return null;
  return raw.endsWith('.local') ? raw : `${raw}.local`;
}

function buildRoleUrls(baseFrontendUrl) {
  const clean = baseFrontendUrl.replace(/\/+$/, '');
  return {
    overview: `${clean}/`,
    login: `${clean}/login`,
    patientConsultation: `${clean}/patient/consultation`,
    patientChat: `${clean}/patient/chat`,
    patientProfile: `${clean}/patient/profile`,
    patientRecords: `${clean}/patient/records`,
    patientPharmacies: `${clean}/patient/pharmacies`,
    doctorQueue: `${clean}/doctor/queue`,
    doctorPatients: `${clean}/doctor/patients`,
    pharmacyAlerts: `${clean}/pharmacy/alerts`,
    pharmacyInventory: `${clean}/pharmacy/inventory`,
  };
}

/**
 * Returns live LAN addresses, mDNS `.local` hostname, service URLs, and showcase role links.
 */
function getNetworkInfo({
  backendPort = 8080,
  frontendPort = 3000,
  aiPort = 8000,
  requestHost = '',
  discoveryStatus = null,
} = {}) {
  const interfaces = getLocalIpv4Interfaces();
  const nonLinkLocal = interfaces.filter((i) => !i.linkLocal);
  const preferredList = nonLinkLocal.length > 0 ? nonLinkLocal : interfaces;

  const mdnsHost = getMdnsHostname();
  const primaryIp = preferredList[0]?.address || null;

  // Strip port if requestHost comes from Express req.get('host')
  const cleanReqHost = String(requestHost || '').split(':')[0].trim();
  const activeHost = cleanReqHost && cleanReqHost !== '0.0.0.0'
    ? cleanReqHost
    : (primaryIp || mdnsHost || 'localhost');

  const hosts = [];
  for (const item of preferredList) {
    hosts.push({
      type: 'lan-ip',
      interface: item.interface,
      host: item.address,
      frontendUrl: `http://${item.address}:${frontendPort}`,
      backendUrl: `http://${item.address}:${backendPort}`,
      wsUrl: `ws://${item.address}:${backendPort}/telehealth-ws`,
      aiUrl: `http://${item.address}:${aiPort}`,
    });
  }

  if (mdnsHost) {
    hosts.push({
      type: 'mdns',
      interface: 'Bonjour/mDNS',
      host: mdnsHost,
      frontendUrl: `http://${mdnsHost}:${frontendPort}`,
      backendUrl: `http://${mdnsHost}:${backendPort}`,
      wsUrl: `ws://${mdnsHost}:${backendPort}/telehealth-ws`,
      aiUrl: `http://${mdnsHost}:${aiPort}`,
    });
  }

  const primaryFrontendUrl = primaryIp
    ? `http://${primaryIp}:${frontendPort}`
    : (mdnsHost ? `http://${mdnsHost}:${frontendPort}` : `http://localhost:${frontendPort}`);
  const mdnsFrontendUrl = mdnsHost ? `http://${mdnsHost}:${frontendPort}` : null;

  return {
    service: 'smart-telehealth-platform',
    hostname: os.hostname(),
    mdnsHost,
    primaryIp,
    activeHost,
    ports: {
      frontend: frontendPort,
      backend: backendPort,
      ai: aiPort,
    },
    urls: {
      frontend: primaryFrontendUrl,
      mdnsFrontend: mdnsFrontendUrl,
      backend: primaryIp ? `http://${primaryIp}:${backendPort}` : `http://localhost:${backendPort}`,
      ws: primaryIp ? `ws://${primaryIp}:${backendPort}/telehealth-ws` : `ws://localhost:${backendPort}/telehealth-ws`,
      ai: primaryIp ? `http://${primaryIp}:${aiPort}` : `http://localhost:${aiPort}`,
    },
    showcaseLinks: buildRoleUrls(primaryFrontendUrl),
    mdnsShowcaseLinks: mdnsFrontendUrl ? buildRoleUrls(mdnsFrontendUrl) : null,
    hosts,
    interfaces: preferredList,
    discovery: discoveryStatus || {
      mdnsAdvertised: false,
      udpBeaconActive: false,
    },
    timestamp: new Date().toISOString(),
  };
}

/**
 * Starts native Bonjour/mDNS advertisement (`dns-sd` on macOS, `avahi-publish` on Linux if present)
 * and a lightweight UDP broadcast responder so other devices on the same LAN can discover this node.
 */
function startNetworkDiscovery({
  backendPort = 8080,
  frontendPort = 3000,
  aiPort = 8000,
  udpPort = 41234,
} = {}) {
  const status = {
    mdnsAdvertised: false,
    mdnsTool: null,
    udpBeaconActive: false,
    udpPort,
  };

  const mdnsChildren = [];
  let udpSocket = null;
  let stopped = false;

  const spawnMdnsRecord = (cmd, args) => {
    try {
      const child = spawn(cmd, args, { stdio: 'ignore', detached: false });
      child.on('error', () => {
        // Gracefully ignore when mDNS CLI binary is unavailable
      });
      child.unref();
      mdnsChildren.push(child);
      return true;
    } catch {
      return false;
    }
  };

  if (process.platform === 'darwin') {
    const okWeb = spawnMdnsRecord('dns-sd', [
      '-R',
      'Smart Telehealth Platform',
      '_http._tcp',
      'local',
      String(frontendPort),
      'path=/',
      `apiPort=${backendPort}`,
    ]);
    const okApi = spawnMdnsRecord('dns-sd', [
      '-R',
      'Smart Telehealth API',
      '_http._tcp',
      'local',
      String(backendPort),
      'path=/health',
    ]);
    if (okWeb || okApi) {
      status.mdnsAdvertised = true;
      status.mdnsTool = 'dns-sd';
    }
  } else if (process.platform === 'linux') {
    const okWeb = spawnMdnsRecord('avahi-publish-service', [
      'Smart Telehealth Platform',
      '_http._tcp',
      String(frontendPort),
      'path=/',
    ]);
    if (okWeb) {
      status.mdnsAdvertised = true;
      status.mdnsTool = 'avahi-publish-service';
    }
  }

  try {
    udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    udpSocket.on('error', () => {
      status.udpBeaconActive = false;
    });

    udpSocket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8').trim();
      let isDiscoverProbe = text === DISCOVERY_PROBE_TOKEN;
      if (!isDiscoverProbe && text.startsWith('{')) {
        try {
          const parsed = JSON.parse(text);
          isDiscoverProbe = parsed?.type === 'discover' || parsed?.probe === DISCOVERY_PROBE_TOKEN;
        } catch {
          isDiscoverProbe = false;
        }
      }
      if (!isDiscoverProbe) return;

      const payload = Buffer.from(
        JSON.stringify({
          type: 'announce',
          ...getNetworkInfo({ backendPort, frontendPort, aiPort, discoveryStatus: status }),
        })
      );
      udpSocket.send(payload, 0, payload.length, rinfo.port, rinfo.address, () => {});
    });

    udpSocket.bind(udpPort, '0.0.0.0', () => {
      try {
        udpSocket.setBroadcast(true);
      } catch {
        // Ignore broadcast flag errors on restricted sockets
      }
      udpSocket.unref();
      status.udpBeaconActive = true;
    });
  } catch {
    status.udpBeaconActive = false;
  }

  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const child of mdnsChildren) {
      try {
        if (!child.killed) child.kill('SIGTERM');
      } catch {
        // Ignore cleanup errors
      }
    }
    if (udpSocket) {
      try {
        udpSocket.close();
      } catch {
        // Ignore close errors
      }
    }
  };

  return {
    status,
    getInfo: (requestHost = '') =>
      getNetworkInfo({
        backendPort,
        frontendPort,
        aiPort,
        requestHost,
        discoveryStatus: status,
      }),
    stop,
  };
}

module.exports = {
  DISCOVERY_PROBE_TOKEN,
  getLocalIpv4Interfaces,
  getMdnsHostname,
  getNetworkInfo,
  startNetworkDiscovery,
};
