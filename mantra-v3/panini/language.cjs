'use strict';

const { ACCOUNT, MAX_SOURCE_BYTES, checked, requireRule, RuleError, uint } = require('./format.cjs');

const WORD = /^[\u0905-\u0939][\u0900-\u0903\u0905-\u0939\u093c\u093e-\u094d\u0962\u0963]{0,47}$/u;
const DIGITS = /^[०-९]+$/u;
const TOKEN = /[\t\n\r ]+|[\u0905-\u0939][\u0900-\u0903\u0905-\u0939\u093c\u093e-\u094d\u0962\u0963]*|[०-९]+|[{}(),=≠≤≥<>+×\-।]/uy;
const TYPE = new Map([['पूर्णाङ्कः', 'uint'], ['पात्रम्', 'address'], ['सत्यता', 'bool']]);
const CONTEXT = new Map([['कर्तृ', 'address'], ['स्वामी', 'address'], ['निवेशः', 'uint']]);
const KEYWORDS = new Set([
  'संविदा', 'संज्ञा', 'परिभाषा', 'नियमः', 'शेषम्', 'अधिकारः', 'आवश्यकम्', 'निषेधः', 'स्थापय', 'प्रेषय', 'सत्यम्', 'असत्यम्',
  ...TYPE.keys(), ...CONTEXT.keys(),
]);
const MAX_STATE = 32;
const MAX_RULES = 16;
const MAX_SHARED_RULES = 8;
const MAX_STATEMENTS = 32;
const MAX_ARGS = 8;
const MAX_NESTING = 10;
const MAX_EXPRESSION_NODES = 128;
const CMP = new Set(['=', '≠', '≤', '≥', '<', '>']);
const PRECEDENCE = new Map([['=', 1], ['≠', 1], ['≤', 1], ['≥', 1], ['<', 1], ['>', 1], ['+', 2], ['-', 2], ['×', 3]]);

function tokenize(source) {
  requireRule(typeof source === 'string' && Buffer.byteLength(source) <= MAX_SOURCE_BYTES, 'SOURCE_SIZE');
  requireRule(source.normalize('NFC') === source, 'SOURCE_NFC');
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const offset = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    requireRule(match, 'SOURCE_TOKEN', 'अज्ञातचिह्नम् at ' + offset);
    if (!/^[\t\n\r ]/u.test(match[0])) tokens.push({ text: match[0], offset });
  }
  return tokens;
}

function keyName(name) { return WORD.test(name) && !KEYWORDS.has(name); }

class Parser {
  constructor(source) {
    this.tokens = tokenize(source);
    this.position = 0;
  }

  peek() { return this.tokens[this.position]?.text; }

  take() {
    const token = this.tokens[this.position++];
    requireRule(token, 'SOURCE_END', 'Unexpected end of सूत्र.');
    return token.text;
  }

  eat(text) {
    if (this.peek() !== text) return false;
    ++this.position;
    return true;
  }

  want(text) {
    if (!this.eat(text)) throw new RuleError('SOURCE_SYNTAX', 'Expected ' + text + ' at token ' + this.position);
  }

  name() {
    const name = this.take();
    requireRule(keyName(name), 'SOURCE_NAME', 'Invalid संज्ञा: ' + name);
    return name;
  }

  type() {
    const type = TYPE.get(this.take());
    requireRule(type, 'SOURCE_TYPE');
    return type;
  }

  atom(depth) {
    const next = this.peek();
    if (this.eat('(')) {
      const value = this.expr(1, depth + 1);
      this.want(')');
      return value;
    }
    this.take();
    if (DIGITS.test(next)) {
      const digits = Array.from(next, char => String(char.codePointAt(0) - '०'.codePointAt(0))).join('');
      return { tag: 'literal', type: 'uint', value: uint(digits) };
    }
    if (next === 'सत्यम्' || next === 'असत्यम्') return { tag: 'literal', type: 'bool', value: next === 'सत्यम्' };
    requireRule(WORD.test(next), 'SOURCE_EXPR');
    return { tag: 'ref', name: next };
  }

