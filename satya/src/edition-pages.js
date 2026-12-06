import {Interface, keccak256, parseEther} from 'ethers';
import {formatEther,isAddress,registryCall,registryInterface,same,sha256,toQuantity,toSafeUrl,ZeroHash} from './chain.js';
import {
  collectiblesAbi,collectiblesRuntimeHash,discoverEdition,loadEditionManifest,marketAbi,marketRuntimeHash,prepareEditionTransaction,recoverEdition,
  sendWalletTransaction,viewCall,walletAccount,zeroFeeNetwork,
} from './edition.js';
import {loadOnChainNfts} from './onchain-catalog.js';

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

  function showMarket() {
    page('Yugala NFT Gallery & Market', 'Discover official heritage NFTs, community collectibles, and fixed-price trades in NILA.');
    verifiedView(content(), async (_, section) => {
      const marketAddress = config.market;
      const collectionAddress = config.collectibles;
      if (!isAddress(marketAddress) || !isAddress(collectionAddress)) throw new Error('The market contracts are unavailable.');
      const [marketCode, collectionCode] = await Promise.all([
        rpc('eth_getCode', [marketAddress, 'latest']), rpc('eth_getCode', [collectionAddress, 'latest']),
      ]);
      if (!same(keccak256(marketCode), marketRuntimeHash) || !same(keccak256(collectionCode), collectiblesRuntimeHash)) {
        throw new Error('The market contract fingerprints do not match.');
      }

      const {items} = await loadOnChainNfts(config, rpc);

      const toolbar = el('div', null, 'market-toolbar');
      const tabs = el('div', null, 'filter-tabs');
      const filters = [
        ['all', `All NFTs (${items.length})`],
        ['official', `Official Heritage (${items.filter((i) => i.category === 'heritage' || i.category === 'edition').length})`],
        ['sale', `For Sale (${items.filter((i) => Boolean(i.listing)).length})`],
        ['collectible', `Collectibles (${items.filter((i) => i.category === 'collectible').length})`],
      ];
      let activeFilter = 'all';
      const searchInput = el('input');
      searchInput.type = 'search';
      searchInput.placeholder = 'Search by title, owner, or token ID…';
      searchInput.style.maxWidth = '19rem';

      const gridHost = el('div');
      const tabButtons = new Map();

      function renderCards() {
        const query = searchInput.value.trim().toLowerCase();
        const visible = items.filter((item) => {
          if (activeFilter === 'official' && item.category !== 'heritage' && item.category !== 'edition') return false;
          if (activeFilter === 'sale' && !item.listing) return false;
          if (activeFilter === 'collectible' && item.category !== 'collectible') return false;
          if (query) {
            const hay = `${item.title} ${item.collectionLabel} ${item.owner} ${item.tokenId} ${item.contract}`.toLowerCase();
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
          badgeRow.append(el('span', item.collectionLabel, 'badge'));
          if (item.listing) badgeRow.append(el('span', `${formatEther(item.listing.price)} NILA`, 'badge sale'));
          card.append(badgeRow, el('h3', item.title));
          if (item.description) {
            const desc = item.description.length > 120 ? item.description.slice(0, 117) + '…' : item.description;
            card.append(el('p', desc, 'meta-line'));
          }
          const shortOwner = item.owner.slice(0, 8) + '…' + item.owner.slice(-4);
          const shortToken = item.tokenId.length > 14 ? item.tokenId.slice(0, 10) + '…' : item.tokenId;
          details(card, [
            ['Token ID', link(shortToken, item.tokenPath)],
            ['Owner', link(shortOwner, config.explorer + '/address/' + item.owner)],
            item.listing ? ['Sale price', formatEther(item.listing.price) + ' NILA'] : null,
          ]);
          const rowLinks = el('div', null, 'link-row');
          rowLinks.append(link('Inspect NFT', item.tokenPath));
          if (item.recordPath) rowLinks.append(link('Source / verify', config.explorer + item.recordPath));
          card.append(rowLinks);

          if (item.listing) {
            const actions = el('div', null, 'market-actions');
            const buy = el('button', 'Buy for ' + formatEther(item.listing.price) + ' NILA');
            const cancel = el('button', 'Cancel listing', 'secondary');
            actions.append(buy, cancel);
            card.append(actions);
            const output = status(card);
            buy.addEventListener('click', () => void run(buy, output, async () => {
              const wallet = await walletAccount(config);
              const hash = await sendWalletTransaction(config, rpc, wallet, {
                from: wallet.account, to: marketAddress,
                data: marketAbi.encodeFunctionData('buy', [item.listing.listingId]),
                value: toQuantity(item.listing.price), chainId: toQuantity(config.chainId),
              });
              output.replaceChildren('Purchase submitted. ', txLink(hash));
            }));
            cancel.addEventListener('click', () => void run(cancel, output, async () => {
              const wallet = await walletAccount(config, item.listing.seller);
              const hash = await sendWalletTransaction(config, rpc, wallet, {
                from: wallet.account, to: marketAddress,
                data: marketAbi.encodeFunctionData('cancel', [item.listing.listingId]),
                chainId: toQuantity(config.chainId),
              });
              output.replaceChildren('Cancellation submitted. ', txLink(hash));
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

      const sell = content('Sell or list an NFT');
      sell.id = 'sell';
      if (location.hash === '#sell') requestAnimationFrame(() => sell.scrollIntoView());
      const detectBtn = el('button', 'Find NFTs in my wallet', 'secondary');
      const ownedBox = el('div', null, 'wallet-owned-list');
      const form = el('form', null, 'edition-controls');
      const nft = field(form, 'ERC‑721 contract address', 'nft', 'text', true);
      const token = field(form, 'Token ID', 'token', 'text', true);
      const price = field(form, 'Price in NILA', 'price', 'text', true);
      price.inputMode = 'decimal';
      const approve = el('button', '1. Approve for sale', 'secondary');
      approve.type = 'button';
      const list = button(form, '2. List on Yugala Market');
      form.append(approve);
      sell.append(detectBtn, ownedBox, form);
      const saleStatus = status(sell);

      detectBtn.addEventListener('click', () => void run(detectBtn, saleStatus, async () => {
        const wallet = await walletAccount(config);
        const mine = items.filter((item) => same(item.owner, wallet.account));
        ownedBox.replaceChildren();
        if (!mine.length) {
          saleStatus.textContent = 'No minted NFTs found in the connected wallet.';
          return;
        }
        saleStatus.textContent = `Found ${mine.length} NFT(s) owned by your wallet. Click one to fill the listing form.`;
        for (const item of mine) {
          const pick = el('button', `${item.title} (#${item.tokenId.length > 8 ? item.tokenId.slice(0, 6) + '…' : item.tokenId})`, 'secondary');
          pick.type = 'button';
          pick.addEventListener('click', () => {
            nft.value = item.contract;
            token.value = item.tokenId;
            saleStatus.textContent = `Selected "${item.title}". Enter a price in NILA, approve, then list.`;
          });
          ownedBox.append(pick);
        }
      }));

      async function owned() {
        const address = nft.value.trim(), id = token.value.trim();
        if (!isAddress(address) || !tokenNumber(id)) throw new Error('Enter a valid ERC‑721 contract and token ID.');
        const wallet = await walletAccount(config);
        const [owner] = await viewCall(rpc, erc721, address, 'ownerOf', [id]);
        if (!same(wallet.account, owner)) throw new Error('Connect the wallet that currently owns this NFT.');
        return {address, id, wallet};
      }
      approve.addEventListener('click', () => void run(approve, saleStatus, async () => {
        const {address, id, wallet} = await owned();
        const hash = await sendWalletTransaction(config, rpc, wallet, {
          from: wallet.account, to: address,
          data: erc721.encodeFunctionData('approve', [marketAddress, id]), chainId: toQuantity(config.chainId),
        });
        saleStatus.replaceChildren('Approval submitted. Wait for confirmation, then click step 2. ', txLink(hash));
      }));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void run(list, saleStatus, async () => {
          const {address, id, wallet} = await owned();
          const amount = price.value.trim();
          if (!/^\d{1,28}(?:\.\d{1,18})?$/.test(amount) || parseEther(amount) <= 0n) {
            throw new Error('Enter a positive price with up to 18 decimals.');
          }
          const [[approved], [operator]] = await Promise.all([
            viewCall(rpc, erc721, address, 'getApproved', [id]),
            viewCall(rpc, erc721, address, 'isApprovedForAll', [wallet.account, marketAddress]),
          ]);
          if (!same(approved, marketAddress) && !operator) {
            throw new Error('Approve this token first (button 1) and wait for block confirmation.');
          }
          const hash = await sendWalletTransaction(config, rpc, wallet, {
            from: wallet.account, to: marketAddress,
            data: marketAbi.encodeFunctionData('list', [address, id, parseEther(amount)]), chainId: toQuantity(config.chainId),
          });
          saleStatus.replaceChildren('Listing submitted! ', txLink(hash));
        });
      });

      const create = content('Mint a collectible');
      create.id = 'mint';
      if (location.hash === '#mint') requestAnimationFrame(() => create.scrollIntoView());
      notice(create, 'Community collectibles: anyone may mint an ERC‑721 item here for the standard network fee. Official scripture and heritage certification remains restricted to the publisher wallet.');
      const mintForm = el('form', null, 'edition-controls');
      const name = field(mintForm, 'Title', 'mint-name', 'text', true);
      const summary = field(mintForm, 'Description', 'mint-description');
      const image = field(mintForm, 'Public image link (IPFS or HTTPS)', 'mint-image', 'text', true);
      const mint = button(mintForm, 'Review mint in wallet');
      create.append(mintForm);
      const mintStatus = status(create);
      mintForm.addEventListener('submit', (event) => {
        event.preventDefault();
        void run(mint, mintStatus, async () => {
          const title = name.value.trim(), description = summary.value.trim(), uri = image.value.trim();
          if (!title || !toSafeUrl(uri) || new TextEncoder().encode(title).length > 120
              || new TextEncoder().encode(description).length > 1200 || new TextEncoder().encode(uri).length > 700) {
            throw new Error('Use a short title, a short description, and a valid public image URL.');
          }
          const wallet = await walletAccount(config);
          const hash = await sendWalletTransaction(config, rpc, wallet, {
            from: wallet.account, to: collectionAddress,
            data: collectiblesAbi.encodeFunctionData('mint', [title, description, uri]), chainId: toQuantity(config.chainId),
          });
          mintStatus.replaceChildren('Mint submitted. ', txLink(hash));
          for (let i = 0; i < 15; i++) {
            await new Promise((resolve) => setTimeout(resolve, 2200));
            const receipt = await rpc('eth_getTransactionReceipt', [hash]);
            if (!receipt) continue;
            const log = receipt.logs.find((l) => same(l.address, collectionAddress)
              && same(l.topics[0], collectiblesAbi.getEvent('CollectibleMinted').topicHash));
            if (receipt.status !== '0x1' || !log) throw new Error('The NFT mint was not confirmed.');
            const id = collectiblesAbi.parseLog(log).args.tokenId;
            nft.value = collectionAddress;
            token.value = String(id);
            mintStatus.replaceChildren('NFT #' + id + ' minted. Listing form pre-filled above. ', txLink(hash));
            break;
          }
        });
      });

      const proceeds = content('Sale proceeds');
      const withdraw = el('button', 'Check and withdraw my proceeds');
      proceeds.append(withdraw);
      const withdrawal = status(proceeds);
      withdraw.addEventListener('click', () => void run(withdraw, withdrawal, async () => {
        const wallet = await walletAccount(config);
        const [balance] = await viewCall(rpc, marketAbi, marketAddress, 'proceeds', [wallet.account]);
        if (!balance) { withdrawal.textContent = 'No confirmed sale proceeds for this wallet.'; return; }
        withdrawal.textContent = 'Withdrawing ' + formatEther(balance) + ' NILA.';
        const hash = await sendWalletTransaction(config, rpc, wallet, {
          from: wallet.account, to: marketAddress,
          data: marketAbi.encodeFunctionData('withdraw'), chainId: toQuantity(config.chainId),
        });
        withdrawal.replaceChildren('Withdrawal submitted. ', txLink(hash));
      }));
    });
  }

  if (route==='market') showMarket();
  else showEdition();
}
