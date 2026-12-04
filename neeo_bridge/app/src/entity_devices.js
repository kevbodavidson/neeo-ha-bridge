'use strict';
// One NEEO device per light and per shade, for adding to any room on the Brain.
const neeoapi = require('neeo-sdk');
const log = require('./log');
const { toHex } = require('./images');
const { hideFromNowActive } = require('./nowactive');

const pct = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
const short = (label, max = 24) => (label.length > max ? label.slice(0, max - 1) + '…' : label);

// Color picker palette: [id, label, swatch hex, HA light.turn_on data]
const PALETTE = [
  ['red', 'Red', 'ff2a1a', { hs_color: [3, 100] }],
  ['orange', 'Orange', 'ff7a00', { hs_color: [28, 100] }],
  ['amber', 'Amber', 'ffb347', { hs_color: [36, 72] }],
  ['yellow', 'Yellow', 'ffe14d', { hs_color: [52, 90] }],
  ['lime', 'Lime', 'a6ff4d', { hs_color: [90, 70] }],
  ['green', 'Green', '22cc44', { hs_color: [130, 100] }],
  ['teal', 'Teal', '1ad6c0', { hs_color: [172, 88] }],
  ['cyan', 'Cyan', '2ad4ff', { hs_color: [194, 85] }],
  ['blue', 'Blue', '2a5cff', { hs_color: [226, 100] }],
  ['indigo', 'Indigo', '5b2aff', { hs_color: [255, 90] }],
  ['purple', 'Purple', 'a82aff', { hs_color: [276, 85] }],
  ['magenta', 'Magenta', 'ff2ad4', { hs_color: [311, 85] }],
  ['pink', 'Pink', 'ff8ac8', { hs_color: [328, 50] }],
  ['candle', 'Candle', 'ff9f45', { color_temp_kelvin: 2000 }],
  ['warm', 'Warm white', 'ffc58a', { color_temp_kelvin: 2700 }],
  ['soft', 'Soft white', 'ffdcb4', { color_temp_kelvin: 3500 }],
  ['daylight', 'Daylight', 'fff4e5', { color_temp_kelvin: 5000 }],
  ['cool', 'Cool white', 'e6efff', { color_temp_kelvin: 6500 }],
];
const STEP = 10;
const COLOR_MODES = ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'];

// Device names must not clash with the room devices ("HA Bedroom").
function lightDeviceName(e) {
  return `HA ${e.fullName}${/light|lamp|bulb|can/i.test(e.fullName) ? '' : ' Lights'}`;
}
function shadeDeviceName(e) {
  const base = e.fullName.replace(/^shades?\s*-\s*/i, '').replace(/\s*cover$/i, '').trim() || e.fullName;
  return `HA ${base}${/shade|blind/i.test(base) ? '' : ' Shade'}`;
}

function common(ctx, entityId) {
  const { ha, states } = ctx;
  const st = () => states[entityId] || { state: 'unavailable', attributes: {} };
  const svc = (domain, service, data) =>
    ha.callService(domain, service, { entity_id: entityId }, data)
      .catch((e) => log.error('%s.%s on %s failed: %s', domain, service, entityId, e.message));
  return { st, svc };
}

// Shared plumbing for state notifications and the power state sensor.
function wireNotifications(device, watched, isOn) {
  let sendUpdate = null;
  let power = null;
  device.registerSubscriptionFunction((update, optional) => { sendUpdate = update; power = optional || null; });
  const last = {};
  let lastOn = null;
  return function notify() {
    if (sendUpdate) {
      for (const { component, value } of watched) {
        const v = value();
        if (last[component] === v) continue;
        last[component] = v;
        Promise.resolve(sendUpdate({ uniqueDeviceId: 'default', component: `${component.toUpperCase()}_SENSOR`, value: v }))
          .catch(() => {});
      }
    }
    if (power && isOn) {
      const on = isOn();
      if (on !== lastOn) {
        lastOn = on;
        const fn = on ? power.powerOnNotificationFunction : power.powerOffNotificationFunction;
        if (fn) Promise.resolve(fn('default')).catch(() => {});
      }
    }
  };
}

function handler(device, actions, label) {
  device.addButtonHandler((name) => {
    const fn = actions[name];
    if (!fn) { log.warn('Unknown button %s on %s', name, label); return; }
    log.info('NEEO %s: %s', label, name);
    Promise.resolve().then(fn).catch((e) => log.error('%s %s failed: %s', label, name, e.message));
  });
}

