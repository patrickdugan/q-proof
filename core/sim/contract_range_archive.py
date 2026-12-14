"""STATE-05: local synthetic signed range index and historical archive."""
import copy
import json
import os
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from contract_batch_reference import enc, dual, hx, integer, keyid, scope_id, state_id, ssl
from contract_batch_journal import inspect_history, checkpoint
from contract_range_reference import (CONTEXT, SIG_BYTES, header_ok, manifest, full_ok,
    index_ok, opening_ok, conflict, proof, digest, full_bytes, index_bytes, opening_bytes)

CAP = 32
FULL_MAX = 160000
INDEX_MAX = 60000
OPEN_MAX = 40000


class Reader:
    def __init__(self, raw, cap, magic):
        if type(raw) is not bytes or len(raw)>cap or raw[:4]!=magic:
            raise ValueError('frame')
        self.raw, self.pos = raw, 4

    def take(self,n):
        if n<0 or self.pos+n>len(self.raw): raise ValueError('truncated')
        out=self.raw[self.pos:self.pos+n]; self.pos+=n; return out

    def number(self): return int.from_bytes(self.take(4),'big')

    def obj(self,cap):
        n=self.number()
        if not 1<=n<=cap: raise ValueError('JSON size')
        raw=self.take(n)
        try:
            out=json.loads(raw.decode('ascii'))
            if enc(out)!=raw: raise ValueError('noncanonical JSON')
            return out
        except (UnicodeError, ValueError, RecursionError, OverflowError, TypeError) as e:
            raise ValueError('JSON frame') from e

    def end(self):
        if self.pos!=len(self.raw): raise ValueError('trailing bytes')


def prefix(p,r):
    m=r.obj(1024)
    if not header_ok(p,m): raise ValueError('manifest')
    return m,[r.take(SIG_BYTES),r.take(SIG_BYTES)]


def decode_full(p,ders,raw):
    r=Reader(raw,FULL_MAX,b'QRF2'); m,v=prefix(p,r)
    prior=r.obj(1024); states=r.obj(120000); r.end()
    if not full_ok(p,prior,states,m,ders,v): raise ValueError('full verification')
    return m,v,prior,states


def decode_index(p,ders,raw):
    r=Reader(raw,INDEX_MAX,b'QRI2'); m,v=prefix(p,r)
    ids=[r.take(64).hex() for _ in range(m['count'])]; head=r.obj(1024); r.end()
    if not index_ok(p,m,ids,head,ders,v): raise ValueError('index verification')
    return m,v,ids,head


def decode_open(p,ders,raw):
    r=Reader(raw,OPEN_MAX,b'QRO2'); m,v=prefix(p,r)
    seq=r.number(); sid=r.take(64).hex()
    o=(m,v,seq,sid,[r.take(64).hex() for _ in range((m['count']-1).bit_length())]); r.end()
    if not opening_ok(p,o,ders): raise ValueError('opening verification')
    return o


def index_from(p,record):
    m,v,_,states=record
    return index_bytes(m,v,[state_id(p,s) for s in states],states[-1])


def range_id(m): return dual('QPROOF/RANGE-ID/v2',m)
def archive_id(raw): return digest('QPROOF/RANGE-ARCHIVE/v2',raw).hex()


def anchor0(pin): return dual('QPROOF/INDEX-CATALOG-EMPTY/v1',pin)
def extend(h,bid,aid): return dual('QPROOF/INDEX-CATALOG-STEP/v1',[h,bid,aid])


