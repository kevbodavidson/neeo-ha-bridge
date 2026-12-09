'use strict';
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || '/data';
const OPTIONS_FILE = process.env.OPTIONS_FILE || path.join(DATA_DIR, 'options.json');

function loadOptions() {
  let opts = {};
  try { opts = JSON.parse(fs.readFileSync(OPTIONS_FILE, 'utf8')); } catch (e) { /* defaults */ }
  return {
    label: opts.label || 'neeo',
    brains: (opts.brains || []).map((b) => String(b).trim()).filter(Boolean),
    advertiseIp: (opts.advertise_ip || '').trim(),
    port: Number(opts.port) || 6336,
    areaOverrides: opts.area_overrides || [],
    logLevel: opts.log_level || 'info',
    lightStyle: opts.light_style === 'tile' ? 'tile' : 'lights',
    tvs: (opts.tvs || []).filter((t) => t && t.name && t.remote),
    // blinds: [{ name: 'Kevin Room Blinds', covers: 'cover.a, cover.b' }]
    blinds: (opts.blinds || []).filter((b) => b && b.name && b.covers)
      .map((b) => ({ name: b.name, covers: String(b.covers).split(/[,;\s]+/).filter((c) => c.startsWith('cover.')), allCover: b.all_cover && b.all_cover.startsWith('cover.') ? b.all_cover : null }))
      .filter((b) => b.covers.length),
    // thermostats: [{ name: 'Nest Thermostat', climate: 'climate.x', humidity: 'sensor.y' }]
    thermostats: (opts.thermostats || []).filter((t) => t && t.name && t.climate && t.climate.startsWith('climate.')),
  };
}

// s6-overlay (used by the Home Assistant base images) can start the app with a cleaned
// environment; it keeps the original container variables as files in this folder.
function supervisorToken() {
  if (process.env.SUPERVISOR_TOKEN) return process.env.SUPERVISOR_TOKEN;
  for (const name of ['SUPERVISOR_TOKEN', 'HASSIO_TOKEN']) {
    try {
      const v = fs.readFileSync(path.join('/run/s6/container_environment', name), 'utf8').trim();
      if (v) return v;
    } catch (e) { /* not there */ }
  }
  return null;
}

function haConnection() {
  const token = supervisorToken();
  if (token) {
    return { url: 'ws://supervisor/core/websocket', http: 'http://supervisor/core', token, source: 'supervisor' };
  }
  if (!process.env.HA_TOKEN && fs.existsSync('/data/options.json')) {
    throw new Error('Running as a Home Assistant app but no Supervisor token was found. Check that "homeassistant_api: true" is in config.yaml and rebuild the app.');
  }
  // Local development: HA_URL=http://homeassistant.local:8123 HA_TOKEN=<long-lived token>
  const base = (process.env.HA_URL || 'http://homeassistant.local:8123').replace(/\/$/, '');
  return { url: base.replace(/^http/, 'ws') + '/api/websocket', http: base, token: process.env.HA_TOKEN };
}

function readState() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'bridge_state.json'), 'utf8')); } catch (e) { return {}; }
}

function writeState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'bridge_state.json'), JSON.stringify(state, null, 2));
}

module.exports = { loadOptions, haConnection, readState, writeState, DATA_DIR };
