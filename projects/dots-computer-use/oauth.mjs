import env from 'lexmount:env';
import { base64 } from './tools.mjs';

const loginPassword = env.MCP_OAUTH_PASSWORD;
if (!loginPassword?.trim() || loginPassword.length > 128) {
  throw new Error('Set MCP_OAUTH_PASSWORD to a deployment-specific password of at most 128 characters');
}
const metadataOrigins = new Set(
  (env.MCP_CLIENT_METADATA_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
);
const scope = 'mcp:access';
const resourceMetadata = '/.well-known/oauth-protected-resource';
const serverMetadata = '/.well-known/oauth-authorization-server';
const authorization = '/oauth/authorize';
const token = '/oauth/token';
const registration = '/oauth/register';

const minute = 60_000;
const accessLifetime = 15 * minute;
const refreshLifetime = 7 * 24 * 60 * minute;
const flows = new Map();
const codes = new Map();
const clients = new Map();
const documents = new Map();
const accessTokens = new Map();
const refreshTokens = new Map();
const authenticationMethods = ['none', 'client_secret_basic', 'client_secret_post'];
const grants = ['authorization_code', 'refresh_token'];
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const challengePattern = /^[A-Za-z0-9_-]{43}$/;

const webSafe = bytes => base64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = () => webSafe(crypto.getRandomValues(new Uint8Array(32)));
const digest = async value => webSafe(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));

function matches(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

function lookup(map, key) {
  const value = map.get(key);
  if (value?.expires > Date.now()) return value;
  map.delete(key);
}

function capacity(map, limit) {
  if (map.size < limit) return true;
  for (const key of map.keys()) lookup(map, key);
  return map.size < limit;
}

const noStore = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

function oauthError(error, status = 400, headers = {}) {
  return Response.json({ error }, { status, headers: { ...noStore, ...headers } });
}

export function publicOrigin(url) {
  if (!env.MCP_PUBLIC_URL) return url.protocol === 'https:' ? url.origin : null;
  try {
    const configured = new URL(env.MCP_PUBLIC_URL);
    if (configured.protocol === 'https:' && !configured.username && !configured.password &&
        configured.pathname === '/' && !configured.search && !configured.hash) return configured.origin;
  } catch {}
  return null;
}

function forResource(params, origin) {
  const values = params.getAll('resource');
  if (values.length !== 1) return false;
  try { return new URL(values[0]).href === origin + '/mcp'; } catch { return false; }
}

const loopback = hostname => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

function redirectUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || value.includes('#') || /[\x00-\x20\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && loopback(url.hostname))) return url;
  } catch {}
  return null;
}

function clientMetadata(value, document = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const {
    client_name: name, redirect_uris: redirects,
    token_endpoint_auth_method: method = document ? 'none' : 'client_secret_basic',
    token_endpoint_auth_methods_supported: supportedMethods,
    grant_types: allowedGrants = ['authorization_code'], response_types: responses = ['code'],
  } = value;
  if (!Array.isArray(redirects) || !redirects.length || redirects.length > 20 || !redirects.every(redirectUrl)) return null;
  if ((name !== undefined || document) && (typeof name !== 'string' || !name.trim() || name.length > 256)) return null;
  if (!Array.isArray(allowedGrants) || !allowedGrants.includes('authorization_code') || !allowedGrants.every(grant => grants.includes(grant))) return null;
  if (!Array.isArray(responses) || responses.length !== 1 || responses[0] !== 'code') return null;
  if (document) {
    // A metadata document may explicitly offer public-client PKCE as an
    // alternative to its preferred method. Shared secrets are still DCR-only.
    const offered = supportedMethods === undefined ? [method] : supportedMethods;
    if (!Array.isArray(offered) || !offered.every(item => typeof item === 'string') || !offered.includes('none')) return null;
    return { name, redirects, method: 'none', grants: allowedGrants };
  }
  if (!authenticationMethods.includes(method)) return null;
  return { name, redirects, method, grants: allowedGrants };
}

async function limitedText(message, limit) {
  const reader = message.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let result = '';
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return result + decoder.decode();
      length += value.byteLength;
      if (length > limit) throw new RangeError('OAuth request or document too large');
      result += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    // Cancelling a response also releases the upstream Runtime fetch.
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function form(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
    throw new TypeError('Expected form-encoded request');
  }
  const params = new URLSearchParams(await limitedText(request, 16384));
  if (new Set(params.keys()).size !== [...params.keys()].length) throw new TypeError('Duplicate OAuth parameter');
  return params;
}

