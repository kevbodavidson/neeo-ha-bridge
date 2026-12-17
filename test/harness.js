'use strict';
// End-to-end test: fake Home Assistant (WebSocket) + fake NEEO Brain (HTTP), then drive the bridge like the Brain would.
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '../neeo_bridge/app/node_modules/ws'));

const HA_PORT = 18123, BRAIN_PORT = 13000, SDK_PORT = 16336;
const calls = [];
let haDelay = 0;
const notifications = [];
let registered = null;

// ---------- fake Home Assistant ----------
const entities = [
  ['script.neeo_living_room_watch_tv', 'living_room', null, 'Living Room - Watch TV', 'off', {}],
  ['script.neeo_living_room_movie_night', 'living_room', null, 'Living Room - Movie Night', 'off', {}],
  ['script.neeo_living_room_goodnight', 'living_room', null, 'Living Room - All Off', 'off', {}],
  ['light.living_room', null, 'dev_lr_hue', 'Living room', 'on', { brightness: 128, supported_features: 40, supported_color_modes: ['color_temp', 'xy'], color_mode: 'xy', hs_color: [30, 80], color_temp_kelvin: null, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6535 }],
  ['cover.shade_driveway_cover', null, 'dev_sh1', 'Shade - Driveway Cover', 'closed', { current_position: 0, supported_features: 15 }],
  ['cover.shade_front_door_cover', null, 'dev_sh2', 'Shade - Front Door Cover', 'closed', { current_position: 0, supported_features: 15 }],
  ['fan.living_room_ceiling_fan', null, 'dev_bond', 'Living room Ceiling fan', 'off', { percentage: 0, supported_features: 57 }],
  ['script.neeo_main_room_watch_tv', 'main_bedroom', null, 'Main Room - Watch TV', 'off', {}],
  ['script.neeo_main_room_art_mode', 'main_bedroom', null, 'Main Room - Art Mode', 'off', {}],
  ['light.main_bedroom', null, 'dev_kb_hue', 'Main Bedroom', 'on', { brightness: 255, supported_features: 40, supported_color_modes: ['color_temp', 'xy'], color_mode: 'color_temp', color_temp_kelvin: 2700, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6535 }],
  ['cover.shade_main_room_cover', null, 'dev_sh3', 'Shade - Main Room Cover', 'closed', { current_position: 0, supported_features: 15 }],
  ['climate.nest_learning_thermostat_4th_gen', null, null, 'Nest Learning Thermostat 4th gen', 'cool', { current_temperature: 69, hvac_modes: ['off', 'heat', 'cool', 'heat_cool'], max_temp: 90, min_temp: 50, supported_features: 387, temperature: 70, temperature_unit: '°F', hvac_action: 'cooling' }],
  ['sensor.nest_learning_thermostat_4th_gen_humidity', null, null, 'Nest humidity', '48.29', {}],
  ['remote.living_room_google_stream', null, null, 'Living Room TV', 'on', {}],
  ['media_player.85_qled', null, null, '85 QLED', 'off', { source_list: ['digital_tv', 'hdmi2'] }],
  ['media_player.denon_zone1', null, null, 'Denon Zone 1', 'on', { is_volume_muted: false, supported_features: 69004, source_list: ['AUX1', 'Blu-ray', 'Game', 'HEOS Music', 'Living Room TV', 'TV Audio', 'Tuner'] }],
  ['media_player.living_room_google_stream', null, null, 'Living Room TV', 'off', {}],
  ['cover.downstairs_shades', null, null, 'Downstairs Shades', 'open', { current_position: 25, supported_features: 15 }],
  ['media_player.android_tv_kitchen', null, null, 'Android TV Kitchen', 'on', {}],
  ['media_player.denon_zone2', null, null, 'Denon Zone 2', 'on', { volume_level: 0.4, is_volume_muted: false, supported_features: 12 }],
  ['media_player.frame_32', null, null, 'Frame 32', 'off', {}],
  ['media_player.kevin_streamer', null, null, 'Kevin Streamer Pro', 'playing', { media_title: 'The Bear', media_series_title: 'Season 3', app_name: 'Hulu', entity_picture: '/api/media_player_proxy/media_player.kevin_streamer?token=abc&cache=1' }],
  ['media_player.frame_43', null, null, '43 Frame TV', 'off', {}],
  ['light.unlabelled', 'living_room', null, 'Not on NEEO', 'on', {}],
  ['remote.samsung_the_frame_65', 'main_bedroom', null, '65 Frame TV', 'on', {}],
  ['media_player.samsung_the_frame_65_3', 'main_bedroom', null, '65 Samsung Frame Bedroom', 'on', { source_list: ['digital_tv', 'hdmi1', 'hdmi2', 'hdmi3'] }],
  ['media_player.65_frame_tv', 'main_bedroom', null, '65 Frame TV', 'on', {}],
];
const deviceAreas = { dev_lr_hue: 'living_room', dev_sh1: 'living_room', dev_sh2: 'living_room', dev_bond: 'rack', dev_kb_hue: 'main_bedroom', dev_sh3: 'main_bedroom' };
const states = Object.fromEntries(entities.map(([id, , , name, state, attrs]) => [id, { entity_id: id, state, attributes: { friendly_name: name, ...attrs } }]));
const subs = [];

