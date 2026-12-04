'use strict';
// A real NEEO "TV" device whose buttons are piped through Home Assistant.
// Keys go to a remote entity (remote.send_command), power and inputs to media_player
// entities, so a recipe with this TV as its main device gets the remote's hard keys.
const neeoapi = require('neeo-sdk');
const log = require('./log');

// NEEO standard button name -> Samsung key (works with the built-in samsungtv remote entity)
const SAMSUNG_KEYS = {
  'VOLUME UP': 'KEY_VOLUP', 'VOLUME DOWN': 'KEY_VOLDOWN', 'MUTE TOGGLE': 'KEY_MUTE',
  'CHANNEL UP': 'KEY_CHUP', 'CHANNEL DOWN': 'KEY_CHDOWN',
  'CURSOR UP': 'KEY_UP', 'CURSOR DOWN': 'KEY_DOWN', 'CURSOR LEFT': 'KEY_LEFT', 'CURSOR RIGHT': 'KEY_RIGHT', 'CURSOR ENTER': 'KEY_ENTER',
  // The NEEO remote's hard menu key arrives as GUIDE, so it opens the TV's menu;
  // the real programme guide is the on-screen 'TV GUIDE' button.
  MENU: 'KEY_MENU', BACK: 'KEY_RETURN', HOME: 'KEY_HOME', GUIDE: 'KEY_MENU', 'TV GUIDE': 'KEY_GUIDE', INFO: 'KEY_INFO', EXIT: 'KEY_EXIT',
  PLAY: 'KEY_PLAY', PAUSE: 'KEY_PAUSE', STOP: 'KEY_STOP', REVERSE: 'KEY_REWIND', FORWARD: 'KEY_FF',
  'FUNCTION RED': 'KEY_RED', 'FUNCTION GREEN': 'KEY_GREEN', 'FUNCTION YELLOW': 'KEY_YELLOW', 'FUNCTION BLUE': 'KEY_CYAN',
};
for (let d = 0; d <= 9; d++) SAMSUNG_KEYS[`DIGIT ${d}`] = `KEY_${d}`;

// Bump when the TV button layout changes so the Brain refreshes the device.
const LAYOUT_VERSION = 3;

const ON_STATES = ['on', 'playing', 'paused', 'idle', 'buffering'];

// "hdmi1" -> "INPUT HDMI 1", "digital_tv"/"TV" -> "INPUT TV"
function inputName(source) {
  const s = String(source).toLowerCase().replace(/[_\s]+/g, ' ').trim();
  if (/^(digital )?tv$|^live tv$/.test(s)) return 'INPUT TV';
  const m = s.match(/^hdmi ?(\d+)$/);
  if (m) return `INPUT HDMI ${m[1]}`;
  return 'INPUT ' + s.toUpperCase().slice(0, 30);
}

// Default icon for a source from its name (Material Design Icons names).
function guessIcon(name) {
  const n = name.toLowerCase();
  const rules = [
    [/google|chromecast/, 'google'], [/apple ?tv|apple/, 'apple'], [/roku/, 'television-box'],
    [/fire ?tv|amazon/, 'amazon'], [/shield|nvidia/, 'nvidia'], [/plex/, 'plex'], [/netflix/, 'netflix'],
    [/mirror/, 'mirror'], [/dashboard/, 'monitor-dashboard'], [/cam|security|cctv/, 'cctv'],
    [/wall ?plate|hdmi/, 'video-input-hdmi'], [/xbox/, 'microsoft-xbox'], [/playstation|ps\d/, 'sony-playstation'],
    [/switch|nintendo/, 'nintendo-switch'], [/game|console/, 'gamepad-variant'], [/pc|computer|laptop/, 'laptop'],
    [/cable|sat|dvr|tivo/, 'set-top-box'], [/blu.?ray|dvd/, 'disc-player'], [/music|sonos|audio/, 'music'],
  ];
  const hit = rules.find(([re]) => re.test(n));
  return hit ? hit[1] : 'video-input-hdmi';
}

