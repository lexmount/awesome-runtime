import {
  tool, string, object, integer, handle, save, forget, watch, body, bytes, exposeFetch,
} from './tools.mjs';

async function remoteHost(id) {
  const { remoteHosts, getRemoteHosts } = await import('lexmount:remote');
  if (!Object.hasOwn(remoteHosts, id)) await getRemoteHosts();
  if (!Object.hasOwn(remoteHosts, id)) throw new Error('Remote host is unavailable');
  return remoteHosts[id];
}

const host = { hostId: string };
const resource = { handle: string };

tool('remote_hosts', 'Discover online Runtime clients', {}, {}, async () => {
  const { getRemoteHosts } = await import('lexmount:remote');
  return getRemoteHosts();
});

exposeFetch('remote_fetch', 'Send HTTP from a connected Runtime client', host,
  async ({ hostId }, url, options) => (await remoteHost(hostId)).fetch(url, options));

const filesystem = {
  readFile: [{ path: string }],
  readTextFile: [{ path: string }],
  readDir: [{ path: string }],
  stat: [{ path: string }],
  writeFile: [{ path: string, base64: string }, true],
  writeTextFile: [{ path: string, text: string }, true],
  mkdir: [{ path: string }, true],
  remove: [{ path: string }, true],
};

function iteratorResult(iterator) {
  return { handle: save('iterator', iterator) };
}

for (const [method, [parameters, withOptions]] of Object.entries(filesystem)) {
  tool('remote_fs_' + method, method + ' on the connected client filesystem', { ...host, ...parameters },
    withOptions ? { options: object } : {}, async ({ hostId, options, ...args }) => {
      const fs = (await remoteHost(hostId)).fs;
      const positional = Object.keys(parameters).map(key => key === 'base64' ? bytes(args[key]) : args[key]);
      if (withOptions) positional.push(options);
      const result = fs[method](...positional);
      return method === 'readDir' ? iteratorResult(result) : result;
    });
}

tool('remote_iterator_next', 'Advance a directory or process iterator', resource, {}, async ({ handle: id }) => {
  const result = await handle(id, 'iterator').next();
  if (result.done) forget(id);
  return result;
});
tool('remote_iterator_close', 'Release a directory or process iterator', resource, {}, async ({ handle: id }) => {
  const iterator = handle(id, 'iterator');
  forget(id);
  await iterator.return();
});

for (const [method, parameters] of Object.entries({
  list: {}, get: { pid: integer }, exec: { command: string }, spawn: { command: string },
})) {
  tool('remote_process_' + method, method + ' on the connected client process API', { ...host, ...parameters }, {},
    async ({ hostId, ...args }) => {
      const process = (await remoteHost(hostId)).process;
      const positional = Object.keys(parameters).map(key => args[key]);
      if (method === 'list') return iteratorResult(process.list());
      const result = await process[method](...positional);
      if (method !== 'spawn') return result;
      watch(result.status);
      return {
        handle: save('process', result), pid: result.pid, commandLine: result.commandLine,
        stdout: save('reader', result.stdout.getReader()),
        stderr: save('reader', result.stderr.getReader()),
        stdin: save('writer', result.stdin.getWriter()),
      };
    });
}
tool('remote_process_status', 'Wait for the spawned process to exit', resource, {},
  ({ handle: id }) => handle(id, 'process').status);
tool('remote_process_kill', 'Stop and reap the spawned process group', resource, {},
  ({ handle: id }) => handle(id, 'process').kill());
tool('remote_process_release', 'Release the process control handle after draining pipes and reading status', resource, {},
  ({ handle: id }) => { handle(id, 'process'); forget(id); });

function connectionResult(connection) {
  watch(connection.closed);
  return {
    handle: save('tcp', connection), localAddr: connection.localAddr, remoteAddr: connection.remoteAddr,
    readable: save('reader', connection.readable.getReader()),
    writable: save('writer', connection.writable.getWriter()),
  };
}

tool('remote_tcp_connect', 'Open a TCP connection from a connected client', { ...host, options: object }, {},
  async ({ hostId, options }) => connectionResult(await (await remoteHost(hostId)).tcp.connect(options)));
tool('remote_tcp_listen', 'Listen for TCP connections on a connected client', host, { options: object },
  async ({ hostId, options }) => {
    const listener = await (await remoteHost(hostId)).tcp.listen(options);
    watch(listener.finished);
    return { handle: save('listener', listener), addr: listener.addr };
  });
tool('remote_tcp_accept', 'Accept the next TCP connection on a listener', resource, {}, async ({ handle: id }) => {
  const connection = await handle(id, 'listener').accept();
  return connection ? connectionResult(connection) : null;
});

function lifecycle(prefix, kind, wait, close) {
  tool(prefix + '_' + wait, 'Wait for completion', resource, {},
    ({ handle: id }) => handle(id, kind)[wait]);
  tool(prefix + '_' + close, 'Close the resource and release its handle', resource, {}, async ({ handle: id }) => {
    const value = handle(id, kind);
    await value[close]();
    forget(id);
  });
}
lifecycle('remote_tcp_connection', 'tcp', 'closed', 'close');
lifecycle('remote_tcp_listener', 'listener', 'finished', 'close');
lifecycle('remote_http', 'http', 'finished', 'shutdown');

function makeResponse(spec) {
  return new Response(body(spec.body), { status: spec.status, statusText: spec.statusText, headers: spec.headers });
}

tool('remote_http_serve', 'Listen for HTTP on the client with a fixed response or a request queue', host,
  { options: object, response: object, timeoutMs: integer }, async ({ hostId, options, response, timeoutMs = 30000 }) => {
    if (timeoutMs <= 0 || timeoutMs > 2147483647) throw new RangeError('Invalid timeoutMs');
    const pending = new Map();
    let stopping = false;
    const server = await (await remoteHost(hostId)).http.serve({
      ...options,
      fetch(request) {
        if (stopping) return new Response(null, { status: 503 });
        if (response) return makeResponse(response);
        return new Promise(resolve => {
          const id = crypto.randomUUID();
          const finish = result => {
            clearTimeout(timer);
            request.signal.removeEventListener('abort', abort);
            pending.delete(id);
            resolve(result);
          };
          const abort = () => finish(new Response(null, { status: 503 }));
          const timer = setTimeout(() => finish(new Response(null, { status: 504 })), timeoutMs);
          pending.set(id, { request, finish, delivered: false });
          request.signal.addEventListener('abort', abort, { once: true });
          if (request.signal.aborted) abort();
        });
      },
    });
    watch(server.finished);
    return { handle: save('http', {
      pending, finished: server.finished,
      async shutdown() {
        stopping = true;
        for (const entry of pending.values()) entry.finish(new Response(null, { status: 503 }));
        await server.shutdown();
      },
    }), addr: server.addr };
  });

tool('remote_http_next', 'Get the next queued HTTP request, or null when the queue is empty', resource, {},
  async ({ handle: id }) => {
    const { pending } = handle(id, 'http');
    for (const [requestId, entry] of pending) {
      if (entry.delivered) continue;
      entry.delivered = true;
      const { request } = entry;
      return {
        requestId, url: request.url, method: request.method, headers: [...request.headers],
        body: request.body ? await request.arrayBuffer() : null,
      };
    }
    return null;
  });
tool('remote_http_respond', 'Respond to a queued HTTP request', { ...resource, requestId: string, response: object }, {},
  ({ handle: id, requestId, response }) => {
    const entry = handle(id, 'http').pending.get(requestId);
    if (!entry?.delivered) throw new Error('Unknown or expired HTTP request');
    entry.finish(makeResponse(response));
  });
