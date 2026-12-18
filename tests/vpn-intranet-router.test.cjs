'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const cp = require('node:child_process');
const base = '../skills/clash-smart-routing/scripts/';
const router = require(base + 'clash-router.cjs');
const active = require(base + 'active-client.cjs');
const service = require(base + 'verge-service.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-routing-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const write = router.writePrivate;
  const ctx = {root, scriptFile: path.join(root, 'profiles/Script.js'), stateDir: path.join(root, 'smart-routing-state'),
    runtimeFile: path.join(root, 'runtime.yaml'), subscriptionFile: path.join(root, 'subscription.yaml')};
  const raw = {mode: 'rule', 'mixed-port': 17890, tun: {enable: true},
    proxies: [{name: 'Node', type: 'ss'}], 'proxy-groups': [{name: 'Main', type: 'select', proxies: ['Auto']},
      {name: 'Auto', type: 'url-test', proxies: ['Node']}], rules: ['MATCH,Main']};
  ctx.config = structuredClone(raw); ctx.subscription = structuredClone(raw);
  write(ctx.scriptFile, 'function main(c) { return c }');
  for (const file of [ctx.runtimeFile, ctx.subscriptionFile]) write(file, JSON.stringify(raw));
  write(path.join(ctx.stateDir, 'settings.json'), '{"monitorEnabled":true}');
  write(path.join(ctx.stateDir, 'learned.yaml'), 'payload: [DOMAIN,test.example.test]\n');
  const overlay = router.engine.apply(structuredClone(raw), {monitorEnabled: true});
  for (const p of Object.values(overlay['rule-providers'])) {
    if (p.type === 'http') write(path.join(root, p.path), 'fixture cache');
  }
  t.mock.method(cp, 'spawnSync', (bin, args) => {
    assert.equal(bin, process.execPath);
    assert.equal(args[0], '-t');
    return {status: 0, stdout: '', stderr: ''};
  });
  const state = {
    active: structuredClone(raw), reloads: 0, fixed: 'Node', pins: [],
    config: {mode: 'rule', tun: {enable: true}, 'mixed-port': 17890, port: 0},
  };
  async function api(method, route, body) {
    if (route === '/version') return {};
    if (route === '/configs') return state.config;
    if (method === 'PUT' && route.startsWith('/configs?')) {
      state.active = JSON.parse(fs.readFileSync(body.path, 'utf8'));
      state.reloads++;
      state.fixed = null;
      return;
    }
    if (route === '/proxies') return {proxies: {
      [router.engine.group]: {type: 'Selector', all: ['Main'], now: 'Main'},
      Main: {type: 'Selector', now: 'Auto'}, Auto: {type: 'URLTest', now: 'Node', fixed: state.fixed, all: ['Node']}, Node: {type: 'Shadowsocks'},
    }};
    if (method === 'PUT' && route === '/proxies/Auto') {
      state.fixed = body.name; state.pins.push(body.name); return;
    }
    if (route === '/rules') return {rules: state.active.rules.map(line => {
      const [kind, payload, proxy] = line.split(',');
      return {type: kind === 'RULE-SET' ? 'RuleSet' : kind, payload, proxy};
    })};
    if (route === '/providers/rules') return {providers:
      Object.fromEntries(Object.keys(state.active['rule-providers']).map(name => [name, {ruleCount: 1}]))};
    assert.fail('Unexpected fixture endpoint: ' + route);
  }
  function apply(vpnHosts, io) {return router.apply(ctx, api, {core: process.execPath, vpnHosts}, io);}
  return {ctx, state, apply, api};
}

test('late VPN sync failures restore ownership, last applied hosts, runtime and a cleared pin', async t => {
  const {ctx, state, apply} = fixture(t);
  const host = 'app.example.test';
  await apply({[host]: '10.0.0.1'});
  assert.deepEqual(state.pins, ['Node']);
  ctx.config = structuredClone(state.active);
  const read = f => fs.readFileSync(f, 'utf8');
  const files = [ctx.scriptFile, ctx.runtimeFile, ctx.subscriptionFile,
    ...['state.json', 'settings.json', 'verification.json', 'learned.yaml'].map(name => path.join(ctx.stateDir, name))];
  const before = files.map(read);
  let fail = true;
  await assert.rejects(apply({[host]: '10.0.0.2'}, {write(file, data) {
    if (file.endsWith('verification.json') && fail) {
      fail = false;
      throw Error('fixture metadata write failure');
    }
    router.writePrivate(file, data);
  }}), /fixture metadata write failure/);
  assert.deepEqual(files.map(read), before);
  assert.equal(state.active.hosts[host], '10.0.0.1');
  assert.equal(state.fixed, 'Node');
  assert.deepEqual(state.pins, ['Node', 'Node', 'Node']);
  await apply({[host]: '10.0.0.2'});
  assert.equal(state.active.hosts[host], '10.0.0.2');
});

test('automatic VPN sync defers when live mode, TUN or listener ports differ from disk', async t => {
  const {ctx, state, apply} = fixture(t);
  const saved = state.config;
  for (const change of [{mode: 'global'}, {tun: {enable: false}}, {'mixed-port': 17891}]) {
    state.config = {...saved, ...change};
    await assert.rejects(apply({'app.example.test': '10.0.0.1'}), /reload deferred/);
    assert.equal(state.reloads, 0);
    assert.equal(fs.existsSync(path.join(ctx.stateDir, 'state.json')), false);
  }
});

