import { honoRoute } from '@/lib/server/hono-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = honoRoute('/api/facilitator');
export { handler as GET, handler as POST };
