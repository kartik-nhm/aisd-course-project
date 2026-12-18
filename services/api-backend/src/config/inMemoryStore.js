/**
 * In-Memory Resilient Store & Model Adapter
 * Provides transparent zero-configuration fallback when MongoDB is offline,
 * ensuring all endpoints, tests, and UI prototypes work seamlessly.
 */

const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');

function hashPassword(password) {
  return crypto.createHash('sha256').update(String(password)).digest('hex');
}

function getByPath(obj, dotPath) {
  if (!obj || !dotPath) return undefined;
  if (!dotPath.includes('.')) return obj[dotPath];
  const parts = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length; i += 1) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const restPath = parts.slice(i).join('.');
      return cur.map((el) => getByPath(el, restPath)).filter((v) => v !== undefined);
    }
    cur = cur[parts[i]];
  }
  return cur;
}

function setByPath(obj, dotPath, value) {
  if (!obj || !dotPath) return;
  if (!dotPath.includes('.')) {
    obj[dotPath] = value;
    return;
  }
  const parts = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const p = parts[i];
    if (cur[p] === null || typeof cur[p] !== 'object') {
      cur[p] = {};
    }
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

function deleteByPath(obj, dotPath) {
  if (!obj || !dotPath) return;
  if (!dotPath.includes('.')) {
    delete obj[dotPath];
    return;
  }
  const parts = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (cur === null || typeof cur !== 'object') return;
    cur = cur[parts[i]];
  }
  if (cur && typeof cur === 'object') {
    delete cur[parts[parts.length - 1]];
  }
}

function compareValues(a, b) {
  if (a === undefined || a === null || b === undefined || b === null) return null;
  if (typeof b === 'number' || typeof a === 'number') {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isNaN(na) || Number.isNaN(nb)) return null;
    return na - nb;
  }
  if (a instanceof Date || b instanceof Date || /^\d{4}-\d{2}-\d{2}/.test(String(b))) {
    const da = a instanceof Date ? a : new Date(a);
    const db = b instanceof Date ? b : new Date(b);
    if (!Number.isNaN(da.getTime()) && !Number.isNaN(db.getTime())) {
      return da.getTime() - db.getTime();
    }
  }
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function parseSortSpec(spec) {
  if (!spec) return [];
  if (typeof spec === 'string') {
    return spec
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((tok) => (tok.startsWith('-') ? [tok.slice(1), -1] : [tok, 1]));
  }
  if (typeof spec === 'object') {
    return Object.entries(spec).map(([k, v]) => [k, v === -1 || v === 'desc' || v === 'descending' ? -1 : 1]);
  }
  return [];
}

function applySelect(doc, selectSpec) {
  if (!doc || !selectSpec) return doc;
  let inclusions = null;
  let exclusions = null;
  let excludeId = false;

  if (typeof selectSpec === 'string') {
    const tokens = selectSpec.trim().split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      if (tok === '-_id') {
        excludeId = true;
      } else if (tok.startsWith('-')) {
        if (!exclusions) exclusions = new Set();
        exclusions.add(tok.slice(1));
      } else {
        if (!inclusions) inclusions = new Set();
        inclusions.add(tok.startsWith('+') ? tok.slice(1) : tok);
      }
    }
  } else if (typeof selectSpec === 'object') {
    for (const [k, v] of Object.entries(selectSpec)) {
      if (k === '_id' && !v) {
        excludeId = true;
      } else if (v) {
        if (!inclusions) inclusions = new Set();
        inclusions.add(k);
      } else {
        if (!exclusions) exclusions = new Set();
        exclusions.add(k);
      }
    }
  }

  const out = {};
  if (inclusions) {
    if (!excludeId && doc._id !== undefined) out._id = doc._id;
    for (const field of inclusions) {
      const val = getByPath(doc, field);
      if (val !== undefined) setByPath(out, field, val);
    }
  } else if (exclusions) {
    Object.assign(out, doc);
    if (excludeId) delete out._id;
    for (const field of exclusions) {
      deleteByPath(out, field);
    }
  } else {
    return doc;
  }

  if (typeof doc.lean === 'function') out.lean = () => JSON.parse(JSON.stringify(out));
  if (typeof doc.save === 'function') out.save = doc.save;
  return out;
}

function makeQuery(execFn) {
  const query = {
    _sort: null,
    _skip: 0,
    _limit: 0,
    _select: null,
    _lean: false,
    sort(spec) {
      this._sort = spec;
      return this;
    },
    skip(n) {
      this._skip = Math.max(0, Number(n) || 0);
      return this;
    },
    limit(n) {
      this._limit = Math.max(0, Number(n) || 0);
      return this;
    },
    select(fields) {
      this._select = fields;
      return this;
    },
    lean() {
      this._lean = true;
      return this;
    },
    async exec() {
      let res = await execFn();
      if (Array.isArray(res)) {
        const sortEntries = parseSortSpec(this._sort);
        if (sortEntries.length > 0) {
          res = [...res].sort((a, b) => {
            for (const [field, dir] of sortEntries) {
              const av = getByPath(a, field);
              const bv = getByPath(b, field);
              if (av === bv) continue;
              if (av === undefined || av === null) return 1;
              if (bv === undefined || bv === null) return -1;
              const cmp = compareValues(av, bv);
              if (cmp !== null && cmp !== 0) return cmp * dir;
            }
            return 0;
          });
        }
        if (this._skip > 0) {
          res = res.slice(this._skip);
        }
        if (this._limit > 0) {
          res = res.slice(0, this._limit);
        }
        if (this._select) {
          res = res.map((doc) => applySelect(doc, this._select));
        }
        if (this._lean) {
          res = res.map((doc) => (typeof doc?.lean === 'function' ? doc.lean() : doc));
        }
      } else if (res && typeof res === 'object') {
        if (this._select) {
          res = applySelect(res, this._select);
        }
        if (this._lean && typeof res.lean === 'function') {
          res = res.lean();
        }
      }
      return res;
    },
    then(onResolve, onReject) {
      return this.exec().then(onResolve, onReject);
    },
    catch(onReject) {
      return this.exec().catch(onReject);
    },
  };
  return query;
}

