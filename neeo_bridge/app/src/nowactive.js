'use strict';

// Keep a device's recipe out of the remote's "Now active" list.
//
// The Brain lists a recipe as active while it believes the recipe's main device is on: for
// devices without a power-state sensor it assumes "on" from the moment the recipe is opened.
// Here the device always reports "off", and shortly after each POWER ON (the recipe being
// opened) it tells the Brain again that it is off, so the recipe never shows as active.
// The page itself keeps working normally.
const log = require('./log');

const OFF_DELAY_MS = 1500;

function hideFromNowActive(device, actions, label) {
  const existing = (device.sensors || []).find((s) => s.param && s.param.name === 'powerstate');
  if (existing) existing.controller = { getter: () => false };
  else device.addPowerStateSensor({ getter: () => false });

  let power = null;
  const prev = device.subscriptionFunction;
  // registerSubscriptionFunction refuses a second registration, so wrap the existing one.
  device.subscriptionFunction = (update, optional) => {
    power = optional || null;
    if (prev) return prev(update, optional);
    return undefined;
  };

  const markOff = () => {
    const fn = power && power.powerOffNotificationFunction;
    if (fn) Promise.resolve(fn('default')).catch((e) => log.debug('%s: power off notify failed: %s', label, e.message));
  };
  const powerOn = actions['POWER ON'];
  actions['POWER ON'] = () => {
    setTimeout(markOff, OFF_DELAY_MS);
    return powerOn ? powerOn() : undefined;
  };
  const powerOff = actions['POWER OFF'];
  actions['POWER OFF'] = () => {
    markOff();
    return powerOff ? powerOff() : undefined;
  };
}

module.exports = { hideFromNowActive };
