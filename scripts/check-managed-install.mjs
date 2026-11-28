// Clean-package smoke test: no local SDK/node_modules in the extracted package.
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const root=mkdtempSync(join(tmpdir(),'pi-managed-smoke-'));
try {
 const npm=process.platform==='win32'?'npm.cmd':'npm';
 const packed=JSON.parse(execFileSync(npm,['pack','--json','--pack-destination',root],{cwd:resolve(import.meta.dirname,'..'),encoding:'utf8',shell:process.platform==='win32'}));
 execFileSync('tar',['-xf',packed[0].filename],{cwd:root});
 const pkg=join(root,'package');
 if(existsSync(join(pkg,'node_modules')))throw new Error('Unexpected local dependencies');
 const config=join(root,'config'),cwd=join(root,'project');mkdirSync(config);mkdirSync(cwd);
 writeFileSync(join(config,'mcp.json'),JSON.stringify({mcpServers:{browsermcp:{command:'node',args:['--version'],exposure:'direct'}}}));
 const probe=join(root,'probe.ts');
 writeFileSync(probe,`import {piEntryUrl,mcpFactories} from ${JSON.stringify(pathToFileURL(join(pkg,'src/mcp.ts')).href)};
export default function(pi){pi.registerCommand('managed-probe',{handler:async()=>{const factories=await mcpFactories(['browsermcp'],${JSON.stringify(config)},${JSON.stringify(cwd)},false);if(factories.length!==3)throw new Error('Missing factories');console.log('MANAGED_SDK_OK '+piEntryUrl());}});}`);
 const quote=s=>'"'+s.replace(/"/g,'\\"')+'"';
 const cmd='pi '+['-e',pkg,'-e',probe,'--no-session','-p','/managed-probe'].map(quote).join(' ');
 const result=spawnSync(cmd,{shell:true,cwd,env:{...process.env,PI_CODING_AGENT_DIR:config},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:60000});
 console.log(result.stdout);console.log(result.stderr);
 if(result.status!==0||!(result.stdout+result.stderr).includes('MANAGED_SDK_OK'))throw new Error('Managed-install probe failed');
 console.log('PASS: packaged extension resolves host SDK and MCP config without local node_modules or credentials.');
}finally{rmSync(root,{recursive:true,force:true,maxRetries:5});}
