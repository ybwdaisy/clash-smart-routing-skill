'use strict';
// Optional, machine-wide guard. No invocation from setup, reset or the user LaunchAgent.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const cp = require('node:child_process'), crypto = require('node:crypto');
const context = require('./proxy-context.cjs');
const label = 'local.clash-tun-split';
const dir = '/Library/PrivilegedHelperTools/' + label;
const plist = '/Library/LaunchDaemons/' + label + '.plist';
const journal = '/var/db/' + label + '.plist', statusPath = '/var/run/' + label + '.status';
const source = path.resolve(__dirname, '../assets/tun-dns.m');
const help = 'proxy tun-dns check | status | install | uninstall (macOS Clash Verge + Tailscale)';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
function portNumber(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid verified HTTP port');
  return String(port);
}
function launchPlist(port) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${dir}/guard</string><string>run</string><string>${portNumber(port)}</string></array>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>3</integer>
<key>ExitTimeOut</key><integer>6</integer>
<key>ProcessType</key><string>Background</string>
</dict></plist>\n`;
}
function status() {
  const installed = fs.existsSync(dir) || fs.existsSync(plist);
  const managed = installed && fs.existsSync(dir + '/version-1');
  const job = cp.spawnSync('/bin/launchctl', ['print', 'system/' + label], {encoding:'utf8', timeout:2000});
  const running = job.status === 0 && /^\s*state = running\s*$/m.test(job.stdout);
  let message = '';
  if (running) try { message = fs.readFileSync(statusPath, 'utf8').trim(); } catch {}
  return {installed, managed, running, message};
}
function describe(s) {
  if (!s.installed && !s.running) return 'TUN 分域守护未安装';
  const state = s.running ? s.message || '启动中' : '未运行';
  return 'TUN 分域守护：' + state + (s.managed ? '' : '（已有独立版本，请用原安装方式维护）');
}
function verifyClient(state) {
  if (state.phase !== 'ready' || state.selection?.client !== 'verge' || !state.tun?.enabled ||
      !/^utun\d+$/.test(state.tun.device)) throw Error('需要唯一运行且已开启 TUN 的 Clash Verge / Rev');
  return portNumber(state.ports?.http);
}
function build(tmp) {
  const guard = path.join(tmp, 'guard');
  cp.execFileSync('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', '-fobjc-arc',
    '-framework', 'Foundation', '-framework', 'SystemConfiguration', source, '-o', guard], {timeout:60000});
  return guard;
}
function inspect(guard, state) {
  const port = verifyClient(state);
  const live = JSON.parse(cp.execFileSync(guard, ['inspect'], {encoding:'utf8', timeout:5000}));
  if (!live.verge || !live.primary || live.tun !== state.tun.device || !live.tailscale)
    throw Error('未找到唯一且独立的 Tailscale DNS、Verge Fake-IP 网卡和主 IPv4 解析器');
  const mode = live.eligible ? 'pre' : 'post';
  const probe = cp.spawnSync(guard, [mode, live.primary, live.tun, port], {timeout:16000});
  if (probe.status !== 0) throw Error('未验证 TUN DNS 或公开连接，保留原设置');
  return live.eligible;
}
// Only copy into a newly created root-owned directory. Verify the copied bytes
// before publishing the plist. No user script is referenced by launchd.
function installation(guard, job) {
  const commands = ['set -eu', 'umask 077', 'export PATH=/usr/bin:/bin:/usr/sbin:/sbin'];
  for (const file of [dir, plist, journal, statusPath])
    commands.push(`test ! -e ${file} && test ! -L ${file} || exit 1`);
  commands.push(`if /bin/launchctl print system/${label} >/dev/null 2>&1; then exit 1; fi`,
    `/bin/mkdir -m 700 ${dir}`,
    `cleanup() {
      if /bin/launchctl print system/${label} >/dev/null 2>&1; then return; fi
      if test -e ${journal}; then return; fi
      /bin/rm -f ${dir}/guard ${dir}/job ${dir}/version-1
      /bin/rmdir ${dir}
    }`, 'trap cleanup EXIT');
  for (const [src, name] of [[guard, 'guard'], [job, 'job']]) {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex');
    commands.push(`/usr/bin/install -o root -g wheel -m 600 ${quote(src)} ${dir}/${name}`,
      `test "$(/usr/bin/shasum -a 256 ${dir}/${name} | /usr/bin/cut -d ' ' -f 1)" = "${hash}"`);
  }
  commands.push(`/usr/bin/touch ${dir}/version-1`, `/bin/chmod 755 ${dir}/guard ${dir}`,
    `/bin/chmod 644 ${dir}/job`, `/bin/ln ${dir}/job ${plist}`,
    `if ! /bin/launchctl bootstrap system ${plist}; then
      if ! /bin/launchctl print system/${label} >/dev/null 2>&1; then /bin/rm -f ${plist}; fi
      exit 1
    fi`, 'trap - EXIT');
  return commands.join('\n');
}
function uninstallation() {
  return `set -eu
