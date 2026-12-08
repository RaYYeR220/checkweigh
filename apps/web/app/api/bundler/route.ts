import { honoRoute } from '@/lib/server/hono-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** ERC-4337 v0.7 JSON-RPC for hybrid-signed (ECDSA + ML-DSA-65) owner operations. */
const handler = honoRoute('/api/bundler');
export { handler as POST };
