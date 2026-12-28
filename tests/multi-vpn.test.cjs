'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const scripts = '../skills/clash-smart-routing/scripts/';
const {engine} = require(scripts+'clash-router.cjs');
const vpn = require(scripts+'vpn-intranet.cjs');
const bridge = require(scripts+'multi-vpn.cjs');

function fixture() {
  return {version:1,generatedAt:100,hosts:{},dnsOnly:['.dns.test'],bindings:[
    {zone:'.corp.test',via:'openvpn',device:'utun1'},
    {zone:'.dev.corp.test',via:'ruijie',device:'utun2',dns:'10.1.2.3'}
  ]};
}
const config = () => ({proxies:[{name:'main',type:'ss'}],rules:['MATCH,main']});
function apply(input, data) {
  return engine.apply(input,{vpnZones:data.zones,vpnBindings:data.bindings,vpnHosts:data.hosts});
}
test('per-VPN split, priority, REJECT when disconnected, no stale nodes on removal',()=>{
  const data = bridge.decode(fixture(),110);
  const actual = apply(config(),data);
  assert.deepEqual(Array.from(actual.rules.slice(4,6)),[
    'RULE-SET,smart-routing-vpn-0,'+engine.bindingName('ruijie'),
    'RULE-SET,smart-routing-vpn-1,'+engine.bindingName('openvpn')
  ]);
  assert.equal(actual['rule-providers']['smart-routing-vpn-0'].payload[0],'.dev.corp.test');
  assert.equal(actual.dns['nameserver-policy']['.dev.corp.test'],'10.1.2.3');
  assert(!actual.dns['fake-ip-filter'].includes('+.corp.test'));
  assert.equal(actual.rules.at(-1),'MATCH,main');
  assert.equal(apply(actual,data).proxies.length,3);
  data.bindings[0].device = null;
  apply(actual,data);
  assert.equal(actual.rules[4],'RULE-SET,smart-routing-vpn-0,REJECT');
  assert.equal(actual.proxies.length,2);
  assert.equal(engine.apply(actual,{}).proxies.length,1);
});
test('expired bindings reject traffic and malformed snapshots are refused',()=>{
  const result=apply(config(),bridge.decode(fixture(),50000));
  assert(result.rules.slice(4,6).every(r=>r.endsWith(',REJECT')));
  for(const change of [{version:2},{hosts:{'bad.test':'1.2.3.4'}},
    {bindings:[{zone:'.corp.test',device:'en1',via:'openvpn'}]},
    {bindings:[{zone:'.openai.com',device:null,via:'ruijie'}]}])
    assert.throws(()=>bridge.decode({...fixture(),...change},120));
});
test('legacy upgrade and rollback remove only owned DNS records',()=>{
  const data=bridge.decode(fixture(),100);
  const raw=config();
  raw.dns={'nameserver-policy':{'.user.test':'10.10.10.1'}};
  const own=vpn.prepareCandidate(raw,{},undefined,{},data.zones,data.bindings);
  apply(raw,data);
  vpn.prepareCandidate(raw,{},own,{}, {}, []);
  assert.deepEqual(raw.dns['nameserver-policy'],{'.user.test':'10.10.10.1'});
});
test('migration suppresses legacy interface discovery and uninstall restores it',async()=>{
  const state={phase:'ready',selection:{client:'verge',root:'/nonexistent-fixture'}};
  let args;
  const router={load:()=>({}),controller:()=>{},apply:async(_,__,next)=>{args=next}};
  await vpn.synchronize(state,[],router,{},()=>assert.fail('legacy path'),bridge.decode(fixture(),100));
  assert.equal(args.vpnInterface,null);
  assert.equal(args.vpnBindings.length,2);
  await vpn.synchronize(state,[],router,{domains:['.old.test']},async()=>['utun6']);
  assert.equal(args.vpnInterface,'utun6');
  assert.equal(args.vpnBindings,null);
});

