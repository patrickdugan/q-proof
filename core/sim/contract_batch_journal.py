"""QPROOF-STATE-03: local, fixed-funding signed batch evidence reference.
No wallet, spend authority, standing verdict, or production database migration.
Uses STATE-02's exact synthetic SLH-DSA batch format.
"""
import base64
import copy
import json
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import contextmanager

from contract_batch_reference import (
    BATCH, HEAD, enc, dual, exact, hx, integer, keyid, scope_id, state_id,
    batch_message, verify_batch, ssl,
)

MAX_RECORDS = 32
MAX_RECORD_BYTES = 160_000


def checkpoint(p, state):
    return {'seq': state['seq'], 'id': state_id(p, state)}


def checkpoint_ok(c):
    return exact(c, 'seq id') and integer(c['seq'], 0, 2**32-1) and hx(c['id'], 128)


def encode_record(previous, states, manifest, signatures):
    return enc({'previous': previous, 'states': states, 'manifest': manifest,
                'signatures': [base64.urlsafe_b64encode(s).decode('ascii').rstrip('=') for s in signatures]})


def checked_record(p, ders, raw):
    """Validate one complete delivered batch, without recognizing its predecessor.

    STATE-02's verifier authenticates the manifest, including previous ID. Here
    the previous body is only a witness to that ID, not an accepted prior state.
    Only states inside the fully signed transcript are indexed as approvals.
    """
    try:
        if type(raw) is not bytes or not 0 < len(raw) <= MAX_RECORD_BYTES:
            return None
        r = json.loads(raw)
        if not exact(r, 'previous states manifest signatures') or enc(r) != raw:
            return None
        if type(r['signatures']) is not list or len(r['signatures']) != 2:
            return None
        votes = []
        for s in r['signatures']:
            if type(s) is not str or len(s) != 22_784:
                return None
            sig = base64.b64decode(s, altchars=b'-_', validate=True)
            if len(sig) != 17_088 or base64.urlsafe_b64encode(sig).decode('ascii') != s:
                return None
            votes.append(sig)
        if not verify_batch(p, r['previous'], r['states'], r['manifest'], ders, votes):
            return None
        return dual('QPROOF/STATE-BATCH-ID/v1', r['manifest']), r['states']
    except (ValueError, TypeError, KeyError, OverflowError, RecursionError):
        return None


def inspect_history(p, genesis, transcripts, local, external):
    """Pure replay over independently verified complete transcript states only."""
    if not checkpoint_ok(local) or not checkpoint_ok(external):
        return {'status': 'checkpoint-invalid'}
    by_id, by_seq, by_parent = {}, {}, {}
    for states in transcripts:
        for s in states:
            sid = state_id(p, s)
            if sid in by_id:
                continue
            if s['seq'] in by_seq or s['prev'] in by_parent:
                return {'status': 'conflict'}
            by_id[sid] = s
            by_seq[s['seq']] = sid
            by_parent[s['prev']] = sid
    # A terminal intent rules out every subsequently approved amendment in
    # this fixed scope, even if a predecessor needed to connect it is missing.
    if any(s['kind'] == 'final' and s['seq'] < max(by_seq) for s in by_id.values()):
        return {'status': 'conflict'}
    history = {0: checkpoint(p, genesis)['id']}
    head = genesis
    for seq in sorted(by_seq):
        s = by_id[by_seq[seq]]
        if head['kind'] == 'final':
            return {'status': 'conflict'}
        if seq != head['seq'] + 1 or s['prev'] != history[head['seq']]:
            return {'status': 'incomplete'}
        history[seq] = by_seq[seq]
        head = s
    for c in (local, external):
        if history.get(c['seq']) != c['id']:
            return {'status': 'checkpoint-missing'}
    return {'status': 'terminal-intent' if head['kind'] == 'final' else 'known-batch-prefix',
            'head': checkpoint(p, head), 'allocation': head['alloc'], 'fee': head['fee'],
            'approved_states': len(by_id)}


