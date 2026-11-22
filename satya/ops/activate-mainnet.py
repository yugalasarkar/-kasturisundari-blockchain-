"""Point the two Yugala public RPC routes at the synchronised Besu observer."""
import http.client
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.request

stage=Path(sys.argv[1]).resolve()
assert stage.is_relative_to('/home/ubuntu')
manifest=json.loads((stage/'dist/network.json').read_text())
nginx=Path('/etc/nginx/sites-enabled')
satya=(nginx/'satya.kasturisundari.xyz').resolve()
rpc=(nginx/'rpc.yugala.org.conf').resolve()
legacy=(nginx/'rpc.kasturisundari.xyz.conf').resolve()
files=[satya,rpc,legacy]
before={file:file.read_text() for file in files}

index_port=os.environ.get('SATYA_INDEX_PORT','19660')
proxy_port=os.environ.get('SATYA_RPC_PORT','19649')
with urllib.request.urlopen('http://127.0.0.1:'+index_port+'/status',timeout=5) as response:
    index=json.load(response)
assert index['ready'] and index['genesisHash']==manifest['genesisHash']

new_cert=Path('/etc/letsencrypt/live/yugala-network/fullchain.pem')
new_key=new_cert.with_name('privkey.pem')
observer='http://127.0.0.1:'+proxy_port
if not new_cert.exists() or not new_key.exists():
    new_cert=Path('/etc/ssl/origin/yugala-network.crt')
    new_key=new_cert.with_suffix('.key')
assert new_cert.is_file() and new_key.is_file()
certificate=f'ssl_certificate {new_cert};\n    ssl_certificate_key {new_key};'

shared_rpc='''
        client_max_body_size 1m;
        proxy_http_version 1.1;
        proxy_set_header Host 127.0.0.1;
        proxy_set_header Origin "";
        proxy_read_timeout 18s;
        proxy_send_timeout 18s;
        proxy_hide_header Access-Control-Allow-Origin;
        add_header Cache-Control "no-store" always;
        add_header Access-Control-Allow-Origin "*" always;
        add_header Access-Control-Allow-Headers "Content-Type, Authorization" always;
        add_header Access-Control-Allow-Methods "GET, POST, OPTIONS" always;
        if ($request_method = OPTIONS) { return 204; }
'''
acme='location ^~ /.well-known/acme-challenge/ { root /var/www/html; try_files $uri =404; }'
satya_config=f'''
server {{
    listen 443 ssl;
    server_name satya.yugala.org;
    root /var/www/satya/dist;
    index index.html;
    {certificate}
    include /etc/letsencrypt/options-ssl-nginx.conf;
    {acme}

    location = /rpc {{
        proxy_pass {observer}/;
        {shared_rpc}
    }}
    location ^~ /api/ledger/ {{
        proxy_pass http://127.0.0.1:{index_port}/;
        proxy_read_timeout 10s;
    }}
    location = /network.json {{
        try_files $uri =404;
        add_header Cache-Control "no-store" always;
        add_header Access-Control-Allow-Origin "*" always;
    }}
    location ^~ /assets/ {{ try_files $uri =404; }}
    location ^~ /editions/ {{ try_files $uri =404; }}
    location / {{ try_files $uri $uri/ /index.html; }}
}}
server {{
    listen 80;
    server_name satya.yugala.org satya.kasturisundari.xyz;
    {acme}
    location / {{ return 308 https://satya.yugala.org$request_uri; }}
}}
server {{
    listen 443 ssl;
    server_name satya.kasturisundari.xyz;
    ssl_certificate /etc/ssl/origin/kasturisundari.crt;
    ssl_certificate_key /etc/ssl/origin/kasturisundari.key;
    location / {{ return 308 https://satya.yugala.org$request_uri; }}
}}
'''
rpc_config=f'''
limit_req_zone $binary_remote_addr zone=rpc_yugala_limit:10m rate=50r/s;
server {{
    listen 80;
    server_name rpc.yugala.org;
    {acme}
    location / {{ return 308 https://rpc.yugala.org$request_uri; }}
}}
server {{
    listen 443 ssl;
    server_name rpc.yugala.org;
    {certificate}
    include /etc/letsencrypt/options-ssl-nginx.conf;
    {acme}
    location / {{
        limit_req zone=rpc_yugala_limit burst=50 nodelay;
        proxy_pass {observer};
        {shared_rpc}
    }}
}}
'''
legacy_config=f'''
server {{
    listen 80;
    server_name rpc.kasturisundari.xyz;
    location / {{ return 308 https://rpc.yugala.org$request_uri; }}
}}
server {{
    listen 443 ssl;
    server_name rpc.kasturisundari.xyz;
    ssl_certificate /etc/letsencrypt/live/rpc.kasturisundari.xyz/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/rpc.kasturisundari.xyz/privkey.pem;
    location / {{ return 308 https://rpc.yugala.org$request_uri; }}
}}
'''
backup=Path(tempfile.mkdtemp(prefix='kasturi-observer-before-',dir='/var/backups'))
for file in files:
    shutil.copy2(file,backup/file.name)

def atomic_write(path,text):
    fd, name=tempfile.mkstemp(prefix='kasturi-nginx-',dir=path.parent.parent)
    with os.fdopen(fd,'w') as stream:
        stream.write(text)
    shutil.copystat(path,name)
    os.replace(name,path)

def check_rpc(host, endpoint):
    last=None
    for _ in range(12):
        connection=http.client.HTTPSConnection('127.0.0.1',timeout=5,context=ssl._create_unverified_context())
        try:
            connection.request('POST', endpoint,
                               body=json.dumps({'jsonrpc':'2.0','id':108108,'method':'eth_getBlockByNumber','params':['0x0',False]}),
                               headers={'Content-Type':'application/json','Host':host,'Origin':'https://satya.yugala.org'})
            response=connection.getresponse()
            body=json.load(response)
            result=body.get('result') or {}
            if response.status==200 and body.get('id')==108108 and result.get('hash')==manifest['genesisHash']:
                return
            last=(response.status,body.get('id'),result.get('hash'),body.get('error'))
        except (OSError,ValueError,http.client.HTTPException) as exc:
            last=str(exc)
        finally:
            connection.close()
        time.sleep(.65)
    raise RuntimeError((host,endpoint,last))

try:
    for file, contents in zip(files,[satya_config,rpc_config,legacy_config]):
        atomic_write(file,contents)
    subprocess.run(['nginx','-t'],check=True,capture_output=True)
    subprocess.run(['systemctl','reload','nginx'],check=True)
    check_rpc('rpc.yugala.org','/')
    check_rpc('satya.yugala.org','/rpc')
    if '--routing-only' not in sys.argv[2:]:
        subprocess.run(['python3', str(stage/'ops/publish-heritage.py'), 'satya', str(stage/'dist')],check=True)
except BaseException:
    for file,original in before.items():
        atomic_write(file,original)
    subprocess.run(['nginx','-t'],check=True)
    subprocess.run(['systemctl','reload','nginx'],check=True)
    raise
print(f'Public observer active on both Yugala endpoints. Rollback: {backup}. Origin certificate: {new_cert}')