function parseMatrix(tv) {
  const outputs = String(tv.matrix_outputs || '').split(/[,\s]+/).map(Number).filter((n) => n > 0);
  const sources = String(tv.matrix_sources || '').split(/[;\n]+/).map((part) => {
    // "3=Magic Mirror" or "3=Magic Mirror|mdi:mirror"
    const m = part.trim().match(/^(\d+)\s*=\s*([^|]+?)\s*(?:\|\s*(?:mdi:)?([a-z0-9-]+))?$/);
    if (!m) return null;
    return { input: Number(m[1]), name: m[2].trim(), icon: m[3] || guessIcon(m[2]), button: `SOURCE ${m[1]}` };
  }).filter(Boolean);
  return {
    service: tv.matrix_service || 'pyscript.orei_set_route',
    outputs,
    sources: outputs.length ? sources : [],
  };
}

// "Label=domain.service:entity_id" entries separated by ';'. A bare "Label=script.x" or
// "Label=scene.x" runs that script/scene.
function parseExtras(tv) {
  return String(tv.extra_buttons || '').split(/[;\n]+/).map((part, i) => {
    const m = part.trim().match(/^([^=]+)=\s*([a-z_]+)\.([a-z0-9_]+)(?::\s*(\S+))?$/i);
    if (!m) return null;
    let [, label, domain, service, entity] = m;
    if (!entity && (domain === 'script' || domain === 'scene')) {
      entity = `${domain}.${service}`;
      service = 'turn_on';
    }
    return { label: label.trim(), domain, service, entity, button: `EXTRA ${i + 1}` };
  }).filter(Boolean);
}