const OPERATOR_KEYS = new Set(['$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$ne', '$not', '$exists', '$regex', '$options']);

class InMemoryCollection {
  constructor(name, initialData = []) {
    this.name = name;
    this.data = JSON.parse(JSON.stringify(initialData));
  }

  _valuesEqual(a, b) {
    if (a === b) return true;
    if (typeof a === 'string' && typeof b === 'string') {
      return a.toLowerCase() === b.toLowerCase();
    }
    return String(a) === String(b);
  }

  _matches(item, filter = {}) {
    if (!filter || Object.keys(filter).length === 0) return true;

    for (const [key, val] of Object.entries(filter)) {
      if (val === undefined) continue;

      if (key === '_id') {
        if (typeof val === 'object' && val !== null && !(val instanceof RegExp)) {
          if (!this._matchesValue(item._id, val)) return false;
        } else if (String(item._id) !== String(val)) {
          return false;
        }
      } else if (key === '$or' && Array.isArray(val)) {
        if (!val.some((sub) => this._matches(item, sub))) return false;
      } else if (key === '$and' && Array.isArray(val)) {
        if (!val.every((sub) => this._matches(item, sub))) return false;
      } else {
        const actual = getByPath(item, key);
        if (!this._matchesValue(actual, val)) return false;
      }
    }
    return true;
  }

  _matchesValue(actual, val) {
    if (val instanceof RegExp) {
      if (Array.isArray(actual)) {
        return actual.some((el) => val.test(String(el ?? '')));
      }
      return val.test(String(actual ?? ''));
    }

    if (typeof val === 'object' && val !== null && !(val instanceof Date) && !Array.isArray(val)) {
      const keys = Object.keys(val);
      const hasOp = keys.some((k) => OPERATOR_KEYS.has(k));
      if (hasOp) {
        if (val.$not !== undefined) {
          return !this._matchesValue(actual, val.$not);
        }
        if (Array.isArray(actual)) {
          if (val.$ne !== undefined) {
            return !actual.some((el) => this._valuesEqual(el, val.$ne));
          }
          if (val.$nin !== undefined) {
            return !actual.some((el) => val.$nin.some((t) => this._valuesEqual(el, t)));
          }
          return actual.some((el) => this._matchesValue(el, val));
        }
        if (val.$exists !== undefined) {
          const exists = actual !== undefined && actual !== null;
          if (exists !== Boolean(val.$exists)) return false;
        }
        if (val.$ne !== undefined) {
          if (actual === val.$ne || (typeof actual === 'string' && typeof val.$ne === 'string' && actual.toLowerCase() === val.$ne.toLowerCase())) {
            return false;
          }
        }
        if (val.$gt !== undefined) {
          const cmp = compareValues(actual, val.$gt);
          if (cmp === null || cmp <= 0) return false;
        }
        if (val.$gte !== undefined) {
          const cmp = compareValues(actual, val.$gte);
          if (cmp === null || cmp < 0) return false;
        }
        if (val.$lt !== undefined) {
          const cmp = compareValues(actual, val.$lt);
          if (cmp === null || cmp >= 0) return false;
        }
        if (val.$lte !== undefined) {
          const cmp = compareValues(actual, val.$lte);
          if (cmp === null || cmp > 0) return false;
        }
        if (Array.isArray(val.$in)) {
          const matched = Array.isArray(actual)
            ? actual.some((el) => val.$in.some((target) => this._valuesEqual(el, target)))
            : val.$in.some((target) => this._valuesEqual(actual, target));
          if (!matched) return false;
        }
        if (Array.isArray(val.$nin)) {
          const matched = Array.isArray(actual)
            ? actual.some((el) => val.$nin.some((target) => this._valuesEqual(el, target)))
            : val.$nin.some((target) => this._valuesEqual(actual, target));
          if (matched) return false;
        }
        if (val.$regex !== undefined) {
          const regex = val.$regex instanceof RegExp ? val.$regex : new RegExp(val.$regex, val.$options || '');
          if (!regex.test(String(actual ?? ''))) return false;
        }
        return true;
      }

      if (actual === null || typeof actual !== 'object') return false;
      return this._matches(actual, val);
    }

    if (Array.isArray(actual) && !Array.isArray(val)) {
      return actual.some((el) => this._valuesEqual(el, val));
    }
    if (typeof val === 'boolean' || typeof val === 'number') {
      return actual === val;
    }
    if (val === null) {
      return actual === null || actual === undefined;
    }
    if (actual === undefined || actual === null) {
      return false;
    }
    return String(actual).toLowerCase() === String(val).toLowerCase();
  }

