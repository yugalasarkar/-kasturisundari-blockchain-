import {readFileSync,writeFileSync} from 'node:fs';
const dist=new URL('../dist/',import.meta.url);
const source=readFileSync(new URL('index.html',dist),'utf8');
const market=source.replace('<title>Satya · KasturiChain Explorer</title>','<title>Yugala NFT Market · KasturiChain</title>')
  .replace('Inspect KasturiChain blocks, transactions and publisher-signed Yugala heritage records.',
    'Publish, list and trade ERC-721 collectibles in NILA from your KasturiChain wallet.')
  .replace('<link rel="icon"', '<link rel="canonical" href="https://nft.yugala.org/">\n  <link rel="icon"');
writeFileSync(new URL('nft.html',dist),market);
