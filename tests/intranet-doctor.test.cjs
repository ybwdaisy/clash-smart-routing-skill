'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const doctor=require('../skills/clash-smart-routing/scripts/intranet-doctor.cjs');
const cli=require('../skills/clash-smart-routing/scripts/proxy-cli.cjs');
const record=(ip,status='NXDOMAIN')=>({addresses:ip?[ip]:[],status:ip?'answer':status});
const internal='10.20.30.40';
const scoped='resolver #1\n  nameserver[0] : 203.0.113.1\nresolver #2\n  domain : corp.example.test\n  nameserver[0] : 10.0.0.53\n';
function fixture({system=internal,clash=internal,iface='utun2',port=443,direct=false,proxy=false}={}){
  return {
    discover:async()=>({phase:'ready',clientName:'fixture',selection:{root:'fixture'},ports:{http:17897},tun:{enabled:true,device:'utun8'}}),
    load:()=>({config:{dns:{enable:true,listen:'0.0.0.0:15353'}}}),
    controller:()=>async(method)=>{assert.equal(method,'GET');return {Status:clash?0:3,Answer:clash?[{data:clash}]:[]}},
    command:async(file)=>file.endsWith('scutil')?scoped:file.endsWith('route')?' interface: '+iface:system?'ip_address: '+system:'',
    resolveAt:async(_,server)=>record(server==='10.0.0.53:53'?internal:clash),
    service:async(url,p)=>{assert.equal(Number(url.port || 443),port);const reachable=p?proxy:direct;return {reachable,http:reachable?200:null}}
  };
}
test('scoped company DNS and Clash NXDOMAIN identify the split-DNS failure',async()=>{
  const result=await doctor.run('git.corp.example.test',fixture({clash:null}));
  assert.deepEqual(result.scopedDNS[0].addresses,[internal]);
  assert.match(result.conclusion,/nameserver-policy/);
});
test('Clash-only name keeps its working local proxy path',async()=>{
  const result=await doctor.run('http://git.corp.example.test:8080',fixture({system:null,proxy:true,port:8080}));
  assert.match(result.conclusion,/NO_PROXY/);assert.equal(result.direct.reachable,false);
});
test('distinguish a fake answer from a real address captured by the active TUN',async()=>{
  const fake=await doctor.run('git.corp.example.test',fixture({clash:'198.18.0.23'}));
  assert.match(fake.conclusion,/Fake-IP/);assert.equal(fake.routes.length,1);
  const wrong=await doctor.run('git.corp.example.test',fixture({iface:'utun8'}));
  assert.match(wrong.conclusion,/路由指向/);
  const ok=await doctor.run('git.corp.example.test',fixture({direct:true,proxy:true}));
  assert.match(ok.conclusion,/无需/);
});
test('validates targets before discovery and does not select generic DNS for private probes',async()=>{
  for(const input of ['--repair','https://user:pw@host.test','https://host.test/path','https://host.test/?id=1'])
    await assert.rejects(cli.main(['doctor',input]),/hostname/);
  assert.deepEqual(doctor.scopedResolvers('other.example.test',scoped),[]);
  assert.equal(doctor.localListener({enable:true,listen:'10.1.1.1:53'}),null);
  assert.equal(doctor.localListener({enable:true,listen:'[::]:5353'}),'[::1]:5353');
});
test('CLI routes a named target to diagnostics in human and JSON modes', async t=>{
  const run=doctor.run;
  t.mock.method(doctor,'run',target=>run(target,fixture({direct:true,proxy:true})));
  const result=await cli.main(['doctor','git.corp.example.test','--json']);
  assert.equal(result.proxy.reachable,true);
  assert.match(await cli.main(['doctor','git.corp.example.test']),/Clash DNS/);
});

function vpnFixture({systemIPs=[internal], peer=internal, vpnDevice='utun2', rule='*.corp.example.test', ...options}={}) {
  const deps=fixture({direct:true, ...options});
  const run=deps.command;
  deps.discover=async()=>({phase:'ready',selection:{client:'verge',root:'fixture'},ports:{http:17897},tun:{enabled:true,device:'utun8'}});
  deps.service=async(_,port)=>port?{reachable:false,http:502,peer:'127.0.0.1'}:{reachable:true,http:302,peer};
  deps.command=async(file,args)=>{
    if(file.endsWith('dscacheutil')) return systemIPs.map(ip=>'ip_address: '+ip).join('\n');
    if(args[0]==='--proxy')return 'ExceptionsList : <array> {\n  0 : '+rule+'\n}';
    if(args[0]!=='--nc')return run(file,args);
    if(args[1]==='list')return '* (Connected) 12345678-1111-2222-3333-123456789abc VPN (org.openvpn.client.app) "fixture"';
    return 'Connected\n  InterfaceName : '+vpnDevice+'\n';
  };
  return deps;
}
test('OpenVPN bypass requires consistent OS answers, an observed peer and the connected VPN interface',async()=>{
  const run=(opts,host='git.dev.corp.example.test')=>doctor.run('http://'+host,vpnFixture(opts));
  const r=await run({});
  assert.deepEqual(r.openVPNBypass,{host:'git.dev.corp.example.test',interface:'utun2',systemException:'*.corp.example.test'});
  assert.match(r.conclusion,/系统已有/);
  assert.equal((await run({},'corp.example.test')).openVPNBypass.systemException,null);
  for (const opts of [{vpnDevice:'utun5'},{iface:'utun8'},{peer:'10.20.30.99'},
    {systemIPs:[internal,'203.0.113.8']},{systemIPs:[internal,'198.18.0.1']},{systemIPs:[]}]){
    assert.equal((await run(opts)).openVPNBypass,null);
  }
});
test('explicit env bypass adds only the probed hostname, is repeatable and can be removed offline', async t=>{
  const context=require('../skills/clash-smart-routing/scripts/proxy-context.cjs');
  const settings={noProxy:['untouched.test'],vpnIntranetZones:{domains:['.corp.example.test']}};
  t.mock.method(context,'editSettings',edit=>edit(settings));
  const run=doctor.run;
  const origin='http://git.dev.corp.example.test';
  let deps=vpnFixture({});
  t.mock.method(doctor,'run',input=>run(input,deps));
  const add=()=>cli.main(['intranet','bypass','add',origin]);
  await add();await add();
  assert.deepEqual(settings.noProxy,['untouched.test','git.dev.corp.example.test']);
  deps=vpnFixture({vpnDevice:'utun5'});
  await assert.rejects(cli.main(['intranet','bypass','add','http://other.corp.example.test']),/未添加/);
  t.mock.method(doctor,'run',()=>{throw Error('unexpected network probe')});
  await cli.main(['intranet','bypass','remove',origin]);
  assert.deepEqual(settings,{noProxy:['untouched.test'],vpnIntranetZones:{domains:['.corp.example.test']}});
});
