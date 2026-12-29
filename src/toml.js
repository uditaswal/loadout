/* A small TOML reader that also remembers where each table and key sits, so one can be edited in place. */
(function (root) {
  function parse(src) {
    let i = 0;
    const n = src.length;
    const fail = (message) => {
      throw new Error(`TOML: ${message} on line ${src.slice(0, i).split('\n').length}`);
    };
    const match = (re) => {
      re.lastIndex = i;
      const found = re.exec(src);
      if (found) i = re.lastIndex;
      return found && found[0];
    };
    const spaces = () => match(/[ \t]*/y);
    const blank = () => match(/(?:\s|#[^\n]*)*/y);
    const ESCAPES = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };

    function unescape(raw) {
      return raw.replace(/\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|[ \t]*\r?\n\s*|(.))/g, (whole, u4, u8, ch) => {
        if (u4 || u8) return String.fromCodePoint(parseInt(u4 || u8, 16));
        if (ch === undefined) return '';
        return ch in ESCAPES ? ESCAPES[ch] : whole;
      });
    }

    function string() {
      const quote = src[i];
      if (src.startsWith(quote.repeat(3), i)) {
        let end = src.indexOf(quote.repeat(3), i + 3);
        /* An odd run of backslashes escapes the quote; an even run is only backslashes. */
        const escaped = (at) => { let n = 0; while (src[at - 1 - n] === '\\') n++; return n % 2 === 1; };
        while (end > 0 && quote === '"' && escaped(end)) end = src.indexOf(quote.repeat(3), end + 1);
        if (end < 0) fail('unterminated string');
        while (src[end + 3] === quote) end++;
        const raw = src.slice(i + 3, end).replace(/^\r?\n/, '');
        i = end + 3;
        return quote === '"' ? unescape(raw) : raw;
      }
      const found = quote === '"' ? match(/"(?:[^"\\\n]|\\.)*"/y) : match(/'[^'\n]*'/y);
      if (!found) fail('unterminated string');
      return quote === '"' ? unescape(found.slice(1, -1)) : found.slice(1, -1);
    }

    function key() {
      const parts = [];
      for (;;) {
        spaces();
        if (src[i] === '"' || src[i] === "'") parts.push(string());
        else parts.push(match(/[A-Za-z0-9_-]+/y) || fail('expected a key'));
        spaces();
        if (src[i] !== '.') return parts;
        i++;
      }
    }

    function value() {
      spaces();
      if (src[i] === '"' || src[i] === "'") return string();
      if (src[i] === '[') {
        i++;
        const list = [];
        for (;;) {
          blank();
          if (src[i] === ']') { i++; return list; }
          list.push(value());
          blank();
          if (src[i] === ',') i++;
          else if (src[i] !== ']') fail('expected , or ]');
        }
      }
      if (src[i] === '{') {
        i++;
        const table = {};
        for (;;) {
          blank();
          if (src[i] === '}') { i++; return table; }
          const path = key();
          if (src[i++] !== '=') fail('expected =');
          assign(table, path, value());
          blank();
          if (src[i] === ',') i++;
          else if (src[i] !== '}') fail('expected , or }');
        }
      }
      const word = (match(/[^,\]}#\n]+/y) || '').trim();
      if (!word) fail('expected a value');
      if (word === 'true' || word === 'false') return word === 'true';
      const number = Number(word.replace(/_/g, ''));
      return Number.isNaN(number) ? word : number;
    }

    function assign(target, path, v) {
      let at = target;
      for (const part of path.slice(0, -1)) {
        if (!Object.prototype.hasOwnProperty.call(at, part)) define(at, part, {});
        at = at[part];
        if (Array.isArray(at)) at = at[at.length - 1];
      }
      define(at, path[path.length - 1], v);
    }
    /* defineProperty keeps a key such as "__proto__" an ordinary key. */
    function define(object, name, v) {
      Object.defineProperty(object, name, { value: v, enumerable: true, writable: true, configurable: true });
    }

    const data = {};
    const tables = [{ path: [], array: false, start: 0, headerEnd: 0, end: 0, keys: [] }];
    let current = data;
    const lineEnd = () => {
      spaces();
      match(/#[^\n]*/y);
      if (i >= n) return;
      if (!match(/\r?\n/y)) fail('unexpected text');
    };

    for (;;) {
      blank();
      if (i >= n) break;
      const start = src.lastIndexOf('\n', i - 1) + 1;
      if (src[i] === '[') {
        const array = src[i + 1] === '[';
        i += array ? 2 : 1;
        const path = key();
        if (!match(array ? /\]\]/y : /\]/y)) fail('expected ]');
        lineEnd();
        let at = data;
        path.forEach((part, index) => {
          const last = index === path.length - 1;
          if (!Object.prototype.hasOwnProperty.call(at, part)) define(at, part, last && array ? [] : {});
          if (last && array) at[part].push({});
          at = at[part];
          if (Array.isArray(at)) at = at[at.length - 1];
        });
        current = at;
        tables.push({ path, array, start, headerEnd: i, end: i, keys: [] });
      } else {
        const path = key();
        if (src[i++] !== '=') fail('expected =');
        const v = value();
        lineEnd();
        assign(current, path, v);
        const table = tables[tables.length - 1];
        table.keys.push({ path, start, end: i });
        table.end = i;
      }
    }
    return { data, tables };
  }

  const bareKey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
  function literal(v) {
    if (Array.isArray(v)) return `[${v.map(literal).join(', ')}]`;
    if (v && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${bareKey(k)} = ${literal(x)}`).join(', ')} }`;
    return typeof v === 'string' ? JSON.stringify(v).replace(/\u007f/g, '\\u007f') : String(v);
  }

  const api = { parse, literal, bareKey };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Toml = api;
})(this);
