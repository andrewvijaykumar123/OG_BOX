import { validation } from './errors.js';

/**
 * Minimal declarative validator used at every API boundary. Unknown keys are rejected so clients
 * cannot smuggle fields into stored documents.
 *
 * Field spec: { t: 'string'|'int'|'bool'|'enum'|'array'|'object'|'any', ... }
 */
export const s = {
  str: (o = /** @type {any} */ ({})) => ({ t: 'string', min: 0, max: 200, ...o }),
  int: (o = /** @type {any} */ ({})) => ({ t: 'int', ...o }),
  bool: (o = /** @type {any} */ ({})) => ({ t: 'bool', ...o }),
  enum: (values, o = /** @type {any} */ ({})) => ({ t: 'enum', values, ...o }),
  arr: (of, o = /** @type {any} */ ({})) => ({ t: 'array', of, max: 200, ...o }),
  obj: (shape, o = /** @type {any} */ ({})) => ({ t: 'object', shape, ...o }),
  any: (o = /** @type {any} */ ({})) => ({ t: 'any', ...o }),
  opt: (spec) => ({ ...spec, optional: true }),
};

// Control characters are exactly what these patterns reject.
/* eslint-disable no-control-regex */
const UNSAFE = /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Strip markup characters and control codes, collapse whitespace. */
export const sanitizeText = (v, max = 500) =>
  String(v ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/**
 * @param {any} spec @param {unknown} value @param {string} [path]
 * @returns {any}
 */
export function parse(spec, value, path = '$') {
  if (value === undefined || value === null) {
    if (spec.optional) return spec.default;
    throw validation(`${path} is required`, { path });
  }
  switch (spec.t) {
    case 'string': {
      if (typeof value !== 'string') throw validation(`${path} must be a string`, { path });
      if (UNSAFE.test(value)) throw validation(`${path} contains unsafe characters`, { path });
      const v = spec.trim === false ? value : value.trim();
      if (v.length < spec.min || v.length > spec.max) throw validation(`${path} length out of range`, { path });
      if (spec.re && !spec.re.test(v)) throw validation(`${path} has an invalid format`, { path });
      return v;
    }
    case 'int': {
      if (typeof value !== 'number' || !Number.isSafeInteger(value))
        throw validation(`${path} must be an integer`, { path });
      if (spec.min !== undefined && value < spec.min) throw validation(`${path} is below ${spec.min}`, { path });
      if (spec.max !== undefined && value > spec.max) throw validation(`${path} is above ${spec.max}`, { path });
      return value;
    }
    case 'bool':
      if (typeof value !== 'boolean') throw validation(`${path} must be a boolean`, { path });
      return value;
    case 'enum':
      if (!spec.values.includes(value)) throw validation(`${path} must be one of ${spec.values.join(', ')}`, { path });
      return value;
    case 'array': {
      if (!Array.isArray(value)) throw validation(`${path} must be an array`, { path });
      if (value.length > spec.max || value.length < (spec.min ?? 0))
        throw validation(`${path} size out of range`, { path });
      return value.map((x, i) => parse(spec.of, x, `${path}[${i}]`));
    }
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) throw validation(`${path} must be an object`, { path });
      const out = {};
      const src = /** @type {Record<string, unknown>} */ (value);
      for (const k of Object.keys(src)) {
        if (!(k in spec.shape)) throw validation(`${path}.${k} is not allowed`, { path: `${path}.${k}` });
      }
      for (const [k, sub] of Object.entries(spec.shape)) {
        const v = parse(sub, src[k], `${path}.${k}`);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    default:
      return value;
  }
}

/** Cursor pagination parameters shared by every list endpoint. */
export function pageParams(q) {
  const limit = Math.min(Math.max(Number.parseInt(q.limit ?? '50', 10) || 50, 1), 200);
  return { limit, cursor: typeof q.cursor === 'string' && q.cursor.length < 200 ? q.cursor : undefined };
}
