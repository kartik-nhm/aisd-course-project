/**
 * Zero-dependency strict schema validation & JSON Schema generator
 * for MCP tools and VACP payloads.
 */

class ValidationIssue {
  constructor(path, message) {
    this.path = path;
    this.message = message;
  }
}

class BaseSchema {
  constructor(typeName) {
    this._type = typeName;
    this._optional = false;
    this._defaultVal = undefined;
    this._hasDefault = false;
    this._description = '';
  }

  optional() {
    const clone = this._clone();
    clone._optional = true;
    return clone;
  }

  default(val) {
    const clone = this._clone();
    clone._optional = true;
    clone._defaultVal = val;
    clone._hasDefault = true;
    return clone;
  }

  describe(text) {
    const clone = this._clone();
    clone._description = String(text || '');
    return clone;
  }

  safeParse(value, path = '') {
    if (value === undefined) {
      if (this._hasDefault) {
        const resolved = typeof this._defaultVal === 'function' ? this._defaultVal() : this._defaultVal;
        return { success: true, data: resolved };
      }
      if (this._optional) {
        return { success: true, data: undefined };
      }
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Missing required field${path ? ` "${path}"` : ''}`,
          issues: [new ValidationIssue(path || 'root', 'Required field is missing')],
        },
      };
    }

    return this._parseValue(value, path);
  }

  parse(value) {
    const res = this.safeParse(value);
    if (!res.success) {
      const err = new Error(res.error.message);
      err.code = res.error.code;
      err.issues = res.error.issues;
      throw err;
    }
    return res.data;
  }

  toJsonSchema() {
    const base = this._toJsonSchemaCore();
    if (this._description) base.description = this._description;
    if (this._hasDefault && typeof this._defaultVal !== 'function') {
      base.default = this._defaultVal;
    }
    return base;
  }
}

class StringSchema extends BaseSchema {
  constructor(opts = {}) {
    super('string');
    this._min = opts.min ?? null;
    this._max = opts.max ?? null;
    this._regex = opts.regex ?? null;
    this._trim = Boolean(opts.trim);
  }

  _clone() {
    const c = new StringSchema({
      min: this._min,
      max: this._max,
      regex: this._regex,
      trim: this._trim,
    });
    c._optional = this._optional;
    c._defaultVal = this._defaultVal;
    c._hasDefault = this._hasDefault;
    c._description = this._description;
    return c;
  }

  min(n) {
    const c = this._clone();
    c._min = n;
    return c;
  }

  max(n) {
    const c = this._clone();
    c._max = n;
    return c;
  }

  regex(re) {
    const c = this._clone();
    c._regex = re;
    return c;
  }

  trim() {
    const c = this._clone();
    c._trim = true;
    return c;
  }

  _parseValue(value, path) {
    if (typeof value !== 'string') {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be a string`,
          issues: [new ValidationIssue(path || 'root', 'Expected string')],
        },
      };
    }
    const str = this._trim ? value.trim() : value;
    if (this._min !== null && str.length < this._min) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be at least ${this._min} characters`,
          issues: [new ValidationIssue(path || 'root', `Length < ${this._min}`)],
        },
      };
    }
    if (this._max !== null && str.length > this._max) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be at most ${this._max} characters`,
          issues: [new ValidationIssue(path || 'root', `Length > ${this._max}`)],
        },
      };
    }
    if (this._regex && !this._regex.test(str)) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" has invalid format`,
          issues: [new ValidationIssue(path || 'root', `Failed pattern ${this._regex}`)],
        },
      };
    }
    return { success: true, data: str };
  }

  _toJsonSchemaCore() {
    const out = { type: 'string' };
    if (this._min !== null) out.minLength = this._min;
    if (this._max !== null) out.maxLength = this._max;
    if (this._regex) out.pattern = this._regex.source;
    return out;
  }
}

class NumberSchema extends BaseSchema {
  constructor(opts = {}) {
    super('number');
    this._min = opts.min ?? null;
    this._max = opts.max ?? null;
    this._int = Boolean(opts.int);
  }

  _clone() {
    const c = new NumberSchema({ min: this._min, max: this._max, int: this._int });
    c._optional = this._optional;
    c._defaultVal = this._defaultVal;
    c._hasDefault = this._hasDefault;
    c._description = this._description;
    return c;
  }

