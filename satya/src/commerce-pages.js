import QRCode from 'qrcode';
import {Interface} from 'ethers';
import {formatVrTimestamp} from './vrTime.js';
import {addOrSwitch, client, isAddress, isHash, same, toQuantity} from './chain.js';
import './commerce.css';

const base = '/api/commerce';
const checkout = new Interface(['function pay(bytes32 nonce,address recipient,uint256 amount,uint64 expiresAt) payable']);
const labels = {
  en: {
    title:'NILA Checkout', subtitle:'Create a payment link, scan a QR, or pay directly from your KasturiChain wallet.',
    invoice:'Create payment link', recipient:'Recipient wallet', amount:'Amount in NILA', description:'Payment description (optional)', expiry:'Expires in (minutes)',
    network:'Network', create:'Create invoice', loading:'Checking with KasturiChain…', pay:'Review payment in wallet', copy:'Copy payment link',
    paid:'Payment confirmed on KasturiChain', pending:'Awaiting payment', expired:'Invoice expired', refresh:'Check payment',
    button:'Copy payment button HTML', share:'Share on WhatsApp', new:'Create another invoice', wallet:'Use my wallet address',
    terms:'Invoice details', expiresAt:'Expires at', invoiceId:'Invoice ID', transaction:'Transaction', block:'Block', payer:'Payer',
  },
  hi: {
    title:'NILA भुगतान', subtitle:'भुगतान लिंक बनाएँ, QR स्कैन करें या अपने KasturiChain वॉलेट से भुगतान करें।',
    invoice:'भुगतान लिंक बनाएँ', recipient:'प्राप्तकर्ता का वॉलेट', amount:'NILA में राशि', description:'भुगतान का विवरण (वैकल्पिक)', expiry:'समाप्ति तक समय (मिनट)',
    network:'नेटवर्क', create:'चालान बनाएँ', loading:'KasturiChain पर जाँच जारी है…', pay:'वॉलेट में भुगतान की समीक्षा करें', copy:'भुगतान लिंक कॉपी करें',
    paid:'KasturiChain पर भुगतान की पुष्टि हुई', pending:'भुगतान की प्रतीक्षा है', expired:'चालान की समय सीमा समाप्त हुई', refresh:'भुगतान की जाँच करें',
    button:'भुगतान बटन का HTML कॉपी करें', share:'WhatsApp पर भेजें', new:'दूसरा चालान बनाएँ', wallet:'मेरे वॉलेट का पता इस्तेमाल करें',
    terms:'चालान का विवरण', expiresAt:'समाप्ति का समय', invoiceId:'चालान आईडी', transaction:'लेन-देन', block:'ब्लॉक', payer:'भुगतानकर्ता',
  },
};

async function api(path, payload, allowed = [], headers = {}) {
  const response = await fetch(base + path, {
    ...(payload === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)}),
    cache:'no-store', signal:AbortSignal.timeout(29000),
  });
  const body = await response.json();
  if (!response.ok && !allowed.includes(response.status)) throw new Error(body.error ?? 'Kasturi Commerce is temporarily unavailable.');
  return body;
}

const labelNetwork = name => name === 'testnet' ? 'Kasturi Testnet' : 'KasturiChain';
const action = (el, name, onClick) => {
  const node = el('button', name);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
};
function stateText(el, element) {
  const status = el('p', null, 'form-status');
  status.setAttribute('role', 'status');
  element.append(status);
  return status;
}
function copyText(el, name, value, status) {
  return action(el, name, async () => {
    try { await navigator.clipboard.writeText(value); status.textContent = '✓'; }
    catch { status.textContent = value; }
  });
}
function networkSelect(el, form, label, current = 'mainnet') {
  const container = el('label', label);
  const select = el('select');
  for (const value of ['mainnet', 'testnet']) {
    const option = el('option', labelNetwork(value));
    option.value = value;
    select.append(option);
  }
  select.value = current;
  container.append(select);
  form.append(container);
  return select;
}

