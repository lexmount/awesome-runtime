export const tools = new Map();
export const png = Symbol('PNG');
export const string = { type: 'string' };
export const integer = { type: 'integer' };
export const object = { type: 'object' };
export const boolean = { type: 'boolean' };
export const array = { type: 'array' };

export function tool(name, description, required, optional, run) {
  const inputSchema = {
    type: 'object', properties: { ...required, ...optional },
    required: Object.keys(required), additionalProperties: false,
  };
  tools.set(name, { name, description, inputSchema, run });
}

export function validate(value, schema, field = 'arguments') {
  if (schema.anyOf) {
    for (const option of schema.anyOf) {
      try { validate(value, option, field); return; } catch {}
    }
    throw new TypeError(field + ' has an unsupported type');
  }
  const type = schema.type;
  const valid = type === 'array' ? Array.isArray(value)
    : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
    : type === 'integer' ? Number.isSafeInteger(value)
    : !type || typeof value === type;
  if (!valid) throw new TypeError(field + ' must be ' + type);
  if (schema.required) {
    for (const key of schema.required) {
      if (!Object.hasOwn(value, key)) throw new TypeError('Missing ' + key);
    }
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) throw new TypeError('Unknown argument ' + key);
      validate(item, schema.properties[key], key);
    }
  }
}

export function base64(bytes) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(text);
}

export function bytes(encoded) {
  return Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
}

export function body(value) {
  if (value === null || value === undefined || typeof value === 'string') return value;
  if (Object.hasOwn(value, 'base64')) return bytes(value.base64);
  if (Object.hasOwn(value, 'json')) return JSON.stringify(value.json);
  if (Object.hasOwn(value, 'urlSearchParams')) return new URLSearchParams(value.urlSearchParams);
  if (Object.hasOwn(value, 'chunks')) {
    let index = 0;
    return new ReadableStream({
      pull(controller) {
        if (index === value.chunks.length) controller.close();
        else controller.enqueue(bytes(value.chunks[index++]));
      },
    });
  }
  if (Object.hasOwn(value, 'formData')) {
    const form = new FormData();
    for (const [key, part] of value.formData) {
      if (typeof part === 'string') form.append(key, part);
      else form.append(key, new Blob([bytes(part.base64)], { type: part.mimeType }), part.filename);
    }
    return form;
  }
  throw new TypeError('Invalid body descriptor');
}

export function encode(value) {
  return JSON.parse(JSON.stringify(value ?? null, (_, item) => {
    if (item instanceof ArrayBuffer) return { base64: base64(new Uint8Array(item)) };
    if (ArrayBuffer.isView(item)) {
      return { base64: base64(new Uint8Array(item.buffer, item.byteOffset, item.byteLength)) };
    }
    if (typeof item === 'bigint') return { bigint: String(item) };
    return item;
  }));
}

const handles = new Map();

export function save(kind, value) {
  const id = crypto.randomUUID();
  handles.set(id, { kind, value });
  return id;
}

export function handle(id, kind) {
  const entry = handles.get(id);
  if (entry?.kind !== kind) throw new TypeError('Unknown ' + kind + ' handle');
  return entry.value;
}

export function forget(id) {
  handles.delete(id);
}

export function watch(promise) {
  // An operation can fail before the MCP client asks for its status.
  promise.catch(() => {});
  return promise;
}

export function responseMetadata(response) {
  return {
    url: response.url, status: response.status, statusText: response.statusText,
    ok: response.ok, bodyUsed: response.bodyUsed, redirected: response.redirected, type: response.type,
    headers: [...response.headers],
  };
}

async function blobResult(blob) {
  return { mimeType: blob.type, filename: blob.name, data: await blob.arrayBuffer() };
}

export function exposeBody(reader, methods) {
  for (const method of methods) {
    tool(reader + '_' + method, 'Consume the ' + reader + ' body as ' + method,
      { handle: string }, {}, async ({ handle: id }) => {
        const value = handle(id, reader);
        forget(id);
        const result = await value[method]();
        if (method === 'blob') return blobResult(result);
        if (method === 'formData') {
          return Promise.all(Array.from(result, async ([name, part]) =>
            [name, typeof part === 'string' ? part : await blobResult(part)]));
        }
        return result;
      });
  }
  tool(reader + '_stream', 'Open the body as a byte stream', { handle: string }, {}, ({ handle: id }) => {
    const value = handle(id, reader);
    const streamReader = value.body?.getReader();
    forget(id);
    return streamReader ? { handle: save('reader', streamReader) } : null;
  });
}

export function exposeFetch(name, description, required, request) {
  tool(name, description, { ...required, url: string }, { options: object, timeoutMs: integer },
    async ({ url, options = {}, timeoutMs, ...target }, signal) => {
      if (timeoutMs !== undefined && (timeoutMs <= 0 || timeoutMs > 2147483647)) throw new RangeError('Invalid timeoutMs');
      const controller = new AbortController();
      const abort = () => controller.abort(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
      const timer = timeoutMs === undefined ? undefined : setTimeout(
        () => controller.abort(new Error('Fetch timed out')), timeoutMs);
      try {
        const response = await request(target, url, {
          ...options, body: body(options.body), signal: controller.signal,
        });
        return { ...responseMetadata(response), handle: save('response', response) };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      }
    });
}

tool('stream_read', 'Read the next byte chunk', { handle: string }, {}, async ({ handle: id }) => {
  const reader = handle(id, 'reader');
  try {
    const result = await reader.read();
    if (result.done) {
      forget(id);
      reader.releaseLock();
    }
    return result;
  } catch (error) {
    forget(id);
    reader.releaseLock();
    throw error;
  }
});
tool('stream_cancel', 'Cancel a byte stream', { handle: string }, {}, async ({ handle: id }) => {
  const reader = handle(id, 'reader');
  forget(id);
  try { await reader.cancel(); } finally { reader.releaseLock(); }
});
tool('stream_write', 'Write a base64 byte chunk', { handle: string, base64: string }, {},
  ({ handle: id, base64: data }) => handle(id, 'writer').write(bytes(data)));
for (const method of ['close', 'abort']) {
  tool('stream_' + method, method + ' a writable byte stream', { handle: string }, {},
    async ({ handle: id }) => {
      const writer = handle(id, 'writer');
      forget(id);
      try { await writer[method](); } finally { writer.releaseLock(); }
    });
}

exposeFetch('fetch', 'Send a request using Runtime global fetch', {}, (_, url, options) => globalThis.fetch(url, options));
exposeBody('response', ['arrayBuffer', 'blob', 'text', 'json', 'bytes', 'formData']);
tool('response_discard', 'Discard a response body', { handle: string }, {}, async ({ handle: id }) => {
  const response = handle(id, 'response');
  forget(id);
  await response.body?.cancel();
});
tool('response_clone', 'Clone a pending response and its metadata', { handle: string }, {}, ({ handle: id }) => {
  const response = handle(id, 'response').clone();
  return { ...responseMetadata(response), handle: save('response', response) };
});