/**
 * style 'lights': NEEO LIGHT type, listed with the remote's lights. The remote's light screen
 *                 only shows on/off and one slider, so this carries power + brightness only.
 * style 'color':  companion "<name> Color" device of the AV receiver type (as meta-hue does),
 *                 whose screen shows the color picker grid, a color preview and every slider.
 * style 'tile':   one media-player device with everything (kept for older setups).
 * In 'color' and 'tile', opening the device never changes the light (POWER ON/OFF do nothing).
 */
function buildLightDevice(e, ctx, style = 'lights') {
  const { st, svc } = common(ctx, e.entityId);
  const full = style !== 'lights';
  const label = style === 'color' ? `HA ${e.fullName} Color` : lightDeviceName(e);
  const isOn = () => st().state === 'on';
  const level = () => (isOn() ? pct((st().attributes.brightness || 255) / 2.55) : 0);
  const kelvinSpan = Math.max(1, e.maxK - e.minK);
  const warmth = () => {
    const k = st().attributes.color_temp_kelvin;
    return typeof k === 'number' ? pct(((k - e.minK) / kelvinSpan) * 100) : 0;
  };
  const hue = () => {
    const a = st().attributes;
    return COLOR_MODES.includes(a.color_mode) && Array.isArray(a.hs_color) ? Math.round(a.hs_color[0]) : 0;
  };

  const device = neeoapi.buildDevice(label)
    .setManufacturer('Home Assistant')
    .setType({ lights: 'LIGHT', color: 'AVRECEIVER', tile: 'MEDIAPLAYER' }[style] || 'LIGHT')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('light')
    .setDriverVersion(ctx.driverVersion)
    .addButtonGroup('Power')
    .addButtonGroup('Controlpad')
    .addButtonGroup('Volume');

  const actions = {
    'POWER ON': () => (full ? undefined : svc('light', 'turn_on')),
    'POWER OFF': () => (full ? undefined : svc('light', 'turn_off')),
    'LIGHT ON': () => svc('light', 'turn_on'),
    'LIGHT OFF': () => svc('light', 'turn_off'),
    'CURSOR ENTER': () => svc('light', 'toggle'),
    'MUTE TOGGLE': () => svc('light', 'toggle'),
  };
  device.addButton({ name: 'LIGHT ON', label: 'On' }).addButton({ name: 'LIGHT OFF', label: 'Off' });

  const watched = [];
  device.addSwitch({ name: 'power', label: 'Power' }, {
    getter: () => isOn(),
    setter: (_id, v) => svc('light', v === true || v === 'true' ? 'turn_on' : 'turn_off'),
  });
  watched.push({ component: 'power', value: isOn });

  if (e.hasBrightness !== false) {
    device.addSlider({ name: 'brightness', label: 'Brightness', range: [0, 100], unit: '%' }, {
      getter: level,
      setter: (_id, v) => (pct(v) === 0 ? svc('light', 'turn_off') : svc('light', 'turn_on', { brightness_pct: pct(v) })),
    });
    watched.push({ component: 'brightness', value: level });
    const brighter = () => svc('light', 'turn_on', { brightness_step_pct: STEP });
    const dimmer = () => svc('light', 'turn_on', { brightness_step_pct: -STEP });
    Object.assign(actions, { 'DIM UP': brighter, 'DIM DOWN': dimmer, 'CURSOR UP': brighter, 'CURSOR DOWN': dimmer, 'VOLUME UP': brighter, 'VOLUME DOWN': dimmer });
    device.addButton({ name: 'DIM DOWN', label: 'Dim −' }).addButton({ name: 'DIM UP', label: 'Bright +' });
  }

  if (style === 'color') {
    // An AV receiver needs at least one input; it does nothing.
    actions['INPUT COLOR'] = () => undefined;
    device.addButton({ name: 'INPUT COLOR', label: 'Color' });
  }

  if (full && (e.hasTemp || e.hasColor)) {
    const setWarmth = (w) => svc('light', 'turn_on', { color_temp_kelvin: Math.round(e.minK + (pct(w) / 100) * kelvinSpan) });
    device.addSlider({ name: 'warmth', label: 'Warm ↔ Cool', range: [0, 100], unit: '%' }, {
      getter: warmth,
      setter: (_id, v) => setWarmth(v),
    });
    watched.push({ component: 'warmth', value: warmth });
    actions['CURSOR LEFT'] = () => setWarmth(warmth() - STEP);
    actions['CURSOR RIGHT'] = () => setWarmth(warmth() + STEP);
  }

  if (full && e.hasColor) {
    device.addSlider({ name: 'hue', label: 'Color', range: [0, 360], unit: '°' }, {
      getter: hue,
      setter: (_id, v) => svc('light', 'turn_on', { hs_color: [Math.max(0, Math.min(360, Math.round(Number(v) || 0))), 100] }),
    });
    watched.push({ component: 'hue', value: hue });
  }
  if (full && (e.hasColor || e.hasTemp) && ctx.imageBase) {
    const choices = PALETTE.filter(([, , , data]) => (data.hs_color ? e.hasColor : true));
    // role ROOT: the device's main list, which the remote shows as its own slide.
    device.addDirectory({ name: 'colorpicker', label: 'Color Picker', role: 'ROOT' }, {
      getter: (_id, params) => {
        log.info('NEEO %s: color picker opened %j', label, params || {});
        const list = neeoapi.buildBrowseList({ title: 'Colors', totalMatchingItems: choices.length });
        for (let i = 0; i < choices.length; i += 2) {
          list.addListTiles(choices.slice(i, i + 2).map(([id, , hex]) => ({
            thumbnailUri: `${ctx.imageBase}/swatch/${hex}.png`,
            actionIdentifier: id,
          })));
        }
        return list;
      },
      action: (_id, params) => {
        log.info('NEEO %s: color picker action %j', label, params || {});
        const pick = choices.find(([id]) => id === (params && params.actionIdentifier));
        if (pick) {
          log.info('NEEO %s: color %s', label, pick[1]);
          return svc('light', 'turn_on', pick[3]);
        }
      },
    });
    // Large preview of the light's current color (dark when off)
    const statusUrl = () => {
      const a = st().attributes;
      const hex = isOn() && Array.isArray(a.rgb_color) ? toHex(a.rgb_color) : '333333';
      return `${ctx.imageBase}/swatch/${hex}.png?large`;
    };
    device.addImageUrl({ name: 'colorstatus', label: 'Color', size: 'large' }, () => statusUrl());
    watched.push({ component: 'colorstatus', value: statusUrl });
  }

  device.addPowerStateSensor({ getter: () => isOn() });
  handler(device, actions, label);
  const notify = wireNotifications(device, watched, null);
  hideFromNowActive(device, actions, label);
  return { device, notify, entityIds: [e.entityId], buttonCount: Object.keys(actions).length, label };
}

