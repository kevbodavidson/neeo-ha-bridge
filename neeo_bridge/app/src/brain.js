'use strict';
// One worker per NEEO Brain: exposes every labelled Home Assistant room as a NEEO device and keeps it in sync.
const os = require('os');

// The NEEO SDK derives every device ID (and the adapter ID) from os.hostname() + the device name.
// An app's container hostname changes when it is reinstalled from another repository, which would
// orphan every device already added on the Brain. Pin it to a fixed seed instead.
// 'local-neeo-bridge' is the hostname the first install ran under, so existing devices keep their IDs.
const ID_SEED = process.env.NEEO_ID_SEED || 'local-neeo-bridge';
const realHostname = os.hostname;
os.hostname = () => ID_SEED;
os.realHostname = realHostname;

const neeoapi = require('neeo-sdk');
const log = require('./log');
const { HomeAssistant } = require('./ha');
const { loadOptions, haConnection } = require('./config');
const { buildRooms } = require('./model');
const { buildRoomDevice, buildShadesDevice } = require('./devices');
const { buildTvDevice } = require('./tv');
const { buildBlindsGroupDevice } = require('./entity_devices');
const { buildThermostatDevice } = require('./climate');

// "Shade - Kevin Room Cover" -> "Kevin Room"
function blindName(id, states) {
  const n = (states[id] && states[id].attributes.friendly_name) || id.split('.')[1].replace(/_/g, ' ');
  return n.replace(/^shades?\s*-\s*/i, '').replace(/\s*cover$/i, '').trim() || n;
}
const { buildLightDevice, buildShadeDevice } = require('./entity_devices');
const { startImageServer } = require('./images');

// The Brain calls back to us, so advertise the address on the Brain's own subnet
// (on Home Assistant OS the host also has Docker bridge addresses the Brain cannot reach).
function pickLocalIp(brainHost) {
  const all = Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal);
  const prefix = /^\d+\.\d+\.\d+\./.test(brainHost) ? brainHost.split('.').slice(0, 3).join('.') + '.' : null;
  const same = prefix && all.find((a) => a.address.startsWith(prefix));
  if (same) return same.address;
  const lan = all.find((a) => !/^172\.(1[6-9]|2\d|3[01])\./.test(a.address));
  return lan ? lan.address : undefined;
}

async function main() {
  const opts = loadOptions();
  log.setLevel(opts.logLevel);
  const brainHost = process.env.BRAIN_HOST;
  const port = Number(process.env.SDK_PORT);
  const driverVersion = Number(process.env.DRIVER_VERSION) || 1;

  const haConn = haConnection();
  const ha = new HomeAssistant(haConn);
  require('./images').setHaHttp({ base: haConn.http, token: haConn.token });
  await ha.connect();
  const { rooms, states } = await buildRooms(ha, opts);

  const [host, brainPort] = brainHost.split(':');
  const ip = opts.advertiseIp || pickLocalIp(host);
  const imagePort = port + 100;
  const imageBase = ip ? `http://${ip}:${imagePort}` : null;
  if (imageBase) startImageServer(imagePort);

  const built = [];
  for (const room of rooms) {
    built.push({ room, ...buildRoomDevice(room, { ha, states, driverVersion }) });
    const shades = buildShadesDevice(room, { ha, states, driverVersion });
    if (shades) built.push({ room, shades: true, ...shades });
    for (const e of room.entities) {
      try {
        if (e.domain === 'light') {
          const lctx = { ha, states, driverVersion, imageBase };
          built.push({ room, single: true, ...buildLightDevice(e, lctx, opts.lightStyle) });
          if (opts.lightStyle === 'lights' && (e.hasColor || e.hasTemp)) built.push({ room, single: true, ...buildLightDevice(e, lctx, 'color') });
        }
        if (e.domain === 'cover') built.push({ room, single: true, ...buildShadeDevice(e, { ha, states, driverVersion }) });
      } catch (err) { log.error('Device for %s skipped: %s', e.entityId, err.message); }
    }
  }
  for (const group of opts.blinds) {
    try {
      const covers = group.covers.map((id) => ({ entityId: id, name: blindName(id, states) }));
      built.push({ room: { name: group.name, entities: [] }, single: true, ...buildBlindsGroupDevice({ name: group.name, covers, allCover: group.allCover }, { ha, states, driverVersion }) });
    } catch (e) { log.error('Blinds "%s" skipped: %s', group.name, e.message); }
  }
  for (const t of opts.thermostats) {
    try {
      built.push({ room: { name: t.name, entities: [] }, single: true, ...buildThermostatDevice(t, { ha, states, driverVersion }) });
    } catch (e) { log.error('Thermostat "%s" skipped: %s', t.name, e.message); }
  }
  // Rooms whose screen is a player-style TV have no TV for the Brain's "which display?" question.
  // Always offered: recipes that once picked it must keep finding it.
  {
    built.push({ room: { name: 'Placeholder', entities: [] }, single: true, ...require('./placeholder').buildPlaceholderDisplay({ driverVersion }) });
  }
  for (const tv of opts.tvs) {
    try {
      built.push({ room: { name: tv.name, entities: [] }, tv: true, ...buildTvDevice(tv, { ha, states, driverVersion, imageBase }) });
    } catch (e) { log.error('TV "%s" skipped: %s', tv.name, e.message); }
  }
  for (const b of built) {
    if (b.single) log.info('Device "%s": %d buttons', b.label, b.buttonCount);
    else if (b.tv) log.info('TV "%s": %d buttons', b.room.name, b.buttonCount);
    else if (b.shades) log.info('Room "%s": shades device (arrow keys) ready', b.room.name);
    else log.info('Room "%s": %d entities, %d buttons', b.room.name, b.room.entities.length, b.buttonCount);
  }
  if (!built.length) {
    log.warn('No entities carry the "%s" label yet. Add the label in Home Assistant and the bridge will reload.', opts.label);
  }

  // Live state -> NEEO
  const byEntity = {};
  for (const b of built) for (const id of b.entityIds) (byEntity[id] = byEntity[id] || []).push(b);
  await ha.subscribe('state_changed', (event) => {
    const { entity_id: id, new_state: ns } = event.data;
    if (!byEntity[id]) return;
    if (ns) states[id] = ns; else delete states[id];
    byEntity[id].forEach((b) => b.notify(id));
  });
  // Refresh the state cache after a reconnect
  ha.on('ready', async () => {
    try {
      for (const s of await ha.getStates()) states[s.entity_id] = s;
    } catch (e) { log.warn('State refresh failed: %s', e.message); }
  });

  const conf = {
    brain: host,
    brainport: brainPort ? Number(brainPort) : undefined,
    port,
    name: 'home-assistant-bridge',
    devices: built.map((b) => b.device),
  };
  if (ip) conf.baseurl = `http://${ip}:${port}`;

  log.info('Registering with NEEO Brain %s (driver v%d, listening on %s)', brainHost, driverVersion, conf.baseurl || `port ${port}`);
  await neeoapi.startServer(conf);
  require('./nowactive').startOffReminder();
  log.info('Ready. On the NEEO app: Add Device -> search "Home Assistant" -> pick "HA <room>"');

  const shutdown = () => {
    neeoapi.stopServer(conf).catch(() => {}).finally(() => { ha.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 3000);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  log.error('Bridge for brain %s stopped: %s', process.env.BRAIN_HOST, e.message);
  process.exit(1);
});
