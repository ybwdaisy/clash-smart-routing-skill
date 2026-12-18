'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto'),net=require('node:net');
const router=require('./clash-router.cjs'),ready=require('./client-readiness.cjs');
const KEYS=['http_proxy','https_proxy','all_proxy','no_proxy','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY'];
const base=()=>process.env.PROXY_HOME||path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'proxy');
const file=name=>path.join(base(),name);
function read(name,fallback=null){try{return JSON.parse(fs.readFileSync(file(name),'utf8'));}catch{return fallback;}}
function write(name,value){const text=typeof value==='string'?value:JSON.stringify(value,null,2)+'\n';const f=file(name);if(fs.existsSync(f)&&fs.readFileSync(f,'utf8')===text)return false;router.writePrivate(f,text);return true;}
function cleanEnv(env=process.env){return Object.fromEntries(Object.entries(env).filter(([k])=>!KEYS.includes(k)&&!['PROXY_SHELL_MODE','PROXY_CONTEXT'].includes(k)));}
function defaults(){return {recoveryEnabled:true,learningEnabled:true,noProxy:['localhost','127.0.0.1','::1','.local','.lan','.internal']};}
function settings(){return {...defaults(),...read('settings.json',{})};}
// Interactive edits must preserve unrelated settings, including unknown fields.
function readSettingsForEdit(){
 let raw;
 try{raw=fs.readFileSync(file('settings.json'),'utf8')}catch(e){if(e.code==='ENOENT')return {};throw e;}
 let data;
 try{data=JSON.parse(raw)}catch{throw Error('settings.json 格式错误，请先修复文件');}
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('settings.json 顶层必须是对象');
 return data;
}

