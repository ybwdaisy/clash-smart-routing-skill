'use strict';
const fs=require('node:fs'),cp=require('node:child_process');
const c=require('./proxy-context.cjs'),r=require('./clash-router.cjs'),manager=require('./proxy-manager.cjs');
const recoveryPolicy=require('./recovery-policy.cjs');
function workerReport(state,kind){if(state?.phase!=='ready')return null;const file=require('node:path').join(state.selection.root,'smart-routing-state',kind==='recovery'?'node-watchdog-report.json':'monitor-report.json');try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
async function status(){
 const state=await c.discover(),cached=c.read('runtime.json'),expected=c.variables(state),actual=Object.fromEntries(c.KEYS.map(k=>[k,c.launchctl('getenv',k)]));
 return {...state,selectionMode:'automatic',manager:manager.serviceStatus(),eventMode:cached?.eventMode||'not-running',metrics:cached?.metrics,
  shell:{optOut:process.env.PROXY_SHELL_MODE==='off',matches:c.KEYS.every(k=>(process.env[k]||null)===expected[k])},launchd:{matches:c.KEYS.every(k=>actual[k]===expected[k]),existingAppsNeedRestart:true},
  recoveryPolicy:recoveryPolicy.policy(),workers:cached?.workers||{},vpnIntranet:state.generation && state.generation===cached?.generation ? cached.vpnIntranet : undefined,recovery:workerReport(state,'recovery'),learning:workerReport(state,'learning')};
}
function summary(s,brief=false){const lines=['当前客户端：'+(s.clientName||'未确定')+'（自动跟随）'];
 if(s.phase==='ready')lines.push('代理端口：HTTP '+s.ports.http+(s.ports.socks?' / SOCKS '+s.ports.socks:''));else lines.push('状态：'+s.phase+(s.reason?'（'+s.reason+'）':''));
 lines.push('TUN 虚拟网卡：'+(s.tun?.enabled===true?'已开启':s.tun?.enabled===false?'已关闭':'未知')+(s.tun?.enabled===true&&s.tun.device?'（'+s.tun.device+'）':''));
 lines.push('当前终端：'+(s.shell.optOut?'已关闭':s.shell.matches?'已同步':'未同步；运行 proxy on'), 'GUI 网络：'+(s.transport==='native-vpn'?(s.vpn?.connected?'原生 VPN 已连接':'原生 VPN 未连接'):(s.systemProxy?.matches?'系统代理已同步':s.tun?.enabled===true?'TUN 已开启；系统代理未开启或不匹配':'系统代理未就绪')), '新 GUI 进程环境：'+(s.launchd.matches?'已同步':'未同步'));
 if(s.recoveryPolicy){
  const last=s.workers?.recovery?.enabled&&s.recovery?.selectedNode;
  lines.push(recoveryPolicy.describe(s.recoveryPolicy.regions)+(s.recoveryPolicy.agyChecks?' · AGY 检测已开启':'')+(last?' · 上次检测 '+last:''));
 }
 if(!brief && s.vpnIntranet && s.vpnIntranet.status!=='disabled'){
  const labels={'stale':'VPN 规则已过期，受管域名暂时拒绝访问','configured':'配置已应用，内网服务未验证','runtime-mismatch':'运行配置与内网设置不一致','waiting-for-verge':'等待 Clash Verge','sync-failed':'配置同步或核验失败'};
  if(s.vpnIntranet.tailnet && s.vpnIntranet.status==='configured')
   lines.push('Tailscale：*.'+s.vpnIntranet.tailnet.zone+' → MagicDNS / DIRECT ('+s.vpnIntranet.tailnet.device+')');
  for(const binding of s.vpnIntranet.bindings || [])
   lines.push(binding.zone+' → '+binding.via+' · '+(binding.device || (binding.offline ? '已断开，公网按原规则，内网阻止' : '不可用，已阻止')));
  lines.push('内网：'+(labels[s.vpnIntranet.status]||'待核验')+'。可运行 proxy doctor <域名>');
 }
 if(!brief)lines.push('后台管理：'+(s.manager.running?'运行中':'未运行')+'；事件模式：'+s.eventMode,'旧 GUI/常驻进程不会被修改环境；必要时重新启动该 App。');return lines.join('\n');}
async function feature(kind,args){const action=args[0]||'status';if(!['on','off','status'].includes(action))throw Error('Use on|off|status');
 if(action!=='status'){c.editSettings(settings=>{settings[kind==='recovery'?'recoveryEnabled':'learningEnabled']=action==='on';});}
 const state=c.read('runtime.json'),requestedEnabled=c.settings()[kind==='recovery'?'recoveryEnabled':'learningEnabled'],unavailable=kind==='learning'&&state?.capabilities?.learning===false;
 return {feature:kind,followingApp:state?.clientName||null,enabled:requestedEnabled&&!unavailable,requestedEnabled,reason:unavailable?'native-app-managed-configuration':null,worker:state?.workers?.[kind]||null,report:workerReport(state,kind)};}
async function intranetBypass(args) {
 const [action, input] = args;
 if (args.length !== 2 || !['add','remove'].includes(action))
  throw Error('用法：proxy intranet bypass add/remove <主机或 HTTP(S) 来源地址>');
 const doctor = require('./intranet-doctor.cjs');
 const url = doctor.targetURL(input);
 const host = url.hostname;
 if (action === 'add') {
  require('./vpn-intranet.cjs').desiredZones({domains:[host]});
  const report = await doctor.run(url.origin);
  if (!report.openVPNBypass) throw Error('未添加环境绕过。' + report.conclusion);
 }
 return c.editSettings(settings => {
  const names = settings.noProxy ?? c.defaults().noProxy;
  c.noProxy(names);
  if (action === 'add' && names.includes(host)) return host + ' 已在 noProxy 中';
  if (action === 'remove' && !names.includes(host)) return host + ' 未在 noProxy 中';
  settings.noProxy = action === 'add' ? [...names,host] : names.filter(name => name !== host);
  return '已更新 ' + host + ' 的环境绕过。新终端生效；Verge 的系统代理绕过列表单独保存。';
 });
}
function intranet(args){
 const {desiredZones}=require('./vpn-intranet.cjs');
 const [action='list',...rest]=args;
 if(action==='bypass')return intranetBypass(rest);
 if(action==='list' && rest.length===0){
  const zones=desiredZones(c.readSettingsForEdit().vpnIntranetZones);
  return ['内网直连后缀：'+(zones.domains.join(', ')||'（无）'),'仅真实 DNS 后缀：'+(zones.dnsOnly.join(', ')||'（无）')].join('\n');
 }
 const [input,option]=rest;
 if(!['add','remove'].includes(action)||!input||rest.length>2||(option!==undefined&&option!=='--dns-only'))
  throw Error('用法：proxy intranet list | proxy intranet add/remove <域名后缀> [--dns-only]');
 const field=option==='--dns-only'?'dnsOnly':'domains';
 const [domain]=desiredZones({[field]:[input]})[field];
 return c.editSettings(settings=>{
  const zones=desiredZones(settings.vpnIntranetZones);
  const names=zones[field];
  if(action==='add' && names.includes(domain))return domain+' 已在列表中';
  if(action==='remove' && !names.includes(domain))return domain+' 未在列表中';
  const next=action==='add'?[...names,domain]:names.filter(name=>name!==domain);
  settings.vpnIntranetZones={...settings.vpnIntranetZones,[field]:desiredZones({[field]:next})[field]};
  return (action==='add'?'已添加 ':'已移除 ')+domain+'。Verge/Rev 后台同步结果见 proxy status。';
 });
}
async function main(argv){const args=[...argv],command=args.shift()||'on';
 if(command==='region')return recoveryPolicy.command(args);
 if(command==='auto' && args[0]==='agy')return recoveryPolicy.agyCommand(args.slice(1));
 if(command==='direct')return require('./proxy-direct.cjs').command(args);
 if(['help','--help','-h'].includes(command))return 'proxy [on|off|status|region|direct|intranet|doctor|check|recover|auto|monitor|config|audit|exec|setup|uninstall]\nproxy region list | set <code> [...] | reset (filter recovery only, excludes HK)\nproxy auto agy on|off|status (optional Antigravity probes and local error detection)\nproxy direct list | add/remove <domain> (Verge/Rev, includes subdomains)\nproxy intranet list | add/remove <suffix> [--dns-only] (Multi VPN: add <suffix> --via openvpn|ruijie|tailscale)\nproxy intranet public list | add/remove <hostname> (Multi VPN)\nproxy intranet bypass add/remove <host or HTTP(S) origin>\nproxy doctor <host or HTTP(S) origin> [--json] checks intranet DNS, routes and service access.\nBare proxy enables this terminal. proxy off affects this terminal only.\nproxy setup --fresh rebuilds legacy proxy configuration after backup (Verge/Rev); add --dry-run to preview.\nproxy setup --dry-run previews installation; proxy setup --rollback restores the last transaction.\nproxy check --gui probes a new native process using system proxy and launchd environment.';
 const bridge=require('./multi-vpn.cjs');
 if(command==='intranet'){
  if(bridge.active() && ['list','add','remove','public'].includes(args[0] || 'list'))
   return bridge.forward(args.length ? args : ['list']);
  if(args[0]==='public')throw Error('请先安装并启动支持公网例外的 Multi VPN');
  return intranet(args);
 }
 if(command==='doctor' && args.length===1 && args[0]!=='--json' && bridge.active()){
  const host=require('./intranet-doctor.cjs').targetURL(args[0]).hostname;
  if(bridge.manages(host, bridge.snapshot()))return bridge.forward(['doctor',...args]);
 }
 if(command==='setup'){if(args.some(x=>!['--rollback','--fresh','--dry-run'].includes(x))||args.includes('--rollback')&&args.length!==1)throw Error('Use setup [--fresh] [--dry-run] or setup --rollback');return args.includes('--rollback')?require('./proxy-install.cjs').rollback():require('./proxy-install.cjs').setup({dryRun:args.includes('--dry-run'),fresh:args.includes('--fresh')});}
 if(command==='check'&&args.includes('--gui'))return require('./proxy-gui.cjs').probe();
 if(command==='uninstall')return require('./proxy-install.cjs').uninstall();
 if(command==='doctor' && args.some(arg=>arg!=='--json')){
  const targets=args.filter(arg=>arg!=='--json');
  if(targets.length!==1)throw Error('Use proxy doctor <host or HTTP(S) origin> [--json]');
  const doctor=require('./intranet-doctor.cjs');
  const report=await doctor.run(targets[0]);
  return args.includes('--json')?report:doctor.format(report);
 }
 if(command==='status'||command==='doctor'){const s=await status();return args.includes('--json')?s:summary(s,args.includes('--brief'));}
 if(command==='env'){
  const state=args.includes('--cached')?c.read('runtime.json',{phase:'not-running'}):await c.discover();
  if(state.phase!=='ready'){if(args.includes('--quiet'))return c.shell(state);throw Error('No verified client listener is ready: '+state.phase)}
  return args.includes('--json')?c.variables(state):c.shell(state);
 }
 if(command==='on'||command==='off')throw Error('Current-shell changes require the installed zsh wrapper. Run: source ~/.config/zsh/proxy.zsh');
 if(command==='exec'){
  if(args[0]==='--')args.shift();if(!args.length)throw Error('proxy exec -- <command>');const state=await c.discover();if(state.phase!=='ready')throw Error('Proxy listener is not ready');
  const env={...c.cleanEnv(),...Object.fromEntries(Object.entries(c.variables(state)).filter(([,v])=>v!==null))};
  const child=cp.spawnSync(args[0],args.slice(1),{stdio:'inherit',env});if(child.error)throw child.error;process.exitCode=child.status??1;return;
 }
 if(command==='auto')return feature('recovery',args);
 if(command==='tun-dns')return require('./tun-dns.cjs').command(args);
 if(command==='monitor')return feature('learning',args);
 if(command==='config'&&args[0]==='pair-clash-app'){const opts={};args.shift();while(args.length){const k=args.shift();if(k==='--allow-native-vpn'){opts.allowNativeVpn=true;continue}if(!['--controller','--secret-file'].includes(k)||!args.length)throw Error('Use config pair-clash-app --controller <local URL> --secret-file <private file> --allow-native-vpn');opts[k==='--controller'?'controller':'secretFile']=args.shift();}return require('./clash-app-client.cjs').register(opts);}
 if(command==='config')return r.main(args);
 if(['recover','plan','rollback','check'].includes(command)){
  const result=await require('./node-recovery.cjs').main([command,...args]);
  if(!['recovered','planned','rolled-back','public-endpoint-ok'].includes(result.status))process.exitCode=1;
  return args.includes('--json')?result:require('./node-recovery.cjs').summary(result);
 }
 if(command==='audit')return require('./traffic-audit.cjs').main(args);
 if(command==='export'&&args.shift()==='shadowrocket')return require('./shadowrocket.cjs').main(args);
 throw Error('Commands: setup, on, off, status, region, direct, doctor, check, recover, plan, rollback, config, auto, monitor, env, exec, audit, export, uninstall');
}
if(require.main===module)main(process.argv.slice(2)).then(result=>{if(result!==undefined)console.log(typeof result==='string'?result:JSON.stringify(result,null,2))}).catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={main,status,summary,feature};
