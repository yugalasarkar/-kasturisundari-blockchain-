import {Interface, keccak256, parseEther} from 'ethers';
import {formatEther,isAddress,registryCall,registryInterface,same,sha256,toQuantity,toSafeUrl,ZeroHash} from './chain.js';
import {
  collectiblesAbi,collectiblesRuntimeHash,discoverEdition,editionAbi,loadEditionManifest,marketAbi,marketRuntimeHash,prepareEditionTransaction,recoverEdition,
  sendWalletTransaction,viewCall,walletAccount,zeroFeeNetwork,
} from './edition.js';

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
    page('Yugala NFT Market','Browse ERC‑721 collectibles and trade in NILA from your wallet.');
    verifiedView(content(),async (identity,section)=>{
      const manifest=await loadEditionManifest();
      const edition=await discoverEdition(config,rpc,manifest,identity.head);
      const marketAddress=config.market;
      const collectionAddress=config.collectibles;
      if (!isAddress(marketAddress)||!isAddress(collectionAddress)) throw new Error('The market contracts are unavailable.');
      const [marketCode,collectionCode]=await Promise.all([
        rpc('eth_getCode',[marketAddress,'latest']),rpc('eth_getCode',[collectionAddress,'latest']),
      ]);
      if (!same(keccak256(marketCode),marketRuntimeHash)||!same(keccak256(collectionCode),collectiblesRuntimeHash)) {
        throw new Error('The market contract fingerprints do not match.');
      }
      const featured=el('div',null,'edition-summary market-feature');
      featured.append(linkedAsset(manifest));
      const caption=el('div');
      caption.append(el('h2','Bhagavad Gītā · Yugala archival cover'),
        link('View the Sanskrit edition and its cover',config.explorer+'/gita'));
      featured.append(caption);
      section.append(featured);
      if (!edition) notice(caption,'The official cover is awaiting the publisher’s signature.');
      const listings=content('Listings');
      const filters=el('form',null,'lookup');
      const collection=field(filters,'Filter by collection address','collection','search');
      collection.value=new URLSearchParams(location.search).get('collection')||'';
      button(filters,'Apply filter');
      listings.append(filters);
      if (collection.value&&!isAddress(collection.value)) return notice(listings,'Enter a full EVM contract address.',true);
      if (collection.value) listings.append(link('Clear filter','/market'));
      const q=new URLSearchParams(location.search).get('before');
      const [count]=await viewCall(rpc,marketAbi,marketAddress,'listingCount');
      const end=q&&tokenNumber(q)&&BigInt(q)<count ? BigInt(q) : count;
      const ids=[];
      const first=end>=12n?end-11n:1n;
      for (let i=end;i>=first;i--) ids.push(i);
      const result=await Promise.all(ids.map(async (id)=>({id,row:await viewCall(rpc,marketAbi,marketAddress,'listings',[id])})));
      const cardGrid=el('div',null,'market-grid');
      for (const {id,row:[nft,token,seller,price,state]} of result) {
        if (state!==1n||(collection.value&&!same(nft,collection.value))) continue;
        const current=await viewCall(rpc,erc721,nft,'ownerOf',[token]).catch(()=>[]);
        if (!same(current[0],seller)) continue;
        const approvals=await Promise.all([viewCall(rpc,erc721,nft,'getApproved',[token]),
          viewCall(rpc,erc721,nft,'isApprovedForAll',[seller,marketAddress])]).catch(()=>[[],[]]);
        if (!same(approvals[0][0],marketAddress)&&approvals[1][0]!==true) continue;
        const card=el('article',null,'market-card');
        let name='ERC‑721 token #'+token;
        if (edition&&same(nft,edition.address)&&token===1n) {
          card.append(cover(manifest));
          name='Bhagavad Gītā cover';
        } else if (same(nft,collectionAddress)) {
          const [title,,image]=await viewCall(rpc,collectiblesAbi,nft,'collectibles',[token]);
          name=title;
          const preview=toSafeUrl(image);
          if (preview) {
            const picture=el('img',null,'market-thumbnail');
            picture.src=preview;picture.alt=title;picture.loading='lazy';picture.referrerPolicy='no-referrer';
            card.append(picture);
          }
        }
        card.append(el('h3',name));
        details(card,[['Collection',link(nft,'/address/'+nft)],['Seller',link(seller,'/address/'+seller)],['Price',formatEther(price)+' NILA']]);
        const buy=el('button','Buy for '+formatEther(price)+' NILA');
        const cancel=el('button','Cancel my listing');
        cancel.className='secondary';
        card.append(buy,cancel);
        const output=status(card);
        buy.addEventListener('click',()=>void run(buy,output,async()=>{
          const wallet=await walletAccount(config);
          const hash=await sendWalletTransaction(config,rpc,wallet,{from:wallet.account,to:marketAddress,
            data:marketAbi.encodeFunctionData('buy',[id]),value:toQuantity(price),chainId:toQuantity(config.chainId)});
          output.replaceChildren('Purchase submitted. ',txLink(hash));
        }));
        cancel.addEventListener('click',()=>void run(cancel,output,async()=>{
          const wallet=await walletAccount(config,seller);
          const hash=await sendWalletTransaction(config,rpc,wallet,{from:wallet.account,to:marketAddress,
            data:marketAbi.encodeFunctionData('cancel',[id]),chainId:toQuantity(config.chainId)});
          output.replaceChildren('Cancellation submitted. ',txLink(hash));
        }));
        cardGrid.append(card);
      }
      if (cardGrid.childElementCount) listings.append(cardGrid);
      else notice(listings,'No live listings on this page.');
      if (first>1n) {
        const params=new URLSearchParams(location.search);
        params.set('before',String(first-1n));
        listings.append(link('Older listings','/market?'+params));
      }
      const sell=content('List an NFT');
      const form=el('form',null,'edition-controls');
      const nft=field(form,'ERC‑721 contract address','nft','text',true);
      const token=field(form,'Token ID','token','text',true);
      const price=field(form,'Price in NILA','price','text',true);
      price.inputMode='decimal';
      const choose=el('button',edition?'Use the Bhagavad Gītā cover':'Use Yugala Collectibles');
      choose.type='button';choose.className='secondary';
      choose.addEventListener('click',()=>{nft.value=edition?.address||collectionAddress;token.value=edition?'1':'';});
      const list=button(form,'Review listing in wallet');
      const approve=el('button','Approve this token for sale');
      approve.type='button';approve.className='secondary';
      form.append(approve);
      sell.append(choose,form);
      const saleStatus=status(sell);
      async function owned() {
        const address=nft.value.trim(),id=token.value.trim();
        if (!isAddress(address)||!tokenNumber(id)) throw new Error('Enter a valid ERC‑721 contract and token ID.');
        const wallet=await walletAccount(config);
        const [owner]=await viewCall(rpc,erc721,address,'ownerOf',[id]);
        if (!same(wallet.account,owner)) throw new Error('Connect the wallet that currently owns this NFT.');
        return {address,id,wallet};
      }
      approve.addEventListener('click',()=>void run(approve,saleStatus,async()=>{
        const {address,id,wallet}=await owned();
        const hash=await sendWalletTransaction(config,rpc,wallet,{from:wallet.account,to:address,
          data:erc721.encodeFunctionData('approve',[marketAddress,id]),chainId:toQuantity(config.chainId)});
        saleStatus.replaceChildren('Token approval submitted. List the token after confirmation. ',txLink(hash));
      }));
      form.addEventListener('submit',(event)=>{
        event.preventDefault();
        void run(list,saleStatus,async()=>{
          const {address,id,wallet}=await owned();
          const amount=price.value.trim();
          if (!/^\d{1,28}(?:\.\d{1,18})?$/.test(amount)||parseEther(amount)<=0n) throw new Error('Enter a positive price with up to 18 decimals.');
          const [[approved],[operator]]=await Promise.all([
            viewCall(rpc,erc721,address,'getApproved',[id]),viewCall(rpc,erc721,address,'isApprovedForAll',[wallet.account,marketAddress]),
          ]);
          if (!same(approved,marketAddress)&&!operator) throw new Error('Approve this token and wait for confirmation before listing.');
          const hash=await sendWalletTransaction(config,rpc,wallet,{from:wallet.account,to:marketAddress,
            data:marketAbi.encodeFunctionData('list',[address,id,parseEther(amount)]),chainId:toQuantity(config.chainId)});
          saleStatus.replaceChildren('Listing submitted. ',txLink(hash));
        });
      });
      const create=content('Mint a collectible');
      create.id='mint';
      if (location.hash==='#mint') requestAnimationFrame(()=>create.scrollIntoView());
      notice(create,'Community collectibles: anyone may mint an ERC‑721 item here for the standard network fee. Official scripture and heritage certification remains restricted to the publisher wallet.');
      const mintForm=el('form',null,'edition-controls');
      const name=field(mintForm,'Title','mint-name','text',true);
      const summary=field(mintForm,'Description','mint-description');
      const image=field(mintForm,'Public image link (IPFS or HTTPS)','mint-image','text',true);
      const mint=button(mintForm,'Review mint in wallet');
      create.append(mintForm);
      const mintStatus=status(create);
      mintForm.addEventListener('submit',(event)=>{
        event.preventDefault();
        void run(mint,mintStatus,async()=>{
          const title=name.value.trim(),description=summary.value.trim(),uri=image.value.trim();
          if (!title||!toSafeUrl(uri)||new TextEncoder().encode(title).length>120
              ||new TextEncoder().encode(description).length>1200||new TextEncoder().encode(uri).length>700) {
            throw new Error('Use a short title, a short description, and a valid public image URL.');
          }
          const wallet=await walletAccount(config);
          const hash=await sendWalletTransaction(config,rpc,wallet,{from:wallet.account,to:collectionAddress,
            data:collectiblesAbi.encodeFunctionData('mint',[title,description,uri]),chainId:toQuantity(config.chainId)});
          mintStatus.replaceChildren('Mint submitted. ',txLink(hash));
          for (let i=0;i<15;i++) {
            await new Promise((resolve)=>setTimeout(resolve,2200));
            const receipt=await rpc('eth_getTransactionReceipt',[hash]);
            if (!receipt) continue;
            const log=receipt.logs.find(log=>same(log.address,collectionAddress)&&same(log.topics[0],collectiblesAbi.getEvent('CollectibleMinted').topicHash));
            if (receipt.status!=='0x1'||!log) throw new Error('The NFT mint was not confirmed.');
            const id=collectiblesAbi.parseLog(log).args.tokenId;
            nft.value=collectionAddress;
            token.value=String(id);
            mintStatus.replaceChildren('NFT #'+id+' minted. The listing form is filled in. ',txLink(hash));
            break;
          }
        });
      });
      const proceeds=content('Sale proceeds');
      const withdraw=el('button','Check and withdraw my proceeds');
      proceeds.append(withdraw);
      const withdrawal=status(proceeds);
      withdraw.addEventListener('click',()=>void run(withdraw,withdrawal,async()=>{
        const wallet=await walletAccount(config);
        const [balance]=await viewCall(rpc,marketAbi,marketAddress,'proceeds',[wallet.account]);
        if (!balance) {withdrawal.textContent='No confirmed sale proceeds for this wallet.';return;}
        withdrawal.textContent='Withdrawing '+formatEther(balance)+' NILA.';
        const hash=await sendWalletTransaction(config,rpc,wallet,{from:wallet.account,to:marketAddress,
          data:marketAbi.encodeFunctionData('withdraw'),chainId:toQuantity(config.chainId)});
        withdrawal.replaceChildren('Withdrawal submitted. ',txLink(hash));
      }));
    });
  }

  if (route==='market') showMarket();
  else showEdition();
}
