'use strict';
// Minimal Home Assistant WebSocket client (auth, commands, event subscriptions, auto-reconnect).
const WebSocket = require('ws');
const { EventEmitter } = require('events');
const log = require('./log');

class HomeAssistant extends EventEmitter {
  constructor({ url, token }) {
    super();
    this.url = url;
    this.token = token;
    this.id = 1;
    this.pending = new Map();
    this.subscriptions = []; // { eventType, handler }
    this.connected = false;
    this.closedByUser = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      let lastError = null;
      log.debug('Connecting to Home Assistant at %s', this.url);
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw); } catch (e) { return; }
        if (msg.type === 'auth_required') {
          ws.send(JSON.stringify({ type: 'auth', access_token: this.token }));
        } else if (msg.type === 'auth_ok') {
          this.connected = true;
          log.info('Connected to Home Assistant %s', msg.ha_version || '');
          this._resubscribe().then(() => {
            if (!settled) { settled = true; resolve(); }
            this.emit('ready');
          });
        } else if (msg.type === 'auth_invalid') {
          settled = true;
          reject(new Error('Home Assistant rejected the token: ' + msg.message));
        } else if (msg.type === 'result' || msg.type === 'pong') {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (msg.type === 'pong' || msg.success) p.resolve(msg.result);
          else p.reject(new Error((msg.error && msg.error.message) || 'HA command failed'));
        } else if (msg.type === 'event') {
          const sub = this.subscriptions.find((s) => s.id === msg.id);
          if (sub) sub.handler(msg.event);
        }
      });
      ws.on('close', () => {
        const wasConnected = this.connected;
        this.connected = false;
        for (const p of this.pending.values()) p.reject(new Error('HA connection closed'));
        this.pending.clear();
        if (!settled) {
          settled = true;
          reject(new Error(`could not connect to Home Assistant at ${this.url}${lastError ? ` (${lastError})` : ''}`));
        }
        if (this.closedByUser) return;
        if (wasConnected) log.warn('Home Assistant connection lost, reconnecting in 5s');
        setTimeout(() => this.connect().catch((e) => log.warn('Reconnect failed: %s', e.message)), 5000);
      });
      ws.on('error', (e) => { lastError = e.message; log.debug('HA websocket error: %s', e.message); });
    });
  }

  close() {
    this.closedByUser = true;
    if (this.ws) this.ws.close();
  }

  send(payload) {
    if (!this.connected) return Promise.reject(new Error('Not connected to Home Assistant'));
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, ...payload }));
    });
  }

  async subscribe(eventType, handler) {
    const sub = { eventType, handler, id: null };
    this.subscriptions.push(sub);
    if (this.connected) await this._subscribeOne(sub);
  }

  async _subscribeOne(sub) {
    const id = this.id;
    sub.id = id;
    await this.send({ type: 'subscribe_events', event_type: sub.eventType });
  }

  async _resubscribe() {
    for (const sub of this.subscriptions) {
      try { await this._subscribeOne(sub); } catch (e) { log.warn('Subscribe %s failed: %s', sub.eventType, e.message); }
    }
  }

  getStates() { return this.send({ type: 'get_states' }); }
  getEntityRegistry() { return this.send({ type: 'config/entity_registry/list' }); }
  getDeviceRegistry() { return this.send({ type: 'config/device_registry/list' }); }
  getAreaRegistry() { return this.send({ type: 'config/area_registry/list' }); }

  callService(domain, service, target, data = {}) {
    const t0 = Date.now();
    return this.send({ type: 'call_service', domain, service, target, service_data: data })
      .then((r) => { log.info('-> %s.%s %j %j (%d ms)', domain, service, target, data, Date.now() - t0); return r; });
  }
}

module.exports = { HomeAssistant };