export function commerceRoute(route, ctx, value) {
  const { config, el, page, content, link, field, button, details, notice } = ctx;
  async function connect(network, chain) {
    const wallet = window.ethereum;
    if (!wallet?.request) throw Error('Open this page in an Ethereum-compatible wallet browser.');
    const walletChain = {...config, ...chain, name:labelNetwork(network), symbol:'NILA'};
    const [account] = await wallet.request({method:'eth_requestAccounts'});
    if (!isAddress(account)) throw Error('Select a wallet account.');
    await addOrSwitch(walletChain, wallet);
    const [id, genesis, accounts] = await Promise.all([
      wallet.request({method:'eth_chainId'}), wallet.request({method:'eth_getBlockByNumber',params:['0x0',false]}),
      wallet.request({method:'eth_accounts'}),
    ]);
    if (Number(id) !== chain.chainId || !same(genesis?.hash,chain.genesisHash) || !same(accounts[0],account)) throw Error('The active wallet or chain changed.');
    return {wallet,account,walletChain};
  }
  const knownConfig = async () => await api('/config');

  function payPage() {
    const language = new URLSearchParams(location.search).get('lang') === 'hi' ? 'hi' : 'en';
    const t = labels[language];
    document.documentElement.lang = language;
    page(t.title, t.subtitle);
    const section = content();
    const langLinks = el('div', null, 'commerce-language');
    langLinks.append(link('English', location.pathname + '?lang=en'), ' · ', link('हिन्दी', location.pathname + '?lang=hi'));
    section.append(langLinks);
    if (value) {
      if (!isHash(value)) { notice(section,'Invalid payment link.',true); return; }
      void drawInvoice(section, t, language, value);
    } else drawCreate(section, t, language);
  }

  function drawCreate(section, t, language) {
    section.append(el('h2', t.invoice));
    const form = el('form', null, 'publish-form commerce-form');
    const amount = field(form, t.amount, 'amount', 'text', true); amount.inputMode = 'decimal';
    const address = field(form, t.recipient, 'recipient', 'text', true); address.maxLength = 42;
    const useWallet = action(el, t.wallet, async () => {
      try {
        if (!window.ethereum?.request) throw Error('Open your wallet browser to get your address.');
        const [account] = await window.ethereum.request({method:'eth_requestAccounts'});
        if (!isAddress(account)) throw Error('Select a wallet account.');
        address.value = account;
      } catch (error) { status.textContent = error.message; }
    });
    form.append(useWallet);
    const description = field(form, t.description, 'description'); description.maxLength = 180;
    const expiry = field(form, t.expiry, 'minutes', 'number', true);
    Object.assign(expiry, {min:5,max:10080,step:1,value:60});
    const network = networkSelect(el, form, t.network, new URLSearchParams(location.search).get('network') === 'testnet' ? 'testnet' : 'mainnet');
    const submit = button(form, t.create);
    section.append(form);
    const status = stateText(el, section);
    form.addEventListener('submit', async event => {
      event.preventDefault(); submit.disabled = true; status.textContent = t.loading;
      try {
        const result = await api('/invoices', {recipient:address.value.trim(),amount:amount.value.trim(),description:description.value.trim(),minutes:Number(expiry.value),network:network.value});
        location.assign('/pay/' + result.id + '?lang=' + language);
      } catch (error) { status.textContent = error.message; submit.disabled = false; }
    });
  }

  async function drawInvoice(section, t, language, invoiceId) {
    const status = stateText(el, section);
    let invoice;
    try { invoice = await api('/invoices/' + invoiceId); }
    catch (error) { status.textContent = error.message; return; }
    const layout=el('div',null,'commerce-invoice');
    const info=el('div');
    const current=el('p',null,'notice');
    const receipt=el('div');
    info.append(el('h2',invoice.title || t.invoice),el('p',invoice.amount+' NILA','checkout-amount'),current);
    const destination=el('p',t.recipient+' '+invoice.recipient.slice(0,8)+'…'+invoice.recipient.slice(-6),'commerce-testnet');
    destination.title=invoice.recipient;
    info.append(destination);
    if (invoice.network==='testnet') info.append(el('p',labelNetwork(invoice.network),'commerce-testnet'));
    const qr=el('div',null,'commerce-qr');
    const image=el('img');
    image.alt='QR code for this invoice';
    image.width=192; image.height=192;
    const href=invoice.paymentUrl+'?lang='+language;
    image.src=await QRCode.toDataURL(href,{width:192,margin:2,color:{dark:'#233c49',light:'#ffffff'}});
    const share=link(t.share,'https://wa.me/?text='+encodeURIComponent(href));
    share.target='_blank';
    share.rel='noopener noreferrer';
    qr.append(image,copyText(el,t.copy,href,status),share);
    layout.append(info,qr);
    section.insertBefore(layout,status);
    const controls=el('div',null,'commerce-actions');
    const refresh = action(el,t.refresh,()=>void sync(false));
    const pay=action(el,t.pay,()=>void submitPayment());
    controls.append(pay,refresh,copyText(el,t.button,'<a href="'+href+'">Pay '+invoice.amount+' NILA</a>',status),link(t.new,'/pay?lang='+language));
    const terms=el('details',null,'commerce-terms');
    terms.append(el('summary',t.terms));
    details(terms, [[t.network,labelNetwork(invoice.network)],[t.recipient,invoice.recipient],
      [t.expiresAt,formatVrTimestamp(invoice.expiresAt)],[t.invoiceId,invoice.id]]);
    section.append(controls,receipt,terms);
    let awaiting=false;
    let timer;
    function render() {
      current.textContent = t[invoice.status];
      pay.disabled = invoice.status !== 'pending' || awaiting;
      if(invoice.status !== 'pending') clearInterval(timer);
      if (invoice.receipt) {
        receipt.replaceChildren();
        const hash=invoice.receipt.hash;
        const record=invoice.network==='testnet' ? link(hash,'/developers?tx='+hash) : link(hash,'/tx/'+hash);
        details(receipt,[[t.transaction,record],[t.block,invoice.receipt.block],[t.payer,invoice.receipt.payer]]);
      }
    }
    async function sync(quiet) {
      try {
        const next = await api('/invoices/' + invoiceId);
        if (invoice.status !== 'paid') invoice = next;
        render();
      }
      catch(error) { if(!quiet) status.textContent=error.message; }
    }
    async function submitPayment() {
      awaiting=true; render(); status.textContent=t.loading;
      try {
        const {networks}=await knownConfig();
        const chain=networks[invoice.network];
        if(!chain || chain.chainId!==invoice.chainId || !same(chain.genesisHash,invoice.genesisHash)
            || !same(invoice.transaction.to,chain.contract)) throw Error('The invoice uses a different checkout deployment.');
        const [,recipient,units,expiry]=checkout.decodeFunctionData('pay',invoice.transaction.data);
        if(!same(recipient,invoice.recipient) || units!==BigInt(invoice.amountWei) || expiry!==BigInt(invoice.expiresAt)
            || BigInt(invoice.transaction.value)!==units || BigInt(invoice.transaction.gasPrice)!==BigInt(chain.feeWei)) throw Error('The invoice terms do not match the transaction.');
        const {wallet,account}=await connect(invoice.network,chain);
        const rpc=client({...chain,rpcUrl:location.origin+(invoice.network==='testnet'?'/testnet-rpc':'/rpc')});
        const tx={...invoice.transaction,from:account,chainId:toQuantity(chain.chainId)};
        const gas=await rpc('eth_estimateGas',[tx]);
        const hash=await wallet.request({method:'eth_sendTransaction',params:[{...tx,gas:toQuantity(BigInt(gas)*115n/100n)}]});
        if(!isHash(hash)) throw Error('The wallet did not return a transaction hash.');
        status.textContent='Submitted · '+hash;
        await sync(false);
      } catch(error) { status.textContent=error.message; awaiting=false; }
      render();
    }
    timer=setInterval(()=>void sync(true),7000);
    render();
  }

  async function aiPage() {
    page('AI Services', 'Run OCR on printed Sanskrit, Hindi and Bengali text. Unlock the extracted text with NILA.');
    const section = content('Extract text from an image');
    const status = stateText(el, section);
    try {
      const {services} = await knownConfig();
      const form = el('form', null, 'publish-form commerce-form');
      const choiceLabel = el('label', 'Service');
      const choice = el('select');
      for(const service of services) {
        const option = el('option',service.name+' · '+service.price+' NILA');
        option.value=service.id;
        choice.append(option);
      }
      choiceLabel.append(choice);
      form.append(choiceLabel);
      const image=field(form,'PNG or JPEG image, up to 1 MB','image','file',true);
      image.accept='image/png,image/jpeg';
      const submit=button(form,'Process image');
      section.insertBefore(form,status);
      const result=el('div');
      section.append(result);
      let job;
      try {
        const saved=JSON.parse(sessionStorage.getItem('kasturi-ocr-current')||'null');
        if(saved && isHash(saved.invoice?.id) && typeof saved.resultKey==='string') renderJob(saved);
      } catch {}
      function renderJob(next) {
        job=next;
        const checkoutLink=link('Pay '+job.invoice.amount+' NILA',job.invoice.paymentUrl);
        checkoutLink.target='_blank'; checkoutLink.rel='noopener';
        const retrieve=action(el,'Retrieve my result',async()=>{
          retrieve.disabled=true; status.textContent='Checking receipt…';
          try {
            const response=await api('/ocr/result',{invoice:job.invoice.id},[402],{Authorization:'Bearer '+job.resultKey});
            if(!response.text) { status.textContent='Awaiting a confirmed payment.'; return; }
            const output=el('pre',response.text,'ocr-text');
            output.lang=job.language || 'und';
            result.replaceChildren(output,copyText(el,'Copy extracted text',response.text,status));
            status.replaceChildren('Payment confirmed. ',link('View receipt','/tx/'+response.receipt.hash));
          } catch(error) { status.textContent=error.message; }
          finally { retrieve.disabled=false; }
        });
        result.replaceChildren(el('p','Your result is ready. '+job.invoice.amount+' NILA unlocks it.'),checkoutLink,' ',retrieve);
      }
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        const file=image.files[0];
        if(!file || file.size>1024000) { status.textContent='Choose a PNG or JPEG under 1 MB.'; return; }
        submit.disabled=true; status.textContent='Extracting text…';
        try {
          const bytes=new Uint8Array(await file.arrayBuffer());
          const raw=Array.from({length:Math.ceil(bytes.length/32768)},(_,i)=>String.fromCharCode(...bytes.subarray(i*32768,(i+1)*32768))).join('');
          const response=await api('/ocr',{service:choice.value,image:btoa(raw)},[402]);
          response.language={'sanskrit-ocr':'sa-Deva','hindi-ocr':'hi','bengali-ocr':'bn'}[choice.value];
          try { sessionStorage.setItem('kasturi-ocr-current',JSON.stringify(response)); } catch {}
          status.textContent=''; renderJob(response);
        } catch(error) { status.textContent=error.message; }
        finally { submit.disabled=false; }
      });
    } catch(error) { status.textContent=error.message; }
  }

  async function developerPage() {
    page('Build on KasturiChain', 'Test payment links, deploy EVM contracts, and receive confirmed payment events.');
    const section=content('Testnet');
    const status=stateText(el,section);
    try {
      const {networks}=await knownConfig();
      const testnet=networks.testnet;
      details(section,[['Chain ID',testnet.chainId],['RPC',testnet.rpcUrl],['Genesis hash',testnet.genesisHash],['Checkout contract',testnet.contract]]);
      const add=action(el,'Add Testnet to wallet',async()=>{
        try { await connect('testnet',testnet); status.textContent='Wallet connected to Kasturi Testnet.'; }
        catch(error) { status.textContent=error.message; }
      });
      section.append(add,' ',link('Create a test invoice','/pay?network=testnet'));
      const form=el('form',null,'publish-form commerce-form');
      const recipient=field(form,'Testnet wallet address','recipient','text',true); recipient.maxLength=42;
      const faucet=button(form,'Request 2 test NILA');
      section.append(form);
      form.addEventListener('submit',async event=>{
        event.preventDefault(); faucet.disabled=true;
        try {
          const response=await api('/faucet',{recipient:recipient.value.trim()});
          status.replaceChildren('Test NILA submitted. ',link('Check testnet receipt','/developers?tx='+response.transactionHash));
        } catch(error) { status.textContent=error.message; }
        finally { faucet.disabled=false; }
      });
      const tx=new URLSearchParams(location.search).get('tx');
      if(isHash(tx)) {
        const receiptSection=content('Testnet transaction');
        const rpc=client({rpcUrl:location.origin+'/testnet-rpc'});
        const receipt=await rpc('eth_getTransactionReceipt',[tx]);
        if(receipt) details(receiptSection,[['Hash',tx],['Status',receipt.status==='0x1'?'Confirmed':'Reverted'],['Block',Number(receipt.blockNumber)]]);
        else notice(receiptSection, 'Awaiting inclusion in a testnet block.');
      }
      const samples=content('Payment integration');
      samples.append(link('Developer quickstart','/developer-resources/quickstart.html'),' · ',link('JavaScript contract and payment example','/developer-resources/checkout.mjs'));
      const operator=content('Run an observer');
      operator.append(el('p','Run Besu on your own host, verify the mainnet genesis and follow finalized blocks.'),link('Download the observer package','/developer-resources/kasturi-observer.tar.gz'),' · ',link('Live network status','/status'));
    } catch(error) { status.textContent=error.message; }
  }

  function statusPage() {
    page('KasturiChain status', 'Live probes check the chain ID, genesis hash, latest block and checkout bytecode.');
    const section=content();
    const report=async()=>{
      try {
        const state=await api('/status');
        section.replaceChildren();
        for(const [network, value] of Object.entries(state)) {
          const status=value.state==='operational' && Date.now()/1000-value.time<90 ? 'Operational' : 'Unavailable';
          details(section,[[labelNetwork(network),status],['Latest verified block',value.block],['Last checked',formatVrTimestamp(value.time)]]);
        }
      } catch(error) { section.replaceChildren(el('p',error.message,'notice warning')); }
    };
    void report();
    setInterval(()=>void report(),12000);
  }
  if(route==='pay') payPage();
  if(route==='ai-services') void aiPage();
  if(route==='developers') void developerPage();
  if(route==='status') statusPage();
}
