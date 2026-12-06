import {Interface, keccak256, parseEther} from 'ethers';
import {formatEther,isAddress,registryCall,registryInterface,same,sha256,toQuantity,toSafeUrl,ZeroHash} from './chain.js';
import {
  collectiblesAbi,collectiblesRuntimeHash,discoverEdition,loadEditionManifest,marketAbi,marketRuntimeHash,prepareEditionTransaction,recoverEdition,
  sendWalletTransaction,viewCall,walletAccount,zeroFeeNetwork,
} from './edition.js';
import {fetchMetadata, loadOnChainNfts, resolveContentUrl} from './onchain-catalog.js';

const erc721=new Interface([
  'function ownerOf(uint256) view returns (address)',
  'function getApproved(uint256) view returns (address)',
  'function isApprovedForAll(address,address) view returns (bool)',
  'function approve(address,uint256)',
]);
const tokenNumber=(value)=>/^\d{1,78}$/.test(value)&&BigInt(value)<2n**256n;

export function editionRoute(route, context) {
  const {config,rpc,el,link,page,content,notice,details,field,button,verifiedView,gitaRecord}=context;
  const txLink=(hash)=>link('View transaction in Satya',config.explorer+'/tx/'+hash);
  const status=(parent)=>{const line=el('p',null,'form-status');line.setAttribute('role','status');parent.append(line);return line;};
  function download(name,bytes,type) {
    const url=URL.createObjectURL(new Blob([bytes],{type}));
    const anchor=link('',url);
    anchor.download=name;
    anchor.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function run(control,line,action) {
    control.disabled=true;
    line.textContent='Checking…';
    return Promise.resolve().then(action).catch(error=>{
      line.textContent=error.message||'The action could not be completed.';
    }).finally(()=>{control.disabled=false;});
  }
  function cover(manifest) {
    const img=el('img',null,'edition-cover');
    img.src=manifest.coverUrl;
    img.alt='Yugala’s gold and navy Bhagavad Gītā cover';
    img.width=1024;img.height=1536;
    return img;
  }
  function linkedAsset(manifest) {
    const fig=el('figure',null,'edition-art');
    fig.append(cover(manifest),link('Original cover image',manifest.coverUrl));
    return fig;
  }
  function renderReader(section,result) {
    const copy=el('button','Download the on-chain Sanskrit text');
    copy.addEventListener('click',()=>download('bhagavad-gita.sanskrit.json',result.bytes,'application/json'));
    section.append(copy);
    const chapters=new Map();
    for (const verse of result.text.verses) {
      if (!chapters.has(verse.chapter)) {
        const chapter=el('details',null,'edition-chapter');
        chapter.append(el('summary','Chapter '+verse.chapter));
        chapters.set(verse.chapter,chapter);
        section.append(chapter);
      }
      const verseBlock=el('p',verse.text,'edition-verse');
      verseBlock.lang='sa-Deva';
      chapters.get(verse.chapter).append(el('p',verse.chapter+'.'+verse.verse,'edition-verse-number'),verseBlock);
    }
  }
  async function publisherControls(section,manifest) {
    if (!await zeroFeeNetwork(rpc)) {
      notice(section,'Publication will open once the network fee is zero.');
      return;
    }
    const publish=el('button','Publish the Sanskrit text and mint its cover');
    section.append(publish);
    const message=status(section);
    publish.addEventListener('click',()=>{
      void run(publish,message,async()=>{
        const tx=await prepareEditionTransaction(config,rpc,manifest);
        const wallet=await walletAccount(config,config.publisher);
        const hash=await sendWalletTransaction(config,rpc,wallet,tx);
        message.replaceChildren('Submitted to KasturiChain. ',txLink(hash),' · ',link('Check the edition after confirmation','/verify?edition=gita'));
      });
    });
  }
  function showEdition() {
    const verification=route==='verify';
    page(verification?'Verify the Sanskrit edition':'Śrīmad Bhagavad Gītā',
      verification?'Recover the text from KasturiChain and check its fingerprint.':'The Sanskrit text of 701 ślokas and its official Yugala cover.');
    verifiedView(content(),async (identity,section)=>{
      const manifest=await loadEditionManifest();
      const edition=await discoverEdition(config,rpc,manifest,identity.head);
      const summary=el('div',null,'edition-summary');
      summary.append(linkedAsset(manifest));
      const copy=el('div');
      copy.append(el('h2',manifest.title));
      details(copy,[['Source SHA-256',manifest.sourceDigest],['Cover SHA-256',manifest.coverDigest],
        ['Cover token metadata',link('IPFS metadata','https://ipfs.io/ipfs/'+manifest.metadataUri.slice(7))],
        ['Cover image CID',manifest.coverUri.slice(7)]]);
      summary.append(copy);
      section.append(summary);
      if (!edition) {
        notice(copy,'Awaiting the authorized publisher’s signature.');
        if (!verification) await publisherControls(copy,manifest);
        else copy.append(link('Open publication workflow','/gita'));
        return;
      }
      details(copy,[['Edition and cover contract',link(edition.address,'/address/'+edition.address)],
        ['Publication transaction',txLink(edition.hash)],['Cover token ID','1'],['Marketplace',link(edition.market,'/market')]]);
      const [original, inRegistry]=await Promise.all([
        recoverEdition(rpc,manifest,edition),
        gitaRecord ? registryCall(config,rpc,'getRecord',[gitaRecord]).then(()=>true,()=>false) : Promise.resolve(true),
      ]);
      notice(copy,'The Sanskrit text was recovered from KasturiChain and matches its published SHA-256.');
      const actions=el('div');
      actions.style.cssText='display:flex;flex-wrap:wrap;gap:.55rem;align-items:center;margin-top:.55rem';
      const checkCover=el('button','Verify original cover bytes');
      actions.append(checkCover);
      copy.append(actions);
      const artStatus=status(copy);
      if (!inRegistry) {
        const anchor=el('button','Index in Heritage Registry contract (0 NILA)');
        anchor.className='secondary';
        anchor.style.margin='0';
        actions.append(anchor);
        anchor.addEventListener('click',()=>{
          void run(anchor,artStatus,async()=>{
            if (!await zeroFeeNetwork(rpc)) throw new Error('Scripture publication is available only when the network fee is zero.');
            const wallet=await walletAccount(config,config.publisher);
            const contentUri=new URL('/editions/bhagavad-gita.sanskrit.json',config.explorer).href;
            const data=registryInterface.encodeFunctionData('publish',
              [0,manifest.sourceDigest,ZeroHash,ZeroHash,manifest.title,contentUri,'',false]);
            const hash=await sendWalletTransaction(config,rpc,wallet,{
              from:config.publisher,to:config.registry,data,chainId:toQuantity(config.chainId),gasPrice:'0x0',
            });
            artStatus.replaceChildren('Submitted to Heritage Registry. ',txLink(hash));
          });
        });
      }
      checkCover.addEventListener('click',()=>{
        void run(checkCover,artStatus,async()=>{
          const response=await fetch(manifest.coverUrl,{signal:AbortSignal.timeout(12000)});
          if (!response.ok||!same(await sha256(await response.arrayBuffer()),manifest.coverDigest)) throw new Error('The cover bytes do not match the on-chain digest.');
          artStatus.textContent='The cover bytes match the on-chain SHA-256.';
        });
      });
      const reader=content('Sanskrit text from KasturiChain');
      renderReader(reader,original);
    });
  }

  async function showMarket() {
    page('Satya NFT Gallery & Market · Mantra', 'Atomic post-quantum Satya NFT trading settled directly in native NILA via Dhana Wallet (Ed25519 + ML-DSA-65).');
    const section = content();
    const api = '/mantra-api/v1';
    const mantraRead = async (path) => {
      const res = await fetch(api + path, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    };

    try {
      const [marketData, recData] = await Promise.all([
        mantraRead('/market'),
        mantraRead('/satya/records').catch(() => ({ records: [] })),
      ]);

      const recordsById = new Map((recData.records || []).map((r) => [r.id, r]));
      const listingsByToken = new Map(marketData.listings || []);
      const rawNfts = marketData.nfts || [];

      const items = await Promise.all(rawNfts.map(async ([tokenId, nft]) => {
        const rec = recordsById.get(nft.recordId) || null;
        const meta = nft.tokenUri ? await fetchMetadata(nft.tokenUri).catch(() => null) : null;
        const listing = listingsByToken.get(tokenId) || null;
        const title = meta?.name || rec?.title || `Satya NFT #${tokenId.slice(0, 12)}…`;
        const imageUrl = meta?.image ? resolveContentUrl(meta.image) : '';
        return {
          tokenId,
          owner: nft.owner || nft.legacyOwner || '',
          pendingLegacy: !nft.owner && Boolean(nft.legacyOwner),
          recordId: nft.recordId,
          nativeEditionId: rec?.nativeEditionId || null,
          title,
          description: meta?.description || '',
          imageUrl,
          listing,
        };
      }));

      if (marketData.version !== '4') {
        notice(section, `Mantra node protocol is currently v${marketData.version}. Atomic NFT listings activate automatically at Mantra v4.`);
      }
      if (!window.dhana?.submitOperation) {
        const walNotice = el('p', 'Install or unlock Dhana Wallet v1.1.0+ to list, buy, or cancel Satya NFTs with Ed25519 + ML-DSA-65 · ', 'notice');
        walNotice.append(link('Open Dhana Wallet (/wallet)', '/wallet'));
        section.append(walNotice);
      }

      const requireDhana = async () => {
        if (!window.dhana?.submitOperation) {
          throw new Error('Install or update Dhana Wallet (/wallet) to v1.1.0+ and reload this page.');
        }
        return window.dhana.connect();
      };

      const toolbar = el('div', null, 'market-toolbar');
      const tabs = el('div', null, 'filter-tabs');
      const filters = [
        ['all', `All NFTs (${items.length})`],
        ['sale', `For Sale (${items.filter((i) => Boolean(i.listing)).length})`],
        ['editions', `Full Scriptures (${items.filter((i) => Boolean(i.nativeEditionId)).length})`],
      ];
      let activeFilter = 'all';
      const searchInput = el('input');
      searchInput.type = 'search';
      searchInput.placeholder = 'Search title, निल१… owner, or token ID…';
      searchInput.style.maxWidth = '19rem';

      const gridHost = el('div');
      const tabButtons = new Map();

      function renderCards() {
        const query = searchInput.value.trim().toLowerCase();
        const visible = items.filter((item) => {
          if (activeFilter === 'sale' && !item.listing) return false;
          if (activeFilter === 'editions' && !item.nativeEditionId) return false;
          if (query) {
            const hay = `${item.title} ${item.owner} ${item.tokenId} ${item.recordId}`.toLowerCase();
            if (!hay.includes(query)) return false;
          }
          return true;
        });

        gridHost.replaceChildren();
        if (!visible.length) {
          notice(gridHost, 'No NFTs match the current filter.');
          return;
        }
        const cardGrid = el('div', null, 'market-grid');
        for (const item of visible) {
          const card = el('article', null, 'market-card');
          if (item.imageUrl) {
            const picture = el('img', null, 'edition-cover');
            picture.src = item.imageUrl;
            picture.alt = item.title;
            picture.loading = 'lazy';
            card.append(picture);
          }
          const badgeRow = el('div');
          badgeRow.append(el('span', item.nativeEditionId ? 'Mantra Scripture NFT' : 'Satya Heritage NFT', 'badge nft'));
          if (item.listing) badgeRow.append(el('span', `${formatEther(item.listing.price)} NILA`, 'badge sale'));
          card.append(badgeRow, el('h3', item.title));
          if (item.description) {
            const desc = item.description.length > 120 ? item.description.slice(0, 117) + '…' : item.description;
            card.append(el('p', desc, 'meta-line'));
          }
          const shortOwner = item.owner ? (item.owner.slice(0, 12) + '…' + item.owner.slice(-6)) : 'Unclaimed';
          const shortToken = item.tokenId.length > 14 ? item.tokenId.slice(0, 10) + '…' : item.tokenId;
          const ownerNode = item.owner.startsWith('निल१')
            ? link(shortOwner, '/mantra?q=' + encodeURIComponent(item.owner))
            : `${shortOwner} (legacy pending)`;
          details(card, [
            ['Token ID', shortToken],
            ['Owner', ownerNode],
            item.listing ? ['Sale price', formatEther(item.listing.price) + ' NILA'] : null,
          ]);
          const rowLinks = el('div', null, 'link-row');
          if (item.nativeEditionId) {
            rowLinks.append(link('Read UTF-8 on Mantra', api + '/editions/' + item.nativeEditionId + '/text'));
          }
          if (rowLinks.childNodes.length) card.append(rowLinks);

          if (item.listing) {
            const actions = el('div', null, 'market-actions');
            const buy = el('button', 'Buy for ' + formatEther(item.listing.price) + ' NILA');
            const cancel = el('button', 'Cancel listing', 'secondary');
            actions.append(buy, cancel);
            card.append(actions);
            const output = status(card);
            buy.addEventListener('click', () => void run(buy, output, async () => {
              const wallet = await requireDhana();
              if (wallet.address === item.listing.seller) {
                throw new Error('You already own this listed NFT.');
              }
              output.textContent = 'Approve atomic purchase in Dhana Wallet…';
              const receipt = await window.dhana.submitOperation({
                kind: 'nft-buy',
                tokenId: item.tokenId,
                maxPrice: item.listing.price,
              });
              output.replaceChildren(`Purchased & settled at Mantra block #${receipt.height}! `, link('Refresh Market', '/market'));
            }));
            cancel.addEventListener('click', () => void run(cancel, output, async () => {
              const wallet = await requireDhana();
              if (wallet.address !== item.listing.seller) {
                throw new Error('Connect the seller निल१ wallet to cancel this listing.');
              }
              output.textContent = 'Approve cancellation in Dhana Wallet…';
              const receipt = await window.dhana.submitOperation({
                kind: 'nft-cancel',
                tokenId: item.tokenId,
              });
              output.replaceChildren(`Listing canceled at block #${receipt.height}! `, link('Refresh Market', '/market'));
            }));
          }
          cardGrid.append(card);
        }
        gridHost.append(cardGrid);
      }

      for (const [key, label] of filters) {
        const btn = el('button', label);
        btn.type = 'button';
        btn.setAttribute('aria-pressed', String(key === activeFilter));
        btn.addEventListener('click', () => {
          activeFilter = key;
          for (const [k, node] of tabButtons) node.setAttribute('aria-pressed', String(k === activeFilter));
          renderCards();
        });
        tabButtons.set(key, btn);
        tabs.append(btn);
      }
      searchInput.addEventListener('input', renderCards);
      toolbar.append(tabs, searchInput);
      section.append(toolbar, gridHost);
      renderCards();

      const sell = content('List a Satya NFT for Sale (Mantra v4)');
      sell.id = 'sell';
      if (location.hash === '#sell') requestAnimationFrame(() => sell.scrollIntoView());
      notice(sell, 'Direct instant settlement: when a buyer pays in NILA, proceeds go straight into your निल१ balance inside the same atomic transaction (no withdrawal step required).');
      const detectBtn = el('button', 'Find Satya NFTs in my Dhana Wallet', 'secondary');
      const ownedBox = el('div', null, 'wallet-owned-list');
      const form = el('form', null, 'edition-controls');
      const token = field(form, 'Satya NFT Token ID', 'token', 'text', true);
      const price = field(form, 'Sale Price (NILA)', 'price', 'text', true);
      price.inputMode = 'decimal';
      const listBtn = button(form, 'Sign & List with Dhana Wallet');
      sell.append(detectBtn, ownedBox, form);
      const saleStatus = status(sell);

      detectBtn.addEventListener('click', () => void run(detectBtn, saleStatus, async () => {
        const wallet = await requireDhana();
        const mine = items.filter((item) => item.owner === wallet.address);
        ownedBox.replaceChildren();
        if (!mine.length) {
          saleStatus.textContent = `No Satya NFTs owned by ${wallet.address.slice(0, 14)}…`;
          return;
        }
        saleStatus.textContent = `Found ${mine.length} NFT(s) in your Dhana Wallet. Click one to select:`;
        for (const item of mine) {
          const pick = el('button', `${item.title} (#${item.tokenId.slice(0, 8)}…)`, 'secondary');
          pick.type = 'button';
          pick.addEventListener('click', () => {
            token.value = item.tokenId;
            saleStatus.textContent = `Selected "${item.title}". Enter a price in NILA and click List.`;
          });
          ownedBox.append(pick);
        }
      }));

      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void run(listBtn, saleStatus, async () => {
          const id = token.value.trim();
          const amount = price.value.trim();
          if (!id || !/^\d{1,28}(?:\.\d{1,18})?$/.test(amount) || parseEther(amount) <= 0n) {
            throw new Error('Enter a valid Token ID and a positive price in NILA.');
          }
          const wallet = await requireDhana();
          const target = items.find((i) => i.tokenId === id);
          if (target && target.owner !== wallet.address) {
            throw new Error('Your connected निल१ wallet does not own this Token ID.');
          }
          saleStatus.textContent = 'Approve listing signature in Dhana Wallet…';
          const receipt = await window.dhana.submitOperation({
            kind: 'nft-list',
            tokenId: id,
            price: parseEther(amount).toString(),
          });
          saleStatus.replaceChildren(`Listed on Mantra v4 at block #${receipt.height}! `, link('Refresh Market', '/market'));
        });
      });
    } catch (error) {
      notice(section, error.message || 'Could not reach Mantra v4 Market.', true);
    }
  }

  if (route==='market') showMarket();
  else showEdition();
}