class Journal:
    """Serialized SQLite reference; explicit initialization and reopen.

    Assumes an honest local database/filesystem and independently retained pins.
    SQLite transactions handle normal interruption, not malicious rollback.
    Acknowledgements are local lower bounds, not global freshness proofs.
    """
    def __init__(self, path, p, genesis, ders, create=False):
        self.p, self.genesis, self.ders = copy.deepcopy(p), copy.deepcopy(genesis), list(ders)
        if genesis['seq'] != 0 or genesis['kind'] != 'genesis' or [keyid(k) for k in ders] != p['roster']:
            raise ValueError('genesis or roster pin')
        self.pin = enc({'scope': scope_id(self.p), 'genesis': state_id(self.p, self.genesis)})
        path = pathlib.Path(path).resolve()
        if create:
            # Exclusive creation: never overwrite an existing journal.
            with path.open('xb'):
                pass
        self.db = sqlite3.connect(path.as_uri() + '?mode=rw', uri=True, isolation_level=None, timeout=5)
        try:
            self.db.execute('PRAGMA synchronous=FULL')
            if create:
                with self.transaction():
                    self.db.execute('CREATE TABLE meta (slot INTEGER PRIMARY KEY CHECK(slot=1), pin BLOB NOT NULL, ack BLOB NOT NULL, overflow INTEGER NOT NULL CHECK(overflow IN (0,1)))')
                    self.db.execute('CREATE TABLE batches (id TEXT PRIMARY KEY, record BLOB NOT NULL)')
                    self.db.execute('INSERT INTO meta VALUES (1,?,?,0)', (self.pin, enc(checkpoint(self.p, self.genesis))))
            with self.transaction():
                self.metadata()
        except BaseException:
            self.db.close()
            raise

    def close(self):
        self.db.close()

    @contextmanager
    def transaction(self):
        self.db.execute('BEGIN IMMEDIATE')
        try:
            yield
            self.db.execute('COMMIT')
        except BaseException:
            if self.db.in_transaction:
                self.db.execute('ROLLBACK')
            raise

    def metadata(self):
        rows = self.db.execute('SELECT pin,ack,overflow FROM meta LIMIT 2').fetchall()
        if len(rows) != 1 or rows[0][0] != self.pin or rows[0][2] not in (0,1):
            raise ValueError('archive pin or metadata')
        _, raw, overflow = rows[0]
        if type(raw) is not bytes or len(raw) > 256:
            raise ValueError('bad local checkpoint')
        ack = json.loads(raw)
        if not checkpoint_ok(ack) or enc(ack) != raw:
            raise ValueError('bad local checkpoint')
        return ack, bool(overflow)

    def ingest(self, raw):
        checked = checked_record(self.p, self.ders, raw)
        if checked is None:
            return 'ignored'
        bid, _ = checked
        with self.transaction():
            _, overflow = self.metadata()
            if overflow:
                return 'archive-budget'
            if self.db.execute('SELECT 1 FROM batches WHERE id=?', (bid,)).fetchone():
                return 'duplicate'
            if self.db.execute('SELECT COUNT(*) FROM batches').fetchone()[0] >= MAX_RECORDS:
                self.db.execute('UPDATE meta SET overflow=1 WHERE slot=1')
                return 'archive-budget'
            self.db.execute('INSERT INTO batches VALUES (?,?)', (bid, raw))
            return 'retained'

    def _view(self, external):
        ack, overflow = self.metadata()
        if overflow:
            return {'status': 'archive-budget'}
        # Bound count and blob lengths before materializing records.
        sizes = self.db.execute('SELECT length(record) FROM batches LIMIT ?', (MAX_RECORDS+1,)).fetchall()
        if len(sizes) > MAX_RECORDS:
            return {'status': 'archive-budget'}
        if any(not integer(n, 1, MAX_RECORD_BYTES) for (n,) in sizes):
            return {'status': 'archive-invalid'}
        transcripts = []
        for bid, raw in self.db.execute('SELECT id,record FROM batches ORDER BY id'):
            checked = checked_record(self.p, self.ders, raw)
            if checked is None or checked[0] != bid:
                return {'status': 'archive-invalid'}
            transcripts.append(checked[1])
        return inspect_history(self.p, self.genesis, transcripts, ack, external)

    def view(self, external):
        try:
            with self.transaction():
                return self._view(external)
        except (ValueError, TypeError, KeyError, sqlite3.Error):
            return {'status': 'archive-invalid'}

    def acknowledge(self, external):
        """Advance the stored lower bound only after complete verified replay."""
        with self.transaction():
            result = self._view(external)
            if result['status'] in ('known-batch-prefix', 'terminal-intent'):
                self.db.execute('UPDATE meta SET ack=? WHERE slot=1', (enc(result['head']),))
            return result


