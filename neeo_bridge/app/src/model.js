'use strict';
// Builds the "rooms" model: every entity carrying the configured label, grouped by area.
const crypto = require('crypto');

const SUPPORTED = ['script', 'scene', 'light', 'cover', 'fan', 'switch', 'input_boolean', 'media_player', 'button', 'input_button'];

// HA feature bits we care about
const COVER_SET_POSITION = 4;
const COVER_STOP = 8;
const FAN_SET_SPEED = 1;
const MP_TURN_ON = 128;
const MP_TURN_OFF = 256;
const MP_VOLUME_SET = 4;
const MP_VOLUME_MUTE = 8;

function lightCaps(domain, st) {
  if (domain !== 'light') return {};
  const a = (st && st.attributes) || {};
  const modes = a.supported_color_modes || [];
  const colorModes = ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'];
  return {
    hasBrightness: modes.length === 0 || modes.some((m) => m !== 'onoff'),
    hasColor: modes.some((m) => colorModes.includes(m)),
    hasTemp: modes.includes('color_temp'),
    minK: a.min_color_temp_kelvin || 2000,
    maxK: a.max_color_temp_kelvin || 6500,
  };
}

function cleanName(name, areaName) {
  let n = (name || '').trim();
  if (areaName && n.toLowerCase().startsWith(areaName.toLowerCase())) n = n.slice(areaName.length);
  // "Living Room - Watch TV" -> "Watch TV", "Shade - Bedroom Cover" -> "Bedroom Cover"
  const dash = n.indexOf(' - ');
  if (dash > 0 && dash < n.length - 3) n = n.slice(dash + 3);
  n = n.replace(/^[\s\-:]+/, '').trim();
  return n || name;
}

function parseOverrides(list) {
  const map = {};
  for (const item of list || []) {
    const [entityId, areaId] = String(item).split('=').map((s) => s && s.trim());
    if (entityId && areaId) map[entityId] = areaId;
  }
  return map;
}

async function buildRooms(ha, { label, areaOverrides }) {
  const [entities, devices, areas, states] = await Promise.all([
    ha.getEntityRegistry(), ha.getDeviceRegistry(), ha.getAreaRegistry(), ha.getStates(),
  ]);
  const overrides = parseOverrides(areaOverrides);
  const deviceArea = Object.fromEntries(devices.map((d) => [d.id, d.area_id]));
  const areaName = Object.fromEntries(areas.map((a) => [a.area_id, a.name]));
  const stateOf = Object.fromEntries(states.map((s) => [s.entity_id, s]));

  const rooms = {};
  for (const e of entities) {
    if (!e.labels || !e.labels.includes(label) || e.disabled_by) continue;
    const domain = e.entity_id.split('.')[0];
    if (!SUPPORTED.includes(domain)) continue;
    const areaId = overrides[e.entity_id] || e.area_id || deviceArea[e.device_id] || 'unassigned';
    const st = stateOf[e.entity_id];
    const friendly = (st && st.attributes.friendly_name) || e.name || e.original_name || e.entity_id;
    const features = (st && st.attributes.supported_features) || 0;
    if (!rooms[areaId]) rooms[areaId] = { areaId, name: areaName[areaId] || 'Unassigned', entities: [] };
    rooms[areaId].entities.push({
      entityId: e.entity_id,
      domain,
      name: cleanName(friendly, areaName[areaId]),
      features,
      hasPosition: domain === 'cover' && (features & COVER_SET_POSITION) !== 0,
      hasStop: domain === 'cover' && (features & COVER_STOP) !== 0,
      hasSpeed: domain === 'fan' && (features & FAN_SET_SPEED) !== 0,
      hasVolume: domain === 'media_player' && (features & MP_VOLUME_SET) !== 0,
      hasMute: domain === 'media_player' && (features & MP_VOLUME_MUTE) !== 0,
      hasPower: domain === 'media_player' && (features & (MP_TURN_ON | MP_TURN_OFF)) !== 0,
      fullName: friendly,
      ...lightCaps(domain, st),
    });
  }
  // Stable order: activities (scripts/scenes) first, then lights, shades, fans, the rest.
  const rank = { script: 0, scene: 1, button: 1, input_button: 1, light: 2, cover: 3, fan: 4, media_player: 5 };
  const list = Object.values(rooms).sort((a, b) => a.name.localeCompare(b.name));
  for (const r of list) {
    r.entities.sort((a, b) => (rank[a.domain] ?? 9) - (rank[b.domain] ?? 9) || a.name.localeCompare(b.name));
  }
  return { rooms: list, states: stateOf };
}

// Signature of everything that shapes the NEEO device definitions; when it changes the bridge restarts.
function signature(rooms) {
  const shape = rooms.map((r) => [r.areaId, r.name, r.entities.map((e) => [e.entityId, e.name, e.hasPosition, e.hasStop, e.hasSpeed, e.hasVolume, e.hasMute, e.hasPower, e.fullName, e.hasColor, e.hasTemp, e.hasBrightness])]);
  return crypto.createHash('sha1').update(JSON.stringify(shape)).digest('hex');
}

module.exports = { buildRooms, signature, cleanName };