  _extractEqualitySeed(filter = {}) {
    const seed = {};
    for (const [k, v] of Object.entries(filter)) {
      if (k.startsWith('$')) continue;
      if (v !== null && typeof v === 'object' && !(v instanceof Date) && Object.keys(v).some((ok) => OPERATOR_KEYS.has(ok))) {
        continue;
      }
      setByPath(seed, k, v);
    }
    return seed;
  }

  _matchArrayFilterElement(el, alias, arrayFilters = []) {
    if (!Array.isArray(arrayFilters) || arrayFilters.length === 0) return false;
    const prefix = `${alias}.`;
    let matchedAnyRule = false;
    for (const af of arrayFilters) {
      if (!af || typeof af !== 'object') continue;
      const subFilter = {};
      for (const [k, v] of Object.entries(af)) {
        if (k.startsWith(prefix)) {
          subFilter[k.slice(prefix.length)] = v;
        }
      }
      if (Object.keys(subFilter).length > 0) {
        matchedAnyRule = true;
        if (!this._matches(el, subFilter)) return false;
      }
    }
    return matchedAnyRule;
  }

  _applyUpdate(item, update = {}, isInsert = false, options = {}) {
    if (!update || typeof update !== 'object') return item;

    const hasDollarOp = Object.keys(update).some((k) => k.startsWith('$'));
    if (!hasDollarOp) {
      for (const [k, v] of Object.entries(update)) {
        if (k === '_id') continue;
        setByPath(item, k, v);
      }
      item.updatedAt = new Date();
      return item;
    }

    if (update.$set && typeof update.$set === 'object') {
      for (const [k, v] of Object.entries(update.$set)) {
        if (k === '_id') continue;
        const posMatch = k.match(/^(.+?)\.\$\[([^\]]+)\]\.(.+)$/);
        if (posMatch) {
          const [, arrPath, alias, subField] = posMatch;
          const arr = getByPath(item, arrPath);
          if (Array.isArray(arr)) {
            for (const el of arr) {
              if (this._matchArrayFilterElement(el, alias, options.arrayFilters)) {
                setByPath(el, subField, v);
              }
            }
          }
          continue;
        }
        setByPath(item, k, v);
      }
    }

    if (isInsert && update.$setOnInsert && typeof update.$setOnInsert === 'object') {
      for (const [k, v] of Object.entries(update.$setOnInsert)) {
        if (k === '_id') continue;
        if (getByPath(item, k) === undefined) {
          setByPath(item, k, v);
        }
      }
    }