test('only managed targets delegate diagnostics; apex and unrelated hosts keep their diagnostics',()=>{
  const data=bridge.decode(fixture(),100);
  assert(bridge.manages('a.b.corp.test',data));
  assert(!bridge.manages('corp.test',data));
  assert(!bridge.manages('other.test',data));
  assert(!bridge.manages('badcorp.test',data));
});

test('advertise the bridge without acknowledging unverified, stale or mismatched rules',()=>{
  const data=bridge.decode(fixture(),110);
  const status={status:'configured',bindings:data.bindings};
  const ack=bridge.acknowledgement(data,status);
  assert.equal(ack.version,1);
  assert.match(ack.fingerprint,/^[0-9a-f]{64}$/);
  for(const v of [null,{...data,stale:true},{...data,bindings:[]}])
    assert.equal(bridge.acknowledgement(v,status).fingerprint,null);
  assert.equal(bridge.acknowledgement(data,{...status,status:'runtime-mismatch'}).fingerprint,null);
  for(const changed of [{...data,hosts:{'git.test':'10.0.0.1'}},{...data,zones:{dnsOnly:[]}}])
    assert.notEqual(bridge.acknowledgement(changed,status).fingerprint,ack.fingerprint);
  assert.deepEqual(bridge.acknowledgement(bridge.decode(fixture(),120),status),ack);
});
test('only fresh, explicitly offline zones can fall through to normal public rules',()=>{
  const raw=fixture();
  Object.assign(raw.bindings[1],{device:null,offline:true});
  const data=bridge.decode(raw,110), out=apply(config(),data);
  const providers=out['rule-providers'];
  const rule=providers['smart-routing-vpn-0'];
  assert.equal(rule.behavior,'classical');
  assert.match(rule.payload[0],/IP-CIDR,172\.16\.0\.0\/12/);
  assert.match(rule.payload[0],/IP-CIDR6,2000::\/3/);
  assert.match(providers['smart-routing-vpn-1'].payload[0],/NOT,\(\(AND,/);
  assert(!providers['smart-routing-lan-domain'].payload.includes('.corp.test'));
  assert.equal(out.rules.at(-1),'MATCH,main');
  assert.equal(apply(config(),bridge.decode(raw,50000))['rule-providers']['smart-routing-vpn-0'].behavior,'domain');
  raw.bindings[1].device='utun3';
  assert.equal(apply(config(),bridge.decode(raw,110)).rules[4],'RULE-SET,smart-routing-vpn-0,'+engine.bindingName('ruijie'));
});
test('parallel Tunnelblick routes use independent outbounds across swaps and disconnects',()=>{
  const raw=fixture();
  for(const b of raw.bindings)b.via='tunnelblick';
  const out=apply(config(),bridge.decode(raw,110));
  const targets=()=>out.proxies.filter(p=>p.type==='direct').map(p=>p.name);
  const name=nic=>engine.bindingName('tunnelblick',nic);
  assert.deepEqual(Array.from(targets()),[name('utun2'),name('utun1')]);
  assert.equal(out.rules[4],'RULE-SET,smart-routing-vpn-0,'+name('utun2'));
  raw.bindings[1].device='utun7';
  apply(out,bridge.decode(raw,120));
  assert.deepEqual(Array.from(targets()),[name('utun7'),name('utun1')]);
  raw.bindings[0].device=null;
  apply(out,bridge.decode(raw,125));
  assert.deepEqual(Array.from(targets()),[name('utun7')]);
  assert.equal(out.rules[5],'RULE-SET,smart-routing-vpn-1,REJECT');
  apply(out,bridge.decode(raw,50000));
  assert.equal(targets().length,0);
  assert.equal(out.rules.at(-1),'MATCH,main');
});
test('Tunnelblick refuses non-utun interfaces and unrelated reserved name collisions',()=>{
  const raw=fixture();
  Object.assign(raw.bindings[0],{via:'tunnelblick',device:'en0'});
  assert.throws(()=>bridge.decode(raw,110));
  raw.bindings[0].device='utun10';
  const c=config();
  c.proxies.push({name:engine.bindingName('tunnelblick','utun10'),type:'direct'});
  assert.throws(()=>apply(c,bridge.decode(raw,110)),/collision/);
});

test('public hostname only skips its VPN and broader parents; nested names and stale guards stay private',()=>{
  const raw=fixture(), host='www.dev.corp.test';
  raw.bindings[1].publicHosts=[host];
  const data=bridge.decode(raw,110), out=apply(config(),data);
  assert(!bridge.manages(host,data));
  assert(bridge.manages('nested.'+host,data));
  assert(bridge.manages('git.dev.corp.test',data));
  assert(bridge.manages('www.corp.test',data));
  for(const i of [0,1]){
    const provider=out['rule-providers']['smart-routing-vpn-'+i];
    assert.equal(provider.behavior,'classical');
    assert(provider.payload[0].includes('NOT,((DOMAIN,'+host+'))'));
    assert(!provider.payload[0].includes('DOMAIN-SUFFIX,'+host));
  }
  assert.deepEqual(Array.from(out.rules),Array.from(apply(config(),bridge.decode(fixture(),110)).rules));
  assert.equal(out.dns['nameserver-policy']['.dev.corp.test'],'10.1.2.3');
  const stale=bridge.decode(raw,50000);
  assert(bridge.manages(host,stale));
  assert.equal(apply(config(),stale).rules[4],'RULE-SET,smart-routing-vpn-0,REJECT');
  assert.equal(apply(config(),stale)['rule-providers']['smart-routing-vpn-0'].behavior,'domain');
  Object.assign(raw.bindings[1],{device:null,offline:true});
  const offline=apply(config(),bridge.decode(raw,110))['rule-providers']['smart-routing-vpn-0'];
  assert.match(offline.payload[0],/IP-CIDR,10\.0\.0\.0/);
  assert(!offline.payload[0].includes(host));
});
test('public list participates in acknowledgement; invalid or mapped names cannot become public',()=>{
  const raw=fixture(), data=bridge.decode(raw,110), status={status:'configured',bindings:data.bindings};
  const b=raw.bindings[0];
  for(const bad of ['www.corp.test',['corp.test'],['badcorp.test'],['*.corp.test'],['bad,DIRECT.corp.test'],['WWW.corp.test'],[null],Array(65).fill('www.corp.test')]){
    b.publicHosts=bad;
    assert.throws(()=>bridge.decode(raw,110));
  }
  b.publicHosts=['www.corp.test'];
  const changed=bridge.decode(raw,110);
  assert.equal(bridge.acknowledgement(changed,status).fingerprint,null);
  raw.hosts['www.corp.test']='10.0.0.2';
  assert.throws(()=>bridge.decode(raw,110));
});
test('local public-host settings survive upgrade, explicit binding list replaces them',()=>{
  const bindings=bridge.decode(fixture(),110).bindings, names=['www.corp.test'];
  assert(engine.vpnProviderFor(bindings,1,names).payload[0].includes('DOMAIN,www.corp.test'));
  bindings[1].publicHosts=[];
  assert.equal(engine.vpnProviderFor(bindings,1,names).behavior,'domain');
});
test('proxy intranet public forwards to the optional Multi VPN CLI only',async t=>{
  const cli=require(scripts+'proxy-cli.cjs');
  t.mock.method(bridge,'active',()=>true);
  t.mock.method(bridge,'forward',args=>args);
  const args=['public','add','www.corp.test'];
  assert.deepEqual(await cli.main(['intranet',...args]),args);
  bridge.active.mock.mockImplementation(()=>false);
  await assert.rejects(cli.main(['intranet',...args]),/Multi VPN/);
});
