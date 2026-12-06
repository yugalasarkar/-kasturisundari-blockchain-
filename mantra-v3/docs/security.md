# Hybrid cryptography and production security

## Verified on December 5, 2026

The four production validators and observer were running the claim-issuance image. The genesis hash remained `0x1a6c9aeaf0ed49a61609d6fb0f5cc9f1128f254d7415c4848a82c6e77e746985`. Proof of Ṛta v3 activated at block 160,000. The active engine's deployed runtime hash matched the transition configuration. Issuance requested, fulfilled and paid agreed at the checked finalized height. The live deployment was inspected read-only. [Preflight output](../out/live-security-preflight.log)

| Layer | Verified status |
|---|---|
| Public RPC TLS | The public edge on `rpc.yugala.org` negotiated TLS 1.3, `X25519MLKEM768` and AES-256-GCM. It also accepted legacy X25519 for compatibility. Its certificate authentication used ECDSA P-256. |
| Origin TLS | A direct origin probe accepted X25519 with an RSA certificate. A probe offering only `X25519MLKEM768` failed. The edge-to-origin TLS verification policy was outside the observation. |
| Administrator SSH | The inspected session negotiated `sntrup761x25519-sha512@openssh.com`. SSH host identity used Ed25519. Pin and verify the host key on operational connections. |
| Operator CLI | The miner and operator commands now require the hybrid group for HTTPS and use normal certificate and hostname verification. Private HTTP RPC is supported on loopback inside the operator's trusted tunnel. |
| Corpus and genesis | The local release workflow verifies both Ed25519 and ML-DSA-65 attestations against independent public trust roots. Attesting the live corpus or configuration requires the operator's actual release keys. |
| Accounts and validator signatures | Ethereum transactions and QBFT seals use secp256k1. Validator rotation authorization and evidence continue to use the corresponding classical signatures. |
| Validator transport | The current Besu peer protocol uses devp2p/RLPx with classical key agreement. Public edge TLS is separate from that transport. |
| Publisher and fault domain | The active registry owner is a single externally owned account. The four validators were on the same host. |

TLS and SSH group verification checks session key agreement. Application attestations verify authorship and integrity. The blockchain ledger and the public corpus remain readable. [TLS hybrid mechanism](https://datatracker.ietf.org/doc/html/rfc10024) · [SSH hybrid mechanism](https://www.rfc-editor.org/rfc/rfc9941.html) · [ML-DSA standard](https://csrc.nist.gov/pubs/fips/204/final) · [Besu node keys](https://docs.besu-eth.org/public-networks/concepts/node-keys) · [RLPx specification](https://github.com/ethereum/devp2p/blob/master/rlpx.md)

## Release attestations

Each signature covers a domain, artifact purpose, chain ID, genesis hash and SHA-512 of the exact file bytes. Both signature verifications must succeed. The public-key policy is provisioned separately from the signed download. Protect and authenticate its distribution. Keep the two signing keys with separate custodians and protect each encrypted PKCS#8 key plus its strong passphrase. Node.js 24 with OpenSSL support for ML-DSA and the hybrid TLS group is required.

On the respective offline signing hosts, use a suitable OpenSSL release to create and export the two keys. Private signing material stays on those hosts.

```sh
umask 077
openssl genpkey -algorithm ED25519 -aes-256-cbc -pass file:ed25519.pass -out ed25519.key
openssl pkey -in ed25519.key -passin file:ed25519.pass -pubout -out ed25519.pub

openssl genpkey -algorithm ML-DSA-65 -aes-256-cbc -pass file:ml-dsa-65.pass -out ml-dsa-65.key
openssl pkey -in ml-dsa-65.key -passin file:ml-dsa-65.pass -pubout -out ml-dsa-65.pub
```

Create and provision the trusted public-key policy over the operator's authenticated channel. Sign the identical corpus manifest once per key, using the matching passphrase file. The sign command writes the detached sidecar next to its input. Publish the manifest with both sidecars and the corpus data.

```sh
npm run attest -- trust --ed25519 ed25519.pub --ml-dsa-65 ml-dsa-65.pub --out trust.json
npm run attest -- sign --scope corpus --input /path/to/corpus/manifest.json --key ed25519.key --passphrase-file ed25519.pass
npm run attest -- sign --scope corpus --input /path/to/corpus/manifest.json --key ml-dsa-65.key --passphrase-file ml-dsa-65.pass
npm run attest -- verify --scope corpus --input /path/to/corpus/manifest.json --trust trust.json
```

For a candidate genesis use `--scope upgrade` and sign it with the appropriate release keys. Run `npm run upgrade:verify -- --genesis out/genesis.json --trust trust.json` to verify the signatures, the approved local Besu patch identity and block 0. The output includes the SHA-256 of the exact verified bytes. A miner consumes a separately provisioned `RTA_HYBRID_TRUST` file or `--trust`, and verifies the manifest before using its local corpus. Trust rotations need an authenticated operator rollout.

## Work still required

1. Separate the validators across independent hosts and administrative domains. Move validator and treasury signing to protected custody and transfer corpus governance to a reviewed multisig. Exercise backups, restore and quorum failover. This reduces a practical single-host and single-key risk immediately.
2. Extend hybrid TLS to the origin and privately routed operator paths. Verify certificate trust, the negotiated group and recovery for each hop. A versioned, authenticated hybrid peer transport or a reviewed hybrid tunnel is needed for validator-to-validator traffic.
3. Design hybrid wallet authorization and a user-controlled migration from existing secp256k1 accounts. A smart-account deployment can introduce hybrid authorization for opted-in funds. Existing Ethereum signatures and wallet compatibility require a coordinated migration. Include recovery, rotation, contract verification costs and the transition away from legacy spending authority. [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337)
4. Require hybrid authorization in QBFT itself through a coordinated future upgrade. Bind both keys to validator identity and to the same chain, message phase, height, round and digest. Review signature verification cost and wire size, quorum handling, evidence and full sync for both eras. Deploying hybrid-signed files does not change rule enforcement in the consensus client.
5. Have independent reviewers validate the Besu modifications, native issuance, smart accounts and cryptographic deployment. Rehearse preserving unsettled claims, bonds, accepted proof history and cumulative issuance across an engine migration. Test nonce-work energy at later difficulty tiers. The v3 parallel nonce search can become much more expensive as its target tightens.
