import env from 'lexmount:env';
import { tool, string, tools, validate, encode, png } from './tools.mjs';
import { authenticate, challenge, oauth, publicOrigin } from './oauth.mjs';
import './storage.mjs';
import './remote.mjs';
import './browser.mjs';

const hiddenEnv = new Set(['MCP_OAUTH_PASSWORD', 'MCP_BEARER_TOKEN']);
const origins = new Set((env.MCP_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean));
const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const active = new Map();

tool('env_get', 'Read an execution environment variable', { name: string }, {},
  ({ name }) => !hiddenEnv.has(name) && Object.hasOwn(env, name) ? env[name] : null);
tool('env_list', 'Read the execution environment snapshot, with the MCP credential excluded', {}, {},
  () => Object.fromEntries(Object.entries(env).filter(([key]) => !hiddenEnv.has(key))));

function rpc(result, status = 200) {
  return Response.json({ jsonrpc: '2.0', ...result }, { status, headers: { 'Cache-Control': 'no-store' } });
}

function error(id, code, message, status = 200) {
  return rpc({ id, error: { code, message } }, status);
}

const empty = status => new Response(null, { status });
const identifier = value => typeof value === 'string' || Number.isFinite(value);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function toolResult(value, isError = false) {
  if (value?.[png]) {
    return { content: [{ type: 'image', mimeType: 'image/png', data: value[png] }] };
  }
  const data = encode(value);
  const content = [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }];
  return { content, structuredContent: { result: data }, ...(isError ? { isError } : {}) };
}

const requestKey = (principal, id) => JSON.stringify([principal, id]);

async function call(principal, id, parameters) {
  const entry = tools.get(parameters?.name);
  if (!entry) return error(id, -32602, 'Unknown tool');
  const args = parameters.arguments === undefined ? {} : parameters.arguments;
  try {
    validate(args, entry.inputSchema);
  } catch (cause) {
    return error(id, -32602, cause.message);
  }
  const key = requestKey(principal, id);
  if (active.has(key)) return error(id, -32600, 'Request ID already active');
  const controller = new AbortController();
  active.set(key, controller);
  try {
    const value = await entry.run(args, controller.signal);
    return rpc({ id, result: toolResult(value) });
  } catch (cause) {
    return rpc({ id, result: toolResult({
      name: cause?.name, message: cause?.message ?? String(cause),
      code: cause?.code, status: cause?.status, requestId: cause?.requestId,
    }, true) });
  } finally {
    active.delete(key);
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const publicHost = publicOrigin(url);
    if (!publicHost) return new Response('Set MCP_PUBLIC_URL to the public HTTPS origin', { status: 503 });
    if (url.pathname !== '/mcp') return await oauth(request, url, publicHost) ?? empty(404);
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== publicHost && !origins.has(origin)) return empty(403);
    const principal = authenticate(request, publicHost);
    if (!principal) return challenge(request, publicHost);
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    const version = request.headers.get('MCP-Protocol-Version');
    if (version !== null && !versions.includes(version)) return error(null, -32600, 'Unsupported protocol version', 400);

    let message;
    try {
      message = await request.json();
    } catch {
      return error(null, -32700, 'Parse error', 400);
    }

    if (!isObject(message) || message.jsonrpc !== '2.0' ||
      (Object.hasOwn(message, 'id') && !identifier(message.id))) {
      return error(null, -32600, 'Invalid request', 400);
    }

    const { id, method, params } = message;
    if (typeof method !== 'string') return error(id ?? null, -32600, 'Invalid request', 400);
    if (id === undefined) {
      if (method === 'notifications/cancelled') active.get(requestKey(principal, params?.requestId))?.abort(new Error('MCP request cancelled'));
      return empty(202);
    }
    if (params !== undefined && !isObject(params)) return error(id, -32602, 'Invalid params');

    switch (method) {
      case 'initialize':
        if (typeof params?.protocolVersion !== 'string') return error(id, -32602, 'Missing protocolVersion');
        return rpc({ id, result: {
          protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'lexmount-runtime', version: '1.0.0' },
        } });
      case 'ping': return rpc({ id, result: {} });
      case 'tools/list':
        return rpc({ id, result: { tools: Array.from(tools.values(), ({ name, description, inputSchema }) =>
          ({ name, description, inputSchema })) } });
      case 'tools/call': return call(principal, id, params);
      default: return error(id, -32601, 'Method not found');
    }
  },
};
