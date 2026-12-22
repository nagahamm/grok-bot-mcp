import { getNodeApp } from '../../../src/adapters/node-app';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// OAuth endpoints (/oauth/register, /oauth/authorize, /oauth/token). They answer 404 unless OAUTH_OWNER_PASSWORD is set.
function handle(request: Request): Promise<Response> {
  return getNodeApp().fetch(request);
}

export const GET = handle;
export const POST = handle;
