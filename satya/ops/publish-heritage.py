"""Atomically swap Satya or the web bundle of its Yugala integrations on the existing host."""
import ctypes
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import ssl
import sys
import tempfile
import urllib.request

site, source = sys.argv[1:]
source = Path(source).resolve()
paths = {
    'satya': (Path('/var/www/satya/dist'), 'satya.yugala.org'),
    'book': (Path('/var/www/book.yugala.org'), 'book.yugala.org'),
    'yugala': (Path('/home/ubuntu/yugala-sarkar/dist'), 'yugala.org'),
}
assert source.is_relative_to(Path('/home/ubuntu')) and (source/'index.html').is_file()
live, host = paths[site]
assert live.is_dir() and not live.is_symlink()
parts = (
    r'<script type="module" crossorigin src="(/assets/[^"]+)"></script>',
    r'<link rel="stylesheet" crossorigin href="(/assets/[^"]+)">',
)

def html_tags(file):
    body = file.read_text()
    return [re.search(part, body) for part in parts]

def unlink_and_copy(src, dst):
    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name+'.next')
    shutil.copy2(src, tmp)
    os.replace(tmp, dst)

def atomic_write(dst, text):
    tmp = dst.with_name(dst.name+'.next')
    tmp.write_text(text)
    shutil.copystat(dst, tmp)
    info = dst.stat()
    os.chown(tmp, info.st_uid, info.st_gid)
    os.replace(tmp, dst)

swap = ctypes.CDLL(None, use_errno=True).renameat2
swap.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]

def exchange(candidate):
    if swap(-100, os.fsencode(live), -100, os.fsencode(candidate), 2):
        raise OSError(ctypes.get_errno(), 'Failed to exchange release paths')

def origin(path):
    request = urllib.request.Request('http://127.0.0.1'+path, headers={'Host':host})
    with urllib.request.urlopen(request, timeout=8) as response:
        return response.read()

def origin_satya(path):
    # Public TLS is checked separately. Use the local TLS listener to bypass edge caching.
    conn = http.client.HTTPSConnection('127.0.0.1', timeout=8, context=ssl._create_unverified_context())
    try:
        conn.request('GET', path, headers={'Host':host})
        response = conn.getresponse()
        assert response.status == 200, (path,response.status)
        return response.read()
    finally:
        conn.close()

candidate = Path(tempfile.mkdtemp(prefix='.pre-satya-'+site+'-', dir=live.parent))
candidate.chmod(live.stat().st_mode & 0o777)
publisher = '0xe01262D7D8E37c6BF36d6B52B2acf469B165a417'
new_tags = html_tags(source/'index.html')
assert all(new_tags)
new_entry = source/new_tags[0][1].lstrip('/')
check = {'/': 'index.html', new_tags[0][1]: new_tags[0][1].lstrip('/')}
changed = 0

if site == 'satya':
    cfg = json.loads((source/'network.json').read_text())
    assert cfg['chainId'] == 108108 and cfg['publisher'] == publisher
    if cfg['genesisHash'] is not None:
        port=os.environ.get('SATYA_NODE_PORT','19649')
        request=urllib.request.Request('http://127.0.0.1:'+port, data=json.dumps([
            {'jsonrpc':'2.0','id':1,'method':'eth_chainId','params':[]},
            {'jsonrpc':'2.0','id':2,'method':'eth_getBlockByNumber','params':['0x0',False]},
            {'jsonrpc':'2.0','id':3,'method':'eth_getTransactionReceipt','params':[cfg['registryTransaction']]},
        ]).encode(),headers={'Content-Type':'application/json'})
        with urllib.request.urlopen(request,timeout=8) as response:
            result={row['id']:row['result'] for row in json.load(response)}
        assert int(result[1],16)==108108 and result[2]['hash']==cfg['genesisHash']
        assert result[3]['status']=='0x1' and result[3]['contractAddress'].lower()==cfg['registry'].lower()
    assert (source/'heritage-metadata.schema.json').is_file()
    assert b'Source file matches the published record.' in new_entry.read_bytes()
    shutil.copytree(source, candidate, dirs_exist_ok=True)
    check.update({'/network.json':'network.json', '/block/109':'index.html', '/publish':'index.html'})
    if (source/'nft.html').is_file():
        check.update({'/gita':'index.html','/verify':'index.html','/nft.html':'nft.html',
                      '/edition-art/gita-cover.metadata.json':'edition-art/gita-cover.metadata.json'})
else:
    old_tags = html_tags(live/'index.html')
    assert all(old_tags) and new_tags[0][0] != old_tags[0][0]
    shutil.copytree(live, candidate, dirs_exist_ok=True, symlinks=True, copy_function=os.link)
    shutil.copytree(source/'assets', candidate/'assets', dirs_exist_ok=True, copy_function=unlink_and_copy)
    if site == 'book':
        assert any(b'Edition proof' in p.read_bytes() for p in (source/'assets').glob('*.js'))
        offline = json.loads((source/'offline-shell.json').read_text())
        for name in offline['files']:
            assert name == '/' or (candidate/name.lstrip('/')).is_file(), name
        for name in ('offline-shell.json', 'sw.js'):
            unlink_and_copy(source/name, candidate/name)
        assert offline['version'] in (candidate/'sw.js').read_text()
        check.update({'/bhagavad-gita':'bhagavad-gita.html', '/bhagavad-gita/7/3':'bhagavad-gita/7/3.html',
                      '/offline-shell.json':'offline-shell.json'})
    else:
        assert any(publisher.encode() in p.read_bytes() for p in (source/'assets').glob('*.js'))
        check.update({'/khandana/macdonell':'khandana/macdonell/index.html', '/stotram':'stotram/index.html'})

    for current in live.rglob('*.html'):
        target = candidate/current.relative_to(live)
        text = current.read_text()
        updated = text
        for old, new in zip(old_tags, new_tags):
            updated = updated.replace(old[0], new[0])
        if site == 'yugala':
            updated = updated.replace('href="https://satya.kasturisundari.xyz/"', 'href="https://satya.yugala.org/"')
            if current.relative_to(live).parts[0] == 'khandana' and 'Satya heritage registry' not in updated:
                archive = '<a href="https://itihas.yugala.org/">Itihāsa</a>'
                link = '<a href="https://satya.yugala.org/registry">Satya heritage registry</a>'
                updated = updated.replace(archive, archive + link)
        if updated != text:
            atomic_write(target, updated)
            changed += 1
    assert changed > 0

for local in check.values():
    assert (candidate/local).is_file(), local

exchange(candidate)
try:
    for url, local in check.items():
        expected = (live/local).read_bytes()
        if site == 'satya':
            body = origin_satya(url)
        else:
            body = origin(url)
        assert body == expected, (site, url)
except BaseException:
    exchange(candidate)
    raise
print(json.dumps({'site': site, 'html_updated': changed, 'endpoint_checks':len(check), 'rollback':str(candidate)}))
