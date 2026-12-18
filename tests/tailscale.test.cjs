'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const scripts = '../skills/clash-smart-routing/scripts/';
const {tailnetFromDNS} = require(scripts + 'intranet-doctor.cjs');
const {engine} = require(scripts + 'clash-router.cjs');
const vpn = require(scripts + 'vpn-intranet.cjs');
const context = require(scripts + 'proxy-context.cjs');

const dns = (name, device = 'utun7') => `resolver #3
  domain   : ${name}.
  nameserver[0] : 100.100.100.100
  nameserver[1] : fd7a:115c:a1e0::53
  if_index : 31 (${device})
  reach    : 0x00000003 (Reachable,Transient Connection)
`;
test('only an unambiguous active MagicDNS suffix on a separate tunnel qualifies', () => {
  const good = dns('Tail-Test.ts.net');
  assert.deepEqual(tailnetFromDNS(dns('corp.test') + good + good, 'utun2'), {zone:'tail-test.ts.net',device:'utun7'});
  for (const text of ['', good.replace('domain', 'search domain[0]'), good.replace('Reachable', 'Not Reachable'),
    good.replace('100.100.100.100','192.0.2.1'),good + dns('other.ts.net'), good + dns('tail-test.ts.net','utun9'),
    dns('ts.net'),dns('*.ts.net'),dns('corp.test'),dns('evil.ts.net.test'),dns('a.b.ts.net'),
    dns('test.ts.net','utun2'),dns('test.ts.net','en0')]) {
    assert.equal(tailnetFromDNS(text, 'utun2'), null, text);
  }
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'proxy-tailnet-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const state = {phase:'ready', selection:{client:'verge',root}, ports:{http:17890}};
  const file = path.join(root,'smart-routing-state','settings.json');
  fs.mkdirSync(path.dirname(file));
  const config = {rules:['MATCH,main'],proxies:[{type:'ss',name:'main'}],
    dns:{'nameserver-policy':{'+.manual.test':'192.0.2.1'},'fake-ip-filter':['manual.test']}};
  let owned, count = 0;
  const router = {load:()=>({}), controller:()=>{}, apply:async (_,__,args)=>{
    const saved = {...vpn.appliedSettings(state), ...args};
    owned = vpn.prepareCandidate(config,saved.vpnHosts,owned,{},saved.vpnZones,saved.vpnBindings,saved.tailnet);
    engine.apply(config,saved);
    fs.writeFileSync(file,JSON.stringify(saved));
    count++;
  }};
  const sync = (suffix, zones, external) => vpn.synchronize(state,undefined,router,zones,async()=>['utun8'],external,typeof suffix==='string'?{zone:suffix,device:'utun7'}:suffix);
  const env = () => context.variables(state,{noProxy:['localhost']}).NO_PROXY;
  return {sync,config,env,count:()=>count};
}

test('first login, repeated discovery, read failure, network switch and logout',async t=>{
  const {sync,config,env,count} = fixture(t);
  const direct = () => config['rule-providers']['smart-routing-vpn-0'].payload;
  await sync(null);
  assert.equal(count(),0);
  await sync('alpha.ts.net');
  await sync('alpha.ts.net');
  await sync(undefined);
  assert.equal(count(),1);
  assert.equal(env(),'localhost,.alpha.ts.net');
  assert.ok(direct().includes('+.alpha.ts.net'));
  assert.equal(config.dns['nameserver-policy']['+.alpha.ts.net'],'100.100.100.100#utun7');
  assert.ok(config.dns['fake-ip-filter'].includes('+.alpha.ts.net'));
  await sync({zone:'alpha.ts.net',device:'utun9'});
  assert.equal(config.dns['nameserver-policy']['+.alpha.ts.net'],'100.100.100.100#utun9');
  assert.equal(config.proxies.find(p=>p.name===engine.bindingName('tailscale'))['interface-name'],'utun9');
  await sync('beta.ts.net');
  assert.equal(env(),'localhost,.beta.ts.net');
  assert.ok(!JSON.stringify(config).includes('alpha.ts.net'));
  assert.ok(direct().includes('+.beta.ts.net'));
  await sync(null);
  assert.equal(count(),4);
  assert.equal(env(),'localhost');
  assert.ok(!JSON.stringify(config).includes('.ts.net'));
  assert.deepEqual(config.dns,{'nameserver-policy':{'+.manual.test':'192.0.2.1'},'fake-ip-filter':['manual.test']});
  assert.equal(config.rules.at(-1),'MATCH,main');
});

test('MagicDNS never joins OpenVPN or bypasses an explicit Multi VPN rejection',async t=>{
  const {sync,config,env} = fixture(t);
  await sync('alpha.ts.net',{domains:['.corp.test']});
  assert.deepEqual(Array.from(config['rule-providers']['smart-routing-openvpn'].payload),['.corp.test']);
  assert.ok(config['rule-providers']['smart-routing-vpn-0'].payload.includes('+.alpha.ts.net'));
  for (const device of ['utun7','utun8']) assert.ok(config.proxies.some(p=>p.type==='direct' && p['interface-name']===device));
  const zone = '.private.alpha.ts.net';
  await sync('alpha.ts.net',undefined,{zones:{domains:[zone],dnsOnly:[]},bindings:[{zone,device:null,via:'openvpn'}],hosts:{}});
  assert.equal(env(),'localhost');
  assert.ok(!config.proxies.some(p=>p.name===engine.bindingName('tailscale')));
  assert.ok(config.rules.includes('RULE-SET,smart-routing-vpn-0,REJECT'));
  assert.ok(!config['rule-providers']['smart-routing-lan-domain'].payload.includes('+.alpha.ts.net'));
});

test('user-owned policy and filter survive automatic removal, conflicting DNS is rejected',async t=>{
  const {sync,config} = fixture(t);
  config.dns['nameserver-policy']['+.alpha.ts.net']='100.100.100.100#utun7';
  config.dns['fake-ip-filter'].push('+.alpha.ts.net');
  await sync('alpha.ts.net');
  await sync(null);
  assert.equal(config.dns['nameserver-policy']['+.alpha.ts.net'],'100.100.100.100#utun7');
  assert.equal(config.dns['fake-ip-filter'].filter(x=>x==='+.alpha.ts.net').length,1);
  config.dns['nameserver-policy']['+.beta.ts.net']='192.0.2.1';
  await assert.rejects(sync('beta.ts.net'),/Conflicting VPN DNS/);
  assert.equal(config.dns['nameserver-policy']['+.beta.ts.net'],'192.0.2.1');
});
