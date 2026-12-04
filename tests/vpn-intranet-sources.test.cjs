'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {desiredHosts} = require('../skills/clash-smart-routing/scripts/vpn-intranet.cjs');

function inventory(t, type) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-inventory-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const file = path.join(root, 'source');
  return text => {
    fs.writeFileSync(file, text);
    return desiredHosts([{type, path: file}]);
  };
}

test('frpc selects active HTTP/S proxies by original name and enabled flag', t => {
  const parse = inventory(t, 'frpc-toml');
  const proxies = [
    '[[proxies]]', 'name="web"', 'type="https"', 'customDomains=["web.example.test"]',
    '[[proxies]]', 'name="off"', 'type="http"', 'enabled=false', 'customDomains=["off.example.test"]',
    '[[proxies]]', 'name="extra"', 'type="http"', 'customDomains=["extra.example.test"]',
    '[[proxies]]', 'name="tcp"', 'type="tcp"', 'customDomains=["unused.example.test"]'
  ].join('\n');
  const withStart = start => 'serverAddr="10.12.0.4"\nuser="user-prefix"\nstart=' + start + '\n' + proxies;
  assert.deepEqual(parse(withStart('["web","off","tcp"]')), {'web.example.test': '10.12.0.4'});
  assert.deepEqual(parse(withStart('[]')), {'extra.example.test': '10.12.0.4', 'web.example.test': '10.12.0.4'});
});

test('unsupported and malformed FRP input fails without quoting source values', t => {
  const parse = inventory(t, 'frpc-toml');
  const base = 'serverAddr="192.168.11.2"\n';
  assert.throws(() => parse(base + 'start=["{{ .Envs.WEB_NAME }}"]'), /templated frpc/);
  assert.throws(() => parse(base + 'start="web"'), /start list/);
  assert.throws(() => parse(base + '[[proxies]]\ntype="https"\nenabled="false"'), /Invalid frpc proxy/);
  assert.throws(() => parse(base + 'auth.token="private-fixture-value'),
    {message: 'Invalid frpc TOML'});
});

test('private IPv6 mappings use canonical unscoped addresses and exact, DNS-only names', t => {
  const parse = inventory(t, 'hosts');
  assert.deepEqual(parse('FD00:0:0:0:0:0:0:1 web.example.test\nfd00::1 WEB.Example.Test.'),
    {'web.example.test': 'fd00::1'});
  for (const line of ['fd00::1%utun2 web.example.test', '10.0.0.5 127.1', '10.0.0.5 0xa9.0xfe.0xa9.0xfe',
    '10.0.0.5 API.CLAUDE.AI.']) assert.throws(() => parse(line));
});