    if (update.$inc && typeof update.$inc === 'object') {
      for (const [k, delta] of Object.entries(update.$inc)) {
        const posMatch = k.match(/^(.+?)\.\$\[([^\]]+)\]\.(.+)$/);
        if (posMatch) {
          const [, arrPath, alias, subField] = posMatch;
          const arr = getByPath(item, arrPath);
          if (Array.isArray(arr)) {
            for (const el of arr) {
              if (this._matchArrayFilterElement(el, alias, options.arrayFilters)) {
                const cur = Number(getByPath(el, subField) || 0);
                setByPath(el, subField, cur + Number(delta || 0));
              }
            }
          }
          continue;
        }
        const cur = Number(getByPath(item, k) || 0);
        setByPath(item, k, cur + Number(delta || 0));
      }
    }

    if (update.$push && typeof update.$push === 'object') {
      for (const [k, val] of Object.entries(update.$push)) {
        let arr = getByPath(item, k);
        if (!Array.isArray(arr)) {
          arr = [];
          setByPath(item, k, arr);
        }
        if (val && typeof val === 'object' && Array.isArray(val.$each)) {
          arr.push(...val.$each);
        } else {
          arr.push(val);
        }
      }
    }

    if (update.$addToSet && typeof update.$addToSet === 'object') {
      for (const [k, val] of Object.entries(update.$addToSet)) {
        let arr = getByPath(item, k);
        if (!Array.isArray(arr)) {
          arr = [];
          setByPath(item, k, arr);
        }
        const itemsToAdd = val && typeof val === 'object' && Array.isArray(val.$each) ? val.$each : [val];
        for (const candidate of itemsToAdd) {
          const exists = arr.some((el) => JSON.stringify(el) === JSON.stringify(candidate));
          if (!exists) arr.push(candidate);
        }
      }
    }

    if (update.$pull && typeof update.$pull === 'object') {
      for (const [k, cond] of Object.entries(update.$pull)) {
        const arr = getByPath(item, k);
        if (!Array.isArray(arr)) continue;
        const filtered = arr.filter((el) => {
          if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
            return !this._matches(el, cond);
          }
          return !this._valuesEqual(el, cond);
        });
        setByPath(item, k, filtered);
      }
    }

    if (update.$unset && typeof update.$unset === 'object') {
      for (const k of Object.keys(update.$unset)) {
        deleteByPath(item, k);
      }
    }

    item.updatedAt = new Date();
    return item;
  }

  find(filter = {}) {
    return makeQuery(() => {
      const matched = this.data.filter((item) => this._matches(item, filter));
      return matched.map((item) => this._wrapDoc(item));
    });
  }

  findOne(filter = {}) {
    return makeQuery(() => {
      const item = this.data.find((i) => this._matches(i, filter));
      if (!item) return null;
      return this._wrapDoc(item);
    });
  }

  findById(id) {
    return makeQuery(() => {
      const item = this.data.find((i) => String(i._id) === String(id));
      if (!item) return null;
      return this._wrapDoc(item);
    });
  }

  async countDocuments(filter = {}) {
    return this.data.filter((i) => this._matches(i, filter)).length;
  }

  async exists(filter = {}) {
    const item = this.data.find((i) => this._matches(i, filter));
    return item ? { _id: item._id } : null;
  }

  async create(doc) {
    if (Array.isArray(doc)) {
      return this.insertMany(doc);
    }
    const newDoc = {
      _id: doc._id || uuidv4(),
      ...JSON.parse(JSON.stringify(doc)),
      createdAt: doc.createdAt || new Date(),
      updatedAt: new Date(),
    };
    this.data.unshift(newDoc);
    return this._wrapDoc(newDoc);
  }

  async insertMany(docs = []) {
    const created = [];
    for (const doc of docs) {
      created.push(await this.create(doc));
    }
    return created;
  }

  async updateOne(filter, update, options = {}) {
    const item = this.data.find((i) => this._matches(i, filter));
    if (!item) {
      if (options.upsert) {
        const seed = this._extractEqualitySeed(filter);
        this._applyUpdate(seed, update, true, options);
        const created = await this.create(seed);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: created._id };
      }
      return { matchedCount: 0, modifiedCount: 0 };
    }
    this._applyUpdate(item, update, false, options);
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async updateMany(filter, update, options = {}) {
    let matchedCount = 0;
    let modifiedCount = 0;
    for (const item of this.data) {
      if (this._matches(item, filter)) {
        matchedCount += 1;
        this._applyUpdate(item, update, false, options);
        modifiedCount += 1;
      }
    }
    return { matchedCount, modifiedCount };
  }

  findOneAndUpdate(filter, update, options = {}) {
    return makeQuery(async () => {
      const item = this.data.find((i) => this._matches(i, filter));
      if (!item) {
        if (options.upsert) {
          const seed = this._extractEqualitySeed(filter);
          this._applyUpdate(seed, update, true, options);
          const created = await this.create(seed);
          return options.new === false || options.returnDocument === 'before' ? null : created;
        }
        return null;
      }

      const before = this._wrapDoc(item);
      this._applyUpdate(item, update, false, options);
      if (options.new === false || options.returnDocument === 'before') {
        return before;
      }
      return this._wrapDoc(item);
    });
  }

  async deleteOne(filter) {
    const idx = this.data.findIndex((i) => this._matches(i, filter));
    if (idx !== -1) {
      this.data.splice(idx, 1);
      return { deletedCount: 1 };
    }
    return { deletedCount: 0 };
  }

  async deleteMany(filter) {
    const before = this.data.length;
    this.data = this.data.filter((i) => !this._matches(i, filter));
    return { deletedCount: before - this.data.length };
  }

  async aggregate(pipeline = []) {
    let filtered = [...this.data];
    for (const stage of pipeline) {
      if (stage.$match) {
        filtered = filtered.filter((item) => {
          for (const [k, v] of Object.entries(stage.$match)) {
            const actual = getByPath(item, k);
            if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
              if (v.$gte !== undefined) {
                const cmp = compareValues(actual, v.$gte);
                if (cmp === null || cmp < 0) return false;
              }
              if (v.$gt !== undefined) {
                const cmp = compareValues(actual, v.$gt);
                if (cmp === null || cmp <= 0) return false;
              }
              if (v.$lte !== undefined) {
                const cmp = compareValues(actual, v.$lte);
                if (cmp === null || cmp > 0) return false;
              }
              if (v.$lt !== undefined) {
                const cmp = compareValues(actual, v.$lt);
                if (cmp === null || cmp >= 0) return false;
              }
              if (v.$exists !== undefined) {
                const exists = actual !== undefined && actual !== null && actual !== '';
                if (exists !== Boolean(v.$exists)) return false;
              }
              if (v.$ne !== undefined) {
                if (actual === v.$ne) return false;
              }
              if (Array.isArray(v.$in)) {
                if (!v.$in.some((t) => this._valuesEqual(actual, t))) return false;
              }
            } else if (actual !== v) {
              return false;
            }
          }
          return true;
        });
      }
      if (stage.$group) {
        const groups = {};
        const idSpec = stage.$group._id;

        for (const item of filtered) {
          const resolveVal = (specVal) => {
            if (typeof specVal === 'string' && specVal.startsWith('$')) {
              const path = specVal.slice(1);
              if (path.startsWith('_id.')) {
                return item._id?.[path.slice(4)];
              }
              return getByPath(item, path);
            }
            if (specVal && typeof specVal === 'object' && specVal.$ifNull) {
              const [val1, val2] = specVal.$ifNull;
              const r1 = resolveVal(val1);
              return r1 !== undefined && r1 !== null && r1 !== '' ? r1 : resolveVal(val2);
            }
            return specVal;
          };

          let pincode;
          let condition;
          let userId;
          let key;
          if (idSpec && typeof idSpec === 'object') {
            pincode = resolveVal(idSpec.pincode) || item.pincode || item._id?.pincode;
            condition = resolveVal(idSpec.condition) || item.detectedCondition || item.condition || item._id?.condition;
            userId = idSpec.userId ? resolveVal(idSpec.userId) : undefined;
            key = userId !== undefined
              ? `${pincode}:::${condition}:::${userId}`
              : `${pincode}:::${condition}`;
          } else {
            pincode = item.pincode;
            condition = item.detectedCondition || item.condition;
            key = `${pincode}:::${condition}`;
          }

          if (!groups[key]) {
            groups[key] = {
              _id: { pincode, condition, userId },
              pincode,
              condition,
              queryCount: 0,
              sampleQueries: [],
              lastDetectedAt: item.lastDetectedAt || item.createdAt || new Date(),
            };
          }

          groups[key].queryCount += 1;
          const queryText = item.queryText || item.sampleQuery;
          if (queryText) {
            groups[key].sampleQuery = queryText;
            groups[key].sampleQueries.push(queryText);
          }
          const itemDate = new Date(item.lastDetectedAt || item.createdAt || 0);
          if (itemDate > new Date(groups[key].lastDetectedAt)) {
            groups[key].lastDetectedAt = itemDate;
          }
        }
        filtered = Object.values(groups);
      }
      if (stage.$sort) {
        const entries = parseSortSpec(stage.$sort);
        filtered = [...filtered].sort((a, b) => {
          for (const [field, dir] of entries) {
            const cmp = compareValues(getByPath(a, field), getByPath(b, field));
            if (cmp !== null && cmp !== 0) return cmp * dir;
          }
          return 0;
        });
      }
      if (stage.$limit) {
        filtered = filtered.slice(0, stage.$limit);
      }
      if (stage.$project) {
        filtered = filtered.map((doc) => {
          const projected = {};
          for (const [k, v] of Object.entries(stage.$project)) {
            if (v === 1) {
              projected[k] = doc[k];
            } else if (typeof v === 'string' && v.startsWith('$_id.')) {
              projected[k] = doc._id?.[v.slice(5)];
            }
          }
          return projected;
        });
      }
    }
    return filtered;
  }

  _wrapDoc(doc) {
    if (!doc) return null;
    const copy = JSON.parse(JSON.stringify(doc));
    const stripMethods = (obj) => {
      const plain = {};
      for (const [k, v] of Object.entries(obj)) {
        if (k !== 'lean' && k !== 'save') {
          plain[k] = v;
        }
      }
      return plain;
    };
    copy.lean = () => JSON.parse(JSON.stringify(stripMethods(copy)));
    copy.save = async () => {
      const toStore = JSON.parse(JSON.stringify(stripMethods(copy)));
      toStore.updatedAt = new Date();
      const idx = this.data.findIndex((i) => String(i._id) === String(toStore._id));
      if (idx !== -1) {
        this.data[idx] = toStore;
      } else {
        this.data.unshift(toStore);
      }
      return this._wrapDoc(toStore);
    };
    return copy;
  }
}