  expr(min = 1, depth = 0) {
    requireRule(depth <= MAX_NESTING, 'SOURCE_DEPTH');
    let left = this.atom(depth);
    while ((PRECEDENCE.get(this.peek()) ?? 0) >= min) {
      const op = this.take();
      const right = this.expr(PRECEDENCE.get(op) + 1, depth + 1);
      left = { tag: 'binary', op, left, right };
    }
    return left;
  }

  statement() {
    const keyword = this.take();
    let effect;
    if (keyword === 'आवश्यकम्' || keyword === 'निषेधः') {
      effect = { keyword, expr: this.expr() };
    } else if (keyword === 'स्थापय') {
      const state = this.name();
      this.want('=');
      effect = { keyword, state, expr: this.expr() };
    } else if (keyword === 'प्रेषय') {
      effect = { keyword, recipient: this.expr() };
      this.want(',');
      effect.expr = this.expr();
    } else {
      throw new RuleError('SOURCE_EFFECT', 'Unknown विधिः: ' + keyword);
    }
    this.want('।');
    return effect;
  }

  rule() {
    this.want('अधिकारः');
    const name = this.name();
    this.want('(');
    const params = new Map();
    if (!this.eat(')')) {
      do {
        const param = this.name();
        requireRule(params.size < MAX_ARGS && !params.has(param), 'SOURCE_ARGUMENTS');
        params.set(param, this.type());
      } while (this.eat(','));
      this.want(')');
    }
    this.want('{');
    const statements = [];
    while (!this.eat('}')) {
      requireRule(statements.length < MAX_STATEMENTS, 'SOURCE_LIMIT');
      statements.push(this.statement());
    }
    requireRule(statements.length > 0, 'SOURCE_EFFECT');
    return [name, { params, statements }];
  }

  program() {
    this.want('संविदा');
    const name = this.name();
    this.want('।');
    const state = new Map();
    while (this.eat('संज्ञा')) {
      const key = this.name();
      requireRule(state.size < MAX_STATE && !state.has(key), 'SOURCE_STATE');
      const type = this.type();
      this.want('=');
      const init = this.expr();
      this.want('।');
      state.set(key, { type, init });
    }
    const guards = [];
    const invariants = [];
    while (this.peek() === 'परिभाषा' || this.peek() === 'नियमः') {
      const group = this.take() === 'परिभाषा' ? guards : invariants;
      requireRule(group.length < MAX_SHARED_RULES, 'SOURCE_LIMIT');
      group.push(this.expr());
      this.want('।');
    }
    const rules = new Map();
    while (this.peek() !== undefined) {
      const [rule, definition] = this.rule();
      requireRule(rules.size < MAX_RULES && !rules.has(rule), 'SOURCE_RULE');
      rules.set(rule, definition);
    }
    requireRule(rules.size > 0, 'SOURCE_RULE');
    return { name, state, guards, invariants, rules };
  }
}

function typeOf(root, scope) {
  let nodes = 0;
  function visit(node) {
    requireRule(++nodes <= MAX_EXPRESSION_NODES, 'SOURCE_LIMIT');
    if (node.tag === 'literal') return node.type;
    if (node.tag === 'ref') {
      requireRule(scope.has(node.name), 'SOURCE_UNBOUND', 'Unbound संज्ञा: ' + node.name);
      return scope.get(node.name);
    }
    const left = visit(node.left);
    const right = visit(node.right);
    requireRule(left === right, 'SOURCE_TYPE');
    if (node.op === '=' || node.op === '≠') return 'bool';
    requireRule(left === 'uint', 'SOURCE_TYPE');
    return CMP.has(node.op) ? 'bool' : 'uint';
  }
  return visit(root);
}

