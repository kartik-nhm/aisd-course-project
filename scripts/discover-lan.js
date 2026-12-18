#!/usr/bin/env node
/**
 * Discovers running Smart Telehealth instances on the same local network via
 * UDP broadcast (port 41234) and prints ready-to-open showcase URLs.
 */

const dgram = require('dgram');
const os = require('os');

const DISCOVERY_PORT = Number(process.env.DISCOVERY_UDP_PORT || 41234);
const PROBE_TOKEN = 'SMART_TELEHEALTH_DISCOVER';
const TIMEOUT_MS = Number(process.argv[2] || 2000);

function getBroadcastAddresses() {
  const targets = new Set(['255.255.255.255']);
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const entry of entries || []) {
      const isIpv4 = entry.family === 'IPv4' || entry.family === 4;
      if (!isIpv4 || entry.internal || !entry.address || !entry.netmask) continue;
      const ipParts = entry.address.split('.').map(Number);
      const maskParts = entry.netmask.split('.').map(Number);
      if (ipParts.length === 4 && maskParts.length === 4) {
        const bcast = ipParts.map((oct, i) => (oct | (~maskParts[i] & 255)) & 255).join('.');
        targets.add(bcast);
      }
    }
  }
  return Array.from(targets);
}

const socket = dgram.createSocket('udp4');
const found = new Map();

socket.on('message', (msg, rinfo) => {
  try {
    const data = JSON.parse(msg.toString('utf8'));
    if (data?.service !== 'smart-telehealth-platform') return;
    const key = `${data.hostname}:${data.urls?.frontend || rinfo.address}`;
    if (!found.has(key)) {
      found.set(key, { from: rinfo.address, ...data });
    }
  } catch {
    // Ignore unrelated UDP responses
  }
});

socket.bind(0, () => {
  socket.setBroadcast(true);
  const payload = Buffer.from(PROBE_TOKEN);
  for (const addr of getBroadcastAddresses()) {
    socket.send(payload, 0, payload.length, DISCOVERY_PORT, addr);
  }
});

setTimeout(() => {
  socket.close();
  if (found.size === 0) {
    console.log(`No Smart Telehealth nodes responded on UDP port ${DISCOVERY_PORT} within ${TIMEOUT_MS}ms.`);
    console.log('Ensure the API backend is running and UDP port 41234 is reachable on this subnet.');
    process.exit(1);
  }

  for (const node of found.values()) {
    console.log(`\nDiscovered Smart Telehealth Node (${node.hostname})`);
    console.log(`  LAN Web App   : ${node.urls?.frontend}`);
    if (node.urls?.mdnsFrontend) {
      console.log(`  mDNS Web App  : ${node.urls.mdnsFrontend}`);
    }
    console.log(`  API Gateway   : ${node.urls?.backend}`);
    console.log(`  STOMP Broker  : ${node.urls?.ws}`);
    if (node.showcaseLinks) {
      console.log('  Showcase Roles:');
      console.log(`    - Patient   : ${node.showcaseLinks.patientConsultation}`);
      console.log(`    - Doctor    : ${node.showcaseLinks.doctorQueue}`);
      console.log(`    - Pharmacy  : ${node.showcaseLinks.pharmacyAlerts}`);
    }
  }
  console.log('');
}, TIMEOUT_MS);
