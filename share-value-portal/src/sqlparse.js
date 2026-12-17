// SQL EDITOR - the parts that decide what may be run. No database code in here (so it can be tested on its own).
//  * validateSelect(): a SELECT typed by a person is only run when it is ONE read-only statement that touches only the allowed tables / views.
//  * parseChange():    an UPDATE / DELETE typed by a person is NEVER run as typed. It is read into a small plan (table, SET values, WHERE conditions);
//                      the portal then builds its own parameterized statement from that plan, so nothing the person typed reaches SQL Server as code.
const userError = (msg, status = 400) => Object.assign(new Error(msg), { userError: true, status });

function tokenize(text) {
  const src = String(text || ''), out = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && src[i + 1] === '-') throw userError('Comments (--) are not allowed.');
    if (c === '/' && src[i + 1] === '*') throw userError('Comments (/* */) are not allowed.');
    if (c === "'" || ((c === 'N' || c === 'n') && src[i + 1] === "'")) {
      const n = c === "'" ? 0 : 1; let j = i + n + 1, v = '';
      for (;;) { if (j >= src.length) throw userError('A text value is not closed (missing \').'); if (src[j] === "'") { if (src[j + 1] === "'") { v += "'"; j += 2; continue; } break; } v += src[j++]; }
      out.push({ t: 'str', v, pos: i }); i = j + 1; continue;
    }
    if (c === '[') { const j = src.indexOf(']', i); if (j < 0) throw userError('A [name] is not closed.'); out.push({ t: 'word', v: src.slice(i + 1, j), q: true, pos: i }); i = j + 1; continue; }
    if (c === '"') { const j = src.indexOf('"', i + 1); if (j < 0) throw userError('A "name" is not closed.'); out.push({ t: 'word', v: src.slice(i + 1, j), q: true, pos: i }); i = j + 1; continue; }
    let m;
    if ((m = /^\d+(?:\.\d+)?(?![\w.])/.exec(src.slice(i)))) { out.push({ t: 'num', v: m[0], pos: i }); i += m[0].length; continue; }
    if ((m = /^[A-Za-z_][A-Za-z0-9_$#]*/.exec(src.slice(i)))) { out.push({ t: 'word', v: m[0], pos: i }); i += m[0].length; continue; }
    if ((m = /^(<>|!=|<=|>=|=|<|>|\(|\)|,|\.|\*|\+|-|\/|%)/.exec(src.slice(i)))) { out.push({ t: 'sym', v: m[0], pos: i }); i += m[0].length; continue; }
    if (c === ';') { out.push({ t: 'semi', v: ';', pos: i }); i++; continue; }
    if (c === '@') throw userError('Variables (@name) are not allowed: type the value itself.');
    throw userError(`The character "${c}" is not allowed.`);
  }
  while (out.length && out[out.length - 1].t === 'semi') out.pop();          // one closing ; is fine
  if (out.some(t => t.t === 'semi')) throw userError('Only ONE statement can be run at a time (remove the ; in the middle).');
  return out;
}
const up = t => (t && t.t === 'word' && !t.q ? t.v.toUpperCase() : '');

// A statement must start with SELECT / WITH and has no ';', so another statement cannot follow. These words are refused INSIDE it:
// data changes and DDL (a WITH ... can be followed by DELETE / UPDATE), SELECT ... INTO, reading other servers / files, FOR XML, query hints.
const FORBIDDEN = new Set(['INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE', 'TRUNCATE', 'MERGE', 'EXEC', 'EXECUTE', 'INTO', 'GRANT', 'REVOKE', 'DENY', 'OPENROWSET', 'OPENQUERY', 'OPENDATASOURCE',
  'OPENXML', 'BULK', 'WAITFOR', 'SHUTDOWN', 'KILL', 'RECONFIGURE', 'BACKUP', 'RESTORE', 'DBCC', 'FOR', 'OPTION']);
const FROM_END = new Set(['WHERE', 'GROUP', 'HAVING', 'ORDER', 'UNION', 'EXCEPT', 'INTERSECT', 'OFFSET', 'FETCH', 'FOR', 'OPTION']);

// Returns { text } when the statement is safe to run, otherwise throws a message the person can understand.
// allowed: Set of UPPER-CASE object names (without dbo.) that may be read.
function validateSelect(text, allowed) {
  const raw = String(text || '').trim();
  if (!raw) throw userError('Type a SELECT statement first.');
  if (raw.length > 6000) throw userError('The statement is too long (at most 6000 characters).');
  const tk = tokenize(raw);
  if (!tk.length) throw userError('Type a SELECT statement first.');
  const first = up(tk[0]);
  if (first !== 'SELECT' && first !== 'WITH') throw userError('Only SELECT statements can be run here. To change or delete data use the "Change request" box (an authorizer has to approve it).');
  const ctes = new Set();
  const stack = [{ inFrom: false }];                                        // one entry per bracket depth
  for (let i = 0; i < tk.length; i++) {
    const t = tk[i], w = up(t), top = stack[stack.length - 1], nx = tk[i + 1], pv = tk[i - 1];
    if (t.t === 'word' && !t.q) {
      if (FORBIDDEN.has(w)) throw userError(`"${t.v}" is not allowed in the SQL editor (it only reads data).`);
      if (/^(XP|SP|FN)_/i.test(t.v) || /^SYS\w*$/i.test(t.v) && nx && nx.v === '.') throw userError('System procedures and system tables are not available here.');
    }
    if (t.t === 'word' && /^@@/.test(t.v)) throw userError('System variables are not allowed.');
    if (t.t === 'sym' && t.v === '(') { stack.push({ inFrom: false }); continue; }
    if (t.t === 'sym' && t.v === ')') { if (stack.length > 1) stack.pop(); continue; }
    if (w === 'WITH' && i === 0) {                                          // WITH name [(cols)] AS ( ... ) [, name AS ( ... )]   - remember the names
      let j = 1;
      for (;;) {
        const n = tk[j]; if (!n || n.t !== 'word') throw userError('After WITH a name is needed.');
        ctes.add(n.v.toUpperCase()); j++;
        if (tk[j] && tk[j].v === '(' && up(tk[j + 1]) !== 'SELECT') { while (tk[j] && tk[j].v !== ')') j++; j++; }
        if (up(tk[j]) !== 'AS') throw userError('WITH name AS ( SELECT ... ) is expected.');
        j++; let d = 0;
        for (; j < tk.length; j++) { if (tk[j].v === '(' && tk[j].t === 'sym') d++; if (tk[j].v === ')' && tk[j].t === 'sym') { d--; if (d === 0) { j++; break; } } }
        if (tk[j] && tk[j].v === ',' ) { j++; continue; }
        break;
      }
    }
    if (w === 'FROM' || w === 'JOIN') {
      if (w === 'FROM') top.inFrom = true;
      readObject(tk, i + 1, allowed, ctes);
    } else if (top.inFrom && FROM_END.has(w)) top.inFrom = false;
    else if (top.inFrom && t.t === 'sym' && t.v === ',') throw userError('Use JOIN ... ON instead of a comma between tables.');
    // a function call written as dbo.name( ... ) could read other tables
    if (t.t === 'word' && nx && nx.v === '.' && tk[i + 2] && tk[i + 2].t === 'word' && tk[i + 3] && tk[i + 3].v === '(' && tk[i + 3].t === 'sym') throw userError('User-defined functions (dbo.name(...)) are not allowed.');
    if (w === 'APPLY') throw userError('APPLY is not allowed: use JOIN.');
  }
  if (stack.length !== 1) throw userError('Brackets do not match.');
  return { text: raw.replace(/[\s;]+$/, '') };
}
function readObject(tk, i, allowed, ctes) {
  const a = tk[i];
  if (!a) throw userError('A table name is missing after FROM / JOIN.');
  if (a.t === 'sym' && a.v === '(') return;                                  // a sub-query: its own FROM is checked when the loop gets there
  if (a.t !== 'word') throw userError('A table name is expected after FROM / JOIN.');
  let name = a.v, schema = '', n = i + 1;
  if (tk[n] && tk[n].v === '.' && tk[n].t === 'sym') {
    schema = name; const b = tk[n + 1]; if (!b || b.t !== 'word') throw userError('A table name is expected after the dot.'); name = b.v; n += 2;
    if (tk[n] && tk[n].v === '.' && tk[n].t === 'sym') throw userError('Other databases / servers cannot be read here: use  dbo.TableName.');
  }
  if (tk[n] && tk[n].t === 'sym' && tk[n].v === '(') throw userError('Table functions are not allowed here.');
  if (schema && schema.toLowerCase() !== 'dbo') throw userError(`Schema "${schema}" cannot be read here: use dbo.TableName.`);
  const key = name.toUpperCase();
  if (!schema && ctes.has(key)) return;
  if (!allowed.has(key)) throw userError(`The table / view "${name}" cannot be read in the SQL editor. Tables you can read are listed on the right of the editor.`);
}

/* ---------- UPDATE / DELETE -> plan ---------- */
const OPS = new Set(['=', '<>', '!=', '<', '>', '<=', '>=']);
function literal(tk, i, what) {
  let t = tk[i], neg = false;
  if (t && t.t === 'sym' && t.v === '-' && tk[i + 1] && tk[i + 1].t === 'num') { neg = true; i++; t = tk[i]; }
  if (!t) throw userError(`A value is missing after ${what}.`);
  if (t.t === 'num') return [{ k: 'num', v: (neg ? '-' : '') + t.v }, i + 1];
  if (t.t === 'str') return [{ k: 'str', v: t.v }, i + 1];
  if (up(t) === 'NULL') return [{ k: 'null', v: null }, i + 1];
  throw userError(`Only plain values can be used after ${what}: a number, 'text' or NULL (no columns, formulas or functions).`);
}
// Returns { op: 'UPDATE'|'DELETE', table, sets: [{col, lit}], where: [{col, op, lits}] }
function parseChange(text) {
  const raw = String(text || '').trim();
  if (!raw) throw userError('Type an UPDATE or DELETE statement first.');
  if (raw.length > 3000) throw userError('The statement is too long (at most 3000 characters).');
  const tk = tokenize(raw); let i = 0;
  const w0 = up(tk[0]);
  if (w0 === 'INSERT') throw userError('INSERT is not accepted here (use "Add an outstanding balance" for a missing balance).');
  if (w0 !== 'UPDATE' && w0 !== 'DELETE') throw userError('Start with UPDATE ... SET ... WHERE ...  or  DELETE FROM ... WHERE ...');
  i = 1;
  if (w0 === 'DELETE' && up(tk[i]) === 'FROM') i++;
  const nameTok = tk[i]; if (!nameTok || nameTok.t !== 'word') throw userError('The table name is missing.');
  let table = nameTok.v; i++;
  if (tk[i] && tk[i].v === '.' && tk[i].t === 'sym') { if (nameTok.v.toLowerCase() !== 'dbo') throw userError('Use  dbo.TableName.'); if (!tk[i + 1] || tk[i + 1].t !== 'word') throw userError('The table name is missing after dbo.'); table = tk[i + 1].v; i += 2; }
  if (tk[i] && tk[i].t === 'sym' && tk[i].v === '.') throw userError('Only  dbo.TableName  is accepted.');
  const sets = [];
  if (w0 === 'UPDATE') {
    if (up(tk[i]) !== 'SET') throw userError('SET is missing: UPDATE dbo.Table SET Column = value WHERE ...');
    i++;
    for (;;) {
      const c = tk[i]; if (!c || c.t !== 'word') throw userError('A column name is expected in SET.');
      if (tk[i + 1] && tk[i + 1].t === 'sym' && tk[i + 1].v === '.') throw userError('Write only the column name in SET (no table prefix).');
      if (!tk[i + 1] || tk[i + 1].v !== '=' || tk[i + 1].t !== 'sym') throw userError(`"=" is expected after ${c.v}.`);
      const [lit, n] = literal(tk, i + 2, `${c.v} =`); sets.push({ col: c.v, lit }); i = n;
      if (tk[i] && tk[i].t === 'sym' && tk[i].v === ',') { i++; continue; } break;
    }
  }
  if (up(tk[i]) !== 'WHERE') throw userError('WHERE is required: say which rows to ' + (w0 === 'UPDATE' ? 'change' : 'delete') + '. (Changing or deleting a whole table is not possible here.)');
  i++; const where = [];
  for (;;) {
    const c = tk[i]; if (!c || c.t !== 'word') throw userError('A column name is expected in WHERE.');
    if (tk[i + 1] && tk[i + 1].t === 'sym' && tk[i + 1].v === '.') throw userError('Write only the column name in WHERE (no table prefix).');
    const col = c.v, o = tk[i + 1]; i += 2; if (!o) throw userError(`An operator is expected after ${col}.`);
    const ow = up(o);
    if (o.t === 'sym' && OPS.has(o.v)) { const [lit, n] = literal(tk, i, `${col} ${o.v}`); if (lit.k === 'null') throw userError('Use IS NULL / IS NOT NULL to test for empty values.'); where.push({ col, op: o.v === '!=' ? '<>' : o.v, lits: [lit] }); i = n; }
    else if (ow === 'LIKE') { const [lit, n] = literal(tk, i, `${col} LIKE`); if (lit.k !== 'str') throw userError('LIKE needs a text pattern such as \'ADANI%\'.'); where.push({ col, op: 'LIKE', lits: [lit] }); i = n; }
    else if (ow === 'IN') {
      if (!tk[i] || tk[i].v !== '(') throw userError('IN ( ... ) needs brackets.'); i++; const lits = [];
      for (;;) { const [lit, n] = literal(tk, i, `${col} IN`); if (lit.k === 'null') throw userError('NULL cannot be used in IN.'); lits.push(lit); i = n; if (tk[i] && tk[i].v === ',') { i++; continue; } break; }
      if (!tk[i] || tk[i].v !== ')') throw userError('The IN list is not closed.'); i++; if (lits.length > 200) throw userError('At most 200 values in IN.'); where.push({ col, op: 'IN', lits });
    }
    else if (ow === 'BETWEEN') { const [a, n1] = literal(tk, i, `${col} BETWEEN`); if (up(tk[n1]) !== 'AND') throw userError('BETWEEN a AND b is expected.'); const [b, n2] = literal(tk, n1 + 1, 'AND'); if (a.k === 'null' || b.k === 'null') throw userError('NULL cannot be used in BETWEEN.'); where.push({ col, op: 'BETWEEN', lits: [a, b] }); i = n2; }
    else if (ow === 'IS') { let neg = false; if (up(tk[i]) === 'NOT') { neg = true; i++; } if (up(tk[i]) !== 'NULL') throw userError('IS NULL or IS NOT NULL is expected.'); i++; where.push({ col, op: neg ? 'IS NOT NULL' : 'IS NULL', lits: [] }); }
    else throw userError(`"${o.v}" cannot be used here. Use  =  <>  <  >  <=  >=  LIKE  IN  BETWEEN  IS NULL.`);
    if (up(tk[i]) === 'AND') { i++; continue; }
    if (up(tk[i]) === 'OR') throw userError('OR is not accepted: use IN ( ... ) or send two separate requests.');
    break;
  }
  if (i < tk.length) throw userError(`Unexpected "${tk[i].v}" at the end of the statement.`);
  const seen = new Set(); for (const s of sets) { const k = s.col.toLowerCase(); if (seen.has(k)) throw userError(`${s.col} is set twice.`); seen.add(k); }
  return { op: w0, table, sets, where };
}
const showLit = l => (l.k === 'null' ? 'NULL' : l.k === 'num' ? l.v : "'" + String(l.v).replace(/'/g, "''") + "'");
function describePlan(p) {
  const w = p.where.map(c => c.op === 'IS NULL' || c.op === 'IS NOT NULL' ? `${c.col} ${c.op}` : c.op === 'IN' ? `${c.col} IN (${c.lits.map(showLit).join(', ')})` : c.op === 'BETWEEN' ? `${c.col} BETWEEN ${showLit(c.lits[0])} AND ${showLit(c.lits[1])}` : `${c.col} ${c.op} ${showLit(c.lits[0])}`).join('\n  AND ');
  return p.op === 'UPDATE' ? `UPDATE dbo.${p.table}\nSET ${p.sets.map(s => `${s.col} = ${showLit(s.lit)}`).join(', ')}\nWHERE ${w}` : `DELETE FROM dbo.${p.table}\nWHERE ${w}`;
}
module.exports = { tokenize, validateSelect, parseChange, describePlan, userError };