class Store:
    """Reference only: local trusted filesystem, single writer, external pins.

    Archive-first publication can leave an unreferenced file after interruption.
    It cannot commit a catalog row before writing and syncing its archive file.
    External catalog checkpoints are locally authenticated outside this store.
    """
    def __init__(self,db,archive,p,g,ders,create=False,capacity=CAP):
        self.p,self.g,self.ders=copy.deepcopy(p),copy.deepcopy(g),list(ders)
        if g['seq']!=0 or g['kind']!='genesis' or [keyid(k) for k in ders]!=p['roster']:
            raise ValueError('pins')
        if not integer(capacity,1,CAP): raise ValueError('capacity')
        self.capacity=capacity
        self.pin={'scope':scope_id(p),'genesis':state_id(p,g),'capacity':capacity}
        self.archive=pathlib.Path(archive).resolve(); db=pathlib.Path(db).resolve()
        if create:
            self.archive.mkdir()
            with db.open('xb'): pass
        if not self.archive.is_dir(): raise ValueError('missing archive directory')
        self.db=sqlite3.connect(db.as_uri()+'?mode=rw',uri=True,isolation_level=None)
        try:
            self.db.execute('PRAGMA synchronous=FULL')
            if create:
                with self.tx():
                    self.db.execute('CREATE TABLE meta (slot INTEGER PRIMARY KEY CHECK(slot=1), pin BLOB NOT NULL, overflow INTEGER NOT NULL CHECK(overflow IN (0,1)))')
                    self.db.execute('CREATE TABLE ranges (ord INTEGER PRIMARY KEY, bid TEXT UNIQUE NOT NULL, aid TEXT NOT NULL, idx BLOB NOT NULL)')
                    self.db.execute('INSERT INTO meta VALUES (1,?,0)',(enc(self.pin),))
            self.checkpin()
        except BaseException:
            self.db.close(); raise

    def close(self): self.db.close()

    @contextmanager
    def tx(self):
        self.db.execute('BEGIN IMMEDIATE')
        try:
            yield; self.db.execute('COMMIT')
        except BaseException:
            if self.db.in_transaction: self.db.execute('ROLLBACK')
            raise

    def checkpin(self):
        rows=self.db.execute('SELECT slot,pin,overflow FROM meta LIMIT 2').fetchall()
        if len(rows)!=1 or rows[0][:2]!=(1,enc(self.pin)) or rows[0][2] not in (0,1):
            raise ValueError('archive pin')
        return bool(rows[0][2])

    def read_archive(self,aid):
        if not hx(aid,128): raise ValueError('archive identifier')
        with (self.archive/aid).open('rb') as f: raw=f.read(FULL_MAX+1)
        if len(raw)>FULL_MAX or archive_id(raw)!=aid: raise ValueError('archive mismatch')
        return raw

    def sync_archive(self):
        d=os.open(self.archive,os.O_RDONLY)
        try: os.fsync(d)
        finally: os.close(d)

    def publish(self,aid,raw):
        if not hx(aid,128) or len(raw)>FULL_MAX or archive_id(raw)!=aid: raise ValueError('publication identifier')
        dest=self.archive/aid
        if dest.exists():
            if self.read_archive(aid)!=raw: raise ValueError('archive collision')
            self.sync_archive()
            return
        # Private local directory, POSIX reference. Atomic no-overwrite publication.
        fd,tmp=tempfile.mkstemp(dir=self.archive,prefix='.pending-')
        try:
            with os.fdopen(fd,'wb') as f:
                f.write(raw); f.flush(); os.fsync(f.fileno())
            os.link(tmp,dest)
            self.sync_archive()
        finally: os.unlink(tmp)

    def rows(self,external):
        overflow=self.checkpin()
        if (type(external) is not dict or set(external)!={'count','catalog','overflow'} or
                not integer(external['count'],0,self.capacity) or not hx(external['catalog'],128) or
                type(external['overflow']) is not bool or (external['overflow'] and not overflow)):
            raise ValueError('external checkpoint')
        sizes=self.db.execute('SELECT ord,length(bid),length(aid),length(idx) FROM ranges ORDER BY ord LIMIT ?', (self.capacity+1,)).fetchall()
        if len(sizes)>self.capacity or any(row[:3]!=(i,128,128) or not integer(row[3],1,INDEX_MAX) for i,row in enumerate(sizes,1)):
            raise ValueError('index bounds')
        out=[]; chain=[anchor0(self.pin)]
        for ord_,bid,aid,raw in self.db.execute('SELECT ord,bid,aid,idx FROM ranges ORDER BY ord'):
            m,v,ids,head=decode_index(self.p,self.ders,raw)
            if range_id(m)!=bid or not hx(aid,128): raise ValueError('catalog row')
            chain.append(extend(chain[-1],bid,aid)); out.append((bid,aid,raw,m,v,ids,head))
        if external['count']>=len(chain) or chain[external['count']]!=external['catalog']:
            raise ValueError('catalog checkpoint missing')
        return out,{'count':len(out),'catalog':chain[-1],'overflow':overflow}

    def ingest(self,raw,external):
        try:
            rec=decode_full(self.p,self.ders,raw); bid=range_id(rec[0]); aid=archive_id(raw); idx=index_from(self.p,rec)
            with self.tx():
                rows,cp=self.rows(external)
                if cp['overflow']: return 'capacity-exhausted'
                if any(r[0]==bid for r in rows): return 'duplicate'
                if len(rows)>=self.capacity:
                    self.db.execute('UPDATE meta SET overflow=1 WHERE slot=1')
                    return 'capacity-exhausted'
                self.publish(aid,raw)
                self.db.execute('INSERT INTO ranges VALUES (?,?,?,?)',(len(rows)+1,bid,aid,idx))
                return 'retained'
        except (ValueError,TypeError,KeyError,OSError,sqlite3.Error,RecursionError): return 'unresolved'

    def commitments(self,external):
        """Commitment-only view and portable same-slot conflict witness."""
        try:
            with self.tx():
                rows,cp=self.rows(external); slots={}
                for _,_,_,m,v,ids,_ in rows:
                    for i,sid in enumerate(ids):
                        seq=m['first']+i
                        if seq in slots and slots[seq][3]!=sid:
                            old=slots[seq]
                            ai=old[1]
                            o1=(old[0],old[2],seq,old[3],proof(old[0],old[4],ai))
                            o2=(m,v,seq,sid,proof(m,ids,i))
                            return {'status':'commitment-conflict','checkpoint':cp,'openings':[opening_bytes(o1),opening_bytes(o2)]}
                        slots[seq]=(m,i,v,sid,ids)
                return {'status':'capacity-exhausted' if cp['overflow'] else 'commitments-only','checkpoint':cp,'slots':len(slots)}
        except (ValueError,TypeError,KeyError,OSError,sqlite3.Error,RecursionError): return {'status':'unresolved'}

    def replay(self,external,head_floor):
        """Independent full-history replay; never promote an index-only view."""
        try:
            with self.tx():
                rows,cp=self.rows(external); transcripts=[]
                if cp['overflow']: return {'status':'capacity-exhausted','catalog_checkpoint':cp}
                for bid,aid,idx,*_ in rows:
                    rec=decode_full(self.p,self.ders,self.read_archive(aid))
                    if range_id(rec[0])!=bid or index_from(self.p,rec)!=idx: raise ValueError('archive/index mismatch')
                    transcripts.append(rec[3])
                out=inspect_history(self.p,self.g,transcripts,checkpoint(self.p,self.g),head_floor)
                return {**out,'catalog_checkpoint':cp}
        except (ValueError,TypeError,KeyError,OSError,sqlite3.Error,RecursionError): return {'status':'unresolved'}