// Demo Seed Dataset
const SEED_USERS = [
  {
    _id: 'usr-doc-1',
    name: 'Dr. Priya Sharma',
    email: 'dr.priya@telehealth.org',
    password: hashPassword('Doctor@123'),
    phone: '+919876500001',
    role: '02', // DOCTOR
  },
  {
    _id: 'usr-doc-2',
    name: 'Dr. Rajesh Verma',
    email: 'dr.rajesh@telehealth.org',
    password: hashPassword('Doctor@123'),
    phone: '+919876500002',
    role: '02', // DOCTOR
  },
  {
    _id: 'usr-pat-1',
    name: 'Kartik Narayana',
    email: 'kartik@telehealth.org',
    password: hashPassword('Patient@123'),
    phone: '9876543210',
    role: '01', // PATIENT
  },
  {
    _id: 'usr-phar-1',
    name: 'Apollo Chief Pharmacist',
    email: 'pharmacist@apollo.org',
    password: hashPassword('Pharma@123'),
    phone: '+919876500003',
    role: '03', // PHARMACIST
  },
];

const SEED_DOCTORS = [
  {
    _id: 'doc-prof-1',
    email: 'dr.priya@telehealth.org',
    name: 'Dr. Priya Sharma, MD',
    specialty: 'Cardiology & General Medicine',
    regNumber: 'MCI-54812',
    clinicName: 'Apex Virtual Health Center',
  },
  {
    _id: 'doc-prof-2',
    email: 'dr.rajesh@telehealth.org',
    name: 'Dr. Rajesh Verma, MBBS',
    specialty: 'Internal Medicine & Telehealth',
    regNumber: 'MCI-29140',
    clinicName: 'Smart Telehealth Clinic',
  },
  {
    _id: 'doc-prof-3',
    email: 'dr.ananya@telehealth.org',
    name: 'Dr. Ananya Iyer, MD',
    specialty: 'Pediatrics & Community Health',
    regNumber: 'MCI-77319',
    clinicName: 'Lotus Children Care',
  },
];

const SEED_PATIENTS = [
  {
    _id: 'pat-1',
    name: 'Kartik Narayana',
    phone: '9876543210',
    age: '22',
    gender: 'Male',
    bloodType: 'O+',
    allergies: 'Penicillin, Cephalosporins',
    pincode: '560001',
  },
  {
    _id: 'pat-2',
    name: 'Sunita Rao',
    phone: '9876543211',
    age: '45',
    gender: 'Female',
    bloodType: 'B+',
    allergies: 'Sulfa Antibiotics',
    pincode: '560038',
  },
];