function buildTvDevice(tv, ctx) {
  const { ha, states } = ctx;
  const st = (id) => (id && states[id]) || { state: 'unavailable', attributes: {} };
  const svc = (domain, service, entityId, data) =>
    ha.callService(domain, service, { entity_id: entityId }, data)
      .catch((e) => log.error('%s.%s on %s failed: %s', domain, service, entityId, e.message));
  // Send every key the moment it arrives. Home Assistant's Samsung integration pauses about
  // 1 s *after* each key before its call returns, so waiting for one call before sending the
  // next (or batching keys into one call) makes quick presses pile up behind each other.
  const key = (k) => svc('remote', 'send_command', tv.remote, { command: k });

  const actions = {};
  for (const [name, k] of Object.entries(SAMSUNG_KEYS)) actions[name] = () => key(k);

  actions['POWER ON'] = () => (tv.power_on
    ? svc(tv.power_on.split('.')[0], 'turn_on', tv.power_on)
    : key('KEY_POWERON'));
  actions['POWER OFF'] = () => (tv.power_off
    ? svc(tv.power_off.split('.')[0], 'turn_off', tv.power_off)
    : key('KEY_POWEROFF'));

  // Inputs: from the inputs entity's source list, else the TV/HDMI keys.
  const sources = (tv.inputs && st(tv.inputs).attributes.source_list) || [];
  const inputs = {};
  for (const src of sources) inputs[inputName(src)] = () => svc('media_player', 'select_source', tv.inputs, { source: src });
  if (!Object.keys(inputs).length) {
    inputs['INPUT TV'] = () => key('KEY_TV');
    inputs['INPUT HDMI'] = () => key('KEY_HDMI');
  }
  Object.assign(actions, inputs);

  // HDMI matrix sources for this TV (e.g. an OREI matrix driven by a pyscript action).
  // matrix_sources: "1=Google TV 1;2=Google TV 2"  matrix_outputs: "5,8"
  const matrix = parseMatrix(tv);
  for (const src of matrix.sources) {
    actions[src.button] = () => {
      const [domain, service] = matrix.service.split('.');
      log.info('TV %s: matrix input %d -> outputs %j (%s)', tv.name, src.input, matrix.outputs, src.name);
      return ha.callService(domain, service, undefined, { input_id: src.input, output_id: matrix.outputs })
        .catch((e) => log.error('%s failed: %s', matrix.service, e.message));
    };
  }

  if (tv.art_mode) {
    actions['ART MODE'] = () => (tv.art_mode.startsWith('script.')
      ? svc('script', 'turn_on', tv.art_mode)
      : svc('samsungtv_smart', 'set_art_mode', tv.art_mode));
  }

  // Extra shortcut buttons calling any HA action, e.g. power for a second TV fed by the matrix:
  // extra_buttons: "Frame 43 On=media_player.turn_on:media_player.x;Frame 43 Off=media_player.turn_off:media_player.x"
  const extras = parseExtras(tv);
  for (const ex of extras) {
    actions[ex.button] = () => {
      log.info('TV %s: extra button %s -> %s.%s %s', tv.name, ex.label, ex.domain, ex.service, ex.entity || '');
      return ha.callService(ex.domain, ex.service, ex.entity ? { entity_id: ex.entity } : undefined)
        .catch((e) => log.error('%s.%s failed: %s', ex.domain, ex.service, e.message));
    };
  }

  const device = neeoapi
    .buildDevice(`HA ${tv.name}`)
    .setManufacturer('Home Assistant')
    .setType('TV')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('samsung')
    .addAdditionalSearchToken('tv')
    .setDriverVersion(ctx.driverVersion);
  for (const g of ['Power', 'Volume', 'Channel Zapper', 'Controlpad', 'Menu and Back', 'Numpad', 'Transport', 'Transport Search', 'Color Buttons']) {
    device.addButtonGroup(g);
  }
  device.addButton({ name: 'HOME', label: 'Home' })
    .addButton({ name: 'GUIDE', label: 'Menu' })
    .addButton({ name: 'TV GUIDE', label: 'TV Guide' })
    .addButton({ name: 'INFO', label: 'Info' })
    .addButton({ name: 'EXIT', label: 'Exit' });
  for (const name of Object.keys(inputs)) device.addButton({ name, label: name.replace(/^INPUT /, '') });
  if (tv.art_mode) device.addButton({ name: 'ART MODE', label: 'Art Mode' });
  for (const src of matrix.sources) device.addButton({ name: src.button, label: src.name.slice(0, 24) });
  for (const ex of extras) device.addButton({ name: ex.button, label: ex.label.slice(0, 24) });
  if (matrix.sources.length) {
    // A list on its own page: add "Matrix Sources" as a shortcut and it opens the full source list.
    device.addDirectory({ name: 'matrixsources', label: 'Matrix Sources' }, {
      getter: () => {
        log.info('TV %s: matrix source list opened', tv.name);
        const list = neeoapi.buildBrowseList({ title: 'Matrix Sources', totalMatchingItems: matrix.sources.length });
        list.addListItems(matrix.sources.map((src) => ({
          title: src.name,
          label: `Input ${src.input}`,
          actionIdentifier: src.button,
          ...(ctx.imageBase ? { thumbnailUri: `${ctx.imageBase}/icon/${src.icon}.png` } : {}),
        })));
        return list;
      },
      action: (_id, params) => {
        const fn = actions[params && params.actionIdentifier];
        if (fn) return fn();
      },
    });
  }

  const stateEntity = tv.state || tv.power_on || tv.inputs;
  const isOn = () => ON_STATES.includes(st(stateEntity).state);
  if (stateEntity) device.addPowerStateSensor({ getter: () => isOn() });

  device.addButtonHandler((name) => {
    const fn = actions[name];
    if (!fn) { log.warn('Unknown TV button %s on %s', name, tv.name); return; }
    log.info('NEEO TV %s (%s)', name, tv.name);
    // Answer the Brain right away; Home Assistant finishes the job in the background.
    Promise.resolve().then(fn).catch((e) => log.error('TV %s %s failed: %s', tv.name, name, e.message));
  });

  let powerCallbacks = null;
  device.registerSubscriptionFunction((_update, optional) => { powerCallbacks = optional || null; });

  let lastOn = null;
  function notify() {
    if (!powerCallbacks || !stateEntity) return;
    const on = isOn();
    if (on === lastOn) return;
    lastOn = on;
    const fn = on ? powerCallbacks.powerOnNotificationFunction : powerCallbacks.powerOffNotificationFunction;
    if (fn) Promise.resolve(fn('default')).catch(() => {});
  }

  return { device, notify, entityIds: stateEntity ? [stateEntity] : [], buttonCount: Object.keys(actions).length };
}

module.exports = { buildTvDevice, inputName, SAMSUNG_KEYS, LAYOUT_VERSION, parseMatrix, guessIcon };
