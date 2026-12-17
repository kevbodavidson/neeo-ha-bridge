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

// NEEO button -> Android / Google TV key (Android TV Remote integration's remote entity)
const ANDROID_KEYS = {
  'VOLUME UP': 'VOLUME_UP', 'VOLUME DOWN': 'VOLUME_DOWN', 'MUTE TOGGLE': 'VOLUME_MUTE',
  'CHANNEL UP': 'CHANNEL_UP', 'CHANNEL DOWN': 'CHANNEL_DOWN',
  'CURSOR UP': 'DPAD_UP', 'CURSOR DOWN': 'DPAD_DOWN', 'CURSOR LEFT': 'DPAD_LEFT', 'CURSOR RIGHT': 'DPAD_RIGHT', 'CURSOR ENTER': 'DPAD_CENTER',
  // The hard menu key arrives as GUIDE: open Google TV settings.
  MENU: 'MENU', BACK: 'BACK', HOME: 'HOME', GUIDE: 'SETTINGS', 'TV GUIDE': 'GUIDE', INFO: 'INFO', EXIT: 'HOME',
  // The remote's play/pause key: toggle, whatever it reports itself as.
  PLAY: 'MEDIA_PLAY_PAUSE', PAUSE: 'MEDIA_PLAY_PAUSE', STOP: 'MEDIA_STOP', REVERSE: 'MEDIA_REWIND', FORWARD: 'MEDIA_FAST_FORWARD',
  PREVIOUS: 'MEDIA_PREVIOUS', NEXT: 'MEDIA_NEXT',
  'FUNCTION RED': 'PROG_RED', 'FUNCTION GREEN': 'PROG_GREEN', 'FUNCTION YELLOW': 'PROG_YELLOW', 'FUNCTION BLUE': 'PROG_BLUE',
};
for (let d = 0; d <= 9; d++) ANDROID_KEYS[`DIGIT ${d}`] = String(d);

// NEEO button -> key for the Android TV (ADB) integration's androidtv.adb_command
const ADB_KEYS = {
  'VOLUME UP': 'VOLUME_UP', 'VOLUME DOWN': 'VOLUME_DOWN', 'MUTE TOGGLE': 'MUTE',
  'CURSOR UP': 'UP', 'CURSOR DOWN': 'DOWN', 'CURSOR LEFT': 'LEFT', 'CURSOR RIGHT': 'RIGHT', 'CURSOR ENTER': 'CENTER',
  MENU: 'MENU', BACK: 'BACK', HOME: 'HOME', GUIDE: 'MENU', 'TV GUIDE': 'SETTINGS', INFO: 'SETTINGS', EXIT: 'HOME',
  PLAY: 'PLAY_PAUSE', PAUSE: 'PLAY_PAUSE', STOP: 'STOP', REVERSE: 'REWIND', FORWARD: 'FAST_FORWARD',
  PREVIOUS: 'PREVIOUS', NEXT: 'NEXT',
  'FUNCTION RED': 'RED', 'FUNCTION GREEN': 'GREEN', 'FUNCTION YELLOW': 'YELLOW', 'FUNCTION BLUE': 'BLUE',
};
for (let d = 0; d <= 9; d++) ADB_KEYS[`DIGIT ${d}`] = String(d);

const list = (v) => String(v || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);

// Bump when the TV button layout changes so the Brain refreshes the device.
const LAYOUT_VERSION = 6;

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
    [/matrix/, 'video-switch'], [/mirror/, 'mirror'], [/dashboard/, 'monitor-dashboard'], [/cam|security|cctv/, 'cctv'],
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

