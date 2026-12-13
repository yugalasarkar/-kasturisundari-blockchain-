import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fetchMetadata, findRecordPublishTx, resolveContentUrl} from '../src/onchain-catalog.js';

test('resolveContentUrl normalizes IPFS and HTTPS safely', () => {
  assert.equal(resolveContentUrl('ipfs://bafybeifoiqp23rsnaogtsfgiagqksekcmyrnvrh7ccofsgnt6sukbfh66m'),
    '/ipfs/bafybeifoiqp23rsnaogtsfgiagqksekcmyrnvrh7ccofsgnt6sukbfh66m');
  assert.equal(resolveContentUrl('https://satya.yugala.org/editions/test.json'),
    'https://satya.yugala.org/editions/test.json');
  assert.equal(resolveContentUrl('/edition-art/narada-pancharatram-cover.jpg'),
    '/edition-art/narada-pancharatram-cover.jpg');
  assert.equal(resolveContentUrl('//evil.example/x.jpg'), null);
  assert.equal(resolveContentUrl('javascript:alert(1)'), null);
  assert.equal(resolveContentUrl('ipfs://../secret'), null);
});

test('fetchMetadata decodes base64 JSON URIs', async () => {
  const payload = Buffer.from(JSON.stringify({name: 'Śrī Lakṣmī Tantra', image: 'ipfs://bafy123'})).toString('base64');
  const meta = await fetchMetadata('data:application/json;base64,' + payload);
  assert.deepEqual(meta, {name: 'Śrī Lakṣmī Tantra', image: 'ipfs://bafy123'});
  assert.equal(await fetchMetadata('invalid://uri'), null);
});

test('findRecordPublishTx paginates RPC getLogs backward in <=4000-block windows', async () => {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({method, params});
    const [{fromBlock, toBlock}] = params;
    if (BigInt(fromBlock) <= 66293n && BigInt(toBlock) >= 66293n) {
      return [{transactionHash: '0x' + 'ab'.repeat(32)}];
    }
    return [];
  };
  const tx = await findRecordPublishTx(
    {registry: '0x' + '11'.repeat(20), registryBlock: 16},
    rpc,
    '0x' + '22'.repeat(32),
    {number: '0x10310'},
  );
  assert.equal(tx, '0x' + 'ab'.repeat(32));
  assert.equal(calls.length, 1);
  assert.ok(BigInt(calls[0].params[0].toBlock) - BigInt(calls[0].params[0].fromBlock) <= 4000n);
});
