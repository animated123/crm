interface CloudflarePagesContext {
  request: Request;
  env: Record<string, string | undefined>;
}

export async function onRequest(context: CloudflarePagesContext): Promise<Response> {
  const { request, env } = context;
  const backendBase = (env.BACKEND_URL || env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

  if (!backendBase) {
    return new Response(
      JSON.stringify({
        error:
          'Cloudflare Pages serves the static frontend only. Set BACKEND_URL (or VITE_API_BASE_URL) in Cloudflare Pages Environment Variables to your FieldGrid Node server URL.',
      }),
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json',
        },
      },
    );
  }

  const incomingUrl = new URL(request.url);
  const targetUrl = `${backendBase}${incomingUrl.pathname}${incomingUrl.search}`;

  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('cf-connecting-ip');
  headers.delete('cf-ipcountry');
  headers.delete('cf-ray');
  headers.delete('cf-visitor');

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const upstreamResp = await fetch(targetUrl, {
    method: request.method,
    headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: 'manual',
  });

  const respHeaders = new Headers(upstreamResp.headers);
  return new Response(upstreamResp.body, {
    status: upstreamResp.status,
    statusText: upstreamResp.statusText,
    headers: respHeaders,
  });
}