const SEED_PHARMACIES = [
  {
    _id: 'phar-1',
    name: 'Apollo Pharmacy Indira Nagar',
    email: 'indiranagar@apollo.com',
    phone: '+918025251234',
    pincode: '560038',
    licenseNumber: 'KA-BLR-PH-2024-001',
    address: '100 Feet Road, Indira Nagar, Bengaluru',
    location: { lat: 12.9784, lng: 77.6408 },
    alertNotificationsEnabled: true,
    inventory: [
      { medicineName: 'Paracetamol 650mg', quantity: 120, minimumRequired: 50, batchNumber: 'PCM-2026-A1', expiryDate: new Date('2027-08-31') },
      { medicineName: 'ORS Electral Sachets', quantity: 14, minimumRequired: 40, batchNumber: 'ORS-2026-B4', expiryDate: new Date('2027-05-15') },
      { medicineName: 'Cetirizine 10mg', quantity: 85, minimumRequired: 25, batchNumber: 'CTZ-2026-C2', expiryDate: new Date('2027-11-30') },
    ],
  },
  {
    _id: 'phar-2',
    name: 'MedPlus Pharmacy Koramangala',
    email: 'koramangala@medplus.com',
    phone: '+918025539876',
    pincode: '560034',
    licenseNumber: 'KA-BLR-PH-2024-002',
    address: '80 Feet Road, 4th Block, Koramangala, Bengaluru',
    location: { lat: 12.9352, lng: 77.6245 },
    alertNotificationsEnabled: true,
    inventory: [
      { medicineName: 'Paracetamol 650mg', quantity: 90, minimumRequired: 40, batchNumber: 'PCM-2026-K1', expiryDate: new Date('2027-09-30') },
      { medicineName: 'Azithromycin 500mg', quantity: 10, minimumRequired: 25, batchNumber: 'AZM-2026-K3', expiryDate: new Date('2027-06-30') },
      { medicineName: 'ORS Electral Sachets', quantity: 60, minimumRequired: 30, batchNumber: 'ORS-2026-K9', expiryDate: new Date('2027-10-15') },
    ],
  },
  {
    _id: 'phar-3',
    name: 'City Health Chemist MG Road',
    email: 'pharmacist@apollo.org',
    phone: '+918025587654',
    pincode: '560001',
    licenseNumber: 'KA-BLR-PH-2024-003',
    address: 'MG Road, Shivaji Nagar, Bengaluru',
    location: { lat: 12.9756, lng: 77.6066 },
    alertNotificationsEnabled: true,
    inventory: [
      { medicineName: 'Paracetamol 650mg', quantity: 18, minimumRequired: 50, batchNumber: 'PCM-2026-M1', expiryDate: new Date('2027-07-31') },
      { medicineName: 'ORS Electral Sachets', quantity: 8, minimumRequired: 40, batchNumber: 'ORS-2026-M2', expiryDate: new Date('2027-04-30') },
      { medicineName: 'Cetirizine 10mg', quantity: 95, minimumRequired: 30, batchNumber: 'CTZ-2026-M5', expiryDate: new Date('2027-12-31') },
      { medicineName: 'Saline Nasal Spray', quantity: 35, minimumRequired: 20, batchNumber: 'SNS-2026-M7', expiryDate: new Date('2027-09-15') },
    ],
  },
  {
    _id: 'phar-hd-1',
    name: 'Vidyanagar Medical Store (sample)',
    email: 'vidyanagar.sample@telehealth.local',
    phone: '+918362200101',
    pincode: '580030',
    licenseNumber: 'SAMPLE-HBL-001',
    address: 'Vidyanagar Main Road, Hubballi',
    location: { lat: 15.355, lng: 75.118 },
    alertNotificationsEnabled: true,
    inventory: [
      { medicineName: 'Paracetamol 650mg', quantity: 150, minimumRequired: 60, batchNumber: 'PCM-HBL-1', expiryDate: new Date('2027-09-30') },
      { medicineName: 'ORS Electral Sachets', quantity: 45, minimumRequired: 30, batchNumber: 'ORS-HBL-1', expiryDate: new Date('2027-10-31') },
      { medicineName: 'Cetirizine 10mg', quantity: 70, minimumRequired: 25, batchNumber: 'CTZ-HBL-1', expiryDate: new Date('2027-12-31') },
      { medicineName: 'Amoxicillin 500mg', quantity: 40, minimumRequired: 20, batchNumber: 'AMX-HBL-1', expiryDate: new Date('2027-08-31') },
      { medicineName: 'Pantoprazole 40mg', quantity: 55, minimumRequired: 20, batchNumber: 'PAN-HBL-1', expiryDate: new Date('2027-11-30') },
    ],
  },
  {
    _id: 'phar-hd-2',
    name: 'Keshwapur Health Pharmacy (sample)',
    email: 'keshwapur.sample@telehealth.local',
    phone: '+918362200102',
    pincode: '580023',
    licenseNumber: 'SAMPLE-HBL-002',
    address: 'Keshwapur Circle, Hubballi',
    location: { lat: 15.3797, lng: 75.113 },
    alertNotificationsEnabled: true,
    inventory: [
      { medicineName: 'Paracetamol 650mg', quantity: 150, minimumRequired: 60, batchNumber: 'PCM-HBL-2', expiryDate: new Date('2027-09-30') },
      { medicineName: 'ORS Electral Sachets', quantity: 45, minimumRequired: 30, batchNumber: 'ORS-HBL-2', expiryDate: new Date('2027-10-31') },
      { medicineName: 'Cetirizine 10mg', quantity: 70, minimumRequired: 25, batchNumber: 'CTZ-HBL-2', expiryDate: new Date('2027-12-31') },
      { medicineName: 'Azithromycin 500mg', quantity: 12, minimumRequired: 25, batchNumber: 'AZM-HBL-2', expiryDate: new Date('2027-07-31') },
      { medicineName: 'Ibuprofen 400mg', quantity: 80, minimumRequired: 30, batchNumber: 'IBU-HBL-2', expiryDate: new Date('2027-10-15') },
      { medicineName: 'Saline Nasal Spray', quantity: 25, minimumRequired: 15, batchNumber: 'SNS-HBL-2', expiryDate: new Date('2027-09-15') },
    ],
  },
  {
    _id: 'phar-hd-3',
    name: 'Gokul Road Chemist (sample)',
    email: 'gokulroad.sample@telehealth.local',
    phone: '+918362200103',
    pincode: '580030',
    licenseNumber: 'SAMPLE-HBL-003',
    address: 'Gokul Road, Hubballi',
    location: { lat: 15.372, lng: 75.099 },
    alertNotificationsEnabled: true,
    inventory: [
      { medicineName: 'Paracetamol 650mg', quantity: 150, minimumRequired: 60, batchNumber: 'PCM-HBL-3', expiryDate: new Date('2027-09-30') },
      { medicineName: 'ORS Electral Sachets', quantity: 45, minimumRequired: 30, batchNumber: 'ORS-HBL-3', expiryDate: new Date('2027-10-31') },
      { medicineName: 'Cetirizine 10mg', quantity: 70, minimumRequired: 25, batchNumber: 'CTZ-HBL-3', expiryDate: new Date('2027-12-31') },
      { medicineName: 'Metformin 500mg', quantity: 90, minimumRequired: 40, batchNumber: 'MET-HBL-3', expiryDate: new Date('2027-12-15') },
      { medicineName: 'Vitamin C 500mg', quantity: 60, minimumRequired: 20, batchNumber: 'VTC-HBL-3', expiryDate: new Date('2027-11-15') },
    ],
  },
  {
    _id: 'phar-hd-4',
    name: 'Deshpande Nagar Medicals (sample)',
    email: 'deshpandenagar.sample@telehealth.local',
    phone: '+918362200104',
    pincode: '580029',
    licenseNumber: 'SAMPLE-HBL-004',
    address: 'Deshpande Nagar, Hubballi',
    location: { lat: 15.356, lng: 75.138 },
    alertNotificationsEnabled: true,
    inventory: [
      { medicineName: 'Paracetamol 650mg', quantity: 150, minimumRequired: 60, batchNumber: 'PCM-HBL-4', expiryDate: new Date('2027-09-30') },
      { medicineName: 'ORS Electral Sachets', quantity: 45, minimumRequired: 30, batchNumber: 'ORS-HBL-4', expiryDate: new Date('2027-10-31') },
      { medicineName: 'Cetirizine 10mg', quantity: 70, minimumRequired: 25, batchNumber: 'CTZ-HBL-4', expiryDate: new Date('2027-12-31') },
      { medicineName: 'Amoxicillin 500mg', quantity: 0, minimumRequired: 20, batchNumber: 'AMX-HBL-4', expiryDate: new Date('2027-08-31') },
      { medicineName: 'Pantoprazole 40mg', quantity: 30, minimumRequired: 20, batchNumber: 'PAN-HBL-4', expiryDate: new Date('2027-11-30') },
    ],
  },
  {
    _id: 'phar-hd-5',
    name: 'Dharwad Jubilee Circle Pharmacy (sample)',
    email: 'dharwad.sample@telehealth.local',
    phone: '+918362200105',
    pincode: '580001',
    licenseNumber: 'SAMPLE-HBL-005',
    address: 'Jubilee Circle, Dharwad',
    location: { lat: 15.4589, lng: 75.0078 },
    alertNotificationsEnabled: true,
    inventory: [
      { medicineName: 'Paracetamol 650mg', quantity: 150, minimumRequired: 60, batchNumber: 'PCM-HBL-5', expiryDate: new Date('2027-09-30') },
      { medicineName: 'ORS Electral Sachets', quantity: 45, minimumRequired: 30, batchNumber: 'ORS-HBL-5', expiryDate: new Date('2027-10-31') },
      { medicineName: 'Cetirizine 10mg', quantity: 70, minimumRequired: 25, batchNumber: 'CTZ-HBL-5', expiryDate: new Date('2027-12-31') },
      { medicineName: 'Azithromycin 500mg', quantity: 35, minimumRequired: 25, batchNumber: 'AZM-HBL-5', expiryDate: new Date('2027-07-31') },
      { medicineName: 'Ibuprofen 400mg', quantity: 50, minimumRequired: 30, batchNumber: 'IBU-HBL-5', expiryDate: new Date('2027-10-15') },
    ],
  },
];

