'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const {domainToASCII} = require('node:url');
const {engine} = require('./clash-router.cjs');

const protectedDomains = [
  ...engine.guards, 'github.com', 'github.io',
  'githubusercontent.com', 'githubassets.com', 'githubcopilot.com'
];

function privateAddress(address) {
  if (typeof address !== 'string') return false;
  if (net.isIPv6(address)) return !address.includes('%') && /^f[cd][0-9a-f]{2}:/i.test(address);
  if (!net.isIPv4(address)) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

function hostname(value) {
  if (typeof value !== 'string') throw Error('Expected a VPN intranet hostname');
  const result = value.toLowerCase().replace(/\.$/, '');
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (result.length > 253 || !result.includes('.') || net.isIP(result) || domainToASCII(result) !== result ||
      !result.split('.').every(part => label.test(part)) ||
      protectedDomains.some(domain => result === domain || result.endsWith('.' + domain)))
    throw Error('Invalid or protected VPN intranet hostname');
  return result;
}

function readSource(source) {
  if (!source || typeof source.path !== 'string' || !path.isAbsolute(source.path) ||
      !['hosts', 'frpc-toml'].includes(source.type))
    throw Error('Expected a VPN intranet source with type and absolute path');
  const stat = fs.statSync(source.path);
  if (!stat.isFile() || stat.size > 256 * 1024) throw Error('Invalid VPN intranet source file');
  const data = fs.readFileSync(source.path, 'utf8');
  if (source.type === 'hosts') {
    return data.split(/\r?\n/).flatMap(line => {
      const fields = line.split('#', 1)[0].trim().split(/\s+/);
      if (!fields[0]) return [];
      const [address, ...names] = fields;
      if (!names.length) throw Error('Expected addresses followed by hostnames');
      return names.map(name => [name, address]);
    });
  }
  if (data.includes('{{')) throw Error('Use a hosts-format source for templated frpc configs');
  const {parse} = require('smol-toml');
  let config;
  try { config = parse(data); }
  catch { throw Error('Invalid frpc TOML'); } // Parser diagnostics can quote credentials.
  const {serverAddr, proxies = [], includes = [], start = []} = config;
  if (!privateAddress(serverAddr)) throw Error('The frpc server needs a private IP; use a hosts-format source for separate ingress addresses');
  if (!Array.isArray(includes) || includes.length) throw Error('Use a hosts-format source for frpc configs with includes');
  if (!Array.isArray(proxies) || !Array.isArray(start) || start.some(name => typeof name !== 'string'))
    throw Error('Invalid frpc proxies or start list');
  const selected = new Set(start);
  return proxies.flatMap(proxy => {
    if (!proxy || typeof proxy !== 'object' || Array.isArray(proxy) ||
        (proxy.enabled !== undefined && typeof proxy.enabled !== 'boolean')) throw Error('Invalid frpc proxy');
    if (proxy.enabled === false || (selected.size && !selected.has(proxy.name)) ||
        !['http', 'https'].includes(proxy.type)) return [];
    const names = proxy.customDomains ?? [];
    if (!Array.isArray(names)) throw Error('Invalid frpc customDomains');
    return names.map(name => [name, serverAddr]);
  });
}

function desiredHosts(sources = []) {
  if (!Array.isArray(sources)) throw Error('vpnIntranetSources must be an array');
  const hosts = new Map();
  for (const source of sources) {
    for (const [name, literal] of readSource(source)) {
      const domain = hostname(name);
      if (!privateAddress(literal)) throw Error('VPN intranet addresses must be RFC1918 or IPv6 ULA');
      const address = net.isIPv6(literal) ? new URL('http://[' + literal + ']').hostname.slice(1, -1) : literal;
      if (hosts.has(domain) && hosts.get(domain) !== address) throw Error('Conflicting VPN intranet addresses');
      hosts.set(domain, address);
      if (hosts.size > 512) throw Error('Too many VPN intranet hosts');
    }
  }
  return Object.fromEntries([...hosts].sort(([a], [b]) => a.localeCompare(b)));
}

function appliedSettings(state) {
  if (state.phase !== 'ready' || state.selection?.client !== 'verge' || !state.selection.root) return {};
  try {
    const file = path.join(state.selection.root, 'smart-routing-state', 'settings.json');
    return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
  } catch { return {}; }
}

function desiredZones(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['domains', 'dnsOnly'].includes(key)))
    throw Error('vpnIntranetZones must contain only domains and dnsOnly arrays');
  function normalize(list = []) {
    if (!Array.isArray(list) || list.length > 64) throw Error('Invalid VPN intranet zone list');
    return [...new Set(list.map(entry => {
      const childrenOnly = typeof entry === 'string' && entry.startsWith('.');
      const domain = hostname(childrenOnly ? entry.slice(1) : entry);
      if (protectedDomains.some(protectedDomain => protectedDomain.endsWith('.' + domain)))
        throw Error('VPN intranet zone overlaps a protected hostname');
      return childrenOnly ? '.' + domain : domain;
    }))].sort();
  }
  return {domains: normalize(value.domains), dnsOnly: normalize(value.dnsOnly)};
}