function buildShadeDevice(e, ctx) {
  const { st, svc } = common(ctx, e.entityId);
  const label = shadeDeviceName(e);
  const height = () => pct(st().attributes.current_position ?? (st().state === 'open' ? 100 : 0));
  const NUDGE = 10;
  const nudge = (d) => (e.hasPosition
    ? svc('cover', 'set_cover_position', { position: pct(height() + d) })
    : svc('cover', d > 0 ? 'open_cover' : 'close_cover'));
  const stop = () => (e.hasStop ? svc('cover', 'stop_cover') : undefined);

  const device = neeoapi.buildDevice(label)
    .setManufacturer('Home Assistant')
    .setType('MEDIAPLAYER')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('shade')
    .addAdditionalSearchToken('blind')
    .setDriverVersion(ctx.driverVersion)
    .addButtonGroup('Power')
    .addButtonGroup('Controlpad')
    .addButton({ name: 'SHADE OPEN', label: 'Open' })
    .addButton({ name: 'SHADE CLOSE', label: 'Close' });
  const actions = {
    'POWER ON': () => undefined, // opening the tile never moves the shade
    'POWER OFF': () => undefined,
    'SHADE OPEN': () => svc('cover', 'open_cover'),
    'SHADE CLOSE': () => svc('cover', 'close_cover'),
    'CURSOR UP': () => svc('cover', 'open_cover'),
    'CURSOR DOWN': () => svc('cover', 'close_cover'),
    'CURSOR ENTER': stop,
    'CURSOR RIGHT': () => nudge(NUDGE),
    'CURSOR LEFT': () => nudge(-NUDGE),
  };
  if (e.hasStop) { actions['SHADE STOP'] = stop; device.addButton({ name: 'SHADE STOP', label: 'Stop' }); }
  const watched = [];
  if (e.hasPosition) {
    // Reversed like the blinds pages: left = open, right = closed
    const closedPct = () => 100 - height();
    device.addSlider({ name: 'height', label: 'Closed', range: [0, 100], unit: '% closed' }, {
      getter: closedPct,
      setter: (_id, v) => svc('cover', 'set_cover_position', { position: pct(100 - Number(v)) }),
    });
    watched.push({ component: 'height', value: closedPct });
    for (const p of [25, 50, 75]) {
      actions[`SHADE ${p}`] = () => svc('cover', 'set_cover_position', { position: p });
      device.addButton({ name: `SHADE ${p}`, label: `${p}%` });
    }
  }
  handler(device, actions, label);
  const notify = wireNotifications(device, watched, null);
  hideFromNowActive(device, actions, label);
  return { device, notify, entityIds: [e.entityId], buttonCount: Object.keys(actions).length, label };
}