function editSettings(edit){
 fs.mkdirSync(base(),{recursive:true,mode:0o700});
 const lock=file('settings-edit.lock');
 try{fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});}
 catch(e){if(e.code==='EEXIST')throw Error('另一个设置编辑尚未结束。请重试；若持续失败，请核对 '+lock+' 中的进程。');throw e;}
 try{
  const data=readSettingsForEdit();
  const before=JSON.stringify(data);
  const result=edit(data);
  if(JSON.stringify(data)!==before)write('settings.json',data);
  return result;
 }finally{fs.unlinkSync(lock);}
}
function noProxy(values){if(!Array.isArray(values)||values.some(x=>typeof x!=='string'||!x||!/^[-A-Za-z0-9_.*:/]+$/.test(x)))throw Error('Invalid no_proxy entry');return [...new Set(values)].join(',');}
function hostsAddresses(file){
 const hosts=new Map();
 if(!file)return hosts;
 let text;try{text=fs.readFileSync(file,'utf8')}catch(e){if(e.code==='ENOENT')return hosts;throw e}
 for(const line of text.split(/\r?\n/)){
  const [ip,...aliases]=line.split('#',1)[0].trim().split(/\s+/);
  if(!net.isIP(ip))continue;
  for(const alias of aliases){
   if(!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.?$/.test(alias))continue;
   const name=alias.toLowerCase().replace(/\.$/,'');
   if(!hosts.has(name))hosts.set(name,new Set());
   hosts.get(name).add(ip);
  }
 }
 return hosts;
}
function hostsNames(file){return [...hostsAddresses(file).keys()];}
function variables(context,config=settings(),systemHostsFile='/etc/hosts'){
 if(context.phase!=='ready')return Object.fromEntries(KEYS.map(k=>[k,null]));
 const vpn=require('./vpn-intranet.cjs'), applied=vpn.appliedSettings(context);
 const hosts=applied.vpnHosts??{};
 const configured=hostsAddresses(config.noProxyHostsFile);
 let aliases=[...configured.keys()];
 if(router.engine.validTailnet(applied.tailnet?.zone))aliases.push('.'+applied.tailnet.zone);
 if(Object.keys(hosts).length){
  let system;
  try{system=config.noProxyHostsFile===systemHostsFile?configured:hostsAddresses(systemHostsFile)}catch{system=new Map()}
  aliases=vpn.bypassNames(hosts,system,aliases);
 }
 const http='http://127.0.0.1:'+context.ports.http,socks=context.ports.socks?'socks5h://127.0.0.1:'+context.ports.socks:null,bypass=noProxy([...config.noProxy,...aliases]);
 return {http_proxy:http,https_proxy:http,all_proxy:socks,no_proxy:bypass,HTTP_PROXY:http,HTTPS_PROXY:http,ALL_PROXY:socks,NO_PROXY:bypass};
}
const quote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";
function shell(context,config=settings()){
 const lines=['# Managed by proxy; generated from verified local listener state.'];
 for(const [key,value]of Object.entries(variables(context,config)))lines.push(value===null?'unset '+key:'export '+key+'='+quote(value));
 lines.push('export PROXY_CONTEXT='+quote(context.generation||context.phase), '_PROXY_HTTP_PORT='+quote(context.phase==='ready'?context.ports.http:''));
 return lines.join('\n')+'\n';
}
const {LABEL:VERGE_SERVICE,CORE:VERGE_CORE,processRows,serviceOwns}=require('./verge-service.cjs');
function netstatPids(text,port){
 const ids=[];
 for(const line of text.split('\n')){
  const fields=line.trim().split(/\s+/);
  if(!/^tcp[46]$/.test(fields[0])||fields[5]!=='LISTEN'||!fields[3]?.endsWith('.'+port))continue;
  const owner=fields.slice(6).find(s=>/^[^\s:]+:\d+$/.test(s));
  if(owner)ids.push(owner.slice(owner.lastIndexOf(':')+1));
 }
 return [...new Set(ids)];
}
function ownsListener(port,selection,deps={}){
 const run=deps.run||((cmd,args)=>cp.spawnSync(cmd,args,{encoding:'utf8',timeout:2000}));
 const ids=run('/usr/sbin/lsof',['-nP','-t','-a','-iTCP:'+port,'-sTCP:LISTEN']);
 let pids=ids.status===0?[...new Set(ids.stdout.trim().split(/\s+/).filter(x=>/^\d+$/.test(x)))]:[];
 // A user's lsof cannot see root-owned service sockets on macOS. netstat
 // still reports the kernel's listener PID; never accept a port by name alone.
 if(!pids.length){const sockets=run('/usr/sbin/netstat',['-anv','-p','tcp']);if(sockets.status===0)pids=netstatPids(sockets.stdout,port)}
 if(!pids.length)return false;
 const processes=run('/bin/ps',['-p',pids.join(','),'-o','pid=,ppid=,uid=,comm=']);
 if(processes.status!==0)return false;
 for(const row of processRows(processes.stdout)){
  if(row.exe.startsWith(selection.app+'/Contents/MacOS/')||selection.client==='clash-app'&&row.exe===selection.app+'/Contents/PlugIns/ClashmacOSExtension.appex/Contents/MacOS/ClashmacOSExtension')return true;
  if(selection.client!=='verge'||row.exe!==VERGE_CORE)continue;
  const service=run('/bin/launchctl',['print','system/'+VERGE_SERVICE]);
  if(service.status!==0)continue;
  const parents=run('/bin/ps',['-p',String(row.ppid),'-o','pid=,ppid=,uid=,comm=']);
  if(parents.status===0&&serviceOwns(row,processRows(parents.stdout)[0],service.stdout))return true;
 }
 return false;
}
function flCoreOwns(selection,run=(cmd,args)=>cp.spawnSync(cmd,args,{encoding:'utf8',timeout:2000})){
 if(selection.client!=='flclash'||!Number.isInteger(selection.pid))return false;
 const ps=run('/bin/ps',['-axo','pid=,ppid=,uid=,comm=']);if(ps.status!==0)return false;
 const rows=processRows(ps.stdout),gui=rows.find(x=>x.pid===selection.pid);
 return gui?.uid===process.getuid()&&gui.exe===selection.app+'/Contents/MacOS/FlClash'&&rows.some(x=>x.exe===selection.app+'/Contents/MacOS/FlClashCore'&&x.uid===0&&x.ppid===gui.pid);
}
function systemMatches(proxy,ports){return ['http','https'].every(k=>proxy[k]?.enabled&&['127.0.0.1','localhost','::1'].includes(proxy[k].host)&&proxy[k].port===ports.http)&&(!ports.socks||(proxy.socks?.enabled&&proxy.socks.port===ports.socks&&['127.0.0.1','localhost','::1'].includes(proxy.socks.host)));}
async function discover(deps={}){
 const selection=(deps.select||router.activeSelection)();
 if(selection.status!=='active')return {phase:selection.status,selection};
 const clientName=selection.appName||path.basename(selection.app,'.app');let tun={enabled:null};
 try{
  const ctx=(deps.load||router.load)(selection.root),api=(deps.api||router.controller)(ctx,{followActive:true,timeoutMs:1500});
  const live=await api('GET','/configs');
  tun={enabled:typeof live.tun?.enable==='boolean'?live.tun.enable:null,stack:live.tun?.stack||null,device:live.tun?.device||null};
  if(ctx.client==='clash-app'&&!ctx.config.rules?.length)await api('GET','/proxies');
  const ports={http:Number(live['mixed-port']||live.port||0),socks:Number(live['mixed-port']||live['socks-port']||0)};
  if(!Number.isInteger(ports.http)||ports.http<=0||ports.http>65535)throw Error('No supported HTTP listener');
  const owns=deps.owns||ownsListener,listen=deps.listener||ready.listener;
  for(const port of new Set([ports.http,ports.socks].filter(Boolean))){
   if(!await listen(port))throw Error('Listener is not owned by the active client');
   if(!await owns(port,selection)){
    const service=require('./verge-service.cjs');
    // HTTP and SOCKS share a mixed listener. A standalone SOCKS port cannot
    // be verified by an HTTP request and continues to require OS ownership.
    const rootCore=ctx.client==='verge'?!!service.socketPath():ctx.client==='flclash'?flCoreOwns(selection):false;
    if(deps.owns||port!==ports.http||!rootCore||!await service.verifyListener(port,api))throw Error('Listener is not owned by the active client');
   }
  }
  const proxy=(deps.systemProxy||ready.systemProxy)();
  const generation=crypto.createHash('sha256').update(JSON.stringify([selection.root,selection.pid,ports])).digest('hex').slice(0,16);
  const vpn=ctx.client==='clash-app'?(deps.vpnStatus||require('./clash-app-client.cjs').vpnStatus)():null;if(vpn&&!vpn.connected)throw Error('Clash native VPN is not connected');
  return {phase:'ready',transport:vpn?'native-vpn':'system-proxy',vpn,tun,capabilities:ctx.capabilities,selection,clientName,ports,generation,systemProxy:{matches:systemMatches(proxy,ports)},checkedAt:Date.now()};
 }catch(e){return {phase:'starting',selection,clientName,tun,reason:e.message,checkedAt:Date.now()};}
}
function launchctl(action,key,value){
 if(!KEYS.includes(key))throw Error('Unexpected proxy variable');
 const args=[action,key,...(value===undefined?[]:[value])];
 const r=cp.spawnSync('/bin/launchctl',args,{encoding:'utf8',timeout:2000,env:cleanEnv()});
 if(action==='getenv')return r.status===0?(r.stdout.trim()||null):null;
 if(r.status!==0)throw Error('Cannot update launchd proxy environment');
}
function syncLaunchd(values,ops=launchctl,ownership=read('environment-owner.json')){
 const current=Object.fromEntries(KEYS.map(k=>[k,ops('getenv',k)]));
 const owner=ownership||{baseline:current,last:current};
 if(KEYS.some(k=>current[k]!==owner.last[k]))return {ok:false,conflict:true,ownership:owner};
 const applied=[];
 try{for(const k of KEYS){if(current[k]===values[k])continue;ops(values[k]===null?'unsetenv':'setenv',k,values[k]===null?undefined:values[k]);applied.push(k);}}
 catch(e){for(const k of applied.reverse())ops(current[k]===null?'unsetenv':'setenv',k,current[k]===null?undefined:current[k]);throw e;}
 const next={...owner,last:values};if(ops===launchctl)write('environment-owner.json',next);
 return {ok:true,changed:applied.length>0,ownership:next};
}
function restoreLaunchd(ops=launchctl,ownership=read('environment-owner.json')){
 if(!ownership)return;for(const key of KEYS)if(ops('getenv',key)===ownership.last[key])ops(ownership.baseline[key]===null?'unsetenv':'setenv',key,ownership.baseline[key]===null?undefined:ownership.baseline[key]);
}
function guiReady(state){return state.transport==='native-vpn'?state.vpn?.connected===true:state.systemProxy?.matches===true;}
module.exports={flCoreOwns,netstatPids,processRows,serviceOwns,hostsNames,guiReady,defaults,KEYS,base,file,read,write,cleanEnv,settings,readSettingsForEdit,editSettings,noProxy,variables,quote,shell,discover,ownsListener,systemMatches,launchctl,syncLaunchd,restoreLaunchd};
