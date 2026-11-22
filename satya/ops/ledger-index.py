"""A persistent read index for the canonical QBFT chain."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import logging
import re
import sqlite3
import sys
import threading
import time
import urllib.request
from urllib.parse import parse_qs, urlsplit

RPC = 'http://127.0.0.1:' + (sys.argv[3] if len(sys.argv)>3 else '19649')
manifest = json.loads(Path(sys.argv[1]).read_text())
database = Path(sys.argv[2])
address_pattern = re.compile(r'0x[0-9a-fA-F]{40}\Z')
cursor_pattern = re.compile(r'(\d{1,16}):(\d{1,9})\Z')
logger = logging.getLogger('ledger-index')
logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
status = {'ready': False, 'observedHeight': None, 'indexedHeight': None}
status_lock = threading.Lock()


def rpc(calls):
    body = [{'jsonrpc':'2.0', 'id':n, 'method':method, 'params':params}
            for n, (method, params) in enumerate(calls)]
    request = urllib.request.Request(RPC, data=json.dumps(body).encode(), headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(request, timeout=9) as response:
        results = json.load(response)
    by_id = {item['id']:item for item in results}
    if len(by_id) != len(calls) or any('error' in result or 'result' not in result for result in by_id.values()):
        raise ValueError('The node could not answer an index request.')
    return [by_id[n]['result'] for n in range(len(calls))]


def initialise(db):
    db.executescript("""
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS genesis(hash TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS blocks(height INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS transactions(
        hash TEXT PRIMARY KEY, block_num INTEGER NOT NULL REFERENCES blocks(height) ON DELETE CASCADE,
        tx_index INTEGER NOT NULL, timestamp INTEGER NOT NULL, sender TEXT NOT NULL,
        recipient TEXT, value TEXT NOT NULL, method TEXT NOT NULL, UNIQUE(block_num,tx_index));
      CREATE INDEX IF NOT EXISTS by_sender ON transactions(sender,block_num DESC,tx_index DESC);
      CREATE INDEX IF NOT EXISTS by_recipient ON transactions(recipient,block_num DESC,tx_index DESC);
    """)
    cached = db.execute('SELECT hash FROM genesis').fetchone()
    if cached and cached[0] != manifest['genesisHash']:
        raise ValueError('Index database belongs to a different chain.')
    db.execute('INSERT OR IGNORE INTO genesis(hash) VALUES(?)', (manifest['genesisHash'],))
    db.commit()


def synchronise(db):
    chain, genesis, head = rpc([
      ('eth_chainId', []), ('eth_getBlockByNumber', ['0x0', False]), ('eth_blockNumber', [])])
    if int(chain, 16) != manifest['chainId'] or genesis['hash'] != manifest['genesisHash']:
        raise ValueError('The indexer node has the wrong chain identity.')
    observed = int(head, 16)
    current = db.execute('SELECT height,hash FROM blocks ORDER BY height DESC LIMIT 1').fetchone()
    indexed = current[0] if current else -1
    parent = current[1] if current else None
    if current:
        block, = rpc([('eth_getBlockByNumber', [hex(indexed), False])])
        if not block or block['hash'] != parent:
            raise ValueError('The finalised chain diverges from the persisted index.')

    while indexed < observed:
        heights = list(range(indexed + 1, min(observed, indexed + 20) + 1))
        blocks = rpc([('eth_getBlockByNumber', [hex(height), True]) for height in heights])
        with db:
            for height, block in zip(heights,blocks):
                if not block or int(block['number'],16) != height or (parent and block['parentHash'] != parent):
                    raise ValueError('The node returned a non-contiguous block sequence.')
                parent = block['hash']
                db.execute('INSERT INTO blocks(height,hash) VALUES(?,?)', (height,parent))
                timestamp = int(block['timestamp'],16)
                for idx, tx in enumerate(block['transactions']):
                    if tx['blockHash'] != parent or int(tx['transactionIndex'],16) != idx:
                        raise ValueError('The transaction does not agree with its block.')
                    db.execute('INSERT INTO transactions VALUES(?,?,?,?,?,?,?,?)',
                      (tx['hash'], height, idx, timestamp, tx['from'].lower(), tx['to'].lower() if tx['to'] else None,
                       tx['value'], tx['input'][:10]))
        indexed=heights[-1]
    with status_lock:
        status.update(ready=True, observedHeight=observed, indexedHeight=indexed)


def run():
    with closing(sqlite3.connect(database, timeout=6)) as db:
        initialise(db)
        while True:
            try:
                synchronise(db)
            except (OSError, ValueError, KeyError, TypeError, sqlite3.Error) as error:
                with status_lock:
                    status['ready'] = False
                logger.error('Index unavailable: %s', error)
            time.sleep(3)


class HTTP(BaseHTTPRequestHandler):
    def reply(self, code, body):
        encoded=json.dumps(body,separators=(',',':')).encode()
        self.send_response(code)
        self.send_header('Content-Type','application/json')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self):
        target=urlsplit(self.path)
        with status_lock:
            current=status.copy()
        summary={'chainId':manifest['chainId'],'genesisHash':manifest['genesisHash'],**current}
        if target.path=='/status':
            return self.reply(200, summary)
        if target.path!='/transactions':
            return self.reply(404, {'error':'Unknown ledger route'})
        if not current['ready']:
            return self.reply(503, {'error':'Transaction index unavailable'})
        query=parse_qs(target.query, max_num_fields=8)
        address=query.get('address',[''])[0]
        cursor=query.get('before',[''])[0]
        if address and not address_pattern.fullmatch(address):
            return self.reply(400, {'error':'Invalid account address'})
        before=cursor_pattern.fullmatch(cursor) if cursor else None
        if cursor and not before:
            return self.reply(400, {'error':'Invalid cursor'})

        where, values=[], []
        if address:
            where.append('(sender=? OR recipient=?)')
            values.extend([address.lower(),address.lower()])
        if before:
            where.append('(block_num,tx_index)<(?,?)')
            values.extend(map(int,before.groups()))
        sql='SELECT * FROM transactions'+ (' WHERE '+' AND '.join(where) if where else '')
        sql+=' ORDER BY block_num DESC,tx_index DESC LIMIT 26'
        try:
            with closing(sqlite3.connect(f'file:{database}?mode=ro',uri=True,timeout=4)) as db:
                db.row_factory=sqlite3.Row
                rows=[dict(row) for row in db.execute(sql,values)]
        except sqlite3.Error:
            return self.reply(503, {'error':'Transaction index unavailable'})
        page=rows[:25]
        next_page=f"{page[-1]['block_num']}:{page[-1]['tx_index']}" if len(rows)>25 else None
        self.reply(200, {**summary,'items':page,'before':next_page})

    def log_message(self, format, *args):
        pass


worker=threading.Thread(target=run, daemon=True)
worker.start()
ThreadingHTTPServer(('127.0.0.1', int(sys.argv[4]) if len(sys.argv)>4 else 19660),HTTP).serve_forever()
