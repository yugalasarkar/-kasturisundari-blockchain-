# Dhana Wallet · Chrome Web Store / Edge / Firefox Submission Guide

## 1. Ready Archives (`satya-kasturi/public/downloads/`)
- **Chrome Web Store & Microsoft Edge Add-ons:** `/home/radhar/Downloads/kali/satya-kasturi/public/downloads/dhana-wallet-extension.zip` (`1.0.4`, clean MV3)
- **Mozilla Firefox Add-ons (AMO):** `/home/radhar/Downloads/kali/satya-kasturi/public/downloads/dhana-wallet-firefox.zip` (`1.0.4`, includes `browser_specific_settings.gecko`)

## 2. Store Metadata Fields
- **Title:** `Dhana Wallet · धना (KasturiChain)`
- **Summary (<=132 chars):** `Post-quantum hybrid wallet (Ed25519 + ML-DSA-65) for KasturiChain Mantra v3: NILA, Satya NFTs, Proof of Rta & Legacy 0x Claim.`
- **Category:** `Tools` / `Productivity`
- **Homepage URL:** `https://satya.yugala.org/wallet`
- **Privacy Policy URL:** `https://satya.yugala.org/wallet/privacy`

## 3. Permission Justifications (Chrome Web Store Privacy Tab)
- **Single Purpose Description:**
  `Client-side post-quantum cryptocurrency & Satya heritage NFT wallet for the KasturiChain Mantra v3 blockchain (NILA coin, Satya NFTs, and Proof of Rta staking).`
- **`storage` Justification:**
  `Stores the user's AES-256-GCM encrypted keystore (key.json), active public account address, custom RPC URL preference, and RAM-only session unlock state locally in chrome.storage.`
- **`activeTab` & Host Permissions (`https://satya.yugala.org/*`, `https://book.yugala.org/*`, `yugala.org`):**
  `Allows the extension to expose the read-only window.dhana provider on Yugala/Satya dApps and query/broadcast signed transactions to the user's configured KasturiChain Mantra v3 API endpoint.`
- **Data Usage Certification:**
  Check **"I do not collect user data"** (keys, passphrases, and private keys stay exclusively in memory / local encrypted storage and are never transmitted).

## 4. Visual Assets (`store-assets/`)
- `icon-128.png` (`128x128`)
- `screenshot-1280x800.png` (`1280x800` Chrome Web Store Screenshot)
- `promo-440x280.png` (`440x280` Small Promo Tile)
