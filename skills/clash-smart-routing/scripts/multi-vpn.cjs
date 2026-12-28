'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const {desiredZones, hostname, privateAddress} = require('./vpn-intranet.cjs');
const {base} = require('./proxy-context.cjs');

function directory() {
  return process.env.MULTI_VPN_HOME || path.join(path.dirname(base()),'multi-vpn');
}

// The optional CLI is separate from the snapshot consumer. An orphaned
// snapshot must not intercept normal proxy commands or be used to run a file.
function active() {
  try {return !!snapshot() && !!installedCLI();} catch {return false;}
}

function acknowledgement(data,status) {
  const ready=data && !data.stale && status?.status==='configured' &&
    JSON.stringify(status.bindings)===JSON.stringify(data.bindings);
  const fingerprint=ready?require('node:crypto').createHash('sha256')
    .update(JSON.stringify([data.bindings,data.hosts,data.zones.dnsOnly])).digest('hex'):null;
  return {version:1,fingerprint};
}

function decode(data, now = Date.now()) {
  if (data.version !== 1 || !Number.isFinite(data.generatedAt) || !Array.isArray(data.bindings) ||
      !Array.isArray(data.dnsOnly) || !data.hosts || typeof data.hosts !== 'object' || Array.isArray(data.hosts))
    throw Error('Invalid Multi VPN snapshot');
  const zones = desiredZones({domains:data.bindings.map(b=>b.zone), dnsOnly:data.dnsOnly});
  const stale = Math.abs(now-data.generatedAt) > 45000;
  const seen = new Set();
  const bindings = data.bindings.map(({zone,via,device,dns,offline,publicHosts}) => {
    if (!zones.domains.includes(zone) || seen.has(zone) || !['openvpn','ruijie','tailscale','tunnelblick'].includes(via) ||
        (device !== null && (typeof device !== 'string' || !/^utun\d+$/.test(device))) ||
        (dns !== undefined && !net.isIP(dns))) throw Error('Invalid Multi VPN binding');
    if (publicHosts !== undefined) {
      const apex = zone.replace(/^\./,'');
      if (!Array.isArray(publicHosts) || publicHosts.length > 64 || publicHosts.some(name =>
        hostname(name) !== name || !name.endsWith('.'+apex) || Object.hasOwn(data.hosts,name)))
        throw Error('Invalid Multi VPN public hostname');
    }
    seen.add(zone);
    return {zone,via,device:stale ? null : device,...(dns ? {dns} : {}),
      ...(!stale && device === null && offline === true ? {offline:true} : {}),
      ...(publicHosts !== undefined ? {publicHosts} : {})};
  }).sort((a,b)=>b.zone.length-a.zone.length || a.zone.localeCompare(b.zone));
  const hosts = Object.entries(data.hosts);
  if (hosts.length > 512 || hosts.some(([name,ip])=>name.startsWith('.') ||
    desiredZones({domains:[name]}).domains[0] !== name || !privateAddress(ip)))
    throw Error('Invalid Multi VPN host mapping');
  return {bindings,zones,hosts:data.hosts,stale};
}

function snapshot() {
  const file = path.join(directory(),'routes.json');
  let stat;
  try {stat=fs.lstatSync(file);}
  catch (error) {if (error.code === 'ENOENT') return null; throw error;}
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 524288)
    throw Error('Expected a private Multi VPN snapshot');
  return decode(JSON.parse(fs.readFileSync(file,'utf8')));
}

function manages(host, data) {
  const match = data?.bindings.find(({zone}) => zone.startsWith('.') ?
    host.endsWith(zone) : host === zone || host.endsWith('.'+zone));
  return !!match && !(match.device && match.publicHosts?.includes(host));
}

function installedCLI() {
  const bin = path.join(os.homedir(),'.local/bin/vpn');
  const stat = fs.lstatSync(bin);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o022) ||
      !fs.readFileSync(bin,'utf8').startsWith('#!/bin/sh\n# Managed by multi-vpn-skill\n'))
    throw Error('Cannot identify the installed vpn CLI');
  return bin;
}

function forward(args) {
  const bin=installedCLI();
  const result = require('node:child_process').spawnSync(bin,args,{encoding:'utf8',timeout:30000});
  if (result.status !== 0) throw Error(result.stderr?.trim() || 'vpn failed');
  return args.includes('--json') ? JSON.parse(result.stdout) : result.stdout.trim();
}
module.exports = {directory,active,acknowledgement,decode,snapshot,manages,forward};