function bypassNames(applied, systemHosts, configuredNames) {
  // NO_PROXY clients resolve on the OS. An alias known only to Mihomo must
  // reach its local proxy first, where the private mapping and DIRECT apply.
  const aliases = new Set(configuredNames);
  const blocked = new Set();
  const addressKey = ip => net.isIPv6(ip) && !ip.includes('%') ? new URL('http://[' + ip + ']').hostname : ip;
  for (const [name, expected] of Object.entries(applied)) {
    const entries = systemHosts.get(name);
    if (entries?.size && [...entries].every(ip => addressKey(ip) === addressKey(expected))) {
      aliases.add(name);
    } else {
      // Many clients (including curl) also match subdomains of NO_PROXY entries.
      const labels = name.split('.');
      for (let i = 0; i < labels.length; i++) blocked.add(labels.slice(i).join('.'));
    }
  }
  return [...aliases].filter(name => !blocked.has(name.replace(/^\./, '')));
}

function prepareCandidate(config, desired, previous = {}, subscription = {}, zones = {}, bindings = [], tailnet) {
  // Remove only values the previous application added. Preserve existing user mappings.
  for (const [name, address] of Object.entries(previous.hosts ?? {})) {
    if (config.hosts?.[name] === address && subscription.hosts?.[name] !== address) delete config.hosts[name];
  }
  const filters = config.dns?.['fake-ip-filter'];
  const subscriptionFilters = subscription.dns?.['fake-ip-filter'];
  if (Array.isArray(filters)) config.dns['fake-ip-filter'] = filters.filter(name =>
    !previous.filters?.includes(name) || (Array.isArray(subscriptionFilters) && subscriptionFilters.includes(name)));
  const policy = config.dns?.['nameserver-policy'];
  for (const [name, address] of Object.entries(previous.policy || {})) {
    if (policy?.[name] === address && !Object.hasOwn(subscription.dns?.['nameserver-policy'] || {}, name))
      delete policy[name];
  }
  const ownedPolicy = {};
  for (const {zone,device,dns} of bindings || []) {
    const pattern = engine.zonePattern(zone);
    if (device && dns && !Object.hasOwn(policy || {},pattern)) ownedPolicy[pattern] = dns;
  }
  const suffixes = [...(zones.domains ?? []), ...(zones.dnsOnly ?? [])].map(engine.zonePattern);
  if (tailnet) {
    const pattern = engine.zonePattern(tailnet.zone);
    suffixes.push(pattern);
    if (!Object.hasOwn(policy || {}, pattern)) ownedPolicy[pattern] = engine.tailnetBinding(tailnet).dns;
  }
  return {
    ...(Object.keys(ownedPolicy).length ? {policy:ownedPolicy} : {}),
    hosts: Object.fromEntries(Object.entries(desired).filter(([name]) => !Object.hasOwn(config.hosts ?? {}, name))),
    filters: [...new Set([...Object.keys(desired), ...suffixes])].filter(name => !config.dns?.['fake-ip-filter']?.includes(name))
  };
}

