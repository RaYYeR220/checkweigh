import 'server-only';
import { handle } from 'hono/vercel';
import { mountedApp } from './apps';
import { MissingKeyError } from './config';

/** A Next route handler that serves one of the Hono apps under its base path. */
export function honoRoute(base: '/api/facilitator' | '/api/bundler' | '/api/merchants') {
  return async (req: Request): Promise<Response> => {
    try {
      return await handle(mountedApp(base))(req);
    } catch (err) {
      if (err instanceof MissingKeyError) return Response.json({ error: err.message }, { status: 503 });
      throw err;
    }
  };
}