const haServer = http.createServer((req, res) => {
  // HA's media player proxy (cover art)
  if (req.url.startsWith('/api/media_player_proxy/')) { const img = Buffer.from('FAKEJPEGDATA'.repeat(20)); res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': img.length }); return res.end(img); }
  res.writeHead(404); res.end();
});
const wss = new WebSocket.Server({ server: haServer, path: '/api/websocket' });
wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'auth_required' }));
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    const reply = (result) => ws.send(JSON.stringify({ id: m.id, type: 'result', success: true, result }));
    if (m.type === 'auth') return ws.send(JSON.stringify({ type: m.access_token === 'test' ? 'auth_ok' : 'auth_invalid', ha_version: 'mock' }));
    if (m.type === 'get_states') return reply(Object.values(states));
    if (m.type === 'config/entity_registry/list') return reply(entities.map(([id, area, dev]) => ({ entity_id: id, area_id: area, device_id: dev, labels: /unlabelled|frame/.test(id) ? [] : ['neeo'], disabled_by: null })));
    if (m.type === 'config/device_registry/list') return reply(Object.entries(deviceAreas).map(([id, area_id]) => ({ id, area_id })));
    if (m.type === 'config/area_registry/list') return reply([{ area_id: 'living_room', name: 'Living Room' }, { area_id: 'main_bedroom', name: 'Main Bedroom' }, { area_id: 'rack', name: 'Rack' }]);
    if (m.type === 'subscribe_events') { subs.push({ ws, id: m.id, type: m.event_type }); return reply(null); }
    if (m.type === 'call_service') {
      calls.push(`${m.domain}.${m.service} ${m.target && m.target.entity_id} ${JSON.stringify(m.service_data)}`);
      if (haDelay) setTimeout(() => reply({}), haDelay); else reply({});
      // emulate HA state change for lights
      if (m.domain === 'light' && m.target) {
        const s = states[m.target.entity_id];
        const ns = { ...s, state: m.service === 'turn_off' ? 'off' : 'on', attributes: { ...s.attributes, brightness: m.service_data.brightness_pct ? Math.round(m.service_data.brightness_pct * 2.55) : s.attributes.brightness } };
        states[ns.entity_id] = ns;
        subs.filter((x) => x.type === 'state_changed').forEach((x) => x.ws.readyState === 1 && x.ws.send(JSON.stringify({ id: x.id, type: 'event', event: { event_type: 'state_changed', data: { entity_id: ns.entity_id, new_state: ns } } })));
      }
      return;
    }
    reply(null);
  });
});

// ---------- fake NEEO Brain ----------
function getJson(url) {
  return new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(new Error(r.statusCode + ' ' + b)); } }); }).on('error', rej));
}
const brain = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    const send = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/systeminfo') return send({ firmwareVersion: '0.53.8-20180424-05eb8e2-0201' });
    if (req.url === '/v1/api/registerSdkDeviceAdapter') { registered = JSON.parse(body); return send({ success: true }); }
    if (req.url.startsWith('/v1/api/unregisterSdkDeviceAdapter')) return send({ success: true });
    if (req.url.startsWith('/v1/api/notificationkey/')) {
      // Real Brain lists the device's sensors with an eventKey; emulate from the adapter's own definition.
      const [, , , , adapter, deviceId] = req.url.split('/');
      const all = await getJson(`${registered.baseUrl}/db/search?q=home`).catch(() => []);
      const hit = all.find((x) => x.item.adapterName === deviceId);
      const def = hit ? await getJson(`${registered.baseUrl}/db/${hit.item.id}`).catch(() => null) : null;
      const sensors = (def && def.capabilities || []).filter((c) => c.type === 'sensor').map((c) => ({ name: c.name, label: c.label, eventKey: `ek:${c.name}` }));
      void adapter;
      return send(sensors);
    }
    if (req.url === '/v1/notifications') { notifications.push(JSON.parse(body)); return send({ success: true }); }
    send({});
  });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