const SEED_CONSULTATIONS = [
  {
    _id: 'consult-demo-001',
    meetingUuid: 'meet-demo-101',
    patient_phonenumber: '9876543210',
    doctor_email_id: 'dr.priya@telehealth.org',
    pincode: '560001',
    doctorName: 'Dr. Priya Sharma, MD',
    doctorRegNumber: 'MCI-54812',
    clinicName: 'Apex Virtual Health Center',
    isSigned: true,
    signedAt: new Date(Date.now() - 47 * 60 * 60 * 1000),
    allergyCheckStatus: 'SAFE',
    context: 'Doctor: Good morning Kartik, what seems to be the trouble?\nPatient: Doctor, I have had high fever, dry cough, and body aches for the last 3 days.\nDoctor: Any chest congestion or breathlessness?\nPatient: No breathlessness, just very tired and throat is scratchy.\nDoctor: Let me check your vitals. Temperature is 100.8 F, SpO2 98%, Pulse 78 bpm. Your lungs sound clear. This looks like an acute viral upper respiratory infection. I am prescribing Paracetamol and Cetirizine.',
    summary_data: {
      symptoms: ['High fever (100.8 F)', 'Dry cough', 'Body aches', 'Scratchy throat', 'Fatigue'],
      diagnosis: ['Acute Upper Respiratory Tract Infection (Viral)'],
      prescription: [
        { medicine: 'Paracetamol', dosage: '650mg', frequency: 'Three times daily (TDS)', duration: '3 days', instructions: 'After meals' },
        { medicine: 'Cetirizine', dosage: '10mg', frequency: 'Once daily (OD)', duration: '5 days', instructions: 'At bedtime' },
        { medicine: 'Saline Nasal Spray', dosage: '2 puffs', frequency: 'Twice daily (BD)', duration: '5 days', instructions: 'Both nostrils' },
      ],
      vitals: { bloodPressure: '118/76 mmHg', pulse: '78 bpm', spo2: '98%', temperature: '100.8°F' },
      lifestyle_advice: ['Steam inhalation twice daily', 'Drink warm water and stay hydrated (3L/day)', 'Complete bed rest'],
      tests_recommended: ['CBC & ESR if fever does not subside in 48 hours'],
      follow_up_plan: ['Virtual follow-up in 3 days if symptoms persist'],
    },
    triage: {
      severity: 'Low',
      rationale: 'Stable respiratory vitals (SpO2 98%) with localized upper respiratory symptoms',
      recommendedUrgencyHours: 48,
    },
    datetime: new Date(Date.now() - 48 * 60 * 60 * 1000),
  },
];

