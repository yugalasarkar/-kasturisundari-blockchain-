'use strict';

const { parseArgs } = require('node:util');
const { buildCorpus } = require('./corpus-data.cjs');
const { stringify } = require('./chain.cjs');

try {
  const { values } = parseArgs({ options: { input: { type: 'string' }, out: { type: 'string' } } });
  if (!values.input || !values.out) throw new Error('usage: npm run corpus -- --input CORPUS_FILE --out NEW_DIRECTORY');
  console.log(stringify(buildCorpus(values.input, values.out)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