/**
 * A group of shades on one screen: one height slider per shade (shown as shortcuts),
 * Open All / Close All / Stop All, and the arrow keys move every shade in the group.
 * group: { name: 'Kevin Room Blinds', covers: [{ entityId, name }] }
 */
function buildBlindsGroupDevice(group, ctx) {
  const { ha, states } = ctx;
  const label = `HA ${group.name}`;
  const ids = group.covers.map((c) => c.entityId);
  // Top buttons / arrows: a separate "all" cover (e.g. a cover group) when given, else the sliders' shades
  const allIds = group.allCover ? [group.allCover] : ids;
  const st = (id) => states[id] || { state: 'unavailable', attributes: {} };
  const posOf = (id) => pct(st(id).attributes.current_position ?? (st(id).state === 'open' ? 100 : 0));
  const call = (service, target, data) => ha.callService('cover', service, { entity_id: target }, data)
    .catch((e) => log.error('cover.%s on %j failed: %s', service, target, e.message));
  const stopAll = () => {
    const stoppable = allIds.filter((id) => ((st(id).attributes.supported_features || 0) & 8));
    return stoppable.length ? call('stop_cover', stoppable) : undefined;
  };
  const nudgeAll = (d) => Promise.all(allIds.map((id) => call('set_cover_position', id, { position: pct(posOf(id) + d) })));

  const device = neeoapi.buildDevice(label)
    .setManufacturer('Home Assistant')
    .setType('MEDIAPLAYER')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('shade')
    .addAdditionalSearchToken('blinds')
    .setDriverVersion(ctx.driverVersion)
    .addButtonGroup('Power')
    .addButtonGroup('Controlpad')
    .addButton({ name: 'BLINDS OPEN', label: 'Open All' })
    .addButton({ name: 'BLINDS CLOSE', label: 'Close All' })
    .addButton({ name: 'BLINDS STOP', label: 'Stop All' })
    .addButton({ name: 'BLINDS 50', label: 'All 50%' });
  const actions = {
    'POWER ON': () => undefined, // opening the screen never moves the blinds
    'POWER OFF': () => undefined,
    'BLINDS OPEN': () => call('open_cover', allIds),
    'BLINDS CLOSE': () => call('close_cover', allIds),
    'BLINDS STOP': stopAll,
    'BLINDS 50': () => call('set_cover_position', allIds, { position: 50 }),
    'CURSOR UP': () => call('open_cover', allIds),
    'CURSOR DOWN': () => call('close_cover', allIds),
    'CURSOR ENTER': stopAll,
    'CURSOR RIGHT': () => nudgeAll(10),
    'CURSOR LEFT': () => nudgeAll(-10),
  };
  const watched = [];
  group.covers.forEach((c, i) => {
    const comp = `blind${i + 1}`;
    // Reversed: all the way left = open, all the way right = closed (value shown as % closed)
    const closed = () => 100 - posOf(c.entityId);
    device.addSlider({ name: comp, label: short(c.name), range: [0, 100], unit: '% closed' }, {
      getter: closed,
      setter: (_id, v) => call('set_cover_position', c.entityId, { position: pct(100 - Number(v)) }),
    });
    watched.push({ component: comp, value: closed });
    actions[`OPEN ${i + 1}`] = () => call('open_cover', c.entityId);
    actions[`CLOSE ${i + 1}`] = () => call('close_cover', c.entityId);
    device.addButton({ name: `OPEN ${i + 1}`, label: short(`${c.name} Open`) });
    device.addButton({ name: `CLOSE ${i + 1}`, label: short(`${c.name} Close`) });
  });
  handler(device, actions, label);
  const notify = wireNotifications(device, watched, null);
  hideFromNowActive(device, actions, label);
  return { device, notify, entityIds: ids.concat(group.allCover ? [group.allCover] : []), buttonCount: Object.keys(actions).length, label };
}

module.exports = { buildBlindsGroupDevice, buildLightDevice, buildShadeDevice, lightDeviceName, shadeDeviceName, short, PALETTE };
