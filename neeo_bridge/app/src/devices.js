'use strict';
// Turns each room (area) into one NEEO device whose buttons, switches and sliders drive Home Assistant.
const neeoapi = require('neeo-sdk');
const log = require('./log');
const { hideFromNowActive } = require('./nowactive');

function slug(entityId) {
  return entityId.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 40);
}

function short(label, max = 24) {
  return label.length > max ? label.slice(0, max - 1) + '…' : label;
}

const pct = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));

/**
 * @param room   { areaId, name, entities: [...] }
 * @param ctx    { ha, states (live map entity_id -> state obj), driverVersion }
 * @returns { device, notify(entityId) }
 */
function buildRoomDevice(room, ctx) {
  const { ha, states } = ctx;
  const device = neeoapi
    .buildDevice(`HA ${room.name}`)
    .setManufacturer('Home Assistant')
    .setType('ACCESSOIRE')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('ha')
    .addAdditionalSearchToken(room.name)
    .setDriverVersion(ctx.driverVersion);

  const buttons = {};   // component name -> () => Promise
  const notifiers = {}; // entityId -> [ { component, value: () => any } ]
  const watch = (entityId, component, value) => {
    (notifiers[entityId] = notifiers[entityId] || []).push({ component, value });
  };
  const st = (id) => states[id] || { state: 'unavailable', attributes: {} };
  const svc = (domain, service, entityId, data) =>
    ha.callService(domain, service, { entity_id: entityId }, data).catch((e) => log.error('%s.%s on %s failed: %s', domain, service, entityId, e.message));

  for (const e of room.entities) {
    const base = slug(e.entityId);
    const label = short(e.name);
    switch (e.domain) {
      case 'script':
        buttons[`${base}_run`] = () => svc('script', 'turn_on', e.entityId);
        device.addButton({ name: `${base}_run`, label });
        break;
      case 'scene':
        buttons[`${base}_run`] = () => svc('scene', 'turn_on', e.entityId);
        device.addButton({ name: `${base}_run`, label });
        break;
      case 'button':
      case 'input_button':
        buttons[`${base}_run`] = () => svc(e.domain, 'press', e.entityId);
        device.addButton({ name: `${base}_run`, label });
        break;
      case 'light': {
        device.addSwitch({ name: `${base}_power`, label }, {
          getter: () => st(e.entityId).state === 'on',
          setter: (_id, value) => svc('light', value === true || value === 'true' ? 'turn_on' : 'turn_off', e.entityId),
        });
        watch(e.entityId, `${base}_power`, () => st(e.entityId).state === 'on');
        device.addSlider({ name: `${base}_level`, label: short(`${e.name} level`), range: [0, 100], unit: '%' }, {
          getter: () => (st(e.entityId).state === 'on' ? pct((st(e.entityId).attributes.brightness || 255) / 2.55) : 0),
          setter: (_id, value) => (pct(value) === 0
            ? svc('light', 'turn_off', e.entityId)
            : svc('light', 'turn_on', e.entityId, { brightness_pct: pct(value) })),
        });
        watch(e.entityId, `${base}_level`, () => (st(e.entityId).state === 'on' ? pct((st(e.entityId).attributes.brightness || 255) / 2.55) : 0));
        buttons[`${base}_on`] = () => svc('light', 'turn_on', e.entityId);
        buttons[`${base}_off`] = () => svc('light', 'turn_off', e.entityId);
        device.addButton({ name: `${base}_on`, label: short(`${e.name} on`) });
        device.addButton({ name: `${base}_off`, label: short(`${e.name} off`) });
        break;
      }
      case 'cover': {
        buttons[`${base}_open`] = () => svc('cover', 'open_cover', e.entityId);
        buttons[`${base}_close`] = () => svc('cover', 'close_cover', e.entityId);
        device.addButton({ name: `${base}_open`, label: short(`${e.name} open`) });
        device.addButton({ name: `${base}_close`, label: short(`${e.name} close`) });
        if (e.hasStop) {
          buttons[`${base}_stop`] = () => svc('cover', 'stop_cover', e.entityId);
          device.addButton({ name: `${base}_stop`, label: short(`${e.name} stop`) });
        }
        if (e.hasPosition) {
          const pos = () => pct(st(e.entityId).attributes.current_position ?? (st(e.entityId).state === 'open' ? 100 : 0));
          device.addSlider({ name: `${base}_position`, label, range: [0, 100], unit: '%' }, {
            getter: pos,
            setter: (_id, value) => svc('cover', 'set_cover_position', e.entityId, { position: pct(value) }),
          });
          watch(e.entityId, `${base}_position`, pos);
        }
        break;
      }
      case 'fan': {
        device.addSwitch({ name: `${base}_power`, label }, {
          getter: () => st(e.entityId).state === 'on',
          setter: (_id, value) => svc('fan', value === true || value === 'true' ? 'turn_on' : 'turn_off', e.entityId),
        });
        watch(e.entityId, `${base}_power`, () => st(e.entityId).state === 'on');
        if (e.hasSpeed) {
          const speed = () => (st(e.entityId).state === 'on' ? pct(st(e.entityId).attributes.percentage) : 0);
          device.addSlider({ name: `${base}_speed`, label: short(`${e.name} speed`), range: [0, 100], unit: '%' }, {
            getter: speed,
            setter: (_id, value) => (pct(value) === 0
              ? svc('fan', 'turn_off', e.entityId)
              : svc('fan', 'set_percentage', e.entityId, { percentage: pct(value) })),
          });
          watch(e.entityId, `${base}_speed`, speed);
        }
        break;
      }
      case 'switch':
      case 'input_boolean':
        device.addSwitch({ name: `${base}_power`, label }, {
          getter: () => st(e.entityId).state === 'on',
          setter: (_id, value) => svc(e.domain, value === true || value === 'true' ? 'turn_on' : 'turn_off', e.entityId),
        });
        watch(e.entityId, `${base}_power`, () => st(e.entityId).state === 'on');
        break;
      case 'media_player': {
        if (e.hasPower) {
          buttons[`${base}_on`] = () => svc('media_player', 'turn_on', e.entityId);
          buttons[`${base}_off`] = () => svc('media_player', 'turn_off', e.entityId);
          device.addButton({ name: `${base}_on`, label: short(`${e.name} on`) });
          device.addButton({ name: `${base}_off`, label: short(`${e.name} off`) });
        }
        if (e.hasVolume) {
          const vol = () => pct((st(e.entityId).attributes.volume_level || 0) * 100);
          device.addSlider({ name: `${base}_volume`, label: short(`${e.name} volume`), range: [0, 100], unit: '%' }, {
            getter: vol,
            setter: (_id, value) => svc('media_player', 'volume_set', e.entityId, { volume_level: pct(value) / 100 }),
          });
          watch(e.entityId, `${base}_volume`, vol);
        }
        if (e.hasMute) {
          buttons[`${base}_mute`] = () => svc('media_player', 'volume_mute', e.entityId, { is_volume_muted: !st(e.entityId).attributes.is_volume_muted });
          device.addButton({ name: `${base}_mute`, label: short(`${e.name} mute`) });
        }
        device.addTextLabel({ name: `${base}_status`, label, isLabelVisible: true }, () => st(e.entityId).state);
        watch(e.entityId, `${base}_status`, () => st(e.entityId).state);
        break;
      }
      default:
        break;
    }
  }

  device.addButtonHandler((name) => {
    const fn = buttons[name];
    if (!fn) { log.warn('Unknown button %s on %s', name, room.name); return; }
    log.info('NEEO button %s (%s)', name, room.name);
    return fn();
  });

  let sendUpdate = null;
  device.registerSubscriptionFunction((updateCallback) => { sendUpdate = updateCallback; });

  const last = {};
  function notify(entityId) {
    if (!sendUpdate || !notifiers[entityId]) return;
    for (const { component, value } of notifiers[entityId]) {
      const v = value();
      if (last[component] === v) continue;
      last[component] = v;
      // The Brain keys state updates by the component's sensor, which the SDK names <NAME>_SENSOR.
      const sensor = `${component.toUpperCase()}_SENSOR`;
      Promise.resolve(sendUpdate({ uniqueDeviceId: 'default', component: sensor, value: v }))
        .catch((err) => log.debug('Notify %s failed: %s', component, err && err.message));
    }
  }

  return { device, notify, entityIds: Object.keys(notifiers), buttonCount: Object.keys(buttons).length };
}

