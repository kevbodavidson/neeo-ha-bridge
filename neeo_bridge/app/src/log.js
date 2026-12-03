'use strict';
const util = require('util');

const LEVELS = { debug: 10, info: 20, warning: 30, error: 40 };
let current = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] || LEVELS.info;
const tag = process.env.NEEO_BRAIN_TAG ? `[${process.env.NEEO_BRAIN_TAG}] ` : '';

function out(level, args) {
  if (LEVELS[level] < current) return;
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  process.stdout.write(`${ts} ${level.toUpperCase().padEnd(7)} ${tag}${util.format(...args)}\n`);
}

module.exports = {
  setLevel(l) { current = LEVELS[l] || current; },
  debug: (...a) => out('debug', a),
  info: (...a) => out('info', a),
  warn: (...a) => out('warning', a),
  error: (...a) => out('error', a),
};
