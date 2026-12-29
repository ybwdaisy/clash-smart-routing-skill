'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), cp = require('node:child_process');
const guard = require('../skills/clash-smart-routing/scripts/tun-dns.cjs');
const cli = require('../skills/clash-smart-routing/scripts/proxy-cli.cjs');
const mac = process.platform === 'darwin';
function directory(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tun-dns-test-'));
  t.after(() => fs.rmSync(tmp, {recursive:true, force:true}));
  return tmp;
}
test('tun-dns CLI is explicit, rejects unknown actions and preserves legacy installations', async () => {
  assert.match(await cli.main(['tun-dns','--help']), /install/);
  await assert.rejects(cli.main(['tun-dns','install','--force']), /proxy tun-dns/);
  await assert.rejects(cli.main(['tun-dns','enable']), /proxy tun-dns/);
  assert.match(guard.describe({installed:true, running:true, managed:false, message:'active'}), /独立版本/);
  if (!mac) await assert.rejects(cli.main(['tun-dns','install']), /macOS/);
});
test('preflight requires a verified Verge device and exact HTTP port', () => {
  const live = {phase:'ready', selection:{client:'verge'}, tun:{enabled:true, device:'utun85'}, ports:{http:8222}};
  assert.equal(guard.verifyClient(live), '8222');
  for (const diff of [{phase:'starting'}, {selection:{client:'flclash'}}, {tun:{enabled:false}},
    {tun:{enabled:true, device:'en1'}}, {ports:{http:0}}, {ports:{http:'7890'}}])
    assert.throws(() => guard.verifyClient({...live, ...diff}));
  assert.throws(() => guard.launchPlist('7</string>'));
  assert.throws(() => guard.launchPlist(65536));
  assert.match(guard.launchPlist(8222), /<string>8222<\/string>/);
});
test('installer verifies staged files before publishing, and restores before removal', t => {
  const tmp = directory(t), file = path.join(tmp, "test ' file"), plist = path.join(tmp,'job');
  fs.writeFileSync(file,'guard');
  fs.writeFileSync(plist,guard.launchPlist(8222));
  if (mac) cp.execFileSync('/usr/bin/plutil',['-lint',plist]);
  const install = guard.installation(file, plist), remove = guard.uninstallation();
  for (const command of [install,remove]) cp.execFileSync('/bin/sh',['-n'],{input:command});
  assert.equal((install.match(/shasum -a 256/g) || []).length,2);
  assert.ok(install.lastIndexOf('shasum') < install.indexOf('launchctl bootstrap'));
  assert.ok(remove.indexOf('launchctl bootout') < remove.indexOf('guard restore'));
  assert.ok(remove.indexOf('guard restore') < remove.indexOf('/bin/rm'));
  assert.doesNotMatch(guard.launchPlist(8222), /node_modules|\/tmp\/|\/Users\//);
});
test('native split guard preserves scoped DNS and rolls back a stalled probe in under 30s',
  {skip:!mac, timeout:55000}, t => {
    const tmp = directory(t), exe = path.join(tmp,'fixture');
    const flags = ['-fobjc-arc','-O2','-framework','Foundation','-framework','SystemConfiguration'];
    cp.execFileSync('/usr/bin/clang',[...flags,'-Wall','-Wextra','-Werror','-fsyntax-only',
      '-Wno-unused-command-line-argument',path.resolve(__dirname,'../skills/clash-smart-routing/assets/tun-dns.m')]);
    cp.execFileSync('/usr/bin/clang',[...flags,path.join(__dirname,'helpers/tun-dns-fixture.m'),'-o',exe]);
    const result = cp.execFileSync(exe,[],{cwd:tmp,encoding:'utf8',timeout:32000});
    t.diagnostic(result.trim());
    assert.match(result,/blocked probe restored/);
  });
