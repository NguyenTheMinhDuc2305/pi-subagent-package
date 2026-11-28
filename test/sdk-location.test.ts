import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {piEntryUrl} from '../src/mcp.ts';
const missing = (): string => { throw new Error('ERR_MODULE_NOT_FOUND'); };
test('normal SDK resolution is preserved',()=>assert.equal(piEntryUrl(()=> 'file:///sdk/index.js'),'file:///sdk/index.js'));
test('managed install without local SDK resolves from the running CLI, including spaces',()=>{
 const dir=mkdtempSync(join(tmpdir(),'pi sdk location '));
 try {
  mkdirSync(join(dir,'dist'),{recursive:true});
  writeFileSync(join(dir,'package.json'),JSON.stringify({name:'@earendil-works/pi-coding-agent',main:'dist/index.js'}));
  writeFileSync(join(dir,'dist/index.js'),'');writeFileSync(join(dir,'dist/cli.js'),'');
  assert.equal(piEntryUrl(missing,join(dir,'dist/cli.js')),pathToFileURL(join(dir,'dist/index.js')).href);
  writeFileSync(join(dir,'package.json'),'{broken');
  assert.throws(()=>piEntryUrl(missing,join(dir,'dist/cli.js')),/Cannot locate/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
test('missing CLI path produces an actionable error',()=>assert.throws(()=>piEntryUrl(missing,'/does-not-exist/cli.js'),/Cannot locate/));
