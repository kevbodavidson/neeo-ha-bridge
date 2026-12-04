'use strict';

// A thermostat page for the NEEO: target temperature slider(s), mode buttons, current
// temperature / humidity readouts, and the hard keys nudge the set point.
const neeoapi = require('neeo-sdk');
const log = require('./log');
const { hideFromNowActive } = require('./nowactive');

const MODE_LABELS = { off: 'Off', heat: 'Heat', cool: 'Cool', heat_cool: 'Heat/Cool', auto: 'Auto', dry: 'Dry', fan_only: 'Fan' };
const HVAC_ACTION = { heating: 'Heating', cooling: 'Cooling', idle: 'Idle', off: 'Off', drying: 'Drying', fan: 'Fan' };

/**
 * cfg: { name, climate, humidity?, icon? }
 */
function buildThermostatDevice(cfg, ctx) {
  const { ha, states } = ctx;
  const label = `HA ${cfg.name}`;
  const st = (id) => (id && states[id]) || { state: 'unavailable', attributes: {} };
  const a = () => st(cfg.climate).attributes;
  const unit = () => a().temperature_unit || '°';
  const min = Math.floor(Number(a().min_temp) || 50);
  const max = Math.ceil(Number(a().max_temp) || 90);
  const clamp = (v) => Math.max(min, Math.min(max, Math.round(Number(v))));
  const svc = (service, data) => ha.callService('climate', service, { entity_id: cfg.climate }, data)
    .catch((e) => log.error('climate.%s on %s failed: %s', service, cfg.climate, e.message));
  const mode = () => st(cfg.climate).state;
  const modes = (a().hvac_modes || ['off', 'heat', 'cool']).filter((m) => MODE_LABELS[m]);
  const hasRange = modes.includes('heat_cool') || modes.includes('auto');

  const target = () => {
    const t = a().temperature;
    if (t != null) return clamp(t);
    if (a().target_temp_low != null && a().target_temp_high != null) return clamp((a().target_temp_low + a().target_temp_high) / 2);
    return clamp(a().current_temperature ?? 70);
  };
  const low = () => clamp(a().target_temp_low ?? target() - 2);
  const high = () => clamp(a().target_temp_high ?? target() + 2);
  const fmt = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? '--' : `${Math.round(Number(v))}${unit()}`);

  // Set point changes: single target in heat/cool, the pair in heat_cool.
  const setTarget = (v) => {
    if (a().temperature == null && a().target_temp_low != null) {
      const d = clamp(v) - target();
      return svc('set_temperature', { target_temp_low: clamp(low() + d), target_temp_high: clamp(high() + d) });
    }
    return svc('set_temperature', { temperature: clamp(v) });
  };
  const nudge = (d) => setTarget(target() + d);

  const nowText = () => {
    const parts = [fmt(a().current_temperature)];
    const hum = cfg.humidity ? st(cfg.humidity).state : a().current_humidity;
    if (hum != null && hum !== 'unavailable' && hum !== 'unknown') parts.push(`${Math.round(Number(hum))}% humidity`);
    return parts.join(' · ');
  };
  const statusText = () => {
    const m = mode();
    if (m === 'unavailable') return 'Unavailable';
    if (m === 'off') return 'Off';
    const action = HVAC_ACTION[a().hvac_action] || MODE_LABELS[m] || m;
    const set = a().temperature != null ? fmt(a().temperature) : `${fmt(a().target_temp_low)}–${fmt(a().target_temp_high)}`;
    return `${action} · set to ${set}`;
  };

  const device = neeoapi.buildDevice(label)
    .setManufacturer('Home Assistant')
    .setType('MEDIAPLAYER')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('thermostat')
    .addAdditionalSearchToken('climate')
    .setDriverVersion(ctx.driverVersion)
    .addButtonGroup('Power')
    .addButtonGroup('Controlpad')
    .addButtonGroup('Volume');
  // The SDK only offers two custom icons; the Brain/remote know a thermometer under "clima".
  device.icon = cfg.icon || 'clima';

  const actions = {
    'POWER ON': () => undefined, // opening the page never changes the thermostat
    'POWER OFF': () => undefined,
    'CURSOR UP': () => nudge(1),
    'CURSOR DOWN': () => nudge(-1),
    'VOLUME UP': () => nudge(1),
    'VOLUME DOWN': () => nudge(-1),
    'CURSOR RIGHT': () => nudge(1),
    'CURSOR LEFT': () => nudge(-1),
    'CURSOR ENTER': () => undefined,
    'MUTE TOGGLE': () => undefined,
    'TEMP UP': () => nudge(1),
    'TEMP DOWN': () => nudge(-1),
  };
  device.addButton({ name: 'TEMP DOWN', label: 'Temp −' }).addButton({ name: 'TEMP UP', label: 'Temp +' });
  for (const m of modes) {
    const btn = `MODE ${m.toUpperCase()}`;
    actions[btn] = () => svc('set_hvac_mode', { hvac_mode: m });
    device.addButton({ name: btn, label: MODE_LABELS[m] });
  }

  const watched = [];
  const unitLabel = unit().replace('°', '') ? unit() : '°';
  device.addSlider({ name: 'target', label: 'Set to', range: [min, max], unit: unitLabel }, {
    getter: target,
    setter: (_id, v) => setTarget(v),
  });
  watched.push({ component: 'target', value: target });
  if (hasRange) {
    device.addSlider({ name: 'heatto', label: 'Heat/Cool: heat to', range: [min, max], unit: unitLabel }, {
      getter: low,
      setter: (_id, v) => svc('set_temperature', { target_temp_low: clamp(v), target_temp_high: Math.max(clamp(v) + 2, high()) }),
    });
    device.addSlider({ name: 'coolto', label: 'Heat/Cool: cool to', range: [min, max], unit: unitLabel }, {
      getter: high,
      setter: (_id, v) => svc('set_temperature', { target_temp_high: clamp(v), target_temp_low: Math.min(clamp(v) - 2, low()) }),
    });
    watched.push({ component: 'heatto', value: low }, { component: 'coolto', value: high });
  }
  device.addTextLabel({ name: 'now', label: 'Inside', isLabelVisible: true }, nowText);
  device.addTextLabel({ name: 'status', label: 'Status', isLabelVisible: true }, statusText);
  watched.push({ component: 'now', value: nowText }, { component: 'status', value: statusText });

  device.addButtonHandler((name) => {
    const fn = actions[name];
    if (!fn) { log.warn('Unknown button %s on %s', name, label); return; }
    log.info('NEEO %s: %s', label, name);
    Promise.resolve().then(fn).catch((e) => log.error('%s %s failed: %s', label, name, e.message));
  });

  let sendUpdate = null;
  device.registerSubscriptionFunction((update) => { sendUpdate = update; });
  hideFromNowActive(device, actions, label);
  const last = {};
  const notify = () => {
    if (!sendUpdate) return;
    for (const { component, value } of watched) {
      const v = value();
      if (last[component] === v) continue;
      last[component] = v;
      Promise.resolve(sendUpdate({ uniqueDeviceId: 'default', component: `${component.toUpperCase()}_SENSOR`, value: v })).catch(() => {});
    }
  };
  const entityIds = [cfg.climate].concat(cfg.humidity ? [cfg.humidity] : []);
  return { device, notify, entityIds, buttonCount: Object.keys(actions).length, label };
}

module.exports = { buildThermostatDevice };