async function register(request, origin) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return oauthError('invalid_client_metadata');
  }
  const value = JSON.parse(await limitedText(request, 16384));
  const client = clientMetadata(value);
  if (!client) {
    return oauthError(Array.isArray(value?.redirect_uris) && value.redirect_uris.every(redirectUrl)
      ? 'invalid_client_metadata' : 'invalid_redirect_uri');
  }
  if (!capacity(clients, 2048)) return oauthError('temporarily_unavailable', 503);
  const id = random();
  const secret = client.method === 'none' ? undefined : random();
  const secretHash = secret ? await digest(secret) : undefined;
  const expires = Date.now() + 30 * 24 * 60 * minute;
  clients.set(id, { ...client, origin, secretHash, registeredUntil: expires, expires: Date.now() + 10 * minute });
  return Response.json({
    client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: Math.floor(expires / 1000) } : {}),
    client_name: client.name, redirect_uris: client.redirects, grant_types: client.grants,
    response_types: ['code'], token_endpoint_auth_method: client.method,
  }, { status: 201, headers: noStore });
}

let documentFetches = 0;

async function getClient(id, origin) {
  if (!id || id.length > 2048) return null;
  const registered = lookup(clients, id);
  if (registered) return registered.origin === origin ? registered : null;
  const metadataUrl = redirectUrl(id);
  if (!id.startsWith('https://') || !metadataUrl || !metadataOrigins.has(metadataUrl.origin) ||
      !/^https:\/\/[^/?#]+\/[^?#]+/.test(id) || /(?:\/|%2f)(?:\.|%2e){1,2}(?=\/|\?|$)/i.test(id)) return null;
  const cache = lookup(documents, id);
  if (cache) return cache;
  if (documentFetches >= 8) return null;
  documentFetches++;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await globalThis.fetch(id, {
      signal: controller.signal, redirect: 'error', headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const value = JSON.parse(await limitedText(response, 8192));
    const client = value?.client_id === id && !Object.hasOwn(value, 'client_secret') &&
      !Object.hasOwn(value, 'client_secret_expires_at') && clientMetadata(value, true);
    if (!client) return null;
    const cacheControl = response.headers.get('Cache-Control') ?? '';
    const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl)?.[1];
    const age = Number(response.headers.get('Age') ?? 0);
    const ttl = Math.min(Number(maxAge ?? 0) - age, 300);
    if (ttl > 0 && !/\b(?:no-store|no-cache|private)\b/i.test(cacheControl) && capacity(documents, 512)) {
      documents.set(id, { ...client, expires: Date.now() + ttl * 1000 });
    }
    return client;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    documentFetches--;
  }
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const cookieName = id => '__Host-mcp-oauth-' + id;
const cookieFlags = '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=';

function loginPage(id, entry, status, cookie) {
  const redirect = new URL(entry.redirect);
  const headers = {
    // Keep the browser's Origin header on the same-origin approval form POST.
    ...noStore, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
  };
  if (cookie) headers['Set-Cookie'] = cookie;
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Authorize Lexmount MCP</title>
<h1>Authorize Lexmount MCP</h1>
<p>Client: <strong>${escapeHtml(entry.client.name ?? entry.clientId)}</strong></p>
<p>Client ID: <code>${escapeHtml(entry.clientId)}</code></p>
<p>Redirect host: <strong>${escapeHtml(redirect.host)}</strong></p>
${loopback(redirect.hostname) ? '<p>Authorize only if you started the client on this device.</p>' : ''}
<p>This grants access to Runtime tools, including connected clients and instance data.</p>
${status === 401 ? '<p>Incorrect password. Try again.</p>' : ''}
<form method="post" action="${authorization}">
<input type="hidden" name="flow" value="${id}">
<label>UUID password <input name="password" type="password" autocomplete="current-password" maxlength="128" autofocus></label>
<button name="decision" value="allow">Authorize</button>
<button name="decision" value="deny">Deny</button>
</form></html>`, { status, headers });
}

async function authorize(url, origin) {
  const params = url.searchParams;
  if (url.search.length > 8192 || new Set(params.keys()).size !== [...params.keys()].length) return oauthError('invalid_request');
  const clientId = params.get('client_id');
  const redirect = params.get('redirect_uri');
  const challenge = params.get('code_challenge') ?? '';
  if (!redirectUrl(redirect)) return oauthError('invalid_request');
  if (params.get('response_type') !== 'code') return oauthError('unsupported_response_type');
  if (!challengePattern.test(challenge) || params.get('code_challenge_method') !== 'S256') return oauthError('invalid_request');
  if (!forResource(params, origin)) return oauthError('invalid_target');
  if (params.has('scope') && params.get('scope') !== scope) return oauthError('invalid_scope');
  const client = await getClient(clientId, origin);
  if (!client?.redirects.includes(redirect)) return oauthError('invalid_request');
  if (!capacity(flows, 256)) return oauthError('temporarily_unavailable', 503);
  const id = random();
  const csrf = random();
  const entry = { origin, clientId, client, redirect, challenge, state: params.get('state'), csrf,
    attempts: 0, expires: Date.now() + 5 * minute };
  flows.set(id, entry);
  return loginPage(id, entry, 200, cookieName(id) + '=' + csrf + cookieFlags + '300');
}

async function approve(request, origin) {
  const requestOrigin = request.headers.get('Origin');
  if (requestOrigin !== null && requestOrigin !== origin) return oauthError('invalid_request', 403);
  const params = await form(request);
  const id = params.get('flow') ?? '';
  const entry = lookup(flows, id);
  const csrf = request.headers.get('Cookie')?.split(';').map(value => value.trim())
    .find(value => value.startsWith(cookieName(id) + '='))?.split('=')[1];
  if (!entry || entry.origin !== origin || !csrf || !matches(csrf, entry.csrf)) return oauthError('invalid_request');
  if (params.get('decision') === 'allow') {
    const password = params.get('password') ?? '';
    if (entry.attempts >= 5) return oauthError('access_denied', 429);
    entry.attempts++;
    const valid = password.length <= 128 && matches(await digest(password), await digest(loginPassword));
    if (lookup(flows, id) !== entry) return oauthError('invalid_request');
    if (!valid) {
      if (entry.attempts < 5) return loginPage(id, entry, 401);
      flows.delete(id);
      return oauthError('access_denied', 429);
    }
  } else if (params.get('decision') !== 'deny') {
    return oauthError('invalid_request');
  }
  flows.delete(id);
  const redirect = new URL(entry.redirect);
  if (params.get('decision') === 'allow') {
    if (entry.client.origin) {
      if (lookup(clients, entry.clientId) !== entry.client) return oauthError('invalid_request');
      entry.client.expires = entry.client.registeredUntil;
    }
    if (!capacity(codes, 1024)) return oauthError('temporarily_unavailable', 503);
    const code = random();
    codes.set(code, { ...entry, expires: Date.now() + minute });
    redirect.searchParams.set('code', code);
  } else {
    redirect.searchParams.set('error', 'access_denied');
  }
  if (entry.state !== null) redirect.searchParams.set('state', entry.state);
  return new Response(null, { status: 303, headers: {
    ...noStore, Location: redirect.href, 'Referrer-Policy': 'no-referrer',
    'Set-Cookie': cookieName(id) + '=' + cookieFlags + '0',
  } });
}

function credentials(request, params) {
  const header = request.headers.get('Authorization');
  if (header === null) {
    return { id: params.get('client_id'), secret: params.get('client_secret'),
      method: params.has('client_secret') ? 'client_secret_post' : 'none' };
  }
  if (!/^Basic [A-Za-z0-9+/]+=*$/i.test(header) || params.has('client_secret') || params.has('client_id')) return {};
  try {
    const decoded = atob(header.slice(6));
    const colon = decoded.indexOf(':');
    if (colon < 0) return {};
    const decode = value => decodeURIComponent(value.replaceAll('+', ' '));
    return { id: decode(decoded.slice(0, colon)), secret: decode(decoded.slice(colon + 1)), method: 'client_secret_basic' };
  } catch { return {}; }
}

async function exchange(request, origin) {
  const params = await form(request);
  const grant = params.get('grant_type');
  if (!grants.includes(grant)) return oauthError('unsupported_grant_type');
  if (!forResource(params, origin)) return oauthError('invalid_target');
  if (params.has('scope') && params.get('scope') !== scope) return oauthError('invalid_scope');
  const key = params.get(grant === 'authorization_code' ? 'code' : 'refresh_token');
  if (!key || !challengePattern.test(key)) return oauthError('invalid_grant');
  const store = grant === 'authorization_code' ? codes : refreshTokens;
  const entry = lookup(store, key);
  if (!entry || entry.origin !== origin) return oauthError('invalid_grant');
  const { id, secret, method } = credentials(request, params);
  if (id !== entry.clientId || method !== entry.client.method ||
      (entry.client.origin && lookup(clients, id) !== entry.client) ||
      (method !== 'none' && (!secret || !matches(await digest(secret), entry.client.secretHash)))) {
    return oauthError('invalid_client', 401, method === 'client_secret_basic' || request.headers.has('Authorization')
      ? { 'WWW-Authenticate': 'Basic realm="Lexmount MCP"' } : {});
  }
  if (grant === 'authorization_code') {
    const verifier = params.get('code_verifier') ?? '';
    if (params.get('redirect_uri') !== entry.redirect || !verifierPattern.test(verifier) ||
        !matches(await digest(verifier), entry.challenge)) return oauthError('invalid_grant');
  }
  if (lookup(store, key) !== entry) return oauthError('invalid_grant');
  if (entry.family?.revoked || entry.used) {
    entry.family.revoked = true;
    return oauthError('invalid_grant');
  }
  const refreshable = entry.client.grants.includes('refresh_token');
  if (!capacity(accessTokens, 4096) || (refreshable && !capacity(refreshTokens, 8192))) {
    return oauthError('temporarily_unavailable', 503);
  }
  const family = entry.family ?? { id: random(), expires: Date.now() + refreshLifetime, revoked: false };
  // Retain spent credentials until expiry to detect replay and revoke their token family.
  entry.family = family;
  entry.used = true;
  const access = random();
  accessTokens.set(access, { origin, family, expires: Date.now() + accessLifetime });
  let refresh;
  if (refreshable) {
    refresh = random();
    refreshTokens.set(refresh, {
      origin, family, clientId: entry.clientId, client: entry.client, expires: family.expires,
    });
  }
  return Response.json({ access_token: access, token_type: 'Bearer', expires_in: accessLifetime / 1000,
    scope, ...(refresh ? { refresh_token: refresh } : {}) }, { headers: noStore });
}

export function authenticate(request, origin) {
  const value = /^Bearer +([A-Za-z0-9_-]{43})$/i.exec(request.headers.get('Authorization') ?? '');
  const entry = value && lookup(accessTokens, value[1]);
  return entry && entry.origin === origin && !entry.family.revoked ? entry.family.id : null;
}

export function challenge(request, origin) {
  const invalid = request.headers.has('Authorization') ? ', error="invalid_token"' : '';
  return new Response(null, { status: 401, headers: { ...noStore, 'WWW-Authenticate':
    'Bearer resource_metadata="' + origin + resourceMetadata + '/mcp", scope="' + scope + '"' + invalid } });
}

export async function oauth(request, url, origin) {
  const path = url.pathname;
  let response;
  try {
    if (path === resourceMetadata || path === resourceMetadata + '/mcp') {
      if (request.method !== 'GET') return oauthError('invalid_request', 405, { Allow: 'GET' });
      response = Response.json({
        resource: origin + '/mcp', authorization_servers: [origin],
        bearer_methods_supported: ['header'], scopes_supported: [scope],
      });
    } else if (path === serverMetadata) {
      if (request.method !== 'GET') return oauthError('invalid_request', 405, { Allow: 'GET' });
      response = Response.json({
        issuer: origin, authorization_endpoint: origin + authorization, token_endpoint: origin + token,
        registration_endpoint: origin + registration, response_types_supported: ['code'],
        grant_types_supported: grants, token_endpoint_auth_methods_supported: authenticationMethods,
        code_challenge_methods_supported: ['S256'], scopes_supported: [scope],
        client_id_metadata_document_supported: metadataOrigins.size > 0,
      });
    } else if (path === authorization) {
      if (request.method === 'GET') response = await authorize(url, origin);
      else if (request.method === 'POST') response = await approve(request, origin);
      else return oauthError('invalid_request', 405, { Allow: 'GET, POST' });
    } else if (path === token || path === registration) {
      if (request.method !== 'POST') return oauthError('invalid_request', 405, { Allow: 'POST' });
      response = path === token ? await exchange(request, origin) : await register(request, origin);
    }
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError)) throw error;
    return oauthError('invalid_request');
  }
  return response;
}
