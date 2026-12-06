import {Transaction} from 'ethers';
import original from './gita-original.json';
import {same, sha256, Unverified} from './chain.js';
import {recoverEdition, verifyEditionTransaction} from './edition.js';

const {transaction, manifest} = original;

export function showVerseProof(ctx, hash, chapter, verse, extra) {
  const {config, rpc, el, page, content, notice, details, link, verifiedView} = ctx;
  page('Verify a śloka');
  const section = content();
  if (!same(hash, transaction) || !/^[1-9]\d?$/.test(chapter ?? '') || !/^[1-9]\d?$/.test(verse ?? '') || extra.length) {
    notice(section, 'This fixed citation does not identify a published Gītā verse.', true);
    return;
  }
  verifiedView(section, async () => {
    if (config.chainId !== original.chainId || !same(config.genesisHash, original.genesisHash)) {
      throw new Unverified('The original KasturiChain history is unavailable.');
    }
    const edition = await verifyEditionTransaction({...config, publisher:original.publisher, market:original.market}, rpc, manifest, transaction);
    if (!edition || !same(edition.address, original.edition) || Number(edition.verified.block.number) !== original.block) {
      throw new Unverified('The signed original edition could not be recovered.');
    }
    const tx=edition.verified.tx;
    const signed=Transaction.from({
      type:Number(tx.type), chainId:original.chainId, nonce:Number(tx.nonce), gasLimit:tx.gas,
      gasPrice:tx.gasPrice, value:tx.value, data:tx.input,
      signature:{r:tx.r,s:tx.s,v:Number(tx.v)},
    });
    if (!same(signed.hash, transaction) || !same(signed.from, original.publisher)) {
      throw new Unverified('The original publisher signature could not be authenticated.');
    }
    const collection = await recoverEdition(rpc, manifest, edition);
    const selected = collection.text.verses.find(entry => entry.chapter === Number(chapter) && entry.verse === Number(verse));
    if (!selected) {
      notice(section, 'This verse is absent from the signed original edition.', true);
      return;
    }

    section.append(el('h2', manifest.title + ' ' + chapter + '.' + verse));
    const text = el('p', selected.text, 'edition-verse');
    text.lang = 'sa-Deva';
    section.append(text);
    notice(section, 'Original text recovered from the signed on-chain edition.');
    details(section, [
      ['Signing wallet', link(original.publisher, '/address/' + original.publisher)],
      ['Publisher signature (r, s, parity)', signed.signature.serialized],
      ['Original publication', link(transaction, '/tx/' + transaction)],
      ['Block', link(original.block, '/block/' + original.block)],
      ['Edition contract', link(original.edition, '/address/' + original.edition)],
      ['Edition SHA-256', manifest.sourceDigest],
      ['Verse SHA-256 (UTF-8)', await sha256(new TextEncoder().encode(selected.text))],
    ]);
    const copy=el('button','Copy fixed citation');
    copy.type='button';
    const status=el('p',null,'form-status');
    status.setAttribute('role','status');
    copy.addEventListener('click',async () => {
      const href='https://satya.yugala.org/gita/edition/' + transaction + '/' + chapter + '/' + verse;
      try {
        await navigator.clipboard.writeText(manifest.title + ' ' + chapter + '.' + verse + ' — KasturiChain block ' + original.block + ' — ' + href);
        status.textContent='Citation copied.';
      } catch { status.replaceChildren(link('Open the fixed citation', href)); }
    });
    section.append(copy, ' ', link('Read in Yugala Śāstra', 'https://book.yugala.org/bhagavad-gita/' + chapter + '/' + verse), status);
  });
}