test('subscription adoption survives removing an old VPN source and manual settings cannot override managed hosts', async t => {
  const {ctx, state, apply, api} = fixture(t);
  const host = 'app.example.test', address = '10.0.0.1';
  await apply({[host]: address});
  ctx.config = structuredClone(state.active);
  const updates = path.join(ctx.root, 'manual.json');
  router.writePrivate(updates, JSON.stringify({vpnHosts: {[host]: '10.0.0.2'}}));
  await assert.rejects(router.apply(ctx, api, {core: process.execPath, 'settings-file': updates}), /vpnIntranetSources/);
  assert.equal(state.reloads, 1);

  ctx.subscription.hosts = {[host]: address};
  ctx.subscription.dns = {'fake-ip-filter': [host]};
  router.writePrivate(ctx.subscriptionFile, JSON.stringify(ctx.subscription));
  await apply({});
  assert.deepEqual(state.active.hosts, {[host]: address});
  assert.deepEqual(state.active.dns['fake-ip-filter'], [host]);
  const saved = JSON.parse(fs.readFileSync(path.join(ctx.stateDir, 'settings.json')));
  assert.deepEqual(saved.vpnHosts, {});
  assert.equal(saved.monitorEnabled, true);
});

test('service reloads send private config payloads only to the active service socket', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-uds-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const owned = path.join(root, 'owned'), other = path.join(root, 'other'), socket = path.join(root, 'api.sock');
  fs.mkdirSync(owned); fs.mkdirSync(other);
  const configPath = path.join(owned, 'candidate.json'), otherPath = path.join(other, 'candidate.json');
  fs.writeFileSync(configPath, '{"mode":"rule"}'); fs.writeFileSync(otherPath, '{}');
  t.mock.method(os, 'homedir', () => root);
  t.mock.method(active, 'detect', () => ({status: 'active', client: 'verge', root: owned}));
  t.mock.method(service, 'socketPath', () => socket);
  const bodies = [];
  function handle(req, res) {
    let text = '';
    req.on('data', chunk => {text += chunk;});
    req.on('end', () => {bodies.push(JSON.parse(text)); res.end('{}');});
  }
  const local = http.createServer(handle), privileged = http.createServer(handle);
  t.after(() => Promise.all([local, privileged].filter(s => s.listening).map(s => new Promise(resolve => s.close(resolve)))));
  const listen = (s, ...address) => new Promise((resolve, reject) => {s.once('error', reject); s.listen(...address, resolve);});
  await listen(local, 0, '127.0.0.1');
  await listen(privileged, socket);
  const api = dir => router.controller({root: dir, client: 'verge',
    config: {'external-controller': '127.0.0.1:' + local.address().port}}, {followActive: false});
  await api(owned)('PUT', '/configs?force=true', {path: configPath});
  assert.deepEqual(bodies.pop(), {path: '', payload: '{"mode":"rule"}'});
  await assert.rejects(api(owned)('PUT', '/configs?force=true', {path: otherPath}), /inside the client directory/);
  await api(other)('PUT', '/configs?force=true', {path: otherPath});
  assert.deepEqual(bodies, [{path: otherPath}]);
});

test('tailnet changes survive normal reapply and remove only generated DNS entries on logout', async t => {
  const {ctx, api, state, apply} = fixture(t);
  const set = tailnet => router.apply(ctx, api, {core:process.execPath, vpnHosts:{}, tailnet:tailnet && {zone:tailnet,device:'utun7'}});
  state.config.tun['route-address'] = ['192.0.2.0/24'];
  await assert.rejects(set('blue.ts.net'), /TUN/);
  assert.equal(state.reloads, 0);
  delete state.config.tun['route-address'];
  await set('blue.ts.net');
  assert.equal(state.active.dns['nameserver-policy']['+.blue.ts.net'], '100.100.100.100#utun7');
  ctx.config = structuredClone(state.active);
  await apply({});
  assert.ok(state.active['rule-providers']['smart-routing-vpn-0'].payload.includes('+.blue.ts.net'));
  ctx.config = structuredClone(state.active);
  await set(null);
  assert.equal(JSON.stringify(state.active).includes('blue.ts.net'), false);
  assert.equal(fs.readFileSync(ctx.scriptFile,'utf8').includes('blue.ts.net'), false);
  assert.equal(state.fixed, 'Node');
});

test('blocked MagicDNS retries skip staging and backups, including a late TUN change', async t => {
  const {ctx, api, state} = fixture(t);
  const args = {core:process.execPath, vpnHosts:{}, tailnet:{zone:'blue.ts.net',device:'utun7'}};
  const exists = name => fs.existsSync(path.join(ctx.stateDir, name));
  state.config.sniffing = true;
  for (let i = 0; i < 3; i++) await assert.rejects(router.apply(ctx, api, args), /TUN/);
  assert.equal(exists('candidate.json'), false);
  assert.equal(exists('core-check.log'), false);
  assert.equal(exists('backups'), false);
  state.config.sniffing = false;
  let reads = 0;
  const changed = async (method, route, body) => {
    if (route === '/configs' && ++reads === 2) state.config.tun['route-address'] = ['192.0.2.0/24'];
    return api(method, route, body);
  };
  await assert.rejects(router.apply(ctx, changed, args), /TUN/);
  assert.equal(exists('backups'), false);
  assert.equal(state.reloads, 0);
  delete state.config.tun['route-address'];
  await router.apply(ctx, api, args);
  assert.equal(state.reloads, 1);
  assert.equal(fs.readdirSync(path.join(ctx.stateDir, 'backups')).length, 1);
});
