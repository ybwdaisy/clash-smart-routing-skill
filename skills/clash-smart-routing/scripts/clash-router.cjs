#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');
const cp = require('node:child_process');
const vm = require('node:vm');
const YAML = require('yaml');
const flclash = require('./flclash-client.cjs');
const activeClient = require('./active-client.cjs');
const asset = fs.readFileSync(path.join(__dirname, '../assets/router.js'), 'utf8');
const engine = vm.runInNewContext(asset + '\nSmartRouting;', Object.create(null), {timeout: 1000});
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const read = p => YAML.parse(fs.readFileSync(p, 'utf8'));
const clone = v => JSON.parse(JSON.stringify(v));
const MARKER = '// clash-smart-routing managed v1';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function writePrivate(file, data) {
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  const temp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(temp, data, {mode: 0o600});
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
}
function discover() {
  const h = os.homedir();
  const bases = [path.join(h, 'Library/Application Support'), process.env.APPDATA,
    process.env.LOCALAPPDATA, process.env.XDG_DATA_HOME || path.join(h, '.local/share'),
    process.env.XDG_CONFIG_HOME || path.join(h, '.config')].filter(Boolean);
  const found = [];
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    for (const item of fs.readdirSync(base, {withFileTypes: true})) {
      if (!item.isDirectory() || !/clash|verge/i.test(item.name)) continue;
      const root = path.join(base, item.name);
      if ((fs.existsSync(path.join(root, 'profiles/Script.js')) && fs.existsSync(path.join(root, 'clash-verge.yaml'))) || flclash.isClient(root)) found.push(fs.realpathSync(root));
    }
  }
  const native=require('./clash-app-client.cjs');if(native.isClient(native.root()))found.push(native.root());
  return [...new Set(found)];
}
function load(root) {
  root = fs.realpathSync(root);
  if(require('./clash-app-client.cjs').isClient(root))return require('./clash-app-client.cjs').load(root);
  if (flclash.isClient(root)) return flclash.load(root);
  const scriptFile = path.join(root, 'profiles/Script.js');
  const runtimeFile = path.join(root, 'clash-verge.yaml');
  const registry = read(path.join(root, 'profiles.yaml'));
  if (!(registry.items || []).some(p => p.uid === 'Script' && p.type === 'script' && p.file === 'Script.js'))
    throw Error('Unsupported global-script registry; inspect the client instead of guessing a file');
  const selected = registry.items.find(p => p.uid === registry.current);
  if (!selected || !selected.file) throw Error('No active subscription');
  const subscriptionFile = path.resolve(root, 'profiles', selected.file);
  if (!subscriptionFile.startsWith(path.join(root, 'profiles') + path.sep)) throw Error('Unsafe profile path');
  return {client: 'verge', root, scriptFile, runtimeFile, subscriptionFile, config: read(runtimeFile), subscription: read(subscriptionFile),
    stateDir: path.join(root, 'smart-routing-state')};
}
function bindingPath() { return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'clash-net/client.json'); }
function selectClient(root) {
  const ctx = load(root);
  writePrivate(bindingPath(), JSON.stringify({version: 1, client: ctx.client, configDirectory: ctx.root}, null, 2) + '\n');
  return {client: ctx.client, configDirectory: ctx.root};
}
function activeSelection(deps = {}) { return activeClient.detect(deps.roots || discover(), deps); }
function assertActive(root) {
  const selected = activeClient.requireRoot(activeSelection());
  if (selected !== root) { const e = Error('Active client changed; previous client will not be modified'); e.code = 'active-client-changed'; throw e; }
}
function resolveConfigDir(explicit, deps = {}) {
  if (explicit) return fs.realpathSync(explicit);
  const roots = discover();
  if ((deps.platform || process.platform) === 'darwin') return activeClient.requireRoot(activeSelection({...deps, roots}));
  if (fs.existsSync(bindingPath())) {
    const selected = JSON.parse(fs.readFileSync(bindingPath(), 'utf8'));
    if (selected.version !== 1 || !roots.includes(selected.configDirectory)) throw Error('Selected client is unavailable; choose a client explicitly');
    return selected.configDirectory;
  }
  if (roots.length !== 1) throw Error('Multiple/no supported clients; use --config-dir or select the intended client');
  return roots[0];
}
function controller(ctx, options = {}) {
  if(ctx.client==='clash-app')return require('./clash-app-client.cjs').controller(ctx,options);
  const base = fs.existsSync(path.join(ctx.root, 'config.yaml')) ? read(path.join(ctx.root, 'config.yaml')) : {};
  // Service mode can leave a stale user-mode socket in the generated config.
  // The service belongs to the active App's directory, not every Verge-shaped
  // context. Explicit fixture/other-profile controllers must remain isolated.
  let serviceSocket = null;
  if (ctx.client === 'verge') {
    const selected = activeSelection();
    if (selected.status === 'active' && selected.client === 'verge' &&
        fs.realpathSync(selected.root) === fs.realpathSync(ctx.root))
      serviceSocket = require('./verge-service.cjs').socketPath();
  }
  const socket = serviceSocket || (ctx.config['external-controller-unix'] ?? base['external-controller-unix']);
  const useSocket = socket && path.isAbsolute(socket) && fs.existsSync(socket) && fs.statSync(socket).isSocket();
  const address = ctx.config['external-controller'] ?? base['external-controller'];
  if (!useSocket && (!address || !/^(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]|\[::\]):\d+$/.test(address)))
    throw Error('A local HTTP controller or Unix socket is required; remote controllers are not auto-accessed');
  const normalized = useSocket ? null : address.replace(/^0\.0\.0\.0:/, '127.0.0.1:').replace(/^\[::\]:/, '[::1]:');
  const secret = ctx.config.secret ?? base.secret ?? '';
  return (method, route, data) => new Promise((resolve, reject) => {
    if (options.followActive ?? process.env.CLASH_NET_FOLLOW_ACTIVE === '1') (options.activeCheck || assertActive)(ctx.root);
    // The privileged kernel may reject configuration paths in the GUI user's directory.
    if (useSocket && serviceSocket && method === 'PUT' && route.split('?')[0] === '/configs' && data?.path) {
      const configPath = fs.realpathSync(data.path);
      if (!configPath.startsWith(fs.realpathSync(ctx.root) + path.sep))
        return reject(Error('Service reload configuration must remain inside the client directory'));
      data = {...data, path: '', payload: fs.readFileSync(configPath, 'utf8')};
    }
    const body = data === undefined ? undefined : JSON.stringify(data);
    const target = useSocket ? {socketPath: socket, path: route} : {hostname: new URL('http://' + normalized).hostname.replace(/^\[|\]$/g, ''), port: new URL('http://' + normalized).port, path: route};
    const req = http.request({...target,
      method, timeout: options.timeoutMs || 15000, headers: {...(secret ? {Authorization: 'Bearer ' + secret} : {}),
        ...(body ? {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)} : {})}
    }, res => {
      let result = ''; res.on('data', b => {result += b;});
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(Error('Controller ' + method + ' ' + route + ': HTTP ' + res.statusCode));
        try {resolve(result ? JSON.parse(result) : null);} catch {reject(Error('Controller returned invalid JSON'));}
      });
    });
    req.on('timeout', () => req.destroy(Error('Controller timeout'))); req.on('error', reject);
    if (body) req.write(body); req.end();
  });
}
function coreBinary(explicit) {
  if (explicit) { if (!fs.existsSync(explicit)) throw Error('Core binary not found'); return explicit; }
  const candidates = ['/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo', '/Applications/Clash Verge Rev.app/Contents/MacOS/verge-mihomo',
    process.env.MIHOMO_BIN,
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Clash Verge/verge-mihomo.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs/Clash Verge/verge-mihomo.exe')].filter(Boolean);
  if (process.platform !== 'win32') {
    const p = cp.spawnSync('ps', ['-ax', '-o', 'comm='], {encoding: 'utf8'});
    for (const line of (p.stdout || '').split('\n')) if (/\/(?:verge-)?mihomo(?:-alpha)?$/.test(line.trim())) candidates.push(line.trim());
  }
  for (const c of candidates) if (fs.existsSync(c)) return c;
  const p = cp.spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['mihomo'], {encoding: 'utf8'});
  if (p.status === 0) return p.stdout.trim().split(/\r?\n/)[0];
  throw Error('Cannot locate Mihomo; provide --core with the client binary path');
}
function preserved(before, after) {
  let cursor = 0;
  for (const r of before) { const i = after.indexOf(r, cursor); if (i < 0) throw Error('An existing rule was deleted or reordered'); cursor = i + 1; }
  const matches = before.filter(r => /^MATCH\s*,/i.test(r));
  if (matches.length && after.at(-1) !== before.at(-1)) throw Error('Existing fallback changed');
}
async function settingsFor(ctx, api, args) {
  const file = path.join(ctx.stateDir, 'settings.json');
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  if (args['settings-file']) {
    const updates = JSON.parse(fs.readFileSync(args['settings-file'], 'utf8'));
    if (Object.hasOwn(updates, 'vpnHosts')) throw Error('Configure vpnIntranetSources instead of setting managed vpnHosts directly');
    if (Object.hasOwn(updates, 'vpnZones')) throw Error('Configure vpnIntranetZones instead of setting managed vpnZones directly');
    if (Object.hasOwn(updates, 'vpnInterface')) throw Error('The OpenVPN interface is discovered automatically');
    if (Object.hasOwn(updates, 'tailnet')) throw Error('MagicDNS is discovered automatically');
    if (Object.hasOwn(updates, 'vpnBindings')) throw Error('Multi VPN bindings are managed');
    Object.assign(settings, updates);
  }
  // Legacy node preferences must not create an AI route independent of the UI selection.
  delete settings.preferredNode;
  return settings;
}
function render(existing, settings) {
  return MARKER + '\n' + asset + '\nvar __previousMain = (function () {\n' + existing +
    '\nreturn typeof main === "function" ? main : null;\n})();\nvar main = function(config, profileName) {\n' +
    '  var previous = __previousMain ? __previousMain(config, profileName) : config;\n' +
    '  return SmartRouting.apply(previous, ' + JSON.stringify(settings) + ');\n};\n';
}
function downloadRules(ctx, candidate, options = {}) {
  const port = ctx.config['mixed-port'] || ctx.config.port;
  const proxy = Object.hasOwn(options, 'proxy') ? options.proxy : port ? 'http://127.0.0.1:' + port : undefined;
  let bytes = 0;
  for (const [name, provider] of Object.entries(candidate['rule-providers'])) {
    if (!name.startsWith(engine.prefix) || provider.type !== 'http') continue;
    const file = path.resolve(ctx.root, provider.path);
    if (!file.startsWith(ctx.root + path.sep)) throw Error('Unsafe provider path');
    if (fs.existsSync(file) && fs.statSync(file).size > 0 && Date.now() - fs.statSync(file).mtimeMs < 86400000) continue;
    let copied = false;
    for (const source of [{root: ctx.root, config: ctx.config}, ...(options.cacheConfigs || [])]) {
      const previous = Object.values(source.config['rule-providers'] || {}).find(p => p.url === provider.url && p.path);
      if (!previous) continue;
      const cache = path.resolve(source.root, previous.path);
      if (cache.startsWith(source.root + path.sep) && fs.existsSync(cache) && fs.statSync(cache).size > 0) {
        writePrivate(file, fs.readFileSync(cache)); copied = true; break;
      }
    }
    if (copied) continue;
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
    const temp = file + '.download';
    const result = cp.spawnSync('curl', ['-fsSL', '--connect-timeout', '10', '--max-time', '90', '--retry', '2',
      ...(proxy ? ['--proxy', proxy] : []), '--output', temp, provider.url], {encoding: 'utf8', timeout: 200000});
    if (result.status !== 0 || !fs.existsSync(temp) || fs.statSync(temp).size === 0) {
      fs.rmSync(temp, {force: true}); throw Error('Rule download failed: ' + name + '; active configuration unchanged');
    }
    bytes += fs.statSync(temp).size; fs.renameSync(temp, file); fs.chmodSync(file, 0o600);
  }
  return bytes;
}
async function verify(ctx, api, settings) {
  settings = settings || (ctx.stateDir && fs.existsSync(path.join(ctx.stateDir, 'settings.json'))
    ? JSON.parse(fs.readFileSync(path.join(ctx.stateDir, 'settings.json'), 'utf8')) : {});
  const [rules, catalog, providers, live] = await Promise.all([
    api('GET', '/rules'), api('GET', '/proxies'),
    api('GET', '/providers/rules'), api('GET', '/configs')]);
  if (live.mode !== 'rule') throw Error('Runtime is not in rule mode');
  const proxies = catalog.proxies || {}, proxy = proxies[engine.group];
  if (!proxy || proxy.type !== 'Selector' || proxy.all?.length !== 1 || proxy.now !== proxy.all[0])
    throw Error('Managed proxy must follow one main selector, without independent node selection');
  const upstream = proxy.now;
  if (ctx.config && upstream !== engine.upstreamTarget(ctx.config, settings))
    throw Error('Managed proxy is not following the configured main selector');
  const chain = [engine.group]; let selected = engine.group;
  while (proxies[selected]?.now) {
    selected = proxies[selected].now;
    if (chain.includes(selected)) throw Error('Proxy selection cycle');
    chain.push(selected);
  }
  const terminal = proxies[selected];
  if (!terminal || /^(Direct|Reject|RejectDrop|Pass|Dns|Compatible)$/i.test(terminal.type) || /^(DIRECT|REJECT|REJECT-DROP|PASS|COMPATIBLE)$/i.test(selected))
    throw Error('Main selection is not a real proxy; choose a proxy in the UI, no automatic alternate node is selected');
  const managed = (rules.rules || []).filter(r => r.type === 'RuleSet' && String(r.payload).startsWith(engine.prefix));
  const first = (rules.rules || [])[0];
  const expected = engine.apply({proxies:[{name:settings.upstreamGroup || 'validation-node',type:'ss'}],rules:['MATCH,' + (settings.upstreamGroup || 'validation-node')]},settings).rules.filter(engine.managedRule);
  if (managed.length !== expected.length || !first || first.type !== 'RuleSet' || first.payload !== engine.prefix + 'ai-guard' || first.proxy !== engine.group)
    throw Error('Managed rules missing or shadowed');
  if (!expected.every((text,i) => {
    const parts=text.split(','), actual=rules.rules[i];
    return actual && actual.type==='RuleSet' && actual.payload===parts[1] && actual.proxy===parts[2] && !actual.extra?.disabled;
  })) throw Error('Domestic DIRECT priority must precede subscription rules; reapply the current skill');
  const counts = {};
  for (const key of Object.keys(engine.sources)) {
    const name = engine.prefix + key; const item = providers.providers[name];
    if (!item || !(item.ruleCount > 0)) throw Error('Rule provider not loaded: ' + name);
    counts[name] = item.ruleCount;
  }
  if (settings.monitorEnabled && !providers.providers[engine.prefix + 'learned']) throw Error('Learning provider missing');
  return {mode: live.mode, managedRules: managed.length, domesticDirectBeforeSubscription: true, aiFollowsMainSelection: true, aiUpstream: upstream, aiSelectedNode: selected, aiGroupHasSelectedProxy: true, aiHealthCheckURL: proxy.testUrl, ruleProviders: counts,
    ...(settings.monitorEnabled ? {learnedRules: providers.providers[engine.prefix + 'learned'].ruleCount} : {})};
}
async function apply(ctx, api, args, io = {write: writePrivate}) {
  await api('GET', '/version'); // Prove the actual controller is reachable before any writes.
  const subscriptionHash = hash(fs.readFileSync(ctx.subscriptionFile));
  const settingsPath = path.join(ctx.stateDir, 'settings.json');
  const settingsBefore = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : null;
  const settings = await settingsFor(ctx, api, args);
  if (args.directDomains !== undefined) settings.intranetDomains = args.directDomains;
  if (args.vpnHosts !== undefined) settings.vpnHosts = args.vpnHosts;
  if (args.tailnet !== undefined) settings.tailnet = args.tailnet;
  if (args.vpnZones !== undefined) settings.vpnZones = args.vpnZones;
  if (args.vpnBindings !== undefined) settings.vpnBindings = args.vpnBindings;
  if (args.vpnInterface !== undefined) settings.vpnInterface = args.vpnInterface;
  const stateFile = path.join(ctx.stateDir, 'state.json');
  const oldState = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
  const currentScript = fs.readFileSync(ctx.scriptFile, 'utf8');
  if (oldState && hash(currentScript) !== oldState.scriptHash) throw Error('Global script changed since installation; review it before updating');
  if (!oldState && currentScript.startsWith(MARKER)) throw Error('Managed script found without its backup; recover state before overwriting');
  const previous = oldState ? fs.readFileSync(oldState.originalScript, 'utf8') : currentScript;
  const clean = clone(ctx.config);
  const vpnOwnership = require('./vpn-intranet.cjs').prepareCandidate(clean, settings.vpnHosts ?? {}, oldState?.vpnOwnership, ctx.subscription, settings.vpnZones, settings.vpnBindings, settings.tailnet);
  const candidate = engine.apply(clean, settings);
  function checkedTun(live) {
    const tun = live.tun;
    if (tun?.enable && (live.sniffing || tun['route-address']?.length))
      throw Error('正在使用托管或自定义 TUN，暂缓更新分流规则');
    return tun;
  }
  // The manager retries MagicDNS changes. Avoid staging, checking the core or
  // accumulating backups while blocked. Recheck below in case TUN changed.
  if (args.tailnet !== undefined) checkedTun(await api('GET', '/configs'));
  const learnedFile = path.join(ctx.stateDir, 'learned.yaml');
  if (settings.monitorEnabled && !fs.existsSync(learnedFile)) io.write(learnedFile, 'payload: []\n');
  preserved((ctx.config.rules || []).filter(r => !engine.managedRule(r)), candidate.rules);
  preserved(ctx.subscription.rules || [], candidate.rules);
  const downloadedBytes = downloadRules(ctx, candidate);
  const candidatePath = path.join(ctx.stateDir, 'candidate.json');
  io.write(candidatePath, JSON.stringify(candidate));
  const core = coreBinary(args.core);
  const checked = cp.spawnSync(core, ['-t', '-d', ctx.root, '-f', candidatePath], {encoding: 'utf8', timeout: 120000});
  io.write(path.join(ctx.stateDir, 'core-check.log'), (checked.stdout || '') + (checked.stderr || ''));
  if (checked.status !== 0) throw Error('Mihomo rejected candidate; see private smart-routing-state/core-check.log');
  let selectedProxy;
  let runtimeExclusions;
  if (args.vpnHosts !== undefined || args.editDirect || args.tailnet !== undefined) {
    // An automatic DNS update must not undo a newer change made in the UI.
    const liveConfig = await api('GET', '/configs');
    if (args.editDirect || args.tailnet !== undefined) {
      const tun = checkedTun(liveConfig);
      // Multi VPN may keep a transient gateway exception outside the saved YAML.
      if (tun?.enable && tun['route-exclude-address']?.length)
        runtimeExclusions = tun['route-exclude-address'];
    }
    if ((liveConfig.mode && liveConfig.mode !== candidate.mode) ||
        (typeof liveConfig.tun?.enable === 'boolean' && liveConfig.tun.enable !== (candidate.tun?.enable ?? false)) ||
        ['mixed-port', 'port', 'socks-port', 'redir-port', 'tproxy-port'].some(key =>
          liveConfig[key] !== undefined && liveConfig[key] !== (candidate[key] ?? 0)))
      throw Error('Live mode, TUN or listener ports differ from the saved configuration; VPN intranet reload deferred');
    const main = engine.upstreamTarget(ctx.config, settings);
    const live = (await api('GET', '/proxies')).proxies;
    const automatic = live[main]?.now;
    if (live[automatic]?.type === 'URLTest' && live[automatic].fixed)
      selectedProxy = {main, automatic, fixed: live[automatic].fixed};
  }
  const backup = path.join(ctx.stateDir, 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
  io.write(path.join(backup, 'Script.js'), currentScript);
  io.write(path.join(backup, 'runtime.yaml'), fs.readFileSync(ctx.runtimeFile));
  io.write(path.join(backup, 'runtime.json'), JSON.stringify(ctx.config));
  const originalScript = oldState ? oldState.originalScript : path.join(backup, 'Script.js');
  const generated = render(previous, settings);
  const state = {version: 1, originalScript, scriptHash: hash(generated), backup, subscriptionFile: ctx.subscriptionFile, subscriptionHash, previousState: oldState, settingsBefore, vpnOwnership};
  async function retainSelection() {
    if (!selectedProxy) return;
    const {main, automatic, fixed} = selectedProxy;
    const live = (await api('GET', '/proxies')).proxies;
    if (live[main]?.now === automatic && live[automatic]?.all?.includes(fixed) && !live[automatic].fixed)
      await api('PUT', '/proxies/' + encodeURIComponent(automatic), {name: fixed});
  }
  const writes = [];
  function reload(file) {
    if (!runtimeExclusions) return api('PUT','/configs?force=true',{path:file});
    const config = JSON.parse(fs.readFileSync(file,'utf8'));
    config.tun['route-exclude-address'] = runtimeExclusions;
    return api('PUT','/configs?force=false',{payload:JSON.stringify(config)});
  }
  function replace(file, next) {
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    writes.push({file, before, next});
    io.write(file, next);
  }
  let reloadStarted = false;
  try {
    replace(ctx.scriptFile, generated);
    replace(ctx.runtimeFile, YAML.stringify(candidate));
    reloadStarted = true;
    await reload(candidatePath);
    await retainSelection();
    let report;
    for (let i = 0; i < 5; i++) {
      try {report = await verify(ctx, api, settings); break;} catch (error) {if (i === 4) throw error; await sleep(400);}
    }
    if (hash(fs.readFileSync(ctx.subscriptionFile)) !== subscriptionHash) throw Error('Subscription file changed during installation');
    replace(stateFile, JSON.stringify(state, null, 2));
    replace(settingsPath, JSON.stringify(settings, null, 2));
    replace(path.join(ctx.stateDir, 'verification.json'), JSON.stringify(report, null, 2));
    if (args.editDirect) {
      const direct = require('./proxy-direct.cjs');
      replace(direct.file(), direct.encode(settings.intranetDomains));
    }
    return {...report, subscriptionUnchanged: true, existingRulesPreserved: true, downloadedBytes, backup};
  } catch (error) {
    let restoreFailed = false;
    for (const {file, before, next} of writes.reverse()) {
      try {
        const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
        if (current === before) continue;
        if (current !== next) { restoreFailed = true; continue; }
        if (before === null) fs.rmSync(file);
        else io.write(file, before);
      } catch { restoreFailed = true; }
    }
    if (reloadStarted) {
      try {await reload(path.join(backup, 'runtime.json')); await retainSelection();}
      catch {throw Error(error.message + '; automatic rollback reload failed, reload the saved original runtime manually');}
    }
    if (restoreFailed) throw Error(error.message + '; could not restore all managed files, inspect the private backup');
    throw Error(error.message + '; original script and runtime restored');
  }
}
async function rollback(ctx, api) {
  const stateFile = path.join(ctx.stateDir, 'state.json');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  if (hash(fs.readFileSync(ctx.scriptFile)) !== state.scriptHash) throw Error('Global script has subsequent edits; refusing to overwrite');
  if (hash(fs.readFileSync(ctx.subscriptionFile)) !== state.subscriptionHash) throw Error('Subscription has updated; rebuild current subscription with the original script instead of restoring a stale runtime');
  writePrivate(ctx.scriptFile, fs.readFileSync(path.join(state.backup, 'Script.js')));
  writePrivate(ctx.runtimeFile, fs.readFileSync(path.join(state.backup, 'runtime.yaml')));
  await api('PUT', '/configs?force=true', {path: path.join(state.backup, 'runtime.json')});
  const settingsPath = path.join(ctx.stateDir, 'settings.json');
  if (Object.prototype.hasOwnProperty.call(state, 'settingsBefore')) {
    if (state.settingsBefore === null) fs.rmSync(settingsPath, {force: true});
    else writePrivate(settingsPath, state.settingsBefore);
  } else if (fs.existsSync(settingsPath)) {
    // Compatibility with snapshots made before monitor settings were backed up.
    const previous = JSON.parse(fs.readFileSync(path.join(state.backup, 'runtime.json'), 'utf8'));
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    settings.monitorEnabled = Boolean(previous['rule-providers']?.[engine.prefix + 'learned']);
    writePrivate(settingsPath, JSON.stringify(settings, null, 2));
  }
  if (state.previousState) writePrivate(stateFile, JSON.stringify(state.previousState, null, 2));
  else fs.rmSync(stateFile);
  return {restored: true, backup: state.backup};
}
function argumentsOf(argv) {
  const command = argv.shift() || 'discover'; const args = {};
  while (argv.length) {
    const key = argv.shift();
    if (['--activate', '--adopt-hierarchy'].includes(key)) { args[key.slice(2)] = true; continue; }
    if (!/^--(config-dir|core|settings-file|previous-script)$/.test(key) || !argv.length) throw Error('Unknown or missing argument: ' + key);
    args[key.slice(2)] = argv.shift();
  }
  return {command, args};
}
async function main(argv) {
  const {command, args} = argumentsOf(argv);
  if (command === 'discover') return {configDirectories: discover()};
  if (command === 'active') return {mode: 'automatic', ...activeSelection()};
  const ctx = load(resolveConfigDir(args['config-dir']));
  if (command === 'select') return selectClient(ctx.root);
  if(ctx.client==='clash-app'&&['plan','apply','rollback'].includes(command))return require('./clash-app-client.cjs').main(command,ctx,args);
  if(args['previous-script'])throw Error('--previous-script is native Clash-specific');
  if (ctx.client === 'flclash' && ['plan', 'apply', 'rollback'].includes(command)) return flclash.main(command, ctx, args);
  if (args.activate || args['adopt-hierarchy']) throw Error('Activation/hierarchy options are FlClash-specific');
  const api = controller(ctx, {followActive: (process.platform === 'darwin' && !args['config-dir']) || process.env.CLASH_NET_FOLLOW_ACTIVE === '1'});
  if (command === 'verify') return verify(ctx, api);
  if (command === 'apply') return apply(ctx, api, args);
  if (command === 'rollback') return rollback(ctx, api);
  if (command !== 'plan') throw Error('Commands: discover, active, select, plan, apply, verify, rollback');
  const settings = await settingsFor(ctx, api, args);
  const candidate = engine.apply(clone(ctx.config), settings);
  preserved(ctx.subscription.rules || [], candidate.rules);
  return {configDirectory: ctx.root, subscriptionRulesPreserved: (ctx.subscription.rules || []).length,
    mode: candidate.mode, managedRules: candidate.rules.filter(engine.managedRule).length,
    automaticProxySelection: true, domesticDirectBeforeSubscription: true, aiHasDirectFallback: false, sources: engine.sources};
}
module.exports = {apply,engine, discover, load, render, preserved, argumentsOf, main, controller, verify, writePrivate, rollback,
  resolveConfigDir, selectClient, bindingPath, downloadRules, activeSelection, assertActive};
if (require.main === module) main(process.argv.slice(2)).then(r => console.log(JSON.stringify(r, null, 2))).catch(e => {console.error(e.message); process.exitCode = 1;});
