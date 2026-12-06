// SPDX-License-Identifier: Apache-2.0
package org.hyperledger.besu.consensus.qbft;

import org.hyperledger.besu.datatypes.Address;
import org.hyperledger.besu.datatypes.Hash;
import org.hyperledger.besu.datatypes.Wei;
import org.hyperledger.besu.ethereum.core.BlockHeader;
import org.hyperledger.besu.ethereum.core.ProcessableBlockHeader;
import org.hyperledger.besu.ethereum.mainnet.BlockRewardProcessor;
import org.hyperledger.besu.evm.account.Account;
import org.hyperledger.besu.evm.account.MutableAccount;
import org.hyperledger.besu.evm.worldstate.WorldUpdater;
import org.hyperledger.besu.plugin.services.worldstate.MutableWorldState;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.regex.Pattern;

import org.apache.tuweni.bytes.Bytes;
import org.apache.tuweni.units.bigints.UInt256;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Fulfills payable NILA claims recorded by the pinned engine during this block. */
final class RtaClaimRewardProcessor implements BlockRewardProcessor {
  private static final Logger LOG = LoggerFactory.getLogger(RtaClaimRewardProcessor.class);
  private static final Pattern ADDRESS_FORMAT = Pattern.compile("0x[0-9a-fA-F]{40}");
  private static final Pattern HASH_FORMAT = Pattern.compile("0x[0-9a-fA-F]{64}");
  private static final UInt256 CAP = UInt256.valueOf(Wei.fromEth(20_000_000).toBigInteger());
  private static final UInt256 REQUESTED = storageSlot("kasturichain.rta.mint.requested.v1");
  private static final UInt256 FULFILLED = storageSlot("kasturichain.rta.mint.fulfilled.v1");

  private static UInt256 storageSlot(final String name) {
    return UInt256.fromBytes(Hash.hash(Bytes.wrap(name.getBytes(StandardCharsets.UTF_8))).getBytes());
  }

  private final Address engine;
  private final Hash engineCodeHash;

  RtaClaimRewardProcessor(final String address, final String codeHash) {
    if (!ADDRESS_FORMAT.matcher(address).matches() || !HASH_FORMAT.matcher(codeHash).matches()) {
      throw new IllegalArgumentException("Invalid Rta issuance engine address or code hash");
    }
    this.engine = Address.fromHexString(address);
    this.engineCodeHash = Hash.fromHexString(codeHash);
    if (engine.equals(Address.ZERO) || engineCodeHash.equals(Hash.EMPTY) ||
        engineCodeHash.equals(Hash.hash(Bytes.EMPTY))) {
      throw new IllegalArgumentException("Rta issuance requires a deployed engine");
    }
  }

  @Override
  public boolean rewardBeneficiaries(
      final MutableWorldState worldState,
      final ProcessableBlockHeader header,
      final List<BlockHeader> ommers,
      final Address miningBeneficiary) {
    if (!ommers.isEmpty()) return false;
    final WorldUpdater root = worldState.updater();
    final Account account = root.get(engine);
    if (account == null || !engineCodeHash.equals(account.getCodeHash())) {
      LOG.error("Rta issuance engine code hash mismatch at block {}", header.getNumber());
      return false;
    }
    final UInt256 requested = account.getStorageValue(REQUESTED);
    final UInt256 fulfilled = account.getStorageValue(FULFILLED);
    if (requested.compareTo(CAP) > 0 || fulfilled.compareTo(requested) > 0) {
      LOG.error("Invalid Rta issuance counters at block {}", header.getNumber());
      return false;
    }
    if (requested.equals(fulfilled)) return true;

    final MutableAccount mutable = root.getAccount(engine);
    mutable.incrementBalance(Wei.of(requested.subtract(fulfilled).toBigInteger()));
    mutable.setStorageValue(FULFILLED, requested);
    root.commit();
    return true;
  }

  @Override
  public Wei getBlockReward() {
    return Wei.ZERO;
  }

  @Override
  public Wei getCoinbaseReward(final int numberOfOmmers) {
    return Wei.ZERO;
  }

  @Override
  public Wei getOmmerReward(final long blockNumber, final long ommerBlockNumber) {
    return Wei.ZERO;
  }
}
