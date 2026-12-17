'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const context = require('./proxy-context.cjs');
const router = require('./clash-router.cjs');
const {desiredZones} = require('./vpn-intranet.cjs');

// Separate from both the Verge profile and the resettable proxy settings.
function file() {
  const base = context.base();
  const parent = path.basename(base) === 'proxy' ? path.dirname(base) : base;
  return path.join(parent, 'clash-smart-routing-personal', 'direct-domains.json');
}
function normalize(names) {
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || name.startsWith('.')))
    throw Error('固定直连请使用完整域名，如 example.com（含所有子域）');
  try {
    // Reuse protected-service and DNS label checks, without creating VPN bindings.
    return [...new Set(names.map(name => desiredZones({domains:[name]}).domains[0]))];
  } catch {
    throw Error('固定直连域名无效或与受保护的 AI、GitHub 域名冲突');
  }
}
function read(fileName) {
  if (!fs.existsSync(fileName)) return null;
  if (!fs.lstatSync(fileName).isFile()) throw Error('不是普通文件 ' + fileName);
  const data = JSON.parse(fs.readFileSync(fileName, 'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('配置格式错误 ' + fileName);
  return data;
}
function saved() {
  const data = read(file());
  if (!data) return null;
  if (Object.keys(data).length !== 1) throw Error('个人直连清单格式错误');
  return normalize(data.intranetDomains);
}
function encode(names) {
  return JSON.stringify({intranetDomains:names}, null, 2) + '\n';
}
function applied(root) {
  return normalize(read(path.join(root,'smart-routing-state','settings.json'))?.intranetDomains ?? []);
}
function plan(root) {
  const personal = saved();
  const current = applied(root);
  // Import only structured suffixes. Never execute or copy old subscription scripts.
  const names = personal ?? current;
  return {names, migrate:personal === null && current.length > 0, changed:!isDeepStrictEqual(current,names)};
}

async function command(args, r = router) {
  const [action = 'list', input] = args;
  if (action === 'list' && args.length <= 1) {
    let names = saved();
    if (!names) {
      const active = r.activeSelection();
      names = active.status === 'active' && active.client === 'verge' ? applied(active.root) : [];
    }
    return names.length ? names.join('\n') : '暂无个人固定直连域名';
  }
  if (!['add','remove'].includes(action) || args.length !== 2)
    throw Error('用法：proxy direct list | add <域名> | remove <域名>');
  const [host] = normalize([input]);
  const active = r.activeSelection();
  if (active.status !== 'active' || active.client !== 'verge')
    throw Error('请单独运行已配置的 Clash Verge/Rev 再编辑固定直连');
  const lock = file() + '.lock';
  fs.mkdirSync(path.dirname(lock), {recursive:true,mode:0o700});
  fs.writeFileSync(lock, String(process.pid), {flag:'wx',mode:0o600});
  try {
    const {names,changed,migrate} = plan(active.root);
    const next = action === 'add' ? [...new Set([...names,host])] : names.filter(n => n !== host);
    if (!changed && isDeepStrictEqual(names,next)) {
      if (migrate) r.writePrivate(file(), encode(names));
      return host + (action === 'add' ? ' 已在直连清单中' : ' 未在直连清单中');
    }
    const ctx = r.load(active.root);
    const api = r.controller(ctx, {followActive:true, timeoutMs:5000});
    await r.apply(ctx, api, {directDomains:next, editDirect:true});
    return (action === 'add' ? '已添加固定直连 ' : '已移除固定直连 ') + host + '（含子域）';
  } finally {
    fs.unlinkSync(lock);
  }
}
module.exports = {file, saved, encode, plan, command};