function compile(source) {
  const program = new Parser(source).program();
  const types = new Map(CONTEXT);
  for (const [name, declaration] of program.state) {
    requireRule(typeOf(declaration.init, new Map([['स्वामी', 'address']])) === declaration.type, 'SOURCE_TYPE');
    types.set(name, declaration.type);
  }
  const invariantScope = new Map(types);
  invariantScope.delete('कर्तृ');
  invariantScope.delete('निवेशः');
  invariantScope.set('शेषम्', 'uint');
  for (const guard of program.guards) requireRule(typeOf(guard, types) === 'bool', 'SOURCE_TYPE');
  for (const rule of program.invariants) requireRule(typeOf(rule, invariantScope) === 'bool', 'SOURCE_TYPE');
  for (const rule of program.rules.values()) {
    const scope = new Map(types);
    for (const [name, type] of rule.params) {
      requireRule(!scope.has(name), 'SOURCE_SHADOW');
      scope.set(name, type);
    }
    for (const statement of rule.statements) {
      const type = typeOf(statement.expr, scope);
      if (statement.keyword === 'स्थापय') {
        requireRule(program.state.get(statement.state)?.type === type, 'SOURCE_TYPE');
      } else if (statement.keyword === 'प्रेषय') {
        requireRule(type === 'uint' && typeOf(statement.recipient, scope) === 'address', 'SOURCE_TYPE');
      } else {
        requireRule(type === 'bool', 'SOURCE_TYPE');
      }
    }
  }
  return program;
}

function valueOf(node, context) {
  if (node.tag === 'literal') return node.value;
  if (node.tag === 'ref') return context.get(node.name);
  const left = valueOf(node.left, context);
  const right = valueOf(node.right, context);
  switch (node.op) {
    case '+': return checked(left + right);
    case '-': return checked(left - right);
    case '×': return checked(left * right);
    case '=': return left === right;
    case '≠': return left !== right;
    case '<': return left < right;
    case '>': return left > right;
    case '≤': return left <= right;
    case '≥': return left >= right;
    default: throw new Error('uncompiled operation');
  }
}

function initialState(program, owner) {
  const context = new Map([['स्वामी', owner]]);
  return new Map(Array.from(program.state, ([name, item]) => [name, valueOf(item.init, context)]));
}

function checkInvariants(program, state, owner, balance) {
  const scope = new Map(state).set('स्वामी', owner).set('शेषम्', balance);
  for (const rule of program.invariants) requireRule(valueOf(rule, scope), 'INVARIANT');
}

function runtimeValue(value, type) {
  if (type === 'uint') return uint(value);
  if (type === 'address') {
    requireRule(typeof value === 'string' && ACCOUNT.test(value), 'ARG_ADDRESS');
    return value;
  }
  requireRule(typeof value === 'boolean', 'ARG_BOOL');
  return value;
}

function execute(program, before, name, args, owner, caller, attached, transfer) {
  const rule = program.rules.get(name);
  requireRule(rule && Array.isArray(args) && args.length === rule.params.size, 'RULE_ARGUMENTS');
  const scope = new Map(before);
  scope.set('स्वामी', owner).set('कर्तृ', caller).set('निवेशः', attached);
  for (const guard of program.guards) requireRule(valueOf(guard, scope), 'SHARED_RULE');
  let position = 0;
  for (const [param, type] of rule.params) scope.set(param, runtimeValue(args[position++], type));
  for (const op of rule.statements) {
    const result = valueOf(op.expr, scope);
    if (op.keyword === 'आवश्यकम्') requireRule(result, 'REQUIRE');
    else if (op.keyword === 'निषेधः') requireRule(!result, 'FORBIDDEN');
    else if (op.keyword === 'स्थापय') scope.set(op.state, result);
    else transfer(valueOf(op.recipient, scope), result);
  }
  return new Map(Array.from(program.state.keys(), key => [key, scope.get(key)]));
}

module.exports = { compile, execute, initialState, checkInvariants, runtimeValue, keyName };