def run():
    groups = {}
    def ok(g, b):
        if not b:
            raise AssertionError(g)
        groups[g] = groups.get(g, 0) + 1
    with tempfile.TemporaryDirectory() as temp:
        path = pathlib.Path(temp)
        def gen(i):
            k = path/('synthetic-'+str(i)+'.pem')
            ssl('genpkey', '-algorithm', 'SLH-DSA-SHA2-128f', '-out', k)
            der = ssl('pkey','-in',k,'-pubout','-outform','DER')
            return keyid(der),der,k
        keys = sorted(gen(i) for i in range(2))
        ders = [k[1] for k in keys]
        p = {'network':'11'*32,'contract':'22'*32,'funding_txid':'33'*32,'vout':0,'policy':'44'*64,
             'total':100000,'roster':[k[0] for k in keys]}
        g = {'seq':0,'prev':'','kind':'genesis','application':'55'*64,'alloc':[50000,49000],'fee':1000}
        def next_state(s, name, kind='amend'):
            i = s['seq']+1
            return {'seq':i,'prev':state_id(p,s),'kind':kind,'application':dual('fixture',name),
                    'alloc':[50000-i,49000+i],'fee':1000}
        s1 = next_state(g,'a'); s2 = next_state(s1,'b'); s3 = next_state(s2,'c'); s4 = next_state(s3,'d','final')
        fork2 = next_state(s1,'alternate-b')
        def signed(prior, states, context=BATCH, manifest=None):
            m = batch_message(p,prior,states) if manifest is None else manifest
            (path/'message').write_bytes(enc(m))
            votes = [ssl('pkeyutl','-sign','-rawin','-inkey',k[2],'-in',path/'message','-pkeyopt','context-string:'+context) for k in keys]
            return encode_record(prior,states,m,votes)
        a = signed(g,[s1,s2]); b = signed(s1,[s2,s3]); c = signed(s3,[s4]); f = signed(s1,[fork2])
        suffix = signed(s2,[s3]); all_in_one = signed(g,[s1,s2,s3,s4])
        cp0,cp2,cp3,cp4 = [checkpoint(p,s) for s in (g,s2,s3,s4)]
        dbpath = path/'journal.sqlite'
        j = Journal(dbpath,p,g,ders,create=True)
        def view(c=cp0): return j.view(c)
        ok('journal',view()['head']==cp0)
        ok('journal',j.ingest(b)=='retained' and view()['status']=='incomplete')
        ok('journal',j.ingest(a)=='retained' and view()['head']==cp3 and view()['approved_states']==3)
        ok('segmentation',j.ingest(suffix)=='retained' and view()['approved_states']==3)
        ok('segmentation',j.ingest(a)=='duplicate')
        ok('segmentation',j.ingest(signed(g,[s1,s2]))=='duplicate')
        ok('checkpoint',j.acknowledge(cp0)['head']==cp3)
        j.close(); j=Journal(dbpath,p,g,ders)
        ok('restart',view(cp3)['head']==cp3)
        ok('checkpoint',view({'seq':3,'id':'00'*64})['status']=='checkpoint-missing')
        ok('checkpoint',view({'seq':True,'id':cp0['id']})['status']=='checkpoint-invalid')
        ok('journal',j.ingest(c)=='retained' and view()['status']=='terminal-intent' and view()['head']==cp4)
        ok('segmentation',j.ingest(all_in_one)=='retained' and view()['approved_states']==4)
        ok('checkpoint',j.acknowledge(cp3)['head']==cp4)
        for raw in (b'',a+b' ',b'x'*(MAX_RECORD_BYTES+1),signed(g,[s1,s2],HEAD),a[:-1]):
            ok('invalid',j.ingest(raw)=='ignored' and view()['head']==cp4)
        record=json.loads(a); record['states'][0]['application']='00'*64
        ok('invalid',j.ingest(enc(record))=='ignored')
        record=json.loads(a); record['signatures'].reverse()
        ok('invalid',j.ingest(enc(record))=='ignored')
        record=json.loads(a); record['manifest']['head']='00'*64
        ok('invalid',j.ingest(enc(record))=='ignored')
        ok('conflict',j.ingest(f)=='retained' and view()['status']=='conflict')
        ok('conflict',j.acknowledge(cp4)['status']=='conflict')
        j.close(); j=Journal(dbpath,p,g,ders)
        ok('restart',view(cp4)['status']=='conflict')
        j.close()
        # Checkpoint kept independently: older valid archive cannot pass the floor.
        old=Journal(path/'old.sqlite',p,g,ders,create=True)
        ok('checkpoint',old.ingest(a)=='retained' and old.view(cp2)['head']==cp2)
        ok('checkpoint',old.view(cp3)['status']=='checkpoint-missing')
        old.acknowledge(cp0)
        # Model an interrupted transaction: uncommitted row deletion is rolled back on close.
        old.db.execute('BEGIN IMMEDIATE'); old.db.execute('DELETE FROM batches'); old.close()
        old=Journal(path/'old.sqlite',p,g,ders)
        ok('restart',old.view(cp2)['head']==cp2)
        # Abrupt process termination before commit: recover the original journal.
        old.close()
        crash = subprocess.run([sys.executable, '-c',
            'import sqlite3,sys,os; c=sqlite3.connect(sys.argv[1]); c.execute("BEGIN IMMEDIATE"); c.execute("DELETE FROM batches"); os._exit(17)',
            str(path/'old.sqlite')], timeout=10)
        ok('restart',crash.returncode==17)
        old=Journal(path/'old.sqlite',p,g,ders)
        ok('restart',old.view(cp2)['head']==cp2)
        # Independently retained local acknowledgement blocks an archive gap.
        old.db.execute('DELETE FROM batches')
        ok('checkpoint',old.view(cp0)['status']=='checkpoint-missing')
        old.close()
        # Cross-batch terminal conflict with a separately approved later state.
        early_final=next_state(s1,'stop','final')
        late=next_state(s3,'after-stop')
        alt=Journal(path/'alt.sqlite',p,g,ders,create=True)
        ok('conflict',alt.ingest(signed(s1,[early_final]))=='retained')
        ok('conflict',alt.ingest(signed(s3,[late]))=='retained' and alt.view(cp0)['status']=='conflict')
        alt.close()
        # Invalid records cannot be loaded as evidence, even after a storage fault.
        bad=Journal(path/'bad.sqlite',p,g,ders,create=True)
        bad.db.execute('INSERT INTO batches VALUES (?,?)',('00'*64,b'{}'))
        ok('corruption',bad.view(cp0)['status']=='archive-invalid'); bad.close()
        bad=Journal(path/'badid.sqlite',p,g,ders,create=True)
        bad.db.execute('INSERT INTO batches VALUES (?,?)',('00'*64,a))
        ok('corruption',bad.view(cp0)['status']=='archive-invalid'); bad.close()
        # Explicit creation/reopen and independent scope pins.
        for name,fn in [('missing',lambda:Journal(path/'absent.sqlite',p,g,ders)),
                        ('overwrite',lambda:Journal(dbpath,p,g,ders,create=True)),
                        ('foreign',lambda:Journal(dbpath,{**p,'contract':'00'*32},g,ders))]:
            try: fn()
            except (OSError,ValueError,sqlite3.Error): ok('pin',True)
            else: raise AssertionError(name)
        # Budget overflow persists across reopen. All inserted batches have real approvals.
        cap=Journal(path/'cap.sqlite',p,g,ders,create=True)
        for i in range(MAX_RECORDS+1):
            r=cap.ingest(signed(g,[next_state(g,'variant-'+str(i))]))
            ok('budget',r==('retained' if i<MAX_RECORDS else 'archive-budget'))
        ok('budget',cap.view(cp0)['status']=='archive-budget'); cap.close()
        cap=Journal(path/'cap.sqlite',p,g,ders)
        ok('budget',cap.view(cp0)['status']=='archive-budget'); cap.close()
        # Maximum STATE-02 batch, including transport encoding, fits the archive bound.
        full=[]; parent=g
        for i in range(256):
            parent=next_state(parent,'long-'+str(i)); full.append(parent)
        full_raw=signed(g,full)
        long=Journal(path/'long.sqlite',p,g,ders,create=True)
        ok('full_batch',len(full_raw)<=MAX_RECORD_BYTES and long.ingest(full_raw)=='retained')
        ok('full_batch',long.view(cp0)['head']==checkpoint(p,full[-1]) and long.view(cp0)['approved_states']==256)
        long.close()
        # Pure replay permutations after independent real verification of each transcript.
        import itertools
        ts=[checked_record(p,ders,raw)[1] for raw in (a,b,c,f)]
        for mask in range(16):
            t=[ts[i] for i in range(4) if mask&(1<<i)]
            expected=inspect_history(p,g,t,cp0,cp0)
            for order in itertools.permutations(t):
                ok('permutation',inspect_history(p,g,order,cp0,cp0)==expected)
        return {'status':'SIGNED_JOURNAL_REFERENCE_PASS','checks':sum(groups.values()),'groups':groups,
                'archive_record_limit':MAX_RECORDS,'record_bytes_limit':MAX_RECORD_BYTES,
                'full_256_record_bytes':len(full_raw),
                'openssl':ssl('version').decode().strip(),'sqlite':sqlite3.sqlite_version,
                'limits':['synthetic two-member roster; original scope and genesis independently pinned',
                          'local SQLite transaction/reopen test only; no adversarial rollback protection',
                          'no upstream TypeScript interop, root standing, timestamps or chain verification',
                          'no production storage, spend or global freshness verdict']}


if __name__=='__main__':
    print(json.dumps(run(),sort_keys=True,indent=2))