function parseCompanion(tv) {
  if (!tv.companion) return null;
  const [name, power, art] = String(tv.companion).split('|').map((x) => x.trim());
  if (!name || !power || !power.includes('.')) return null;
  return { name, power, art: art && art.includes('.') ? art : null, artLabel: (tv.companion_art_label || `${name.split(' ')[0]} Art`).slice(0, 24) };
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
  const adb = /adb/i.test(tv.key_style || '');
  // Keys: remote.send_command on a remote entity, or androidtv.adb_command on an ADB media_player
  const key = adb
    ? (k) => ha.callService('androidtv', 'adb_command', { entity_id: tv.remote }, { command: k })
      .catch((e) => log.error('androidtv.adb_command %s on %s failed: %s', k, tv.remote, e.message))
    : (k) => svc('remote', 'send_command', tv.remote, { command: k });

  const android = !adb && /android|google/i.test(tv.key_style || '');
  const player = /player|media/i.test(tv.device_style || '');
  const hideActive = tv.now_active === false;
  const keymap = adb ? ADB_KEYS : android ? ANDROID_KEYS : SAMSUNG_KEYS;
  const actions = {};
  for (const [name, k] of Object.entries(keymap)) actions[name] = () => key(k);

  // Volume on another device (e.g. an AV receiver's media_player)
  if (tv.volume) {
    // Step with volume_up/down when the player supports it, else (or when volume_step is set)
    // with volume_set. The level is tracked here so quick presses add up before HA reports back.
    const VOLUME_STEP_FEATURE = 1024;
    const useSet = !!tv.volume_step || !((st(tv.volume).attributes.supported_features || 0) & VOLUME_STEP_FEATURE);
    const step = Number(tv.volume_step) > 0 ? Number(tv.volume_step) : 0.02;
    let level = null;
    let levelAt = 0;
    const nudgeVolume = (dir) => {
      const reported = Number(st(tv.volume).attributes.volume_level);
      if (level === null || Date.now() - levelAt > 3000) level = Number.isFinite(reported) ? reported : 0.3;
      level = Math.max(0, Math.min(1, Math.round((level + dir * step) * 100) / 100));
      levelAt = Date.now();
      return svc('media_player', 'volume_set', tv.volume, { volume_level: level });
    };
    actions['VOLUME UP'] = () => (useSet ? nudgeVolume(1) : svc('media_player', 'volume_up', tv.volume));
    actions['VOLUME DOWN'] = () => (useSet ? nudgeVolume(-1) : svc('media_player', 'volume_down', tv.volume));
    actions['MUTE TOGGLE'] = () => svc('media_player', 'volume_mute', tv.volume, { is_volume_muted: !st(tv.volume).attributes.is_volume_muted });
  }

  // Everything else that turns on and off with the TV (receiver, streamer...)
  const together = list(tv.power_extra);
  const powerAll = (service, main) => Promise.all([main()].concat(together.map((id) => svc(id.split('.')[0], service, id))));
  // Steps: number = pause (ms), source:X = select that source on the TV, route:N = matrix input N
  // to this TV's matrix outputs, anything else = a key on the key remote.
  const runSteps = async (steps) => {
    for (const step of steps) {
      if (/^\d+$/.test(step)) await new Promise((r) => setTimeout(r, Number(step)));
      else if (/^source:/i.test(step)) await svc('media_player', 'select_source', tv.inputs || tv.power_on, { source: step.slice(7).trim() });
      else if (/^route:\d+$/i.test(step)) {
        const [domain, service] = matrix.service.split('.');
        await ha.callService(domain, service, undefined, { input_id: Number(step.slice(6)), output_id: matrix.outputs })
          .catch((e) => log.error('%s failed: %s', matrix.service, e.message));
      } else await key(step);
    }
  };
  // power_on_steps: what to do once the TV is turning on, e.g. "4000,source:HDMI 1,route:1"
  const onSteps = String(tv.power_on_steps || '').split(',').map((x) => x.trim()).filter(Boolean);
  actions['POWER ON'] = () => powerAll('turn_on', () => (tv.power_on
    ? svc(tv.power_on.split('.')[0], 'turn_on', tv.power_on)
    : key(adb || android ? 'POWER' : 'KEY_POWERON'))).then((r) => {
    if (onSteps.length) runSteps(onSteps).catch((e) => log.error('TV %s power-on steps failed: %s', tv.name, e.message));
    return r;
  });
  actions['POWER OFF'] = () => powerAll('turn_off', () => (tv.power_off
    ? svc(tv.power_off.split('.')[0], 'turn_off', tv.power_off)
    : key(adb || android ? 'POWER' : 'KEY_POWEROFF')));

  // Inputs: from the inputs entity's source list, else the TV/HDMI keys.
  // input_list limits (and orders) the sources shown, e.g. "Living Room TV, TV Audio, Game"
  const wanted = list(tv.input_list).map((x) => x.toLowerCase());
  let sources = (tv.inputs && st(tv.inputs).attributes.source_list) || [];
  if (wanted.length) sources = wanted.map((w) => sources.find((x) => String(x).toLowerCase() === w)).filter(Boolean);
  const inputs = {};
  const inputLabels = {};
  for (const src of sources) {
    const n = inputName(src);
    inputs[n] = () => svc('media_player', 'select_source', tv.inputs, { source: src });
    inputLabels[n] = /^INPUT (TV|HDMI \d+)$/.test(n) ? n.replace(/^INPUT /, '') : String(src).slice(0, 24);
  }
  // Samsung: keep HDMI 1-3 buttons even when the integration's source list leaves one out
  // (SamsungTV Smart lists only "HDMI 1/HDMI 2" on some Frames); the missing ones use the TV's key.
  if (!adb && !android && tv.inputs && Object.keys(inputs).length) {
    for (const n of [1, 2, 3]) {
      const name = `INPUT HDMI ${n}`;
      if (!inputs[name]) { inputs[name] = () => key(`KEY_HDMI${n}`); inputLabels[name] = `HDMI ${n}`; }
    }
  }
  if (!Object.keys(inputs).length) {
    if (adb || android) {
      // A NEEO TV needs at least one input button; the streamer's own input key.
      inputs['INPUT TV'] = () => (adb ? key('INPUT') : undefined);
    } else {
      inputs['INPUT TV'] = () => key('KEY_TV');
      inputs['INPUT HDMI'] = () => key('KEY_HDMI');
    }
  }
  // input_keys: a step sequence for an input the TV won't switch to directly, e.g.
  // "HDMI 4=source:HDMI 1,2500,KEY_SOURCE,1500,KEY_RIGHT,450,KEY_RIGHT,450,KEY_RIGHT,750,KEY_ENTER"
  // (number = pause in ms, source:X = select that source through HA, anything else = a key)
  for (const part of String(tv.input_keys || '').split(/;|\n/)) {
    const m = part.match(/^\s*([^=]+?)\s*=\s*(.+)$/);
    if (!m) continue;
    const n = inputName(m[1]);
    const steps = m[2].split(',').map((x) => x.trim()).filter(Boolean);
    inputs[n] = () => { log.info('TV %s: %s via %d steps', tv.name, n, steps.length); return runSteps(steps); };
    if (!inputLabels[n]) inputLabels[n] = n.replace(/^INPUT /, '');
  }

  // input_names: rename / hide / order inputs, e.g. "HDMI 1=Matrix;HDMI 2=Google Streamer;TV=-"
  // The list then shows the new name with the input under it ("Matrix" / "HDMI 1"); "-" hides an input.
  const inputSub = {};
  const inputIcons = {};
  if (tv.input_names) {
    const order = [];
    for (const part of String(tv.input_names).split(/[;\n]+/)) {
      const m = part.match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      const n = inputName(m[1]);
      // Samsung: an HDMI port the source list doesn't show (e.g. HDMI 4) works through the TV's own key
      const hdmi = n.match(/^INPUT HDMI (\d+)$/);
      if (!inputs[n] && hdmi && !adb && !android && !(m[2] === '-' || m[2] === '')) {
        inputs[n] = () => key(`KEY_HDMI${hdmi[1]}`);
        inputLabels[n] = `HDMI ${hdmi[1]}`;
      }
      if (!inputs[n]) continue;
      if (m[2] === '-' || m[2] === '') {
        if (player || Object.keys(inputs).length > 1) { delete inputs[n]; delete inputLabels[n]; }
        continue;
      }
      inputSub[n] = inputLabels[n] || n.replace(/^INPUT /, '');
      inputLabels[n] = m[2].slice(0, 24);
      inputIcons[n] = guessIcon(m[2]);
      order.push(n);
    }
    const reordered = {};
    for (const n of order.concat(Object.keys(inputs))) if (inputs[n] && !reordered[n]) reordered[n] = inputs[n];
    for (const k of Object.keys(inputs)) delete inputs[k];
    Object.assign(inputs, reordered);
  }
  Object.assign(actions, inputs);

  // HDMI matrix sources for this TV (e.g. an OREI matrix driven by a pyscript action).
  // matrix_sources: "1=Google TV 1;2=Google TV 2"  matrix_outputs: "5,8"
  const matrix = parseMatrix(tv);
  let lastMatrix = null; // the matrix source picked last, for Now Playing
  for (const src of matrix.sources) {
    actions[src.button] = () => {
      const [domain, service] = matrix.service.split('.');
      log.info('TV %s: matrix input %d -> outputs %j (%s)', tv.name, src.input, matrix.outputs, src.name);
      lastMatrix = src;
      return ha.callService(domain, service, undefined, { input_id: src.input, output_id: matrix.outputs })
        .catch((e) => log.error('%s failed: %s', matrix.service, e.message));
    };
  }

  if (tv.art_mode) {
    // script.x -> run it; switch.x / input_boolean.x -> turn it on; media_player.x -> samsungtv_smart.set_art_mode
    actions['ART MODE'] = () => {
      const domain = tv.art_mode.split('.')[0];
      if (domain === 'script') return svc('script', 'turn_on', tv.art_mode);
      if (domain === 'switch' || domain === 'input_boolean') return svc(domain, 'turn_on', tv.art_mode);
      return svc('samsungtv_smart', 'set_art_mode', tv.art_mode);
    };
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
    // device_style "player": a media player with a player widget, so TV Actions is its own slide
    .setType(player ? 'MEDIAPLAYER' : 'TV')
    .addAdditionalSearchToken('home assistant')
    .addAdditionalSearchToken('samsung')
    .addAdditionalSearchToken('tv')
    .setDriverVersion(ctx.driverVersion);
  // Keep the TV icon even as a media player (the SDK only offers two custom icons; the remote knows "tv").
  if (player) device.icon = 'tv';
  // The player widget brings its own volume and play/pause buttons; don't add those twice.
  const groups = player
    ? ['Power', 'Channel Zapper', 'Controlpad', 'Menu and Back', 'Numpad', 'Transport Search', 'Color Buttons']
    : ['Power', 'Volume', 'Channel Zapper', 'Controlpad', 'Menu and Back', 'Numpad', 'Transport', 'Transport Search', 'Color Buttons'];
  for (const g of groups) device.addButtonGroup(g);
  if (player) device.addButton({ name: 'STOP', label: 'Stop' });
  if (adb || android) device.addButtonGroup('Transport Scan');
  device.addButton({ name: 'HOME', label: 'Home' })
    .addButton({ name: 'GUIDE', label: 'Menu' })
    .addButton({ name: 'TV GUIDE', label: 'TV Guide' })
    .addButton({ name: 'INFO', label: 'Info' })
    .addButton({ name: 'EXIT', label: 'Exit' });
  for (const name of Object.keys(inputs)) device.addButton({ name, label: inputLabels[name] || name.replace(/^INPUT /, '') });
  if (tv.art_mode) device.addButton({ name: 'ART MODE', label: (tv.art_label || 'Art Mode').slice(0, 24) });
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

  // "TV Actions": one big list (full-width rows with text) instead of many small shortcut buttons.
  const icon = (name) => (ctx.imageBase ? { thumbnailUri: `${ctx.imageBase}/icon/${name}.png` } : {});
  const inputIcon = (name) => (/HDMI/.test(name) ? 'video-input-hdmi' : name === 'INPUT TV' ? 'television-classic' : 'import');
  const extraIcon = (label) => (/art/i.test(label) ? 'palette' : /off/i.test(label) ? 'power-off' : /on\b/i.test(label) ? 'power' : 'gesture-tap');
  const actionsList = {
    getter: () => {
      log.info('TV %s: actions list opened', tv.name);
      const on = stateEntity ? isOn() : null;
      const rows = [];
      // list_headers: false -> one plain list without section titles
      const section = (title) => { if (tv.list_headers !== false) rows.push({ header: title }); };
      const inputNames = Object.keys(inputs);
      if (inputNames.length) {
        section('Inputs');
        for (const n of inputNames) {
          rows.push({ title: inputLabels[n] || n.replace(/^INPUT /, ''), label: inputSub[n] || 'TV input', actionIdentifier: n, ...icon(inputIcons[n] || inputIcon(n)) });
        }
      }
      // list_matrix: false keeps the matrix sources out of this list (they stay on the Matrix Sources shortcut)
      if (matrix.sources.length && tv.list_matrix !== false) {
        section('Matrix sources');
        for (const src of matrix.sources) rows.push({ title: src.name, label: `Matrix input ${src.input}`, actionIdentifier: src.button, ...icon(src.icon) });
      }
      if (actions['ART MODE'] || extras.length) {
        section(extras.length ? 'Art Mode & other TVs' : 'Art Mode');
        if (actions['ART MODE']) rows.push({ title: 'Art Mode', label: `Show art on ${tv.name}`, actionIdentifier: 'ART MODE', ...icon('palette') });
        for (const ex of extras) rows.push({ title: ex.label, label: 'Tap to run', actionIdentifier: ex.button, ...icon(extraIcon(ex.label)) });
      }
      // Power last
      section(`Power${on === null ? '' : on ? ' · TV is on' : ' · TV is off'}`);
      rows.push({ title: 'Turn on', label: on ? 'Already on' : 'Tap to turn on', actionIdentifier: 'POWER ON', ...icon('power') });
      rows.push({ title: 'Turn off', label: on === false ? 'Already off' : 'Tap to turn off', actionIdentifier: 'POWER OFF', ...icon('power-off') });
      const items = rows.filter((r) => !r.header);
      const list = neeoapi.buildBrowseList({ title: `${tv.name}`, totalMatchingItems: items.length });
      for (const r of rows) {
        if (r.header) list.addListHeader(r.header);
        else list.addListItem(r);
      }
      return list;
    },
    action: (_id, params) => {
      const id = params && params.actionIdentifier;
      const fn = actions[id];
      if (!fn) { log.warn('TV %s: unknown list action %s', tv.name, id); return undefined; }
      log.info('NEEO TV %s (%s, from list)', id, tv.name);
      // Answer the Brain right away; slow actions (key sequences) keep running in the background.
      Promise.resolve().then(fn).catch((e) => log.error('TV %s %s failed: %s', tv.name, id, e.message));
      return Promise.resolve(true);
    },
  };

  // ---- Now Playing (player style): from Home Assistant ----
  // now_playing: media players to show, first one playing wins (e.g. the streamers feeding this TV).
  const nowIds = list(tv.now_playing);
  const volEntity = tv.volume || stateEntity;
  const nowEntity = () => {
    const ok = (id, states) => states.includes(st(id).state);
    return nowIds.find((id) => ok(id, ['playing'])) || nowIds.find((id) => ok(id, ['paused', 'buffering']))
      || nowIds.find((id) => ok(id, ['on', 'idle']) && st(id).attributes.media_title) || null;
  };
  const tvSource = () => st(stateEntity).attributes.source || '';
  const np = {
    title: () => {
      const e = nowEntity();
      if (e) { const a = st(e).attributes; return a.media_title || a.app_name || a.friendly_name || tv.name; }
      if (stateEntity && !isOn()) return `${tv.name} is off`;
      return (lastMatrix && lastMatrix.name) || tvSource() || tv.name;
    },
    description: () => {
      const e = nowEntity();
      if (e) { const a = st(e).attributes; return [a.media_artist || a.media_series_title || a.media_album_name || a.app_name, a.friendly_name].filter(Boolean).join(' · '); }
      if (stateEntity && !isOn()) return 'Tap Turn on in TV Actions';
      return [tv.name, lastMatrix ? 'Matrix' : tvSource()].filter(Boolean).join(' · ');
    },
    art: () => {
      const e = nowEntity();
      const pic = e && st(e).attributes.entity_picture;
      if (!ctx.imageBase) return '';
      if (pic) return ctx.imageBase + require('./images').artPath(pic);
      return `${ctx.imageBase}/icon/${(lastMatrix && lastMatrix.icon) || 'television'}.png`;
    },
    playing: () => { const e = nowEntity(); return !!e && st(e).state === 'playing'; },
    muted: () => !!st(volEntity).attributes.is_volume_muted,
    volume: () => { const v = Number(st(volEntity).attributes.volume_level); return Number.isFinite(v) ? Math.round(v * 100) : 0; },
  };
  if (player) {
    const playPause = (want) => {
      const e = nowEntity();
      if (e) return svc('media_player', want ? 'media_play' : 'media_pause', e);
      return actions[want ? 'PLAY' : 'PAUSE'] ? actions[want ? 'PLAY' : 'PAUSE']() : undefined;
    };
    actions['PLAY TOGGLE'] = () => playPause(!np.playing());
    actions['NEXT TRACK'] = () => { const e = nowEntity(); return e ? svc('media_player', 'media_next_track', e) : (actions.NEXT || actions.FORWARD || (() => undefined))(); };
    actions['PREVIOUS TRACK'] = () => { const e = nowEntity(); return e ? svc('media_player', 'media_previous_track', e) : (actions.PREVIOUS || actions.REVERSE || (() => undefined))(); };
    for (const n of ['SHUFFLE TOGGLE', 'REPEAT TOGGLE', 'CLEAR QUEUE']) actions[n] = () => undefined;
    device.addPlayerWidget({
      rootDirectory: { name: 'tvactions', label: (tv.actions_label || 'TV Actions').slice(0, 24), controller: actionsList },
      volumeController: {
        getter: () => np.volume(),
        setter: (_id, v) => svc('media_player', 'volume_set', volEntity, { volume_level: Math.max(0, Math.min(1, Number(v) / 100)) }),
      },
      coverArtController: { getter: () => np.art() },
      titleController: { getter: () => np.title() },
      descriptionController: { getter: () => np.description() },
      playingController: { getter: () => np.playing(), setter: (_id, v) => playPause(v === true || v === 'true') },
      muteController: {
        getter: () => np.muted(),
        setter: (_id, v) => svc('media_player', 'volume_mute', volEntity, { is_volume_muted: v === true || v === 'true' }),
      },
      shuffleController: { getter: () => false, setter: () => undefined },
      repeatController: { getter: () => false, setter: () => undefined },
    });
  } else {
    device.addDirectory({ name: 'tvactions', label: (tv.actions_label || 'TV Actions').slice(0, 24), role: 'ROOT' }, actionsList);
  }

  // companion: a second TV fed by the same matrix, with its own list and art button on this device.
  // "43 Frame|media_player.43_frame_tv|switch.frame_tvs_43_frame_tv_art_mode"
  const comp = parseCompanion(tv);
  if (comp) {
    const cOn = () => ON_STATES.includes(st(comp.power).state);
    actions['COMPANION ON'] = () => svc(comp.power.split('.')[0], 'turn_on', comp.power);
    actions['COMPANION OFF'] = () => svc(comp.power.split('.')[0], 'turn_off', comp.power);
    if (comp.art) {
      actions['COMPANION ART'] = () => {
        const d = comp.art.split('.')[0];
        if (d === 'script') return svc('script', 'turn_on', comp.art);
        if (d === 'switch' || d === 'input_boolean') return svc(d, 'turn_on', comp.art);
        return svc('samsungtv_smart', 'set_art_mode', comp.art);
      };
      device.addButton({ name: 'COMPANION ART', label: comp.artLabel });
    }
    // companion_matrix_outputs: "6" -> the companion list's matrix sources go only to these outputs
    const compOutputs = String(tv.companion_matrix_outputs || '').split(/[,;\s]+/).map(Number).filter((n) => n > 0);
    const compOut = compOutputs.length ? compOutputs : null;
    if (compOut) {
      for (const src of matrix.sources) {
        actions[`COMPANION SOURCE ${src.input}`] = () => {
          const [domain, service] = matrix.service.split('.');
          log.info('TV %s: %s matrix input %d -> outputs %j (%s)', tv.name, comp.name, src.input, compOut, src.name);
          return ha.callService(domain, service, undefined, { input_id: src.input, output_id: compOut })
            .catch((e) => log.error('%s failed: %s', matrix.service, e.message));
        };
      }
    }
    // companion_inputs: "HDMI 1;HDMI 2" -> select_source on the companion's media player
    const compInputs = list(tv.companion_inputs).map((src, i) => ({ src, button: `COMPANION INPUT ${i + 1}` }));
    for (const ci of compInputs) {
      actions[ci.button] = () => svc('media_player', 'select_source', comp.power, { source: ci.src });
      device.addButton({ name: ci.button, label: `${comp.name.split(' ')[0]} ${ci.src}`.slice(0, 24) });
    }
    device.addButton({ name: 'COMPANION ON', label: `${comp.name} On`.slice(0, 24) })
      .addButton({ name: 'COMPANION OFF', label: `${comp.name} Off`.slice(0, 24) });
    device.addDirectory({ name: 'companionactions', label: comp.name.slice(0, 24) }, {
      getter: () => {
        log.info('TV %s: %s list opened', tv.name, comp.name);
        const on = cOn();
        const rows = [];
        if (compInputs.length || comp.art) {
          rows.push({ header: 'Inputs' });
          for (const ci of compInputs) rows.push({ title: ci.src, label: `${comp.name} input`, actionIdentifier: ci.button, ...icon(/hdmi/i.test(ci.src) ? 'video-input-hdmi' : guessIcon(ci.src)) });
          if (comp.art) rows.push({ title: 'Art Mode', label: `Show art on ${comp.name}`, actionIdentifier: 'COMPANION ART', ...icon('palette') });
        }
        if (matrix.sources.length && tv.companion_matrix !== false) {
          rows.push({ header: 'Matrix' });
          for (const src of matrix.sources) rows.push({ title: src.name, label: `Matrix input ${src.input}`, actionIdentifier: compOut ? `COMPANION SOURCE ${src.input}` : src.button, ...icon(src.icon) });
        }
        rows.push({ header: `Power · ${comp.name} is ${on ? 'on' : 'off'}` });
        rows.push({ title: 'Turn on', label: on ? 'Already on' : 'Tap to turn on', actionIdentifier: 'COMPANION ON', ...icon('power') });
        rows.push({ title: 'Turn off', label: on ? 'Tap to turn off' : 'Already off', actionIdentifier: 'COMPANION OFF', ...icon('power-off') });
        const list = neeoapi.buildBrowseList({ title: comp.name, totalMatchingItems: rows.filter((r) => !r.header).length });
        for (const r of rows) { if (r.header) list.addListHeader(r.header); else list.addListItem(r); }
        return list;
      },
      action: (_id, params) => {
        const fn = actions[params && params.actionIdentifier];
        return fn ? Promise.resolve().then(fn).catch((e) => log.error('%s failed: %s', comp.name, e.message)) : undefined;
      },
    });
  }
  if (stateEntity) device.addPowerStateSensor({ getter: () => isOn() });

  device.addButtonHandler((name) => {
    const fn = actions[name];
    if (!fn) { log.warn('Unknown TV button %s on %s', name, tv.name); return; }
    log.info('NEEO TV %s (%s)', name, tv.name);
    // Answer the Brain right away; Home Assistant finishes the job in the background.
    Promise.resolve().then(fn).catch((e) => log.error('TV %s %s failed: %s', tv.name, name, e.message));
  });

  let powerCallbacks = null;
  let sendUpdate = null;
  device.registerSubscriptionFunction((update, optional) => { sendUpdate = update; powerCallbacks = optional || null; });

  let lastOn = null;
  const lastNp = {};
  function notify() {
    if (powerCallbacks && stateEntity && !hideActive) {
      const on = isOn();
      if (on !== lastOn) {
        lastOn = on;
        const fn = on ? powerCallbacks.powerOnNotificationFunction : powerCallbacks.powerOffNotificationFunction;
        if (fn) Promise.resolve(fn('default')).catch(() => {});
      }
    }
    if (!player || !sendUpdate) return;
    const values = {
      COVER_ART_SENSOR: np.art(), TITLE_SENSOR: np.title(), DESCRIPTION_SENSOR: np.description(),
      VOLUME_SENSOR: np.volume(), PLAYING_SENSOR: np.playing(), MUTE_SENSOR: np.muted(),
    };
    for (const [component, value] of Object.entries(values)) {
      if (lastNp[component] === value) continue;
      lastNp[component] = value;
      Promise.resolve(sendUpdate({ uniqueDeviceId: 'default', component, value })).catch(() => {});
    }
  }
  // A matrix pick changes Now Playing without any HA state change
  if (player) for (const src of matrix.sources) { const fn = actions[src.button]; actions[src.button] = () => { const r = fn(); setTimeout(notify, 200); return r; }; }

  // now_active: false -> never show this TV in the remote's "Now active" bar
  if (hideActive) require('./nowactive').hideFromNowActive(device, actions, `HA ${tv.name}`);

  const watched = [stateEntity, volEntity, ...nowIds].filter((x, i, arr) => x && arr.indexOf(x) === i);
  return { device, notify, entityIds: watched, buttonCount: Object.keys(actions).length };
}

module.exports = { buildTvDevice, inputName, SAMSUNG_KEYS, ANDROID_KEYS, LAYOUT_VERSION, parseMatrix, guessIcon };
