'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const cli = require('../skills/clash-smart-routing/scripts/proxy-cli.cjs');
const config = require('../skills/clash-smart-routing/scripts/proxy-context.cjs');

test('region commands keep the default unset, validate input and preserve unrelated settings', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-region-'));
  const previous = process.env.PROXY_HOME;
  process.env.PROXY_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.PROXY_HOME;
    else process.env.PROXY_HOME = previous;
    fs.rmSync(home, {recursive:true, force:true});
  });
  const run = (...args) => cli.main(['region', ...args]);
  assert.match(await run(), /不限/);
  assert.match(await cli.main(['auto','agy','status']), /已关闭/);
  assert.equal(fs.existsSync(config.file('settings.json')), false);
  const original = {other: {keep:true}, recoveryEnabled:false};
  config.write('settings.json', original);
  await run('set', 'us', 'JP', 'sg', 'US');
  const expected = {...original, recoveryRegions:['US','JP','SG']};
  assert.deepEqual(config.read('settings.json'), expected);
  assert.match(await run('list'), /US \/ JP \/ SG/);
  for (const args of [['set'],['set','US','HK'],['set','zz'],['set','k'],['reset','JP'],['list','x']])
    await assert.rejects(run(...args));
  assert.deepEqual(config.read('settings.json'), expected);
  await cli.main(['auto','agy','on']);
  await run('reset');
  assert.deepEqual(config.read('settings.json'), {...original, agyChecks:true});
  await cli.main(['auto','agy','off']);
  assert.deepEqual(config.read('settings.json'), original);
  config.write('settings.json', '{');
  await assert.rejects(run('set', 'US'), /格式错误/);
  assert.equal(fs.readFileSync(config.file('settings.json'), 'utf8'), '{');
});
