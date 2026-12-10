import { encodeRecord, decodeRecord } from './records.mjs';
import { IndexedDB, KVStorage, ObjectStorage } from 'lexmount:storage';
import { tool, string, integer, object, array, boolean, body, save, handle, forget, exposeBody } from './tools.mjs';

for (const [prefix, factory, operations] of [
  ['kv', KVStorage, { get: { key: string }, put: { key: string, value: {} }, delete: { key: string }, list: {} }],
  ['object', ObjectStorage, { put: { key: string, body: {} }, get: { key: string }, head: { key: string }, delete: { key: {} }, list: {} }],
]) {
  tool(prefix + '_storages', 'List associated ' + prefix + ' stores', {}, {}, () => factory.storages());
  tool(prefix + '_open', 'Check access to an associated ' + prefix + ' store', { name: string }, {},
    async ({ name }) => ({ name: (await factory.open(name)).name }));
  for (const [method, parameters] of Object.entries(operations)) {
    const acceptsOptions = ['put', 'list'].includes(method) || (prefix === 'object' && method === 'get');
    tool(prefix + '_' + method, method + ' on an associated ' + prefix + ' store', { name: string, ...parameters },
      acceptsOptions ? { options: object } : {}, async ({ name, options, ...args }) => {
        const store = await factory.open(name);
        if (Object.hasOwn(args, 'body')) args.body = body(args.body);
        const positional = Object.keys(parameters).map(key => args[key]);
        if (acceptsOptions) positional.push(options);
        const result = await store[method](...positional);
        if (prefix === 'kv' || result == null) return result;
        if (method === 'get') return { ...metadata(result), handle: save('object_body', result) };
        if (method === 'list') return { ...result, objects: result.objects.map(metadata) };
        return metadata(result);
      });
  }
}

function metadata(value) {
  const { key, size, etag, httpEtag, uploaded, httpMetadata, customMetadata, contentRange, bodyUsed } = value;
  const headers = new Headers();
  value.writeHttpMetadata(headers);
  return { key, size, etag, httpEtag, uploaded, httpMetadata, customMetadata, contentRange, bodyUsed, headers: [...headers] };
}

exposeBody('object_body', ['arrayBuffer', 'text', 'json', 'blob']);
tool('object_body_discard', 'Discard an object body', { handle: string }, {}, async ({ handle: id }) => {
  const value = handle(id, 'object_body');
  forget(id);
  await value.body.cancel();
});

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function open(name, version, upgrade) {
  const request = version === undefined ? IndexedDB.open(name) : IndexedDB.open(name, version);
  let upgradeError;
  request.onupgradeneeded = () => {
    try {
      upgrade?.(request.result, request.transaction);
    } catch (error) {
      upgradeError = error;
      request.transaction.abort();
    }
  };
  return requestResult(request).catch(error => { throw upgradeError ?? error; });
}

function key(value) {
  if (Array.isArray(value)) return value.map(key);
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, 'date')) return new Date(value.date);
    if (Object.hasOwn(value, 'base64')) return body(value);
  }
  return value;
}

function query(value) {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'range')) return key(value);
  const { lower, upper, lowerOpen, upperOpen } = value.range;
  if (lower !== undefined && upper !== undefined) return IDBKeyRange.bound(key(lower), key(upper), lowerOpen, upperOpen);
  if (lower !== undefined) return IDBKeyRange.lowerBound(key(lower), lowerOpen);
  if (upper !== undefined) return IDBKeyRange.upperBound(key(upper), upperOpen);
  return IDBKeyRange.only(key(value.range.only));
}

tool('idb_databases', 'List associated IndexedDB databases', {}, {}, () => IndexedDB.databases());
tool('idb_cmp', 'Compare two IndexedDB keys', { left: {}, right: {} }, {}, ({ left, right }) => IndexedDB.cmp(key(left), key(right)));
tool('idb_deleteDatabase', 'Call IndexedDB.deleteDatabase (Runtime rejects this operation)', { name: string }, {},
  ({ name }) => requestResult(IndexedDB.deleteDatabase(name)));
