ARG BESU_IMAGE=hyperledger/besu@sha256:4fd2ba40f0d65917bcb3abd9af60673946f66dee2ecb1b87f7cdfa6a30fe458d
FROM ${BESU_IMAGE}
ARG PATCH_SHA
LABEL org.opencontainers.image.title="Besu 26.11.1 for KasturiChain" \
      org.opencontainers.image.revision="a243c656bc128ca65a733f9daaa0cd08151bc78c" \
      org.kasturi.qbft-rta.sha256="${PATCH_SHA}"
COPY config /tmp/sources/config
COPY ethereum /tmp/sources/ethereum
COPY consensus /tmp/sources/consensus
RUN mkdir /tmp/classes && \
    javac --release 25 -cp '/opt/besu/lib/*' -d /tmp/classes $(find /tmp/sources -name '*.java') && \
    jar --update --file /opt/besu/lib/besu-ethereum-core-26.11.1.jar \
        -C /tmp/classes org/hyperledger/besu/ethereum/mainnet && \
    jar --update --file /opt/besu/lib/besu-consensus-common-26.11.1.jar \
        -C /tmp/classes org/hyperledger/besu/consensus/common/bft && \
    jar --update --file /opt/besu/lib/besu-config-26.11.1.jar \
        -C /tmp/classes org/hyperledger/besu/config && \
    jar --update --file /opt/besu/lib/besu-consensus-qbft-26.11.1.jar \
        -C /tmp/classes org/hyperledger/besu/consensus/qbft && \
    rm -rf /tmp/classes /tmp/sources
