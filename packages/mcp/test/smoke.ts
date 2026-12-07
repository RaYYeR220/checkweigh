/**
 * End-to-end smoke test of the MCP server over stdio against a running API (scripts/serve.ts):
 *   CHECKWEIGH_API_URL=http://127.0.0.1:8788/api CHECKWEIGH_DEPLOYMENT=… CHECKWEIGH_FIXTURE=… AEVUM_RPC_URL=… AGENT_KEY=… npx tsx packages/mcp/test/smoke.ts
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({
  command: process.platform === 'win32' ? 'npx.cmd' : 'npx',
  args: ['tsx', 'packages/mcp/src/server.ts'],
  env: process.env as Record<string, string>,
});
const client = new Client({ name: 'smoke', version: '0' });
await client.connect(transport);
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const out = r.content[0]?.text ?? '';
  console.log(`\n# ${name}${r.isError ? ' (error)' : ''}\n${out.slice(0, 600)}`);
  return { ok: !r.isError, json: (() => { try { return JSON.parse(out); } catch { return out; } })() };
};
console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '));
await call('checkweigh_mandate');
const buy = await call('checkweigh_buy', { supplier: 'harbour-roast', lines: [{ sku: 'beans-house-blend-1kg', qty: 10 }] });
const pih = buy.json.paymentInfoHash;
await call('checkweigh_buy', { supplier: 'harbour-roast', lines: [{ sku: 'beans-house-blend-1kg', qty: 40 }] }); // over the mandate: agent refuses
await call('checkweigh_count_in', { paymentInfoHash: pih, received: [10], seq: 1 });
await call('checkweigh_close', { paymentInfoHash: pih, action: 'settleOnReceipt' });
await call('checkweigh_status', { paymentInfoHash: pih });
await client.close();
