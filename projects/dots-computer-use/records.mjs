import { base64, bytes } from './tools.mjs';

const views = {
  DataView, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array, BigInt64Array, BigUint64Array,
};

const errors = { Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };

// Explicit graph encoding preserves shared references and non-JSON IndexedDB values.
export async function encodeRecord(value) {
  const seen = new Map();
  const nodes = [];
  async function visit(item) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item) && !Object.is(item, -0)) return item;
    if (item === undefined) return { type: 'undefined' };
    if (typeof item === 'number') return { type: 'number', value: Object.is(item, -0) ? '-0' : String(item) };
    if (typeof item === 'bigint') return { type: 'bigint', value: String(item) };
    if (seen.has(item)) return { $ref: seen.get(item) };
    const index = nodes.length;
    seen.set(item, index);
    nodes.push(null);

    let node;
    if (item instanceof Date) node = { type: 'Date', value: item.toJSON() };
    else if (item instanceof RegExp) node = { type: 'RegExp', source: item.source, flags: item.flags };
    else if (item instanceof ArrayBuffer) node = { type: 'ArrayBuffer', base64: base64(new Uint8Array(item)) };
    else if (ArrayBuffer.isView(item)) {
      node = { type: item.constructor.name, buffer: await visit(item.buffer),
        offset: item.byteOffset, length: item instanceof DataView ? item.byteLength : item.length };
    } else if (item instanceof Blob) {
      node = { type: item instanceof File ? 'File' : 'Blob', mimeType: item.type,
        base64: base64(new Uint8Array(await item.arrayBuffer())), name: item.name, lastModified: item.lastModified };
    } else if (item instanceof Map) {
      const entries = [];
      for (const [key, value] of item) entries.push([await visit(key), await visit(value)]);
      node = { type: 'Map', entries };
    } else if (item instanceof Set) {
      const entries = [];
      for (const value of item) entries.push(await visit(value));
      node = { type: 'Set', entries };
    } else if (item instanceof DOMException || item instanceof Error) {
      node = { type: item instanceof DOMException ? 'DOMException' : 'Error', name: item.name,
        message: item.message, stack: item.stack, cause: await visit(item.cause) };
    } else {
      const entries = [];
      for (const [key, value] of Object.entries(item)) entries.push([key, await visit(value)]);
      node = Array.isArray(item) ? { type: 'Array', length: item.length, entries } : { type: 'Object', entries };
    }
    nodes[index] = node;
    return { $ref: index };
  }
  const root = await visit(value);
  return { root, nodes };
}

export function decodeRecord({ root, nodes }) {
  if (!Array.isArray(nodes)) throw new TypeError('Invalid record graph');
  const values = new Map();
  const constructing = new Set();
  function visit(item) {
    if (item === null || typeof item !== 'object') return item;
    if (item.type === 'undefined') return undefined;
    if (item.type === 'number') return Number(item.value);
    if (item.type === 'bigint') return BigInt(item.value);
    const index = item.$ref;
    if (values.has(index)) return values.get(index);
    if (!Number.isSafeInteger(index) || !nodes[index] || constructing.has(index)) throw new TypeError('Invalid record reference');
    constructing.add(index);
    const node = nodes[index];
    let value;
    switch (node.type) {
      case 'Object': value = {}; break;
      case 'Array': value = new Array(node.length); break;
      case 'Map': value = new Map(); break;
      case 'Set': value = new Set(); break;
      case 'Date': value = new Date(node.value ?? NaN); break;
      case 'RegExp': value = new RegExp(node.source, node.flags); break;
      case 'ArrayBuffer': value = bytes(node.base64).buffer; break;
      case 'Blob': value = new Blob([bytes(node.base64)], { type: node.mimeType }); break;
      case 'File': value = new File([bytes(node.base64)], node.name, { type: node.mimeType, lastModified: node.lastModified }); break;
      case 'DOMException': value = new DOMException(node.message, node.name); break;
      case 'Error': {
        const Constructor = Object.hasOwn(errors, node.name) ? errors[node.name] : Error;
        value = new Constructor(node.message);
        break;
      }
      default: {
        if (!Object.hasOwn(views, node.type)) throw new TypeError('Unknown record node type');
        value = new views[node.type](visit(node.buffer), node.offset, node.length);
      }
    }
    values.set(index, value);
    constructing.delete(index);
    if (node.type === 'Object' || node.type === 'Array') {
      for (const [key, item] of node.entries) {
        Object.defineProperty(value, key, { value: visit(item), enumerable: true, writable: true, configurable: true });
      }
    }
    if (node.type === 'Map') for (const [key, item] of node.entries) value.set(visit(key), visit(item));
    if (node.type === 'Set') for (const item of node.entries) value.add(visit(item));
    if (node.type === 'Error' || node.type === 'DOMException') {
      if (node.stack !== undefined) value.stack = node.stack;
      if (node.cause?.type !== 'undefined') Object.defineProperty(value, 'cause', { value: visit(node.cause) });
    }
    return value;
  }
  return visit(root);
}