(async () => {
  await new Promise((r) => haServer.listen(HA_PORT, r));
  await new Promise((r) => brain.listen(BRAIN_PORT, r));
  // The SDK talks to the Brain on port 3000 when given an IP string, so give it host:port via a tiny trick:
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeo-'));
  fs.writeFileSync(path.join(dataDir, 'options.json'), JSON.stringify({
    label: 'neeo', brains: [`127.0.0.1:${BRAIN_PORT}`], advertise_ip: '127.0.0.1', port: SDK_PORT,
    area_overrides: ['fan.living_room_ceiling_fan=living_room'], log_level: 'info',
    thermostats: [{ name: 'Nest Thermostat', climate: 'climate.nest_learning_thermostat_4th_gen', humidity: 'sensor.nest_learning_thermostat_4th_gen_humidity' }],
    blinds: [{ name: 'Living Room Blinds', covers: 'cover.shade_driveway_cover, cover.shade_front_door_cover', all_cover: 'cover.downstairs_shades' }, { name: 'Kevin Room Blinds', covers: 'cover.shade_main_room_cover, cover.shade_driveway_cover,cover.shade_front_door_cover' }],
    tvs: [{ name: 'Kitchen TV', now_active: false, power_on_steps: '50,source:HDMI 1,route:1', extra_buttons: 'Zone 2 On=media_player.turn_on:media_player.denon_zone2;Zone 2 Off=media_player.turn_off:media_player.denon_zone2', art_mode: 'switch.frame_32_art_mode', key_style: 'adb', remote: 'media_player.android_tv_kitchen', power_on: 'media_player.frame_32', power_off: 'media_player.frame_32', state: 'media_player.frame_32', power_extra: 'media_player.denon_zone2', volume: 'media_player.denon_zone2', matrix_outputs: '2', matrix_sources: '1=Google TV 1;2=Google TV 2' }, { name: 'Living Room TV', key_style: 'androidtv', remote: 'remote.living_room_google_stream', power_on: 'media_player.85_qled', power_off: 'media_player.85_qled', state: 'media_player.85_qled', power_extra: 'media_player.denon_zone1, media_player.living_room_google_stream', volume: 'media_player.denon_zone1', inputs: 'media_player.denon_zone1', input_list: 'Living Room TV, TV Audio, Game, Blu-ray' }, { name: 'Frame 65', input_keys: 'HDMI 4=source:HDMI 1,50,KEY_SOURCE,50,KEY_RIGHT,KEY_ENTER', actions_label: '65 Frame', art_label: '65 Art', companion: '43 Frame|media_player.frame_43|switch.frame_43_art', companion_inputs: 'HDMI 1;HDMI 2', companion_matrix_outputs: '6', input_names: 'HDMI 1=Matrix;HDMI 2=Google Streamer;TV=-;HDMI 4=Retro Console;HDMI 3=-', device_style: 'player', now_playing: 'media_player.kevin_streamer', remote: 'remote.samsung_the_frame_65', power_on: 'media_player.samsung_the_frame_65_3', power_off: 'media_player.65_frame_tv', inputs: 'media_player.samsung_the_frame_65_3', state: 'media_player.samsung_the_frame_65_3', art_mode: 'script.activate65_frame_art_mode', matrix_outputs: '5,8', extra_buttons: 'Frame 43 On=media_player.turn_on:media_player.samsung_the_frame_43;Frame 43 Off=media_player.turn_off:media_player.samsung_the_frame_43;Frame 43 Art=samsungtv_smart.set_art_mode:media_player.samsung_the_frame_43', matrix_sources: '1=Google TV 1;2=Google TV 2;3=Magic Mirror;4=Dashboard;5=Security Cams;6=Wall Plate 1;7=Wall Plate 2;8=Wall Plate 3' }],
  }));
  const child = spawn(process.execPath, [path.join(__dirname, '../neeo_bridge/app/src/index.js')], {
    env: { ...process.env, DATA_DIR: dataDir, HA_URL: `http://127.0.0.1:${HA_PORT}`, HA_TOKEN: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d; process.stdout.write('  | ' + d); });
  child.stderr.on('data', (d) => { logs += d; process.stdout.write('  ! ' + d); });

  for (let i = 0; i < 40 && !registered; i++) await sleep(250);
  check(!!registered, `adapter registered with Brain (${registered && registered.name} @ ${registered && registered.baseUrl})`);
  const base = registered.baseUrl;

  const findDevEarly = async (name) => ((await getJson(`${base}/db/search?q=${encodeURIComponent(name)}`)).find((x) => x.item.name === name) || {}).item;
  const search = await getJson(`${base}/db/search?q=home%20assistant`);
  const names = search.map((x) => x.item.name);
  check(names.includes('HA Living Room') && !!(await findDevEarly('HA Main Bedroom')), `Brain search finds rooms: ${names.join(', ')}`);
  check(!names.includes('HA Rack'), 'fan was moved into Living Room by area_overrides (no "Rack" device)');

  const lr = search.find((x) => x.item.name === 'HA Living Room').item;
  const def = await getJson(`${base}/db/${lr.id}`);
  const comps = def.capabilities.map((c) => `${c.type}:${decodeURIComponent(c.label)}`);
  console.log('  Living Room components:\n   - ' + comps.join('\n   - '));
  check(comps.includes('button:Watch TV') && comps.includes('button:Movie Night') && comps.includes('button:All Off'), 'activity buttons have clean labels');
  check(comps.some((c) => c.startsWith('slider:') && c.includes('Driveway')), 'shade position slider present');
  check(comps.some((c) => c === 'switch:Living room Ceiling fan' || c.startsWith('switch:Ceiling fan') || c.includes('Ceiling fan')), 'ceiling fan switch present');
  check(!comps.some((c) => c.includes('Not on NEEO')), 'unlabelled entity is not exposed');

  const adapter = registered.name;
  const did = lr.adapterName;
  console.log('  search item keys:', Object.keys(lr).join(','));
  const btn = (n) => getJson(`${base}/device/${did}/${n}/default`).catch((e) => ({ error: e.message }));
  // Buttons are triggered by GET on the component path
  await btn('script_neeo_living_room_movie_night_run');
  await getJson(`${base}/device/${did}/light_living_room_level/default/40`);
  await getJson(`${base}/device/${did}/cover_shade_driveway_cover_position/default/75`);
  await getJson(`${base}/device/${did}/fan_living_room_ceiling_fan_power/default/true`);
  const lvl = await getJson(`${base}/device/${did}/light_living_room_level/default`);
  await sleep(1500);
  console.log('  HA calls:\n   - ' + calls.join('\n   - '));
  check(calls.includes('script.turn_on script.neeo_living_room_movie_night {}'), 'Movie Night button runs the HA script');
  check(calls.includes('light.turn_on light.living_room {"brightness_pct":40}'), 'light slider sets brightness_pct');
  check(calls.includes('cover.set_cover_position cover.shade_driveway_cover {"position":75}'), 'shade slider sets position');
  check(calls.includes('fan.turn_on fan.living_room_ceiling_fan {}'), 'fan switch turns fan on');
  check(lvl && lvl.value === 40, `light level getter reflects HA state (got ${JSON.stringify(lvl)})`);
  console.log('  Notifications to Brain:', JSON.stringify(notifications));
  check(notifications.some((n) => n.data.sensorEventKey === 'ek:LIGHT_LIVING_ROOM_LEVEL_SENSOR' && n.data.sensorValue === 40), 'HA state change pushed to Brain as slider sensor update');
  // Shades device: arrow keys drive the room's covers
  const sh = search.find((x) => x.item.name === 'HA Living Room Shades');
  check(!!sh && sh.item.type === 'MEDIAPLAYER', 'Living Room Shades device exists (MEDIAPLAYER type)');
  const findDev = async (name) => ((await getJson(`${base}/db/search?q=${encodeURIComponent(name)}`)).find((x) => x.item.name === name) || {}).item;
  check(!!(await findDev('HA Main Bedroom Shades')), 'Main Bedroom Shades device exists');
  const sdid = sh.item.adapterName;
  calls.length = 0;
  for (const b of ['CURSOR UP', 'CURSOR DOWN', 'CURSOR ENTER', 'CURSOR RIGHT', 'POWER ON']) {
    await getJson(`${base}/device/${sdid}/${encodeURIComponent(b)}/default`).catch((e) => console.log('  btn err', b, e.message));
  }
  await sleep(800);
  console.log('  Shades calls:\n   - ' + calls.join('\n   - '));
  check(calls.some((c) => c.startsWith('cover.open_cover cover.shade_driveway_cover,cover.shade_front_door_cover')), 'UP opens all living room shades');
  check(calls.some((c) => c.startsWith('cover.close_cover cover.shade_driveway_cover,cover.shade_front_door_cover')), 'DOWN closes all living room shades');
  check(calls.some((c) => c.startsWith('cover.stop_cover')), 'OK stops the shades');
  check(calls.includes('cover.set_cover_position cover.shade_driveway_cover {"position":20}'), 'RIGHT nudges position +20%');
  check(calls.length === 5, 'POWER ON (recipe start) does not move shades');
  // TV device: hard keys piped to the Samsung via HA
  const tvItem = search.find((x) => x.item.name === 'HA Frame 65');
  check(!!tvItem && (tvItem.item.type === 'TV' || tvItem.item.type === 'MEDIAPLAYER'), 'Frame 65 is a TV (or TV-style media player) NEEO device');
  const tvDef = await getJson(`${base}/db/${tvItem.item.id}`);
  const tvBtns = tvDef.capabilities.filter((c) => c.type === 'button').map((c) => decodeURIComponent(c.name));
  check(['INPUT HDMI 1', 'INPUT HDMI 2', 'INPUT HDMI 4'].every((n) => tvBtns.includes(n)) && !tvBtns.includes('INPUT TV') && !tvBtns.includes('INPUT HDMI 3'), `inputs from the source list, TV hidden by input_names: ${tvBtns.filter((n) => n.startsWith('INPUT')).join(', ')}`);
  check(tvDef.capabilities.some((c) => c.name === 'powerstate' || /POWERSTATE/i.test(c.name)), 'TV has a power state sensor');
  const tdid = tvItem.item.adapterName;
  calls.length = 0;
  for (const b of ['POWER ON', 'GUIDE', 'VOLUME UP', 'CURSOR ENTER', 'BACK', 'DIGIT 7', 'INPUT HDMI 2', 'ART MODE', 'POWER OFF']) {
    await getJson(`${base}/device/${tdid}/${encodeURIComponent(b)}/default`).catch((e) => console.log('  btn err', b, e.message));
  }
  await sleep(800);
  console.log('  TV calls:\n   - ' + calls.join('\n   - '));
  const want = [
    'media_player.turn_on media_player.samsung_the_frame_65_3 {}',
    'remote.send_command remote.samsung_the_frame_65 {"command":"KEY_MENU"}',
    'remote.send_command remote.samsung_the_frame_65 {"command":"KEY_VOLUP"}',
    'remote.send_command remote.samsung_the_frame_65 {"command":"KEY_ENTER"}',
    'remote.send_command remote.samsung_the_frame_65 {"command":"KEY_RETURN"}',
    'remote.send_command remote.samsung_the_frame_65 {"command":"KEY_7"}',
    'media_player.select_source media_player.samsung_the_frame_65_3 {"source":"hdmi2"}',
    'script.turn_on script.activate65_frame_art_mode {}',
    'media_player.turn_off media_player.65_frame_tv {}',
  ];
  check(JSON.stringify(calls) === JSON.stringify(want), 'TV buttons map to the right HA calls');
  // Matrix sources: button + list page
  calls.length = 0;
  await getJson(`${base}/device/${tdid}/${encodeURIComponent('SOURCE 3')}/default`);
  const postJ = (url, body) => new Promise((res, rej) => { const u = new URL(url); const data = JSON.stringify(body); const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (resp) => { let b = ''; resp.on('data', (d) => (b += d)); resp.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(new Error(b)); } }); }); r.on('error', rej); r.end(data); });
  const srcList = await postJ(`${base}/device/${tdid}/matrixsources/default`, { browseIdentifier: '', offset: 0, limit: 64 });
  const titles = (srcList.items || []).map((i) => i.title).filter(Boolean);
  const thumbs = (srcList.items || []).filter((i) => i.title).map((i) => i.thumbnailUri);
  console.log('  source icons:', thumbs.map((t) => t && t.split('/icon/')[1]).join(', '));
  const iconOk = await new Promise((res) => http.get(thumbs[2], (r) => { const parts = []; r.on('data', (d) => parts.push(d)); r.on('end', () => { const b = Buffer.concat(parts); res(r.statusCode === 200 && b.slice(1, 4).toString() === 'PNG' && b.length > 500); }); }));
  check(thumbs.every((t) => /\/icon\/[a-z0-9-]+\.png$/.test(t || '')) && iconOk, 'every source has an icon, and the icon is served as a real PNG');
  check(titles.length === 8 && titles[0] === 'Google TV 1' && titles[7] === 'Wall Plate 3', `Matrix Sources page lists the 8 sources (${titles.join(', ')})`);
  await postJ(`${base}/device/${tdid}/matrixsources/default/action`, { actionIdentifier: 'SOURCE 1' });
  await sleep(500);
  console.log('  matrix calls:', JSON.stringify(calls));
  check(calls.includes('pyscript.orei_set_route undefined {"input_id":3,"output_id":[5,8]}') && calls.includes('pyscript.orei_set_route undefined {"input_id":1,"output_id":[5,8]}'), 'matrix button and list both route the input to outputs 5 and 8');
  // Player style: Frame 65 as a media player with TV icon, TV Actions as the player's root list, Now Playing from HA
  const pdev = await findDev('HA Frame 65');
  const pget = async (c) => (await getJson(`${base}/device/${pdev.adapterName}/${c}/default`) || {}).value;
  console.log('  player:', pdev.type, pdev.icon, '| title:', await pget('TITLE_SENSOR'), '| desc:', await pget('DESCRIPTION_SENSOR'), '| playing:', await pget('PLAYING_SENSOR'));
  check(pdev.type === 'MEDIAPLAYER' && pdev.icon === 'tv', 'Frame 65 is a media player that keeps the TV icon');
  check(/ROOT/.test(JSON.stringify((pdev.capabilities || []).find((c) => c.type === 'directory' && /tvactions/i.test(c.name)) || {})), 'TV Actions is the player widget root list (its own slide)');
  check((await pget('TITLE_SENSOR')) === 'The Bear' && (await pget('DESCRIPTION_SENSOR')) === 'Season 3 · Kevin Streamer Pro' && (await pget('PLAYING_SENSOR')) === true, 'Now Playing comes from the Home Assistant player');
  const artUrl = await pget('COVER_ART_SENSOR');
  const artOk = await new Promise((res) => http.get(artUrl, (r) => { let n = 0; r.on('data', (d) => (n += d.length)); r.on('end', () => res(r.statusCode === 200 && n === 240)); }).on('error', () => res(false)));
  check(/\/art\/[A-Za-z0-9_-]+\.jpg$/.test(artUrl || '') && artOk, 'cover art is proxied from Home Assistant');
  calls.length = 0;
  await getJson(`${base}/device/${pdev.adapterName}/${encodeURIComponent('PLAY TOGGLE')}/default`);
  await getJson(`${base}/device/${pdev.adapterName}/VOLUME/default/35`);
  await sleep(300);
  check(calls[0] === 'media_player.media_pause media_player.kevin_streamer {}' && /volume_set .* \{"volume_level":0.35\}/.test(calls[1] || ''), 'play/pause goes to the streamer, the volume slider sets TV volume');
  const ph = await findDev('HA Placeholder Display');
  check(!!ph && ph.type === 'TV', 'placeholder display (TV type) exists for rooms whose screen is a player-style TV');
  // Companion 43 Frame list + art button, custom labels on the 65
  const cl = await postJ(`${base}/device/${tdid}/companionactions/default`, { browseIdentifier: '', offset: 0, limit: 64 });
  const cRows = (cl.items || []).map((i) => (i.actionIdentifier ? i.title + ' [' + i.actionIdentifier + ']' : '# ' + i.title));
  console.log('  43 list:', cRows.join(' | '));
  const capLabels = (pdev.capabilities || []).map((c) => decodeURIComponent(c.label || ''));
  check(capLabels.includes('65 Frame') && capLabels.includes('65 Art') && capLabels.includes('43 Frame') && capLabels.includes('43 Art'), 'shortcut labels: 65 Frame, 65 Art, 43 Frame, 43 Art');
  calls.length = 0;
  await getJson(`${base}/device/${tdid}/${encodeURIComponent('COMPANION ART')}/default`);
  await postJ(`${base}/device/${tdid}/companionactions/default/action`, { actionIdentifier: 'COMPANION ON' });
  await sleep(300);
  calls.length = 0;
  await postJ(`${base}/device/${tdid}/companionactions/default/action`, { actionIdentifier: 'COMPANION SOURCE 3' });
  await sleep(300);
  check(calls[0] === 'pyscript.orei_set_route undefined {"input_id":3,"output_id":[6]}', '43 list matrix rows route only to output 6: ' + calls[0]);
  calls.length = 0;
  await getJson(`${base}/device/${tdid}/${encodeURIComponent('COMPANION ART')}/default`);
  await postJ(`${base}/device/${tdid}/companionactions/default/action`, { actionIdentifier: 'COMPANION ON' });
  await sleep(300);
  check(cRows.slice(0, 4).join('|') === '# Inputs|HDMI 1 [COMPANION INPUT 1]|HDMI 2 [COMPANION INPUT 2]|Art Mode [COMPANION ART]' && cRows[4] === '# Matrix' && cRows.includes('Google TV 1 [COMPANION SOURCE 1]') && cRows.includes('Art Mode [COMPANION ART]') && cRows.includes('Turn on [COMPANION ON]') && calls[0] === 'switch.turn_on switch.frame_43_art {}' && calls[1] === 'media_player.turn_on media_player.frame_43 {}', '43 Frame list and 43 Art button work');
  calls.length = 0;
  await postJ(`${base}/device/${tdid}/tvactions/default/action`, { actionIdentifier: 'INPUT HDMI 4' });
  await sleep(600);
  check(/select_source .*"HDMI 1"/.test(calls[0] || '') && /KEY_SOURCE/.test(calls[1] || '') && /KEY_RIGHT/.test(calls[2] || '') && /KEY_ENTER/.test(calls[3] || ''), 'input_keys runs the step sequence for HDMI 4: ' + calls.join(' | '));
  // TV Actions: one list with power, inputs, matrix sources and extras as full-width rows
  const act = await postJ(`${base}/device/${tdid}/tvactions/default`, { browseIdentifier: '', offset: 0, limit: 64 });
  const rowsA = (act.items || []).map((i) => (i.isHeader || !i.actionIdentifier ? '# ' + i.title : i.title + ' [' + i.actionIdentifier + ']'));
  console.log('  TV Actions:\n   ' + rowsA.join('\n   '));
  const thumbsA = (act.items || []).filter((i) => i.actionIdentifier).map((i) => i.thumbnailUri);
  check(rowsA.some((r) => r.startsWith('Turn on [POWER ON]')) && rowsA.some((r) => /^Matrix \[INPUT HDMI 1\]/.test(r)) && rowsA.some((r) => /^Google TV 1 \[SOURCE 1\]/.test(r)) && rowsA.some((r) => /^Frame 43 On \[EXTRA 1\]/.test(r)) && rowsA.some((r) => r.startsWith('# Inputs')), 'TV Actions list has power, inputs, matrix sources and extras with section headers');
  check(thumbsA.every((t) => /\/icon\/[a-z0-9-]+\.png$/.test(t || '')), 'every TV Actions row has an icon');
  const inputRows = (act.items || []).filter((i) => /^INPUT /.test(i.actionIdentifier || '')).map((i) => i.title + '/' + i.label);
  check(inputRows.join('|') === 'Matrix/HDMI 1|Google Streamer/HDMI 2|Retro Console/HDMI 4', 'inputs renamed, ordered, TV hidden: ' + inputRows.join('|'));
  check(rowsA[rowsA.length - 1].startsWith('Turn off') && rowsA[rowsA.length - 3].startsWith('# Power'), 'power section is last');
  calls.length = 0;
  await postJ(`${base}/device/${tdid}/tvactions/default/action`, { actionIdentifier: 'INPUT HDMI 2' });
  await postJ(`${base}/device/${tdid}/tvactions/default/action`, { actionIdentifier: 'EXTRA 2' });
  await sleep(400);
  console.log('  actions calls:', JSON.stringify(calls));
  check(calls.length === 2 && /select_source|KEY_HDMI2/.test(calls[0]) && calls[1].startsWith('media_player.turn_off'), 'tapping list rows runs the input and extra actions');
  calls.length = 0;
  for (const b of ['EXTRA 1', 'EXTRA 2', 'EXTRA 3']) await getJson(`${base}/device/${tdid}/${encodeURIComponent(b)}/default`);
  await sleep(300);
  console.log('  extra calls:', JSON.stringify(calls));
  check(calls.length === 3 && calls[0] === 'media_player.turn_on media_player.samsung_the_frame_43 {}' && calls[1].startsWith('media_player.turn_off') && calls[2].startsWith('samsungtv_smart.set_art_mode'), 'Frame 43 extra buttons call the right HA actions');
  // Burst: 6 quick volume-up presses fired together should reach HA in at most 2 calls, all 6 keys, in order
  haDelay = 1000; // like the real Samsung integration
  calls.length = 0;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 6 }, () => getJson(`${base}/device/${tdid}/${encodeURIComponent('VOLUME UP')}/default`)));
  const brainWait = Date.now() - t0;
  await sleep(300);
  const keys = calls.map((c) => JSON.parse(c.slice(c.indexOf('{'))).command);
  console.log(`  burst: ${calls.length} HA call(s), keys=${keys.length}, Brain got answers in ${brainWait} ms`);
  check(keys.length === 6 && keys.every((k) => k === 'KEY_VOLUP'), 'all 6 volume presses delivered');
  check(calls.length === 6, 'each press goes to HA immediately, not queued behind a slow one');
  check(brainWait < 300, 'Brain is answered before HA finishes (no waiting on the TV)');
  haDelay = 0;
  // Per-entity devices
  const names13 = ['HA Main Bedroom', 'HA Main Bedroom Shades', 'HA Main Bedroom Lights', 'HA Main Bedroom Color', 'HA Main Room Shade', 'HA Living Room', 'HA Living Room Shades', 'HA Living room Lights', 'HA Living room Color', 'HA Driveway Shade', 'HA Front Door Shade', 'HA Frame 65'];
  const all = [];
  for (const n of names13) { const d = await findDev(n); if (d) all.push(d); }
  check(all.length === names13.length, `every device can be found by name (${all.length}/${names13.length})`);
  const devNames = all.map((i) => i.name);
  console.log("  devices: " + devNames.join(' | '));
  check(new Set(devNames).size === devNames.length, 'all device names are unique');
  const kl = all.find((i) => i.name === 'HA Main Bedroom Lights');
  check(!!kl && kl.type === 'LIGHT', 'Main Bedroom light is a NEEO light (listed with the lights)');
  const kc = all.find((i) => i.name === 'HA Main Bedroom Color');
  check(!!kc && kc.type === 'AVRECEIVER', 'companion Color device exists (AV receiver type, like meta-hue)');
  const lcaps = (await getJson(`${base}/db/${kl.id}`)).capabilities.map((c) => `${c.type}:${decodeURIComponent(c.name)}`);
  check(lcaps.includes('switch:power') && lcaps.includes('slider:brightness') && !lcaps.includes('slider:hue') && !lcaps.includes('directory:colorpicker'), 'light device carries just power and brightness');
  const ks = all.find((i) => i.name === 'HA Main Room Shade');
  check(!!ks, 'Main Room shade is its own device');
  const kldef = await getJson(`${base}/db/${kc.id}`);
  const kcaps = kldef.capabilities.map((c) => `${c.type}:${decodeURIComponent(c.name)}`);
  check(['slider:brightness', 'slider:warmth', 'slider:hue', 'switch:power', 'directory:colorpicker', 'imageurl:colorstatus'].every((c) => kcaps.includes(c)), 'Color device has power, brightness, warmth, color slider, color picker and color preview');
  if (!kcaps.includes('directory:colorpicker')) console.log('  caps:', kcaps.join(', '));
  calls.length = 0;
  const L = kc.adapterName, S = ks.adapterName;
  await getJson(`${base}/device/${L}/warmth/default/0`);
  await getJson(`${base}/device/${L}/hue/default/230`);
  // color picker: browse the tiles, then pick red
  const post = (url, body) => new Promise((res, rej) => {
    const u = new URL(url); const data = JSON.stringify(body);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (resp) => { let b = ''; resp.on('data', (d) => (b += d)); resp.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(new Error(resp.statusCode + ' ' + b)); } }); });
    r.on('error', rej); r.end(data);
  });
  const browse = await post(`${base}/device/${L}/colorpicker/default`, { browseIdentifier: '', offset: 0, limit: 64 });
  const tiles = (browse.items || []).filter((x) => x.isTile || x.tiles).flatMap((x) => x.tiles || [x]);
  console.log(`  color picker: ${tiles.length} tiles, first=${tiles[0] && tiles[0].thumbnailUri}`);
  check(tiles.length === 18 && /\/swatch\/[0-9a-f]{6}\.png$/.test(tiles[0].thumbnailUri), 'color picker lists 18 swatch tiles');
  const png = await new Promise((res) => http.get(tiles[0].thumbnailUri, (r) => { const parts = []; r.on('data', (d) => parts.push(d)); r.on('end', () => res({ status: r.statusCode, type: r.headers['content-type'], buf: Buffer.concat(parts) })); }));
  check(png.status === 200 && png.type === 'image/png' && png.buf.slice(1, 4).toString() === 'PNG', `swatch image is served as a real PNG (${png.buf.length} bytes)`);
  await post(`${base}/device/${L}/colorpicker/default/action`, { actionIdentifier: 'red' });
  await getJson(`${base}/device/${L}/${encodeURIComponent('DIM DOWN')}/default`);
  await getJson(`${base}/device/${L}/${encodeURIComponent('VOLUME UP')}/default`);
  await getJson(`${base}/device/${L}/${encodeURIComponent('CURSOR RIGHT')}/default`);
  await getJson(`${base}/device/${S}/height/default/60`);
  await getJson(`${base}/device/${S}/${encodeURIComponent('SHADE 25')}/default`);
  await getJson(`${base}/device/${S}/${encodeURIComponent('CURSOR UP')}/default`);
  await getJson(`${base}/device/${S}/${encodeURIComponent('POWER ON')}/default`);
  const w = await getJson(`${base}/device/${L}/warmth/default`);
  await sleep(800);
  console.log('  entity calls:\n   - ' + calls.join('\n   - '));
  const exp = [
    'light.turn_on light.main_bedroom {"color_temp_kelvin":2000}',
    'light.turn_on light.main_bedroom {"hs_color":[230,100]}',
    'light.turn_on light.main_bedroom {"hs_color":[3,100]}',
    'light.turn_on light.main_bedroom {"brightness_step_pct":-10}',
    'light.turn_on light.main_bedroom {"brightness_step_pct":10}',
    'cover.set_cover_position cover.shade_main_room_cover {"position":40}',
    'cover.set_cover_position cover.shade_main_room_cover {"position":25}',
    'cover.open_cover cover.shade_main_room_cover {}',
  ];
  check(exp.every((c) => calls.includes(c)), 'light and shade controls map to the right HA calls');
  check(calls.some((c) => c.startsWith('light.turn_on light.main_bedroom {"color_temp_kelvin":')) && calls.filter((c) => c.includes('color_temp_kelvin')).length === 2, 'right arrow makes the light cooler');
  check(!calls.some((c) => c.startsWith('cover.') && c.includes('POWER')), 'opening the shade tile does not move it');
  check(w && w.value === 15, `warmth slider reads current white temp (got ${JSON.stringify(w)})`);
  void adapter;

  // Thermostat page
  const th = await findDev('HA Nest Thermostat');
  check(!!th, 'Nest Thermostat device exists');
  if (th) {
    const T = th.adapterName;
    console.log('  thermostat icon:', th.icon, ' caps:', (th.capabilities || []).map((c) => c.type + ':' + decodeURIComponent(c.label || c.name)).join(', '));
    calls.length = 0;
    const nBefore = notifications.length;
    await getJson(`${base}/device/${T}/target/default/72`);
    await getJson(`${base}/device/${T}/${encodeURIComponent('CURSOR UP')}/default`);
    await getJson(`${base}/device/${T}/${encodeURIComponent('MODE HEAT')}/default`);
    await getJson(`${base}/device/${T}/${encodeURIComponent('POWER ON')}/default`);
    const now = await getJson(`${base}/device/${T}/NOW_SENSOR/default`);
    const status = await getJson(`${base}/device/${T}/STATUS_SENSOR/default`);
    await sleep(500);
    console.log('  thermostat calls:', JSON.stringify(calls), 'now:', JSON.stringify(now), 'status:', JSON.stringify(status));
    check(th.icon === 'clima', 'thermostat uses the thermometer icon');
    await sleep(2300);
    const pwr = notifications.slice(nBefore).filter((n) => /powerstate/i.test(n.type || '') && n.data === false).map((n) => n.data);
    console.log('  power notifications:', JSON.stringify(notifications.filter((n) => /POWERSTATE/i.test(JSON.stringify(n))).slice(-3)));
    check(pwr.length > 0 && pwr.every((v) => v === false), 'opening the thermostat recipe reports power off (stays out of Now active)');
    check(calls[0] === 'climate.set_temperature climate.nest_learning_thermostat_4th_gen {"temperature":72}', 'slider sets the temperature');
    check(calls[1] === 'climate.set_temperature climate.nest_learning_thermostat_4th_gen {"temperature":71}', 'UP raises set point by 1');
    check(calls[2] === 'climate.set_hvac_mode climate.nest_learning_thermostat_4th_gen {"hvac_mode":"heat"}' && calls.length === 3, 'Heat button sets mode; POWER ON does nothing');
    check(now && now.value === '69°F · 48% humidity' && status && status.value === 'Cooling · set to 70°F', 'readouts show inside temp/humidity and status');
  }

  // Living Room TV: Google TV keys, Denon volume/inputs, power for TV + receiver + streamer
  const lt = await findDev('HA Living Room TV');
  check(!!lt, 'Living Room TV device exists');
  if (lt) {
    const LT = lt.adapterName;
    const labels = (lt.capabilities || []).filter((c) => /^INPUT /.test(decodeURIComponent(c.name))).map((c) => decodeURIComponent(c.label));
    calls.length = 0;
    for (const b of ['CURSOR UP', 'CURSOR ENTER', 'GUIDE', 'PLAY', 'VOLUME UP', 'MUTE TOGGLE', 'INPUT LIVING ROOM TV', 'POWER ON']) await getJson(`${base}/device/${LT}/${encodeURIComponent(b)}/default`);
    await sleep(500);
    console.log('  LR TV inputs:', labels.join(', '));
    console.log('  LR TV calls:\n   - ' + calls.join('\n   - '));
    const want = [
      'remote.send_command remote.living_room_google_stream {"command":"DPAD_UP"}',
      'remote.send_command remote.living_room_google_stream {"command":"DPAD_CENTER"}',
      'remote.send_command remote.living_room_google_stream {"command":"SETTINGS"}',
      'remote.send_command remote.living_room_google_stream {"command":"MEDIA_PLAY_PAUSE"}',
      'media_player.volume_up media_player.denon_zone1 {}',
      'media_player.volume_mute media_player.denon_zone1 {"is_volume_muted":true}',
      'media_player.select_source media_player.denon_zone1 {"source":"Living Room TV"}',
      'media_player.turn_on media_player.85_qled {}',
      'media_player.turn_on media_player.denon_zone1 {}',
      'media_player.turn_on media_player.living_room_google_stream {}',
    ];
    check(want.every((w) => calls.includes(w)), 'Google TV keys, Denon volume/mute/input, and power-on of all three');
    check(labels.join('|') === 'Living Room TV|TV Audio|Game|Blu-ray', 'only the listed receiver inputs, with readable labels');
  }
  const lb = await findDev('HA Living Room Blinds');
  if (lb) {
    calls.length = 0;
    await getJson(`${base}/device/${lb.adapterName}/${encodeURIComponent('BLINDS CLOSE')}/default`);
    await getJson(`${base}/device/${lb.adapterName}/blind1/default/30`);
    await sleep(400);
    check(calls[0] === 'cover.close_cover cover.downstairs_shades {}' && calls[1] === 'cover.set_cover_position cover.shade_driveway_cover {"position":70}', 'blinds: top buttons use the downstairs group, sliders the single shades');
  } else check(false, 'Living Room Blinds device exists');

  // Kitchen TV: ADB keys, volume_set on a zone without volume steps, matrix output 2
  const kt = await findDev('HA Kitchen TV');
  check(!!kt, 'Kitchen TV device exists');
  if (kt) {
    const K = kt.adapterName;
    calls.length = 0;
    for (const b of ['ART MODE', 'CURSOR LEFT', 'CURSOR ENTER', 'GUIDE', 'BACK', 'VOLUME UP', 'VOLUME UP', 'VOLUME DOWN', 'SOURCE 2', 'POWER ON']) await getJson(`${base}/device/${K}/${encodeURIComponent(b)}/default`);
    await sleep(500);
    console.log('  Kitchen calls:\n   - ' + calls.join('\n   - '));
    const want = [
      'switch.turn_on switch.frame_32_art_mode {}',
      'androidtv.adb_command media_player.android_tv_kitchen {"command":"LEFT"}',
      'androidtv.adb_command media_player.android_tv_kitchen {"command":"CENTER"}',
      'androidtv.adb_command media_player.android_tv_kitchen {"command":"MENU"}',
      'androidtv.adb_command media_player.android_tv_kitchen {"command":"BACK"}',
      'media_player.volume_set media_player.denon_zone2 {"volume_level":0.42}',
      'media_player.volume_set media_player.denon_zone2 {"volume_level":0.44}',
      'media_player.volume_set media_player.denon_zone2 {"volume_level":0.42}',
      'pyscript.orei_set_route undefined {"input_id":2,"output_id":[2]}',
      'media_player.turn_on media_player.frame_32 {}',
      'media_player.turn_on media_player.denon_zone2 {}',
    ];
    const missing = want.filter((w) => !calls.includes(w));
    await sleep(400);
    check(calls.includes('media_player.select_source media_player.frame_32 {"source":"HDMI 1"}') && calls.includes('pyscript.orei_set_route undefined {"input_id":1,"output_id":[2]}'), 'Kitchen power on: then HDMI 1 and matrix input 1 to output 2');
    calls.length = 0;
    await getJson(`${base}/device/${K}/${encodeURIComponent('EXTRA 1')}/default`);
    await sleep(200);
    check(calls[0] === 'media_player.turn_on media_player.denon_zone2 {}', 'Zone 2 On button');
    check(!missing.length, 'Kitchen: ADB arrows/OK/menu/back, stepped volume_set on zone 2, matrix to output 2, power' + (missing.length ? ' MISSING ' + missing.join(' | ') : ''));
  }

  // Blinds group: one slider per shade, Open/Close All
  const bl = await findDev('HA Kevin Room Blinds');
  check(!!bl, 'Kevin Room Blinds group device exists');
  if (bl) {
    const B = bl.adapterName;
    const caps = (bl.capabilities || []).filter((c) => c.type === 'slider').map((c) => decodeURIComponent(c.label));
    console.log('  blinds sliders:', caps.join(', '));
    calls.length = 0;
    await getJson(`${base}/device/${B}/blind2/default/40`);
    await getJson(`${base}/device/${B}/${encodeURIComponent('BLINDS CLOSE')}/default`);
    await getJson(`${base}/device/${B}/${encodeURIComponent('OPEN 3')}/default`);
    await getJson(`${base}/device/${B}/${encodeURIComponent('POWER ON')}/default`);
    const g1 = await getJson(`${base}/device/${B}/blind1/default`);
    await sleep(500);
    console.log('  blinds calls:', JSON.stringify(calls));
    check(caps.length === 3 && caps[0] === 'Main Room' && caps[1] === 'Driveway', 'three sliders with clean names');
    check(calls[0] === 'cover.set_cover_position cover.shade_driveway_cover {"position":60}', 'slider 2 sets the driveway shade position');
    check(calls[1] && calls[1].startsWith('cover.close_cover cover.shade_main_room_cover,cover.shade_driveway_cover,cover.shade_front_door_cover'), 'Close All closes all three');
    check(calls[2] === 'cover.open_cover cover.shade_front_door_cover {}' && calls.length === 3, 'per-shade Open works and POWER ON does nothing');
    check(g1 && g1.value === 100, 'slider getter shows a closed shade at the right end (100% closed)');
  }
  child.kill('SIGTERM');
  await sleep(500);
  haServer.close(); brain.close();

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