async function synchronize(state, sources, router, zones, discoverInterfaces, external = null, detectedTailnet) {
  const applied = appliedSettings(state);
  const current = applied.vpnHosts ?? {};
  const appliedZones = applied.vpnZones ?? desiredZones();
  const entries = Object.keys(current).length;
  const hasZones = appliedZones.domains.length > 0 || appliedZones.dnsOnly.length > 0;
  const legacy = !external && !applied.vpnBindings;
  if (legacy && ((sources === undefined && entries) || (zones === undefined && hasZones))) return {status: 'sync-failed', entries};
  if (legacy && sources === undefined && zones === undefined && !detectedTailnet && !applied.tailnet) return {status: 'disabled'};
  if (state.phase !== 'ready' || state.selection?.client !== 'verge') return {status: 'waiting-for-verge'};
  const desired = external?.hosts ?? desiredHosts(sources);
  const nextZones = external?.zones ?? desiredZones(zones);
  // An explicitly managed zone or host always wins, including offline REJECT.
  const tailnet = detectedTailnet === undefined ? applied.tailnet ?? null : detectedTailnet;
  const reserved = [...nextZones.domains, ...nextZones.dnsOnly, ...Object.keys(desired)]
    .map(name => name.replace(/^\./, ''));
  const nextTailnet = tailnet && !reserved.some(zone => zone === tailnet.zone ||
    zone.endsWith('.' + tailnet.zone) || tailnet.zone.endsWith('.' + zone)) ? tailnet : null;
  const tailnetChanged = JSON.stringify(nextTailnet) !== JSON.stringify(applied.tailnet ?? null);
  const vpnBindings = external?.bindings.map(binding =>
    binding.device && binding.device === state.tun?.device ? {...binding,device:null} : binding) ?? null;
  const interfaces = !external && nextZones.domains.length && discoverInterfaces ? await discoverInterfaces() : [];
  const vpnInterface = interfaces.length === 1 && interfaces[0] !== state.tun?.device ? interfaces[0] : null;
  const changed = tailnetChanged || JSON.stringify(vpnBindings) !== JSON.stringify(applied.vpnBindings ?? null) ||
    vpnInterface !== (applied.vpnInterface ?? null) || JSON.stringify(desired) !== JSON.stringify(current) ||
    JSON.stringify(nextZones) !== JSON.stringify(appliedZones);
  if (changed) {
    const ctx = router.load(state.selection.root);
    await router.apply(ctx, router.controller(ctx, {followActive: true}), {vpnHosts: desired, vpnZones: nextZones, vpnInterface, vpnBindings,
      ...(tailnetChanged ? {tailnet: nextTailnet} : {})});
  }
  const hostCount = Object.keys(desired).length;
  const zoneCount = new Set([...nextZones.domains, ...nextZones.dnsOnly]).size;
  if (!hostCount && !zoneCount && !nextTailnet) return {status: 'disabled'};
  return {status: 'configured', entries: hostCount, zones: zoneCount, changed, ...(nextTailnet ? {tailnet:nextTailnet} : {})};
}

