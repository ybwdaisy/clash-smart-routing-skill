'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const scripts = '../skills/clash-smart-routing/scripts';
const vpn = require(scripts + '/vpn-intranet.cjs');
const context = require(scripts + '/proxy-context.cjs');
const {engine} = require(scripts + '/clash-router.cjs');

test('non-FRP and FRP sources share one transactional routing and environment flow', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-intranet-'));
  try {
    const hosts = path.join(root, 'inventory'), frpc = path.join(root, 'client.toml');
    const sources = [{type: 'hosts', path: hosts}, {type: 'frpc-toml', path: frpc}];
    fs.writeFileSync(hosts, '10.20.30.40 first.example.test # local inventory\n');
    fs.writeFileSync(frpc, 'serverAddr="192.168.15.2"\n[[proxies]]\ntype="https"\ncustomDomains=[\n "Frp.Example.Test.",\n]\n[[proxies]]\ntype="tcp"\ncustomDomains=["ignored.example.test"]\n');
    const initial = {rules: ['MATCH,existing'], proxies: [{name: 'existing', type: 'ss'}], hosts: {'manual.example.test': '10.20.30.60'}, dns: {'fake-ip-filter': ['manual.example.test']}};
    const state = {phase: 'ready', selection: {client: 'verge', root}, ports: {http: 17890}};
    const settings = path.join(root, 'smart-routing-state', 'settings.json');
    fs.mkdirSync(path.dirname(settings));
    let config = initial, ownership, applyCount = 0, fail = false;
    const router = {load: () => ({}), controller: () => {}, apply: async (_, __, args) => {
      if (fail) throw Error('fixture reload failed');
      ownership = vpn.prepareCandidate(config, args.vpnHosts, ownership);
      config = engine.apply(config, args);
      fs.writeFileSync(settings, JSON.stringify(args));
      applyCount++;
    }};
    await vpn.synchronize(state, sources, router);
    assert.deepEqual(config.hosts, {'manual.example.test': '10.20.30.60', 'first.example.test': '10.20.30.40', 'frp.example.test': '192.168.15.2'});
    assert(config['rule-providers']['smart-routing-lan-domain'].payload.includes('frp.example.test'));
    assert(!config['rule-providers']['smart-routing-lan-domain'].payload.includes('+.frp.example.test'));
    await vpn.synchronize(state, sources, router);
    assert.equal(applyCount, 1);
    assert.deepEqual(await vpn.synchronize(state, undefined, router), {status: 'sync-failed', entries: 2});
    await assert.rejects(vpn.synchronize(state, null, router), /must be an array/);
    assert.equal(applyCount, 1);
    const systemHosts = path.join(root, 'system-hosts');
    fs.writeFileSync(systemHosts, '10.20.30.40 first.example.test second.example.test\n');
    fs.writeFileSync(hosts, '10.20.30.40 second.example.test\n');
    const bypass = () => context.variables(state, {noProxy: ['manual.example.test']}, systemHosts).NO_PROXY;
    fail = true;
    await assert.rejects(vpn.synchronize(state, sources, router), /fixture reload failed/);
    assert.match(bypass(), /first\.example\.test/);
    fail = false;
    await vpn.synchronize(state, sources, router);
    assert(!Object.hasOwn(config.hosts, 'first.example.test'));
    assert.deepEqual(new Set(config.dns['fake-ip-filter']), new Set(['manual.example.test', 'second.example.test', 'frp.example.test']));
    assert.equal(bypass(), 'manual.example.test,second.example.test');
    await vpn.synchronize(state, [], router);
    assert.deepEqual(config.hosts, {'manual.example.test': '10.20.30.60'});
    assert.equal(bypass(), 'manual.example.test');
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('opt-in VPN zones synchronize independently of host sources and retire cleanly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-intranet-zones-'));
  try {
    const state = {phase: 'ready', selection: {client: 'verge', root}, ports: {http: 17890}};
    const settings = path.join(root, 'smart-routing-state', 'settings.json');
    fs.mkdirSync(path.dirname(settings));
    let config = {rules: ['MATCH,existing'], proxies: [{name: 'existing', type: 'ss'}], dns: {'fake-ip-filter': ['manual.example.test']}};
    let ownership, applyCount = 0;
    const router = {load: () => ({}), controller: () => {}, apply: async (_, __, args) => {
      ownership = vpn.prepareCandidate(config, args.vpnHosts, ownership, {}, args.vpnZones);
      config = engine.apply(config, args);
      fs.writeFileSync(settings, JSON.stringify(args));
      applyCount++;
    }};
    const zones = {domains: ['Corp.Example.Test.'], dnsOnly: ['.ingress.example.test']};
    const bypass = () => context.variables(state, {noProxy: ['localhost']}).NO_PROXY;
    assert.deepEqual(await vpn.synchronize(state, undefined, router), {status: 'disabled'});
    await vpn.synchronize(state, undefined, router, zones);
    assert.deepEqual(config.dns['fake-ip-filter'], ['manual.example.test', '+.corp.example.test', '.ingress.example.test']);
    const lanDomains = Array.from(config['rule-providers']['smart-routing-lan-domain'].payload);
    assert.deepEqual(lanDomains.filter(name => name.includes('example.test')), ['+.corp.example.test']);
    assert.equal(bypass(), 'localhost');
    assert.equal(context.variables(state,{noProxy:['localhost','.corp.example.test']}).NO_PROXY,
      'localhost,.corp.example.test');
    assert.deepEqual(vpn.bypassNames({'app.corp.example.test': '10.20.30.40'}, new Map(), ['corp.example.test', '.corp.example.test']), []);
    await vpn.synchronize(state, undefined, router, zones);
    assert.equal(applyCount, 1);
    await assert.rejects(vpn.synchronize(state, undefined, router, {domains: ['github.com']}), /protected/);
    assert.equal(bypass(), 'localhost');
    await vpn.synchronize(state, undefined, router, {domains:['.corp.example.test']});
    assert.deepEqual(config.dns['fake-ip-filter'], ['manual.example.test','.corp.example.test']);
    assert.deepEqual(Array.from(config['rule-providers']['smart-routing-lan-domain'].payload).filter(n=>n.includes('example.test')),['.corp.example.test']);
    await vpn.synchronize(state, undefined, router, {});
    assert.deepEqual(config.dns['fake-ip-filter'], ['manual.example.test']);
    assert.equal(bypass(), 'localhost');
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('protected names and conflicting or public mappings are rejected', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-intranet-'));
  try {
    const file = path.join(root, 'hosts'), source = [{type: 'hosts', path: file}];
    for (const line of ['10.0.0.1 github.com', '203.0.113.1 public.example.test', '10.0.0.1 *.example.test', '10.0.0.1 conflict.example.test\n10.0.0.2 conflict.example.test']) {
      fs.writeFileSync(file, line);
      assert.throws(() => vpn.desiredHosts(source));
    }
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('recheck live rules on reload even when applied settings are unchanged', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-live-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const state = {phase:'ready', generation:'client-a', selection:{client:'verge',root}};
  const settings = path.join(root, 'smart-routing-state','settings.json');
  fs.mkdirSync(path.dirname(settings));
  const zones = {domains:['.corp.example.test'],dnsOnly:[]};
  fs.writeFileSync(settings,JSON.stringify({vpnZones:zones}));
  const config = engine.apply({rules:['MATCH,main'],proxies:[{name:'main',type:'ss'}]}, {vpnZones:zones});
  let live=true, reads=0, clock=0;
  const provider='smart-routing-lan-domain';
  const router={load:()=>({config}),controller:()=>async(method,route)=>{
    assert.equal(method,'GET'); reads++;
    const rules=config.rules.map(rule=>{
      const [,payload,proxy]=rule.split(',');return {type:'RuleSet',payload,proxy};
    });
    return route==='/rules' ? {rules:live?rules:[]} :
      {providers:{[provider]:{ruleCount:5}}};
  }};
  const inspect=vpn.runtimeInspector(router,()=>clock);
  const sync=await vpn.synchronize(state,undefined,router,zones);
  assert.equal((await inspect(state,sync,1)).serviceVerified,false);
  assert.equal((await inspect(state,sync,1)).status,'configured');
  assert.equal(reads,2);
  live=false;
  assert.equal((await inspect(state,sync,2)).status,'runtime-mismatch');
  live=true; clock=300001;
  assert.equal((await inspect(state,sync,2)).status,'configured');
  config.dns['fake-ip-filter']=[];
  assert.equal((await inspect(state,sync,3)).status,'runtime-mismatch');
});

test('OpenVPN zones follow interface changes without widening terminal or browser matches', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-reconnect-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const settings = path.join(root, 'smart-routing-state', 'settings.json');
  fs.mkdirSync(path.dirname(settings));
  const state = {phase: 'ready', selection: {client: 'verge', root}, tun: {device: 'utun1'}, ports: {http: 17890}};
  let config = {rules: ['MATCH,main'], proxies: [{name: 'main', type: 'ss'}]};
  let applied = 0;
  const router = {load: () => ({}), controller: () => {}, apply: async (_, __, args) => {
    config = engine.apply(config, args);
    fs.writeFileSync(settings, JSON.stringify(args));
    applied++;
  }};
  const zones = {domains: ['.corp.example.test'], dnsOnly: ['.dns.example.test']};
  const sync = devices => vpn.synchronize(state, [], router, zones, async () => devices);
  const nodes = () => config.proxies.filter(p => p.name === engine.vpnOutbound);
  await sync(['utun8']);
  const provider = 'smart-routing-openvpn';
  assert.deepEqual(Array.from(config['rule-providers'][provider].payload), zones.domains);
  assert(config.rules.indexOf('RULE-SET,' + provider + ',' + engine.vpnOutbound) <
    config.rules.indexOf('RULE-SET,smart-routing-private,DIRECT'));
  assert.equal(nodes()[0]['interface-name'], 'utun8');
  assert.equal(context.variables(state, {noProxy: ['localhost']}).NO_PROXY, 'localhost');
  await sync(['utun8']);
  assert.equal(applied, 1);
  await sync(['utun12']);
  assert.equal(nodes().length, 1);
  assert.equal(nodes()[0]['interface-name'], 'utun12');
  for (const devices of [[], ['utun1'], ['utun8', 'utun12']]) {
    await sync(devices);
    assert.equal(nodes().length, 0);
    assert.equal(config['rule-providers'][provider], undefined);
    assert(config.rules.includes('MATCH,main'));
  }
});

test('a subscription node with the OpenVPN outbound name is preserved', () => {
  const config = {rules: ['MATCH,main'], proxies: [{name: 'main', type: 'ss'}, {name: engine.vpnOutbound, type: 'direct'}]};
  assert.throws(() => engine.apply(config, {vpnZones: {domains: ['.example.test']}, vpnInterface: 'utun10'}), /collision/);
  assert.equal(config.proxies.length, 2);
});

test('OpenVPN discovery accepts only connected OpenVPN Connect services with known interfaces', async () => {
  const {openVPNInterfaces} = require(scripts + '/intranet-doctor.cjs');
  const id = '12345678-1234-1234-1234-123456789abc';
  const service = '* (Connected) ' + id + ' VPN (org.openvpn.client.app)';
  const list = [service, service.replace('Connected', 'Disconnected'),
    service.replace('org.openvpn.client.app', 'io.tailscale.ipn.macos')].join('\n');
  const queries = [];
  const cmd = async (_, args) => {
    queries.push(args);
    return args[1] === 'list' ? list : 'Connected\n  InterfaceName : utun12\n';
  };
  assert.deepEqual(await openVPNInterfaces(cmd), ['utun12']);
  assert.equal(queries.length, 2);
  assert.deepEqual(await openVPNInterfaces(async (_, args) => args[1] === 'list' ? list : null), []);
});
