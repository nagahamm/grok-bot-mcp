import { getNodeApp } from '../../../../src/adapters/node-app';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// next.config.ts rewrites /.well-known/* here. Put the original path back before the core app routes it.
async function handle(request: Request, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await context.params;
  const url = new URL(request.url);
  url.pathname = `/.well-known/${path.map(encodeURIComponent).join('/')}`;
  return getNodeApp().fetch(new Request(url, request));
}

export const GET = handle;
