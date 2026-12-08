import 'server-only';
import { bigintReplacer } from '../format';

export type Send = (event: Record<string, unknown>) => void;

/**
 * A text/event-stream response. The run keeps going if the browser goes away: an order that was held must still be
 * counted in and settled, so only the sending stops.
 */
export function sseResponse(run: (send: Send) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const write = (chunk: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          open = false;
        }
      };
      const send: Send = (event) => write(`data: ${JSON.stringify(event, bigintReplacer)}\n\n`);
      const ping = setInterval(() => write(': keep-alive\n\n'), 10_000);
      try {
        await run(send);
      } catch (err) {
        console.error('[sse]', err);
        send({ type: 'error', message: plainError(err) });
      } finally {
        clearInterval(ping);
        send({ type: 'end' });
        open = false;
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
}

export function plainError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/fetch failed|ECONNREFUSED|timed? ?out|HTTP request failed/i.test(msg)) {
    return 'The QDay Aevum RPC did not answer in time. Nothing new was signed; try again in a moment.';
  }
  return msg.split('\n')[0].slice(0, 240);
}
