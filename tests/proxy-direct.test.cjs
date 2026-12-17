'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const base = '../skills/clash-smart-routing/scripts/';
const cli = require(base+'proxy-cli.cjs');
const direct = require(base+'proxy-direct.cjs');
const router = require(base+'clash-router.cjs');

function fixture(t) {
  const old = process.env.PROXY_HOME;
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'direct-test-'));
  process.env.PROXY_HOME = path.join(root,'proxy');
  t.after(()=>{
    if (old === undefined) delete process.env.PROXY_HOME;
    else process.env.PROXY_HOME = old;
    fs.rmSync(root,{recursive:true,force:true});
  });
  const ctx = {root,stateDir:path.join(root,'smart-routing-state')};
  const applied = path.join(ctx.stateDir,'settings.json');
  const edits = [];
  const fake = {
    activeSelection:()=>({status:'active',client:'verge',root}),
    load:()=>ctx, controller:()=>null, writePrivate:router.writePrivate,
    apply:async (context,api,args)=>{
      assert.equal(args.editDirect,true);
      edits.push(args.directDomains);
      const data = direct.encode(args.directDomains);
      router.writePrivate(applied,data);
      router.writePrivate(direct.file(),data);
    }
  };
  return {root,applied,edits,fake,run:(...args)=>direct.command(args,fake)};
}

test('CLI stores normalized suffixes privately, deduplicates and removes exact entries',async t=>{
  const f=fixture(t);
  assert.match(await cli.main(['help']),/proxy direct list/);
  await f.run('add','Example.TEST.');
  await f.run('add','example.test');
  assert.equal(f.edits.length,1);
  await f.run('add','shop.example.test');
  await f.run('remove','example.test');
  assert.equal(await cli.main(['direct','list']),'shop.example.test');
  assert.equal(fs.statSync(direct.file()).mode&0o777,0o600);
  await f.run('remove','shop.example.test');
  await f.run('remove','shop.example.test');
  assert.equal(f.edits.length,4);
  assert.deepEqual(direct.saved(),[]);
  assert.equal(fs.existsSync(path.join(process.env.PROXY_HOME,'settings.json')),false);
});

test('activation failure, concurrent edits and unsupported clients preserve personal data',async t=>{
  const f=fixture(t);
  await f.run('add','shop.example.test');
  f.fake.apply=async()=>{throw Error('controller failed')};
  await assert.rejects(f.run('remove','shop.example.test'),/controller failed/);
  assert(!fs.existsSync(direct.file()+'.lock'));
  fs.writeFileSync(direct.file()+'.lock','1');
  await assert.rejects(f.run('add','web.example.test'),/EEXIST/);
  f.fake.activeSelection=()=>({status:'active',client:'flclash'});
  await assert.rejects(f.run('remove','shop.example.test'),/Verge/);
  assert.deepEqual(direct.saved(),['shop.example.test']);
});

test('invalid inputs and damaged personal files fail closed before a reset or reload',async t=>{
  const f=fixture(t);
  for(const invalid of ['*.example.test','.example.test','app.openai.com','github.com','127.0.0.1','a,b','bad..test','https://a.example','a.test/path','foo:80','com',''])
    await assert.rejects(f.run('add',invalid));
  await assert.rejects(f.run('list','oops'));
  assert.equal(f.edits.length,0);
  for(const text of ['{','null','{}','{"intranetDomains":["bad,name"]}','{"intranetDomains":[],"extra":true}']){
    router.writePrivate(direct.file(),text);
    assert.throws(()=>direct.plan(f.root));
    await assert.rejects(f.run('add','ok.example.test'));
    assert.equal(fs.readFileSync(direct.file(),'utf8'),text);
  }
});

test('a missing local overlay can be restored, including an explicitly emptied list',async t=>{
  const f=fixture(t);
  await f.run('add','test.example');
  fs.unlinkSync(f.applied);
  assert.equal(direct.plan(f.root).changed,true);
  await f.run('add','test.example');
  assert.equal(f.edits.length,2);
  await f.run('remove','test.example');
  router.writePrivate(f.applied,direct.encode(['test.example']));
  assert.deepEqual(direct.plan(f.root),{names:[],migrate:false,changed:true});
});