  min(n) {
    const c = this._clone();
    c._min = n;
    return c;
  }

  max(n) {
    const c = this._clone();
    c._max = n;
    return c;
  }

  int() {
    const c = this._clone();
    c._int = true;
    return c;
  }

  _parseValue(value, path) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be a finite number`,
          issues: [new ValidationIssue(path || 'root', 'Expected finite number')],
        },
      };
    }
    if (this._int && !Number.isInteger(value)) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be an integer`,
          issues: [new ValidationIssue(path || 'root', 'Expected integer')],
        },
      };
    }
    if (this._min !== null && value < this._min) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be >= ${this._min}`,
          issues: [new ValidationIssue(path || 'root', `Value < ${this._min}`)],
        },
      };
    }
    if (this._max !== null && value > this._max) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be <= ${this._max}`,
          issues: [new ValidationIssue(path || 'root', `Value > ${this._max}`)],
        },
      };
    }
    return { success: true, data: value };
  }

  _toJsonSchemaCore() {
    const out = { type: this._int ? 'integer' : 'number' };
    if (this._min !== null) out.minimum = this._min;
    if (this._max !== null) out.maximum = this._max;
    return out;
  }
}

class BooleanSchema extends BaseSchema {
  constructor() {
    super('boolean');
  }

  _clone() {
    const c = new BooleanSchema();
    c._optional = this._optional;
    c._defaultVal = this._defaultVal;
    c._hasDefault = this._hasDefault;
    c._description = this._description;
    return c;
  }

  _parseValue(value, path) {
    if (typeof value !== 'boolean') {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be a boolean`,
          issues: [new ValidationIssue(path || 'root', 'Expected boolean')],
        },
      };
    }
    return { success: true, data: value };
  }

  _toJsonSchemaCore() {
    return { type: 'boolean' };
  }
}

class EnumSchema extends BaseSchema {
  constructor(values = []) {
    super('enum');
    this._values = Array.from(values);
  }

  _clone() {
    const c = new EnumSchema(this._values);
    c._optional = this._optional;
    c._defaultVal = this._defaultVal;
    c._hasDefault = this._hasDefault;
    c._description = this._description;
    return c;
  }

  _parseValue(value, path) {
    if (!this._values.includes(value)) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be one of: ${this._values.join(', ')}`,
          issues: [new ValidationIssue(path || 'root', `Invalid enum value`)],
        },
      };
    }
    return { success: true, data: value };
  }

  _toJsonSchemaCore() {
    return { type: 'string', enum: this._values };
  }
}

class ArraySchema extends BaseSchema {
  constructor(itemSchema, opts = {}) {
    super('array');
    this._itemSchema = itemSchema;
    this._min = opts.min ?? null;
    this._max = opts.max ?? null;
  }

  _clone() {
    const c = new ArraySchema(this._itemSchema, { min: this._min, max: this._max });
    c._optional = this._optional;
    c._defaultVal = this._defaultVal;
    c._hasDefault = this._hasDefault;
    c._description = this._description;
    return c;
  }

  min(n) {
    const c = this._clone();
    c._min = n;
    return c;
  }

  max(n) {
    const c = this._clone();
    c._max = n;
    return c;
  }

