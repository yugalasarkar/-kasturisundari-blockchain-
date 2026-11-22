import {readFileSync, writeFileSync} from 'node:fs';
import solc from 'solc';

const contracts = [
  ['YugalaRegistry.sol','YugalaRegistry','registry-artifact.json'],
  ['GitaEdition.sol','GitaEdition','edition-artifact.json'],
  ['YugalaMarket.sol','YugalaMarket','market-artifact.json'],
  ['YugalaCollectibles.sol','YugalaCollectibles','collectibles-artifact.json'],
];
const sources = Object.fromEntries(contracts.map(([name]) => [
  name, {content:readFileSync(new URL('../contracts/' + name, import.meta.url),'utf8')},
]));

const input = {
  language: 'Solidity',
  sources,
  settings: {
    evmVersion: 'paris',
    optimizer: {enabled: true, runs: 200},
    viaIR: true,
    outputSelection: {'*': {'*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object']}},
  },
};
const output = JSON.parse(solc.compile(JSON.stringify(input), {import: (path) => {
  if (!path.startsWith('@openzeppelin/contracts/') || path.includes('..')) return {error:'Unknown import'};
  try { return {contents: readFileSync(new URL('../node_modules/' + path, import.meta.url), 'utf8')}; }
  catch { return {error:'Missing import ' + path}; }
}}));
const errors = (output.errors || []).filter((issue) => issue.severity === 'error');
if (errors.length) throw new Error(errors.map((issue) => issue.formattedMessage).join('\n'));

for (const [file,name,artifact] of contracts) {
  const {abi, evm} = output.contracts[file][name];
  writeFileSync(new URL('../src/' + artifact, import.meta.url), JSON.stringify({
    abi, bytecode:'0x' + evm.bytecode.object, runtime:'0x' + evm.deployedBytecode.object,
  }));
}