test -f ${dir}/version-1
test ! -L ${dir}
test ! -L ${dir}/guard
test "$(/usr/bin/stat -f '%u:%Lp' ${dir})" = "0:755"
test "$(/usr/bin/stat -f '%u:%Lp' ${dir}/guard)" = "0:755"
test ${plist} -ef ${dir}/job
if /bin/launchctl print system/${label} >/dev/null 2>&1; then
  /bin/launchctl bootout system/${label}
fi
if /bin/launchctl print system/${label} >/dev/null 2>&1; then exit 1; fi
${dir}/guard restore
/bin/rm -f ${plist} ${dir}/job ${dir}/guard ${dir}/version-1 ${statusPath}
/bin/rmdir ${dir}`;
}
function authorize(script) {
  const apple = 'on run argv\n do shell script (item 1 of argv) with administrator privileges\nend run';
  cp.execFileSync('/usr/bin/osascript', ['-e', apple, script], {stdio:['ignore','ignore','inherit']});
}
async function command(args) {
  const [action = 'status', ...extra] = args;
  if (extra.length || !['check','status','install','uninstall','--help','help'].includes(action)) throw Error(help);
  if (['--help','help'].includes(action)) return help;
  if (process.platform !== 'darwin') throw Error('TUN 分域守护仅支持 macOS');
  const current = status();
  if (action === 'status') return describe(current);
  if (action === 'uninstall') {
    if (!current.installed && !current.running) return describe(current);
    if (!current.managed) throw Error(describe(current));
    authorize(uninstallation());
    const after = status();
    if (after.installed || after.running) throw Error('卸载未完成，请检查 proxy tun-dns status');
    return '已卸载 TUN 分域守护，保留其他程序的 DNS 修改';
  }
  if (action === 'install' && (current.installed || current.running))
    throw Error(describe(current) + '。未覆盖现有服务。');
  const state = await context.discover();
  verifyClient(state);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-tun-dns-'));
  try {
    const guard = build(tmp), eligible = inspect(guard, state);
    if (action === 'check') return eligible ? '已识别全域匹配，TUN DNS 预检通过。尚未修改。' :
      '没有可安全处理的全域匹配，纯 TUN 与显式代理公开端点均可达。';
    if (!eligible) throw Error('无须调整或布局不受支持，未安装');
    const job = path.join(tmp, 'job.plist');
    fs.writeFileSync(job, launchPlist(state.ports.http), {mode:0o600});
    cp.execFileSync('/usr/bin/plutil', ['-lint', job]);
    authorize(installation(guard, job));
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const live = status();
      if (live.managed && live.running && live.message === 'active: split DNS verified') return describe(live);
      if (/^(rolled-back|paused|standby)/.test(live.message)) break;
      await sleep(500);
    }
    throw Error('未确认分域生效，请检查 proxy tun-dns status，或用 proxy tun-dns uninstall 卸载。' + describe(status()));
  } finally { fs.rmSync(tmp, {recursive:true, force:true}); }
}
module.exports = {command, verifyClient, launchPlist, describe, installation, uninstallation};
