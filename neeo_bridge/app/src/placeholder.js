'use strict';

// "HA Placeholder Display": a TV-type device that does nothing. The Brain asks which TV,
// projector or audio system belongs to every media-player recipe; in a room whose screen is
// itself a media-player device (a player-style TV) there is none, so pick this one there.
const neeoapi = require('neeo-sdk');
const log = require('./log');
const { hideFromNowActive } = require('./nowactive');

function buildPlaceholderDisplay(ctx) {
  const label = 'HA Placeholder Display';
  const device = neeoapi.buildDevice(label)
    .setManufacturer('Home Assistant')
    .setType('TV')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('placeholder')
    .addAdditionalSearchToken('display')
    .setDriverVersion(ctx.driverVersion)
    .addButtonGroup('Power')
    .addButton({ name: 'INPUT TV', label: 'Input' }); // a TV device needs at least one input
  const actions = { 'POWER ON': () => undefined, 'POWER OFF': () => undefined, 'INPUT TV': () => undefined };
  device.addButtonHandler((name) => { log.debug('%s: %s (does nothing)', label, name); const fn = actions[name]; if (fn) fn(); });
  device.registerSubscriptionFunction(() => {});
  hideFromNowActive(device, actions, label);
  return { device, notify: () => {}, entityIds: [], buttonCount: 3, label };
}

module.exports = { buildPlaceholderDisplay };
