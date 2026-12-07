'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const dgram=require('node:dgram'),http=require('node:http'),cp=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');
const {engine}=require('../skills/clash-smart-routing/scripts/clash-router.cjs');
const {resolveAt}=require('../skills/clash-smart-routing/scripts/intranet-doctor.cjs');
const core=process.env.MIHOMO_TEST_BIN || '/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo';

async function listenUDP(t) {
  const socket=dgram.createSocket('udp4');
  socket.bind(0,'127.0.0.1'); await once(socket,'listening');
  if(t)t.after(()=>socket.close());
  return socket;
}
async function resolver(t,corp) {
  const socket=await listenUDP(t);
  socket.on('message',(query,remote)=>{
    let end=12;
    while(end<query.length && query[end])end+=query[end]+1;
    if(end+5>query.length)return;
    const type=query.readUInt16BE(end+1);
    const a=corp && type===1;
    const header=Buffer.from(query.subarray(0,12));
    header.writeUInt16BE(corp?0x8180:0x8183,2);header.writeUInt16BE(a?1:0,6);
    header.fill(0,8);
    const rr=Buffer.from('c00c000100010000000100047f000001','hex');
    socket.send(Buffer.concat([header,query.subarray(12,end+5),a?rr:Buffer.alloc(0)]),remote.port,remote.address);
  });
  return 'udp://127.0.0.1:'+socket.address().port;
}
async function httpPort(){
  const server=http.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port;await new Promise(done=>server.close(done));return port;
}
test('Verge DNS suffix with split upstreams and a real service behind the local proxy', {skip:!fs.existsSync(core)}, async t=>{
  const corp=await resolver(t,true), outside=await resolver(t,false);
  const service=http.createServer((req,res)=>{res.writeHead(204);res.end()});
  service.listen(0,'127.0.0.1');await once(service,'listening');t.after(()=>service.close());
  const host='git.corp.example.test';
  const zone='corp.example.test';
  const overlay=engine.apply({rules:['MATCH,main'],proxies:[{type:'ss',name:'main'}]}, {vpnZones:{domains:[zone,'.branch.example.test']}});
  for(const scoped of [false,true]){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'proxy-split-dns-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const reserved=await listenUDP(), listener='127.0.0.1:'+reserved.address().port;
    await new Promise(done=>reserved.close(done));
    const port=await httpPort(), provider='smart-routing-lan-domain';
    const cfg={'mixed-port':port,'rule-providers':{[provider]:overlay['rule-providers'][provider]},
      rules:['RULE-SET,'+provider+',DIRECT','MATCH,REJECT'],tun:{enable:false},
      dns:{...overlay.dns,enable:true,listen:listener,'enhanced-mode':'fake-ip','fake-ip-range':'198.18.0.1/16',
        nameserver:[outside],...(scoped?{'nameserver-policy':{['+.'+zone]:corp,'+.branch.example.test':corp}}:{})}};
    const file=path.join(root,'config.json');fs.writeFileSync(file,JSON.stringify(cfg));
    const child=cp.spawn(core,['-d',root,'-f',file],{stdio:'ignore'});
    const done=once(child,'exit');
    try{
      let control;
      for(let i=0;i<25 && child.exitCode===null;i++){
        control=await resolveAt('outside.example.test',listener);
        if(control.addresses.length)break;
        await sleep(40);
      }
      assert.match(control?.addresses[0] || '',/^198\.18\./);
      const result=await resolveAt(host,listener);
      if(!scoped){assert.equal(result.status,'NXDOMAIN');continue;}
      assert.deepEqual(result.addresses,['127.0.0.1']);
      async function request(name) {
        const authority=name+':'+service.address().port;
        return new Promise((resolve,reject)=>{
          const req=http.request({host:'127.0.0.1',port,method:'HEAD',path:'http://'+authority+'/',headers:{host:authority}},
            res=>{res.resume();resolve(res.statusCode)});
          req.setTimeout(3000,()=>req.destroy(Error('local proxy timeout')));req.on('error',reject);req.end();
        });
      }
      for(const name of [zone,host,'git.branch.example.test','api.git.branch.example.test','v1.api.git.branch.example.test']){
        assert.deepEqual((await resolveAt(name,listener)).addresses,['127.0.0.1'],name);
        assert.equal(await request(name),204,name);
      }
      for(const name of ['branch.example.test','otherbranch.example.test']){
        assert.match((await resolveAt(name,listener)).addresses[0],/^198\.18\./,name);
        assert.notEqual(await request(name).catch(()=>null),204,name);
      }
    }finally{child.kill('SIGTERM');await done;}
  }
});
