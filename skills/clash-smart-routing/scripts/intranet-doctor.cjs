'use strict';

const {execFile} = require('node:child_process');
const {Resolver} = require('node:dns').promises;
const net = require('node:net');
const {promisify} = require('node:util');
const context = require('./proxy-context.cjs');
const router = require('./clash-router.cjs');
const {ranges, contains} = require('./traffic-audit.cjs');
const exec = promisify(execFile);

function targetURL(input) {
  if (!/^(?:https?:\/\/)?[a-z\d.-]+(?::\d+)?\/?$/i.test(input))
    throw Error('Use a hostname or HTTP(S) origin, without credentials, path or query');
  const url = new URL(input.includes('://') ? input : 'https://' + input);
  const host = url.hostname.replace(/\.$/, '');
  if (net.isIP(host) || host.length > 253 || !host.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)))
    throw Error('Expected a DNS hostname');
  url.hostname = host;
  return url;
}

async function command(file, args) {
  try { return (await exec(file, args, {timeout: 5500, maxBuffer: 256 * 1024, env: context.cleanEnv()})).stdout; }
  catch { return null; }
}
function answer(addresses, empty = 'no-answer') {
  const ips = [...new Set(addresses.filter(ip => net.isIP(ip)))];
  return {status: ips.length ? 'answer' : empty, addresses: ips};
}

async function resolveAt(host, server) {
  if (!server) return answer([], 'unavailable');
  const resolver = new Resolver({timeout: 1200, tries: 1});
  try { resolver.setServers([server]); } catch { return answer([], 'unavailable'); }
  const timer = setTimeout(() => resolver.cancel(), 2500);
  try {
    const replies = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
    const ips = replies.flatMap(r => r.status === 'fulfilled' ? r.value : []);
    const codes = replies.map(r => r.reason?.code);
    const status = codes.includes('ENOTFOUND') ? 'NXDOMAIN' :
      codes.some(c => c && c !== 'ENODATA') ? 'unavailable' : 'no-answer';
    return answer(ips, status);
  } finally { clearTimeout(timer); }
}

function localListener(dns) {
  const match = /^(0\.0\.0\.0|127\.\d+\.\d+\.\d+|localhost|\[::1?\]):(\d+)$/.exec(dns?.listen || '');
  if (!dns?.enable || !match || +match[2] < 1 || +match[2] > 65535) return null;
  const host = match[1].startsWith('[') ? '[::1]' : '127.0.0.1';
  return (match[1].startsWith('127.') ? match[1] : host) + ':' + match[2];
}