const SEED_CHAT_LOGS = [
  {
    _id: 'log-01',
    queryText: 'Mujhe kal se tez bukhar hai aur sar dard hai',
    detectedCondition: 'fever',
    pincode: '560001',
    detectedLanguage: 'Romanized Hindi',
    isVernacular: true,
    userId: 'user-01',
    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
  },
  {
    _id: 'log-02',
    queryText: 'High fever and shivering since yesterday evening',
    detectedCondition: 'fever',
    pincode: '560001',
    detectedLanguage: 'English',
    isVernacular: false,
    userId: 'user-02',
    createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
  },
  {
    _id: 'log-03',
    queryText: 'Nange jwara mattu mai novu ide',
    detectedCondition: 'fever',
    pincode: '560001',
    detectedLanguage: 'Romanized Kannada',
    isVernacular: true,
    userId: 'user-03',
    createdAt: new Date(Date.now() - 4 * 60 * 60 * 1000),
  },
  {
    _id: 'log-04',
    queryText: 'Fever 101 with mild headache medicine recommendation',
    detectedCondition: 'fever',
    pincode: '560001',
    detectedLanguage: 'English',
    isVernacular: false,
    userId: 'user-04',
    createdAt: new Date(Date.now() - 5 * 60 * 60 * 1000),
  },
];

const collections = {
  users: new InMemoryCollection('User', SEED_USERS),
  doctors: new InMemoryCollection('DoctorProfile', SEED_DOCTORS),
  patients: new InMemoryCollection('Patient', SEED_PATIENTS),
  pharmacies: new InMemoryCollection('Pharmacy', SEED_PHARMACIES),
  consultations: new InMemoryCollection('ConsultationSummary', SEED_CONSULTATIONS),
  chatLogs: new InMemoryCollection('ChatQueryLog', SEED_CHAT_LOGS),
  alerts: new InMemoryCollection('PharmacyAlert', []),
  otps: new InMemoryCollection('Otp', []),
  patientDocuments: new InMemoryCollection('PatientDocument', []),
  auditLogs: new InMemoryCollection('AuditLog', []),
  surveillanceBaselines: new InMemoryCollection('SurveillanceBaseline', []),
  inventoryMovements: new InMemoryCollection('InventoryMovement', []),
  consultationTracks: new InMemoryCollection('ConsultationTrack', []),
};

function getCollectionForModel(modelName) {
  switch (modelName) {
    case 'User': return collections.users;
    case 'DoctorProfile': return collections.doctors;
    case 'Patient': return collections.patients;
    case 'Pharmacy': return collections.pharmacies;
    case 'ConsultationSummary': return collections.consultations;
    case 'ChatQueryLog': return collections.chatLogs;
    case 'PharmacyAlert': return collections.alerts;
    case 'Otp': return collections.otps;
    case 'PatientDocument': return collections.patientDocuments;
    case 'AuditLog': return collections.auditLogs;
    case 'SurveillanceBaseline': return collections.surveillanceBaselines;
    case 'InventoryMovement': return collections.inventoryMovements;
    case 'ConsultationTrack': return collections.consultationTracks;
    default: {
      if (!collections[modelName]) {
        collections[modelName] = new InMemoryCollection(modelName, []);
      }
      return collections[modelName];
    }
  }
}

module.exports = {
  collections,
  getCollectionForModel,
  SEED_USERS,
  SEED_DOCTORS,
  SEED_PATIENTS,
  SEED_PHARMACIES,
};