// Check only local config and controller metadata. Service/DNS probes belong to doctor <host>.
function runtimeInspector(router, now = Date.now) {
  let previousKey, previousResult, checkedAt;
  return async function inspect(state, sync, revision) {
    if (sync.status !== 'configured') {
      previousKey = undefined;
      return sync;
    }
    const key = JSON.stringify([state.generation, revision]);
    // A controller-only reload need not touch the filesystem or restart the GUI.
    if (!sync.changed && key === previousKey && now() - checkedAt < 300000) return previousResult;
    const ctx = router.load(state.selection.root);
    const {vpnHosts = {}, vpnZones = {}, vpnInterface, vpnBindings, vpnPublicHosts} = appliedSettings(state);
    const hosts = Object.keys(vpnHosts);
    const suffixes = list => (list ?? []).map(engine.zonePattern);
    const domains = hosts.concat(suffixes(vpnZones.domains));
    const tailPattern = sync.tailnet && engine.zonePattern(sync.tailnet.zone);
    const needFilters = domains.concat(suffixes(vpnZones.dnsOnly));
    if (tailPattern) needFilters.push(tailPattern);
    const provider = engine.prefix + 'lan-domain';
    const dns = ctx.config.dns ?? {};
    const diskMatches = (!tailPattern || dns['nameserver-policy']?.[tailPattern] === engine.tailnetBinding(sync.tailnet).dns) &&
      needFilters.every(name => dns['fake-ip-filter']?.includes(name)) &&
      (!dns['fake-ip-filter-mode'] || dns['fake-ip-filter-mode'] === 'blacklist') &&
      hosts.every(name => ctx.config.hosts?.[name] === vpnHosts[name]) &&
      (vpnBindings ? hosts : domains).every(name => ctx.config['rule-providers']?.[provider]?.payload?.includes(name)) &&
      (!vpnBindings || suffixes(vpnZones.domains).every(name => !ctx.config['rule-providers']?.[provider]?.payload?.includes(name)));
    const api = router.controller(ctx, {followActive: true, timeoutMs: 2500});
    const [rules, providers] = await Promise.all([api('GET', '/rules'), api('GET', '/providers/rules')]);
    const position = ctx.config.rules?.indexOf('RULE-SET,' + provider + ',DIRECT');
    const live = rules.rules?.[position];
    const liveMatches = live?.type === 'RuleSet' && live.payload === provider &&
      live.proxy === 'DIRECT' && !live.extra?.disabled && providers.providers?.[provider]?.ruleCount > 0;
    const vpnProvider = engine.prefix + 'openvpn';
    const vpnIndex = ctx.config.rules?.indexOf('RULE-SET,' + vpnProvider + ',' + engine.vpnOutbound);
    const vpnRule = rules.rules?.[vpnIndex];
    const vpnMatches = !vpnInterface || (ctx.config.proxies?.some(p => p.name === engine.vpnOutbound &&
      p.type === 'direct' && p['interface-name'] === vpnInterface) &&
      suffixes(vpnZones.domains).every(name => ctx.config['rule-providers']?.[vpnProvider]?.payload?.includes(name)) &&
      vpnIndex < position && vpnRule?.type === 'RuleSet' && vpnRule.payload === vpnProvider &&
      vpnRule.proxy === engine.vpnOutbound && !vpnRule.extra?.disabled && providers.providers?.[vpnProvider]?.ruleCount > 0);
    const bindings = [...(vpnBindings || [])];
    if (sync.tailnet) bindings.push(engine.tailnetBinding(sync.tailnet));
    const bindingsMatch = bindings.every((binding,index) => {
      const key = engine.prefix + 'vpn-' + index;
      const target = binding.device ? engine.bindingName(binding.via, binding.device) : 'REJECT';
      const expected = engine.vpnProviderFor(bindings,index,vpnPublicHosts);
      const saved = ctx.config['rule-providers']?.[key];
      const i = index + 4 + (vpnInterface ? 1 : 0);
      const actual = rules.rules?.[i];
      return actual?.type === 'RuleSet' && actual.payload === key && actual.proxy === target &&
        !actual.extra?.disabled && providers.providers?.[key]?.ruleCount > 0 &&
        saved?.behavior === expected.behavior && JSON.stringify(saved.payload) === JSON.stringify(expected.payload) &&
        (!binding.device || ctx.config.proxies?.some(p => p.name === target &&
          p.type === 'direct' && p['interface-name'] === binding.device));
    });
    previousResult = {status: diskMatches && liveMatches && vpnMatches && bindingsMatch ? 'configured' : 'runtime-mismatch',
      entries: sync.entries, zones: sync.zones, ...(sync.tailnet ? {tailnet:sync.tailnet} : {}), ...(vpnInterface ? {vpnInterface} : {}), ...(vpnBindings ? {bindings:vpnBindings} : {}), serviceVerified: false};
    previousKey = key;
    checkedAt = now();
    return previousResult;
  };
}

module.exports = {hostname, privateAddress, desiredHosts, desiredZones, appliedSettings, bypassNames, prepareCandidate, synchronize, runtimeInspector};