function scopedResolvers(host, text) {
  const candidates = [];
  for (const block of (text || '').split(/^resolver #\d+.*$/m)) {
    const domain = block.match(/^\s*domain\s*:\s*(\S+)/m)?.[1].toLowerCase().replace(/\.$/, '');
    if (!domain || !(host === domain || host.endsWith('.' + domain))) continue;
    const ips = [...block.matchAll(/^\s*nameserver\[\d+\]\s*:\s*(\S+)/gm)].map(m => m[1]).filter(net.isIP);
    const port = block.match(/^\s*port\s*:\s*(\d+)/m)?.[1] || '53';
    if (+port < 1 || +port > 65535) continue;
    for (const ip of ips) candidates.push({domain, server: net.isIPv6(ip) ? '[' + ip + ']:' + port : ip + ':' + port});
  }
  const longest = Math.max(...candidates.map(c => c.domain.length));
  return [...new Set(candidates.filter(c => c.domain.length === longest).map(c => c.server))].slice(0, 3);
}

async function upstreamDNS(api, host) {
  if (!api) return answer([], 'unavailable');
  const replies = await Promise.allSettled(['A','AAAA'].map(type => api('GET', '/dns/query?name=' + encodeURIComponent(host) + '&type=' + type)));
  const messages = replies.filter(r => r.status === 'fulfilled').map(r => r.value);
  return answer(messages.flatMap(m => (m.Answer || []).map(rr => String(rr.data).trim())),
    messages.some(m => m.Status === 3) ? 'NXDOMAIN' : messages.some(m => m.Status === 0) ? 'no-answer' : 'unavailable');
}

async function service(url, port) {
  const proxy = port ? ['--noproxy', '', '--proxy', 'http://127.0.0.1:' + port] : ['--noproxy', '*'];
  const output = await command('/usr/bin/curl', ['-q', '--head', '--silent', '--output', '/dev/null',
    '--max-time', '4', '--connect-timeout', '2', '--write-out', '%{http_code}', ...proxy, '--', url.href]);
  const http = Number(output) || null;
  // An unauthenticated response (including 401/403/405) can establish reachability.
  // A plain HTTP proxy may itself generate errors, so do not certify those responses.
  return {reachable: http !== null && http !== 407 && http < 500 &&
    !(port && url.protocol === 'http:' && http >= 400), http};
}

function conclusion(r) {
  if (r.phase !== 'ready') return '当前代理客户端未就绪。已检查系统路径，本地代理路径无法验证。';
  if (r.proxy.reachable && !r.direct.reachable)
    return '本地代理路径可达。保留经 Clash 的访问路径，检查 NO_PROXY 和系统代理绕过项。';
  if (r.direct.reachable && r.proxy.reachable) return '两条访问路径都收到了服务响应，无需调整分流。';
  if (r.routes.some(x => x.viaClash && x.private))
    return '内网地址的系统路由指向当前 Clash TUN。核对实际 VPN 路由和对应的 TUN 排除项。';
  if (r.clashDNS.fake && r.systemDNS.addresses.some(ip => !r.fakeIPs.includes(ip)))
    return '系统有真实地址，Clash DNS 仍返回 Fake-IP。检查这个域名的排除项是否已在内核生效。';
  if (r.scopedDNS.some(x => x.addresses.some(ip => !r.fakeIPs.includes(ip))) &&
      [r.upstreamDNS,r.clashDNS].some(x => ['NXDOMAIN','no-answer'].includes(x.status)))
    return '匹配域名的系统 DNS 能解析，Clash 的解析链缺少答案。核对该后缀的 nameserver-policy。';
  if (r.direct.reachable) return '绕过显式代理的路径可达。检查当前客户端的规则、DNS 和代理路径。';
  return '证据不足。核对 VPN 连接、服务协议和端口；仅有 DNS 答案无法确认服务可达。';
}

async function run(input, deps = {}) {
  const url = targetURL(input), host = url.hostname;
  const state = await (deps.discover || context.discover)();
  let config = {}, api;
  if (state.phase === 'ready') {
    const ctx = (deps.load || router.load)(state.selection.root);
    config = ctx.config;
    api = (deps.controller || router.controller)(ctx, {followActive: true, timeoutMs: 2500});
  }
  const cmd = deps.command || command, query = deps.resolveAt || resolveAt, probe = deps.service || service;
  const [system, resolvers, clashDNS, upstream, direct, proxy] = await Promise.all([
    cmd('/usr/bin/dscacheutil', ['-q','host','-a','name',host]), cmd('/usr/sbin/scutil', ['--dns']),
    query(host, localListener(config.dns)), upstreamDNS(api, host), probe(url, null),
    state.phase === 'ready' ? probe(url, state.ports.http) : {reachable:false, http:null}
  ]);
  const systemDNS = answer([...(system || '').matchAll(/^(?:ipv6_|ip_)address:\s*(\S+)/gm)].map(m => m[1]), system === null ? 'unavailable' : 'no-answer');
  const scopedDNS = await Promise.all(scopedResolvers(host, resolvers).map(async server => ({server,...await query(host, server)})));
  const pool = ranges([config.dns?.['fake-ip-range'] || '198.18.0.1/16', config.dns?.['fake-ip-range6']].filter(Boolean).join('\n'));
  const all = [...new Set([systemDNS,clashDNS,upstream,...scopedDNS].flatMap(x => x.addresses))];
  const fakeIPs = all.filter(ip => contains(pool, ip));
  const privateRanges = ranges(Array.from(router.engine.privateRanges).join('\n'));
  const routes = await Promise.all(all.filter(ip => !fakeIPs.includes(ip)).slice(0,8).map(async ip => {
    const text = await cmd('/sbin/route',['-n','get',...(net.isIPv6(ip)?['-inet6']:[]),ip]);
    const iface = text?.match(/^\s*interface:\s*(\S+)/m)?.[1] || null;
    return {ip, interface:iface, private:contains(privateRanges,ip), viaClash:!!iface && state.tun?.enabled === true && iface === state.tun.device};
  }));
  const result = {target:url.origin, client:state.clientName || state.selection?.client || null, phase:state.phase,
    tun:state.tun ?? null, systemDNS, clashDNS:{...clashDNS,fake:clashDNS.addresses.some(ip => fakeIPs.includes(ip))},
    upstreamDNS:upstream, scopedDNS, routes, fakeIPs, direct, proxy};
  return {...result, conclusion:conclusion(result)};
}
function format(r) {
  const show = x => x.addresses.join(', ') || x.status;
  const response = x => x.http ? 'HTTP '+x.http : '未取得响应';
  return [r.target+' · '+(r.client || r.phase), '系统 DNS：'+show(r.systemDNS),
    'Clash DNS 监听：'+show(r.clashDNS)+(r.clashDNS.fake?'（含 Fake-IP）':''),
    'Clash 上游 DNS：'+show(r.upstreamDNS), ...r.scopedDNS.map(x=>'分域 DNS '+x.server+'：'+show(x)),
    ...r.routes.map(x=>x.ip+' → '+(x.interface || '路由未知')),
    '绕过显式代理：'+response(r.direct)+'；经本地代理：'+response(r.proxy), r.conclusion].join('\n');
}
module.exports = {run, format, targetURL, scopedResolvers, localListener, resolveAt};
