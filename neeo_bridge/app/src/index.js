'use strict';
// Supervisor: finds the Brains, runs one worker per Brain, and reloads them when the labelled entities change.
const { fork } = require('child_process');
const path = require('path');
const neeoapi = require('neeo-sdk');
const log = require('./log');
const { HomeAssistant } = require('./ha');
const { loadOptions, haConnection, readState, writeState } = require('./config');
const { buildRooms, signature } = require('./model');

const MIN_DRIVER_VERSION = 10;
const workers = new Map(); // brainHost -> child
let stopping = false;
let currentVersion = 1;

function discoverBrain() {
  log.info('No Brain IP configured, looking for one on the network (mDNS)...');
  return neeoapi.discoverOneBrain().then((brain) => {
    const host = (brain.iparray && brain.iparray[0]) || brain.host;
    log.info('Found Brain "%s" at %s', brain.name, host);
    return host;
  });
}

function startWorker(host, index, opts) {
  const child = fork(path.join(__dirname, 'brain.js'), [], {
    env: {
      ...process.env,
      BRAIN_HOST: host,
      SDK_PORT: String(opts.port + index),
      DRIVER_VERSION: String(currentVersion),
      NEEO_BRAIN_TAG: host,
      LOG_LEVEL: opts.logLevel,
    },
  });
  workers.set(host, child);
  child.on('exit', (code) => {
    workers.delete(host);
    if (stopping || child.restarting) return;
    log.warn('Worker for %s exited (%s), restarting in 15s', host, code);
    setTimeout(() => { if (!stopping && !workers.has(host)) startWorker(host, index, opts); }, 15000);
  });
}

function restartWorkers(brains, opts) {
  for (const child of workers.values()) { child.restarting = true; child.kill('SIGTERM'); }
  workers.clear();
  setTimeout(() => brains.forEach((h, i) => startWorker(h, i, opts)), 4000);
}

async function main() {
  const opts = loadOptions();
  log.setLevel(opts.logLevel);
  const conn = haConnection();
  log.info('NEEO Bridge starting (label "%s", brains: %s, HA via %s)', opts.label, opts.brains.join(', ') || 'auto-discover', conn.source || conn.url);
  const ha = new HomeAssistant(conn);
  await ha.connect();

  const computeVersion = async () => {
    const { rooms } = await buildRooms(ha, opts);
    const states = Object.fromEntries((await ha.getStates()).map((x) => [x.entity_id, x]));
    const tvShape = [require('./tv').LAYOUT_VERSION, 'entities-v4', opts.lightStyle, opts.blinds, opts.thermostats, opts.thermostats.map((t) => states[t.climate] && states[t.climate].attributes.hvac_modes)].concat(opts.tvs.map((t) => [t, t.inputs && states[t.inputs] && states[t.inputs].attributes.source_list]));
    const sig = signature(rooms) + ':' + require('crypto').createHash('sha1').update(JSON.stringify(tvShape)).digest('hex').slice(0, 12);
    const state = readState();
    if (state.signature !== sig) {
      // Never report a lower version than the Brain already has: a reinstall starts with empty
      // storage, and a Brain that holds a newer version than the driver stops talking to it.
      state.version = Math.max((state.version || 0) + 1, MIN_DRIVER_VERSION);
      state.signature = sig;
      writeState(state);
      log.info('Device layout changed, NEEO driver version is now %d', state.version);
    }
    if ((state.version || 0) < MIN_DRIVER_VERSION) {
      state.version = MIN_DRIVER_VERSION;
      writeState(state);
      log.info('NEEO driver version raised to %d', state.version);
    }
    currentVersion = state.version;
    return sig;
  };

  let sig = await computeVersion();
  const brains = opts.brains.length ? opts.brains : [await discoverBrain()];
  brains.forEach((h, i) => startWorker(h, i, opts));

  // Reload when labels / areas / names change in Home Assistant.
  let timer = null;
  const scheduleCheck = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const before = sig;
        sig = await computeVersion();
        if (sig !== before) {
          log.info('Labelled entities changed, reloading NEEO devices');
          restartWorkers(brains, opts);
        }
      } catch (e) { log.warn('Reload check failed: %s', e.message); }
    }, 10000);
  };
  for (const ev of ['entity_registry_updated', 'area_registry_updated', 'device_registry_updated', 'label_registry_updated']) {
    await ha.subscribe(ev, scheduleCheck);
  }

  const shutdown = () => {
    stopping = true;
    for (const child of workers.values()) child.kill('SIGTERM');
    setTimeout(() => process.exit(0), 3500);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  log.error('NEEO Bridge failed to start: %s', e.message);
  process.exit(1);
});
