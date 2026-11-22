import assert from 'node:assert/strict';
import {ContractFactory, JsonRpcProvider, keccak256, NonceManager, Wallet, ZeroHash} from 'ethers';
import artifact from '../src/registry-artifact.json' with {type:'json'};
import {client, inspectNetwork, readRegistry, sha256, verifiedTransaction, verifyPublication} from '../src/chain.js';
import {verifyProvenance} from '../src/metadata.js';

const source = new TextEncoder().encode('श्रीः ।\nराधे राधे ॥\n');
const photo = new TextEncoder().encode('test source for a binary image');
const metadata = new TextEncoder().encode('{"name":"Test image","image":"ipfs://lab-image"}');
const contentUri = 'https://example.org/lab-record';
const missingTx = '0x' + 'e'.repeat(64);
const realPublisher = '0xe01262D7D8E37c6BF36d6B52B2acf469B165a417';

export async function exercise({first, second = first, owner, other, chainId, timeout = 10000}) {
  const provider = new JsonRpcProvider(first, undefined, {batchMaxCount:1});
  const signer = new NonceManager(new Wallet(owner.key, provider));
  const stranger = new Wallet(other.key, provider);
  const config = {chainId, publisher:owner.address, rpcUrl:second};
  const rpc = client(config);
  try {
    const genesis = await rpc('eth_getBlockByNumber', ['0x0',false]);
    config.genesisHash = genesis.hash;
    await inspectNetwork(config, rpc);
    const factory = new ContractFactory(artifact.abi, artifact.bytecode, signer);
    const contract = await factory.deploy(owner.address);
    const deploy = await contract.deploymentTransaction().wait(1, timeout);
    config.registry = await contract.getAddress();
    config.registryBlock = deploy.blockNumber;
    async function syncBlock(blockNumber) {
      for (let attempt = 0; attempt < 25; attempt++) {
        if (BigInt(await rpc('eth_blockNumber')) >= BigInt(blockNumber)) return;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      throw new Error('The second node did not sync to the receipt block.');
    }
    await syncBlock(deploy.blockNumber);
    config.registryCodeHash = keccak256(await rpc('eth_getCode', [config.registry, 'latest']));
    assert.equal(await readRegistry(config, rpc), owner.address);

    const sourceDigest = await sha256(source);
    const photoDigest = await sha256(photo);
    const metadataDigest = await sha256(metadata);
    const scripture = [0, sourceDigest, ZeroHash, ZeroHash, 'Śāstra edition', contentUri, '', false];
    await assert.rejects(contract.connect(stranger).publish.staticCall(...scripture), /PublisherOnly/);
    await assert.rejects(contract.publish.staticCall(...scripture.slice(0,-1), true), /InvalidRecord/);
    const tx = await contract.publish(...scripture);
    const receipt = await tx.wait(1, timeout);
    await syncBlock(receipt.blockNumber);
    const proof = await verifyPublication(config, rpc, tx.hash);
    assert.equal(proof.record.title, scripture[4]);
    assert.equal(proof.record.contentSha256, sourceDigest);
    assert.equal(proof.record.hasNft, false);
    assert.notEqual(proof.record.contentSha256, await sha256(new TextEncoder().encode('other')));
    assert.equal(proof.block.hash, receipt.blockHash);
    assert.equal(await verifiedTransaction(rpc, missingTx), null);
    await assert.rejects(contract.publish.staticCall(...scripture), /ExistingRecord/);
    await assert.rejects(contract.publish.staticCall(3, photoDigest, metadataDigest, proof.id, 'History', contentUri, contentUri, false), /InvalidRevision/);
    await assert.rejects(contract.publish.staticCall(3, photoDigest, ZeroHash, ZeroHash, 'History', contentUri, '', false), /InvalidRecord/);

    const revised = await contract.publish(0, photoDigest, ZeroHash, proof.id, 'Śāstra revised edition', contentUri, '', false);
    const revisedReceipt = await revised.wait(1, timeout);
    await syncBlock(revisedReceipt.blockNumber);
    assert.equal((await verifyPublication(config, rpc, revised.hash)).record.previousId, proof.id);
    assert.equal(await contract.recordCount(0), 2n);

    const nft = await contract.publish(2, photoDigest, metadataDigest, ZeroHash, 'Image', 'ipfs://lab-image', 'ipfs://lab-json', true);
    const nftReceipt = await nft.wait(1, timeout);
    await syncBlock(nftReceipt.blockNumber);
    const image = await verifyPublication(config, rpc, nft.hash);
    assert.equal(image.record.metadataSha256, metadataDigest);
    assert.equal(image.record.hasNft, true);
    assert.equal(await contract.ownerOf(BigInt(image.id)), owner.address);
    assert.equal(await contract.tokenURI(BigInt(image.id)), 'ipfs://lab-json');

    for (const kind of [1, 3, 4]) {
      const metadata = {
        schema: 'yugala-heritage-v1',
        kind: {1:'sacred-artifact', 3:'history', 4:'research'}[kind],
        summary: 'Fixture provenance',
        dateClaim: 'Date disputed',
        sources: [{citation:'Example archival record'}],
      };
      assert.throws(() => verifyProvenance(kind, {...metadata, sources:[]}), /citation/);
      verifyProvenance(kind, metadata);
      const digest = await sha256(new TextEncoder().encode(JSON.stringify(metadata)));
      const tx = await contract.publish(kind, sourceDigest, digest, ZeroHash, `Yugala collection ${kind}`, contentUri, contentUri, false);
      await syncBlock((await tx.wait(1, timeout)).blockNumber);
      assert.equal((await verifyPublication(config, rpc, tx.hash)).record.kind, BigInt(kind));
    }

    const actualOwnerRegistry = await factory.deploy(realPublisher);
    const restrictionDeployment = await actualOwnerRegistry.deploymentTransaction().wait(1, timeout);
    await syncBlock(restrictionDeployment.blockNumber);
    assert.equal(await actualOwnerRegistry.publisher(), realPublisher);
    await assert.rejects(actualOwnerRegistry.publish.staticCall(...scripture), /PublisherOnly/);

    await assert.rejects(readRegistry({...config, registryCodeHash:ZeroHash}, rpc), /fingerprint/);
    await assert.rejects(inspectNetwork({...config, genesisHash:ZeroHash}, rpc), /genesis fingerprint/);
    return {genesis:config.genesisHash, registry:config.registry, restrictionRegistry: await actualOwnerRegistry.getAddress(),
      scriptureTx:tx.hash, nftTx:nft.hash, identicalBlock:proof.block.hash, config};
  } finally { provider.destroy(); }
}
