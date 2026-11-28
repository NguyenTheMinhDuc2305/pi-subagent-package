import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAgent } from "../src/agents.ts";
import { selectServers } from "../src/mcp.ts";

test("agent MCP is opt-in and validates server names", () => {
 const a = parseAgent('---\nname: browser\ndescription: Test\nmcp: [browsermcp, browsermcp]\n---\nBrowse', 'a.md', 'user');
 assert.ok(!('error' in a)); assert.deepEqual(a.mcp, ['browsermcp']);
 const b = parseAgent('---\nname: browser\ndescription: Test\nmcp: true\n---\nBrowse', 'a.md', 'user');
 assert.ok('error' in b);
 const c = parseAgent('---\nname: browser\ndescription: Test\n---\nBrowse', 'a.md', 'user');
 assert.ok(!('error' in c)); assert.equal(c.mcp, undefined);
});
test("MCP selection excludes other servers and refuses missing or disabled ones", () => {
 const servers = [{name:'browsermcp',config:{}},{name:'private',config:{}},{name:'off',config:{enabled:false}}];
 assert.deepEqual(selectServers(servers,['browsermcp']), [servers[0]]);
 assert.deepEqual(selectServers(servers,[]), []);
 assert.throws(()=>selectServers(servers,['missing']), /not configured/);
 assert.throws(()=>selectServers(servers,['off']), /disabled/);
});