def run():
    groups={}
    def ok(g,b):
        if not b: raise AssertionError(g)
        groups[g]=groups.get(g,0)+1
    def rejects(fn):
        try: fn()
        except (ValueError,TypeError,KeyError,RecursionError): return True
        return False
    with tempfile.TemporaryDirectory() as tmp:
        root=pathlib.Path(tmp)
        def gen(i):
            k=root/('fixture-'+str(i)+'.pem'); ssl('genpkey','-algorithm','SLH-DSA-SHA2-128f','-out',k)
            der=ssl('pkey','-in',k,'-pubout','-outform','DER'); return keyid(der),der,k
        keys=sorted(gen(i) for i in range(2)); ders=[k[1] for k in keys]
        p={'network':'11'*32,'contract':'22'*32,'funding_txid':'33'*32,'vout':0,'policy':'44'*64,'total':100000,'roster':[k[0] for k in keys]}
        g={'seq':0,'prev':'','kind':'genesis','application':'55'*64,'alloc':[50000,49000],'fee':1000}
        def nxt(s,name,kind='amend'):
            i=s['seq']+1
            return {'seq':i,'prev':state_id(p,s),'kind':kind,'application':dual('fixture',name),'alloc':[50000-i,49000+i],'fee':1000}
        def sign(m,ctx=CONTEXT):
            (root/'message').write_bytes(enc(m))
            return [ssl('pkeyutl','-sign','-rawin','-inkey',k[2],'-in',root/'message','-pkeyopt','context-string:'+ctx) for k in keys]
        def record(prior,ss):
            m=manifest(p,prior,ss); return full_bytes(m,sign(m),prior,ss)
        states=[]; prior=g
        for i in range(256): prior=nxt(prior,str(i)); states.append(prior)
        raw=record(g,states); rec=decode_full(p,ders,raw); idx=index_from(p,rec)
        m,v,ids,head=decode_index(p,ders,idx)
        o=(m,v,128,ids[127],proof(m,ids,127)); op=opening_bytes(o)
        ok('codec',full_bytes(*rec)==raw)
        ok('codec',index_bytes(m,v,ids,head)==idx)
        ok('codec',opening_bytes(decode_open(p,ders,op))==op)
        for data,decoder in [(raw,decode_full),(idx,decode_index),(op,decode_open)]:
            for bad in (b'',data[:-1],data+b'\x00',b'XXXX'+data[4:],data[:4]+b'\xff'*4+data[8:]):
                ok('codec_negative',rejects(lambda:decoder(p,ders,bad)))
            for i in (12,700,1000,len(data)-5):
                bad=bytearray(data); bad[i]^=1
                ok('codec_negative',rejects(lambda:decoder(p,ders,bytes(bad))))
        # Same state in a differently segmented range, plus a competing signed state.
        overlap=record(states[126],states[127:130]); fork=record(states[126],[nxt(states[126],'other')])
        db=root/'index.sqlite'; ar=root/'archive'; s=Store(db,ar,p,g,ders,True)
        cp0={'count':0,'catalog':anchor0(s.pin),'overflow':False}; floor=checkpoint(p,g)
        ok('journal',s.replay(cp0,floor)['approved_states']==0)
        ok('journal',s.ingest(overlap,cp0)=='retained' and s.replay(cp0,floor)['status']=='incomplete')
        ok('journal',s.ingest(raw,cp0)=='retained')
        r=s.replay(cp0,floor); cp2=r['catalog_checkpoint']; hf=checkpoint(p,states[-1])
        ok('journal',r['head']==hf and r['approved_states']==256)
        ok('journal',s.ingest(raw,cp2)=='duplicate')
        ok('journal',s.commitments(cp2)['status']=='commitments-only')
        ok('journal',s.replay(cp2,{'seq':256,'id':'00'*64})['status']=='checkpoint-missing')
        # Working index and cold archive are measured separately, using logical file sizes.
        work_payload=s.db.execute('SELECT SUM(length(idx)) FROM ranges').fetchone()[0]
        archive_payload=sum(f.stat().st_size for f in ar.iterdir())
        work_disk=db.stat().st_size
        # Matched full-record database, same schema and catalog fields. Logical file sizes.
        baseline=root/'full-baseline.sqlite'
        with sqlite3.connect(baseline) as full_db:
            s.db.backup(full_db)
            for aid, in full_db.execute('SELECT aid FROM ranges').fetchall():
                full_db.execute('UPDATE ranges SET idx=? WHERE aid=?',(s.read_archive(aid),aid))
            full_db.commit()
            full_db.execute('VACUUM')
        full_db.close()
        full_disk=baseline.stat().st_size
        ok('storage',work_disk<full_disk and work_disk+archive_payload>full_disk)
        s.close(); s=Store(db,ar,p,g,ders)
        ok('restart',s.replay(cp2,hf)['head']==hf)
        s.db.execute('BEGIN IMMEDIATE'); s.db.execute('DELETE FROM ranges'); s.close(); s=Store(db,ar,p,g,ders)
        ok('restart',s.replay(cp2,hf)['head']==hf)
        ok('conflict',s.ingest(fork,cp2)=='retained')
        c=s.commitments(cp2); cp3=c['checkpoint']
        ok('conflict',c['status']=='commitment-conflict' and conflict(p,*[decode_open(p,ders,x) for x in c['openings']],ders))
        ok('conflict',s.replay(cp3,hf)['status']=='conflict')
        s.close(); s=Store(db,ar,p,g,ders)
        ok('restart',s.commitments(cp3)['status']=='commitment-conflict')
        aid=archive_id(raw); file=ar/aid; file.unlink()
        ok('availability',s.replay(cp3,hf)['status']=='unresolved')
        ok('availability',s.commitments(cp3)['status']=='commitment-conflict')
        file.write_bytes(raw+b'x')
        ok('availability',s.replay(cp3,hf)['status']=='unresolved')
        file.write_bytes(raw)
        ok('availability',s.replay(cp3,hf)['status']=='conflict')
        # Ordinary accidental truncation of an observed conflict can leave the same head.
        # Independent catalog pin, unlike head floor alone, refuses this older view.
        s.db.execute('DELETE FROM ranges WHERE ord=3')
        ok('catalog',s.replay(cp2,hf)['head']==hf)
        ok('catalog',s.replay(cp3,hf)['status']=='unresolved')
        ok('catalog',s.commitments(cp3)['status']=='unresolved')
        ok('catalog',s.ingest(fork,cp3)=='unresolved')
        s.db.execute('UPDATE ranges SET idx=? WHERE ord=1',(b'bad',))
        ok('corruption',s.replay(cp2,hf)['status']=='unresolved'); s.close()
        # A catalog transaction interrupted by process exit leaves the old committed rows.
        proc=Store(root/'process.db',root/'process-ar',p,g,ders,True)
        ok('interruption',proc.ingest(raw,cp0)=='retained')
        cproc=proc.commitments(cp0)['checkpoint']; proc.close()
        crash=subprocess.run([sys.executable,'-c','import sqlite3,sys,os;c=sqlite3.connect(sys.argv[1]);c.execute("BEGIN IMMEDIATE");c.execute("DELETE FROM ranges");os._exit(17)',str(root/'process.db')],timeout=10)
        ok('interruption',crash.returncode==17)
        proc=Store(root/'process.db',root/'process-ar',p,g,ders)
        ok('interruption',proc.replay(cproc,hf)['head']==hf)
        # Publication before catalog commit can leave an orphan. It grants no recognition.
        proc.publish(archive_id(overlap),overlap)
        ok('interruption',proc.commitments(cproc)['checkpoint']==cproc)
        ok('interruption',proc.ingest(overlap,cproc)=='retained')
        proc.close()
        # Smaller, independently pinned capacity exercises durable refusal.
        small=Store(root/'small.db',root/'small-ar',p,g,ders,True,capacity=1)
        cs0={'count':0,'catalog':anchor0(small.pin),'overflow':False}
        ok('budget',small.ingest(raw,cs0)=='retained')
        ok('budget',small.ingest(overlap,cs0)=='capacity-exhausted')
        cs1=small.commitments(cs0)['checkpoint']
        ok('budget',cs1['overflow'] and small.replay(cs1,hf)['status']=='capacity-exhausted')
        small.close(); small=Store(root/'small.db',root/'small-ar',p,g,ders,capacity=1)
        ok('budget',small.replay(cs1,hf)['status']=='capacity-exhausted')
        small.db.execute('UPDATE meta SET overflow=0 WHERE slot=1')
        ok('budget',small.replay(cs1,hf)['status']=='unresolved'); small.close()
        # Terminal conflict in a disconnected, independently signed suffix.
        end=nxt(g,'terminal','final'); other=nxt(states[4],'later')
        t=Store(root/'terminal.db',root/'terminal-ar',p,g,ders,True)
        ok('terminal',t.ingest(record(g,[end]),cp0)=='retained')
        ok('terminal',t.ingest(record(states[4],[other]),cp0)=='retained')
        ok('terminal',t.replay(cp0,floor)['status']=='conflict'); t.close()
        # Index-only evidence is not an importable full history.
        ok('evidence_level',rejects(lambda:decode_full(p,ders,idx)))
        return {'status':'REFERENCE_PASS','checks':sum(groups.values()),'groups':groups,'full_256_bytes':len(raw),'index_256_bytes':len(idx),'opening_256_bytes':len(op),'two_ranges':{'index_payload_bytes':work_payload,'archive_payload_bytes':archive_payload,'index_sqlite_bytes':work_disk,'full_sqlite_bytes':full_disk,'combined_logical_bytes':work_disk+archive_payload},'openssl':ssl('version').decode().strip(),'sqlite':sqlite3.sqlite_version,'limits':['local POSIX single-writer reference','external catalog pin must be independently authenticated and retained','no chain or standing verdict','no production storage or TypeScript interoperability']}


if __name__=='__main__': print(json.dumps(run(),sort_keys=True,indent=2))