/**
 * A per-room "Shades" device whose buttons carry the remote's hard-key names, so that in a
 * recipe where this is the main device the arrow keys move the room's shades:
 *   CURSOR UP = open all, CURSOR DOWN = close all, CURSOR ENTER = stop,
 *   CURSOR LEFT / RIGHT = nudge 20% down / up.
 * POWER ON / OFF exist because the Brain sends them when the recipe starts and ends;
 * they deliberately do nothing so starting the recipe never moves the shades.
 */
const NUDGE = 20;

function buildShadesDevice(room, ctx) {
  const covers = room.entities.filter((e) => e.domain === 'cover');
  if (!covers.length) return null;
  const { ha, states } = ctx;
  const ids = covers.map((c) => c.entityId);
  const st = (id) => states[id] || { state: 'unavailable', attributes: {} };
  const call = (service, entityIds, data) =>
    ha.callService('cover', service, { entity_id: entityIds }, data).catch((e) => log.error('cover.%s failed: %s', service, e.message));

  const nudge = (delta) => Promise.all(covers.map((c) => {
    if (c.hasPosition) {
      const cur = st(c.entityId).attributes.current_position;
      const base = typeof cur === 'number' ? cur : (st(c.entityId).state === 'open' ? 100 : 0);
      return call('set_cover_position', c.entityId, { position: pct(base + delta) });
    }
    return call(delta > 0 ? 'open_cover' : 'close_cover', c.entityId);
  }));

  const actions = {
    'CURSOR UP': () => call('open_cover', ids),
    'CURSOR DOWN': () => call('close_cover', ids),
    'CURSOR ENTER': () => {
      const stoppable = covers.filter((c) => c.hasStop).map((c) => c.entityId);
      return stoppable.length ? call('stop_cover', stoppable) : undefined;
    },
    'CURSOR RIGHT': () => nudge(NUDGE),
    'CURSOR LEFT': () => nudge(-NUDGE),
    'POWER ON': () => undefined,
    'POWER OFF': () => undefined,
  };

  const device = neeoapi
    .buildDevice(`HA ${room.name} Shades`)
    .setManufacturer('Home Assistant')
    .setType('MEDIAPLAYER')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('shades')
    .addAdditionalSearchToken('blinds')
    .addAdditionalSearchToken(room.name)
    .setDriverVersion(ctx.driverVersion)
    .addButtonGroup('Power')
    .addButtonGroup('Controlpad')
    .addButton({ name: 'SHADES OPEN', label: 'Open all' })
    .addButton({ name: 'SHADES CLOSE', label: 'Close all' })
    .addButton({ name: 'SHADES STOP', label: 'Stop' });
  actions['SHADES OPEN'] = actions['CURSOR UP'];
  actions['SHADES CLOSE'] = actions['CURSOR DOWN'];
  actions['SHADES STOP'] = actions['CURSOR ENTER'];

  device.addButtonHandler((name) => {
    const fn = actions[name];
    if (!fn) { log.warn('Unknown shades button %s on %s', name, room.name); return; }
    log.info('NEEO shades %s (%s)', name, room.name);
    return fn();
  });

  hideFromNowActive(device, actions, `HA ${room.name} Shades`);
  return { device, notify: () => {}, entityIds: [], buttonCount: Object.keys(actions).length };
}

module.exports = { buildRoomDevice, buildShadesDevice };