tool('idb_open', 'Open IndexedDB, optionally applying schema changes during a version upgrade',
  { name: string }, { version: integer, upgrade: array }, async ({ name, version, upgrade }) => {
    if (upgrade && version === undefined) throw new TypeError('upgrade requires version');
    const db = await open(name, version, (database, transaction) => {
      for (const change of upgrade ?? []) {
        const { method, store, index, keyPath, options } = change;
        switch (method) {
          case 'createObjectStore': database.createObjectStore(store, options); break;
          case 'deleteObjectStore': database.deleteObjectStore(store); break;
          case 'renameObjectStore': transaction.objectStore(store).name = change.name; break;
          case 'createIndex': transaction.objectStore(store).createIndex(index, keyPath, options); break;
          case 'deleteIndex': transaction.objectStore(store).deleteIndex(index); break;
          case 'renameIndex': transaction.objectStore(store).index(index).name = change.name; break;
          default: throw new TypeError('Unsupported schema operation');
        }
      }
    });
    try {
      return { name: db.name, version: db.version, stores: Array.from(db.objectStoreNames) };
    } finally {
      db.close();
    }
  });

const readMethods = new Set(['get', 'getKey', 'getAll', 'getAllKeys', 'count']);
const writeMethods = new Set(['add', 'put', 'delete', 'clear']);

function cursorResult(source, operation) {
  const { method, limit = 100, direction, actions = [] } = operation;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('Invalid cursor limit');
  const request = source[method](query(operation.query), direction);
  const rows = [];
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || rows.length >= limit) return resolve(rows);
      const action = actions[rows.length];
      rows.push({ key: cursor.key, primaryKey: cursor.primaryKey, value: cursor.value });
      try {
        if (action?.method === 'update') cursor.update(Object.hasOwn(action, 'valueGraph') ? decodeRecord(action.valueGraph) : action.value);
        if (action?.method === 'delete') cursor.delete();
        if (rows.length >= limit) return resolve(rows);
        if (action?.method === 'advance') cursor.advance(action.count);
        else if (action?.method === 'continuePrimaryKey') cursor.continuePrimaryKey(key(action.key), key(action.primaryKey));
        else cursor.continue(key(action?.key));
      } catch (error) {
        reject(error);
      }
    };
  });
}

function operationResult(transaction, operation) {
  const { method, store, index, value, count, options } = operation;
  const objectStore = transaction.objectStore(store);
  const source = index === undefined ? objectStore : objectStore.index(index);
  if (method === 'describe') {
    return { name: source.name, keyPath: source.keyPath, indexNames: Array.from(objectStore.indexNames),
      autoIncrement: objectStore.autoIncrement, unique: source.unique, multiEntry: source.multiEntry };
  }
  if (method === 'openCursor' || method === 'openKeyCursor') return cursorResult(source, operation);
  if (readMethods.has(method)) {
    const args = query(operation.query);
    if (method !== 'getAll' && method !== 'getAllKeys') return requestResult(source[method](args));
    return requestResult(options === undefined
      ? source[method](args, count)
      : source[method]({ ...options, query: query(options.query) }));
  }
  if (method === 'getAllRecords' && typeof source.getAllRecords === 'function') {
    return requestResult(source.getAllRecords({ ...options, query: query(options?.query) }));
  }
  if (!writeMethods.has(method) || index !== undefined) throw new TypeError('Unsupported record operation');
  if (method === 'clear') return requestResult(source.clear());
  if (method === 'delete') return requestResult(source.delete(query(operation.query)));
  const record = Object.hasOwn(operation, 'valueGraph') ? decodeRecord(operation.valueGraph) : value;
  return requestResult(source[method](record, key(operation.key)));
}

tool('idb_transaction', 'Run IndexedDB operations in one transaction and wait for commit',
  { name: string, stores: { anyOf: [string, array] }, operations: array },
  { mode: string, options: object, commit: boolean, structured: boolean },
  async ({ name, stores, operations, mode, options, commit, structured }, signal) => {
    const db = await open(name);
    try {
      const transaction = db.transaction(stores, mode, options);
      const done = new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error ?? new Error('Transaction aborted'));
      });
      done.catch(() => {});
      const abort = () => { try { transaction.abort(); } catch {} };
      signal.addEventListener('abort', abort, { once: true });
      try {
        if (signal.aborted) abort();
        const results = [];
        for (const operation of operations) results.push(await operationResult(transaction, operation));
        if (commit) transaction.commit();
        await done;
        return structured ? encodeRecord(results) : results;
      } catch (error) {
        abort();
        await done.catch(() => {});
        throw error;
      } finally {
        signal.removeEventListener('abort', abort);
      }
    } finally {
      db.close();
    }
  });