  _parseValue(value, path) {
    if (!Array.isArray(value)) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be an array`,
          issues: [new ValidationIssue(path || 'root', 'Expected array')],
        },
      };
    }
    if (this._min !== null && value.length < this._min) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must contain at least ${this._min} item(s)`,
          issues: [new ValidationIssue(path || 'root', `Array length < ${this._min}`)],
        },
      };
    }
    if (this._max !== null && value.length > this._max) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must contain at most ${this._max} item(s)`,
          issues: [new ValidationIssue(path || 'root', `Array length > ${this._max}`)],
        },
      };
    }
    const parsed = [];
    for (let i = 0; i < value.length; i += 1) {
      const itemRes = this._itemSchema.safeParse(value[i], `${path || 'root'}[${i}]`);
      if (!itemRes.success) return itemRes;
      parsed.push(itemRes.data);
    }
    return { success: true, data: parsed };
  }

  _toJsonSchemaCore() {
    const out = { type: 'array', items: this._itemSchema.toJsonSchema() };
    if (this._min !== null) out.minItems = this._min;
    if (this._max !== null) out.maxItems = this._max;
    return out;
  }
}

class RecordSchema extends BaseSchema {
  constructor(valueSchema = null) {
    super('record');
    this._valueSchema = valueSchema;
  }

  _clone() {
    const c = new RecordSchema(this._valueSchema);
    c._optional = this._optional;
    c._defaultVal = this._defaultVal;
    c._hasDefault = this._hasDefault;
    c._description = this._description;
    return c;
  }

  _parseValue(value, path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'value'}" must be a JSON object`,
          issues: [new ValidationIssue(path || 'root', 'Expected object')],
        },
      };
    }
    if (!this._valueSchema) {
      return { success: true, data: { ...value } };
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const res = this._valueSchema.safeParse(v, path ? `${path}.${k}` : k);
      if (!res.success) return res;
      out[k] = res.data;
    }
    return { success: true, data: out };
  }

  _toJsonSchemaCore() {
    return {
      type: 'object',
      additionalProperties: this._valueSchema ? this._valueSchema.toJsonSchema() : true,
    };
  }
}

class ObjectSchema extends BaseSchema {
  constructor(shape = {}, opts = {}) {
    super('object');
    this._shape = shape;
    this._strict = opts.strict !== false; // strict by default for security
  }

  _clone() {
    const c = new ObjectSchema(this._shape, { strict: this._strict });
    c._optional = this._optional;
    c._defaultVal = this._defaultVal;
    c._hasDefault = this._hasDefault;
    c._description = this._description;
    return c;
  }

  strict() {
    const c = this._clone();
    c._strict = true;
    return c;
  }

  passthrough() {
    const c = this._clone();
    c._strict = false;
    return c;
  }

  _parseValue(value, path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Field "${path || 'input'}" must be a JSON object`,
          issues: [new ValidationIssue(path || 'root', 'Expected object')],
        },
      };
    }

    const shapeKeys = Object.keys(this._shape);
    if (this._strict) {
      const unknownKeys = Object.keys(value).filter((k) => !Object.prototype.hasOwnProperty.call(this._shape, k));
      if (unknownKeys.length > 0) {
        return {
          success: false,
          error: {
            code: 'INVALID_PARAMS',
            message: `Unknown field(s) rejected by strict schema: ${unknownKeys.join(', ')}`,
            issues: unknownKeys.map((k) => new ValidationIssue(path ? `${path}.${k}` : k, 'Unrecognized key')),
          },
        };
      }
    }

    const out = this._strict ? {} : { ...value };
    for (const key of shapeKeys) {
      const fieldPath = path ? `${path}.${key}` : key;
      const res = this._shape[key].safeParse(value[key], fieldPath);
      if (!res.success) return res;
      if (res.data !== undefined) {
        out[key] = res.data;
      }
    }
    return { success: true, data: out };
  }

  _toJsonSchemaCore() {
    const properties = {};
    const required = [];
    for (const [key, schema] of Object.entries(this._shape)) {
      properties[key] = schema.toJsonSchema();
      if (!schema._optional) {
        required.push(key);
      }
    }
    const out = {
      type: 'object',
      properties,
      additionalProperties: !this._strict,
    };
    if (required.length > 0) out.required = required;
    return out;
  }
}

class AnySchema extends BaseSchema {
  constructor() {
    super('any');
  }

  _clone() {
    const c = new AnySchema();
    c._optional = this._optional;
    c._defaultVal = this._defaultVal;
    c._hasDefault = this._hasDefault;
    c._description = this._description;
    return c;
  }

  _parseValue(value) {
    return { success: true, data: value };
  }

  _toJsonSchemaCore() {
    return {};
  }
}

const s = {
  string: (opts) => new StringSchema(opts),
  number: (opts) => new NumberSchema(opts),
  boolean: () => new BooleanSchema(),
  enum: (values) => new EnumSchema(values),
  array: (itemSchema, opts) => new ArraySchema(itemSchema, opts),
  record: (valueSchema) => new RecordSchema(valueSchema),
  object: (shape, opts) => new ObjectSchema(shape, opts),
  any: () => new AnySchema(),
};

module.exports = { s };
