'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {variables} = require('../skills/clash-smart-routing/scripts/proxy-context.cjs');

test('automatic bypass requires matching system hosts, including with default hosts-file integration', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-bypass-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const systemHosts = path.join(root, 'system-hosts');
  const lastApplied = path.join(root, 'smart-routing-state');
  fs.mkdirSync(lastApplied);
  const vpnHosts = {
    'split.example.test': '10.10.0.1',
    'conflict.example.test': '10.10.0.2',
    'mixed.example.test': '10.10.0.3',
    'confirmed.example.test': 'fd10::1',
    'manual.example.test': '10.10.0.4'
  };
  fs.writeFileSync(path.join(lastApplied, 'settings.json'), JSON.stringify({vpnHosts}));
  fs.writeFileSync(systemHosts, [
    '192.0.2.2 conflict.example.test',
    '10.10.0.3 mixed.example.test',
    '192.0.2.3 mixed.example.test',
    'fd10:0:0:0:0:0:0:1 Confirmed.Example.Test.',
    '10.10.0.5 example.test unrelated.test'
  ].join('\n'));
  const state = {phase: 'ready', selection: {client: 'verge', root}, ports: {http: 17890}};
  const config = {noProxy: ['manual.example.test'], noProxyHostsFile: systemHosts};
  const env = variables(state, config, systemHosts);
  assert.equal(env.NO_PROXY, 'manual.example.test,confirmed.example.test,unrelated.test');
  assert.equal(env.no_proxy, env.NO_PROXY);
  assert.equal(env.https_proxy, 'http://127.0.0.1:17890');

  // A separate inventory is not part of the operating system resolver.
  const configured = path.join(root, 'extra-hosts');
  fs.writeFileSync(configured, '10.10.0.1 split.example.test other.test\n');
  config.noProxyHostsFile = configured;
  assert.equal(variables(state, config, systemHosts).NO_PROXY,
    'manual.example.test,other.test,confirmed.example.test');
  fs.unlinkSync(systemHosts);
  assert.equal(variables(state, config, systemHosts).NO_PROXY, 'manual.example.test,other.test');
});
