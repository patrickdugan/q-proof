"""Synthetic, off-chain Q-Proof state-batch evidence. No wallet or spend API."""
import hashlib
import json
import pathlib
import re
import subprocess
import tempfile

MAX = 2_100_000_000_000_000
LIMIT = 256
BATCH = 'QPROOF/STATE-BATCH/v1'
HEAD = 'QPROOF/STATE-HEAD/v1'
DIRECT = 'QPROOF/STATE-DIRECT/v1'
PREFIX = bytes.fromhex('3030300b0609608648016503040315032100')


def enc(x):
    return json.dumps(x, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')


def dual(domain, x):
    b = domain.encode('ascii') + b'\n' + enc(x)
    return hashlib.sha256(b).hexdigest() + hashlib.sha3_256(b).hexdigest()


def exact(x, fields):
    return type(x) is dict and set(x) == set(fields.split())


def hx(x, n):
    return type(x) is str and re.fullmatch('[0-9a-f]{'+str(n)+'}', x) is not None


def integer(x, lo, hi):
    return type(x) is int and lo <= x <= hi


def keyid(der):
    if type(der) is not bytes or len(der) != 50 or not der.startswith(PREFIX):
        raise ValueError('invalid SLH key')
    return 'key_' + hashlib.sha384(der).hexdigest()


def scope_id(p):
    if not exact(p, 'network contract funding_txid vout policy total roster'):
        raise ValueError('scope fields')
    keys = p['roster']
    if not (all(hx(p[k],64) for k in ('network','contract','funding_txid')) and hx(p['policy'],128)
            and integer(p['vout'],0,2**32-1) and integer(p['total'],1,MAX)
            and type(keys) is list and len(keys)==2 and all(type(k) is str and k.startswith('key_') and hx(k[4:],96) for k in keys)
            and keys[0] < keys[1]):
        raise ValueError('scope values')
    return dual('QPROOF/STATE-SCOPE/v1',p)


def state_id(p,s):
    if not exact(s, 'seq prev kind application alloc fee'):
        raise ValueError('state fields')
    a = s['alloc']
    if not (integer(s['seq'],0,2**32-1) and hx(s['application'],128)
            and s['kind'] in ('genesis','amend','final') and type(a) is list and len(a)==2
            and all(integer(v,0,MAX) for v in a) and integer(s['fee'],0,MAX)
            and sum(a)+s['fee']==p['total']):
        raise ValueError('state values')
    if s['seq']==0:
        if s['kind']!='genesis' or s['prev']!='': raise ValueError('genesis')
    elif s['kind']=='genesis' or not hx(s['prev'],128): raise ValueError('predecessor')
    return dual('QPROOF/STATE-ID/v1',{'scope':scope_id(p),'state':s})


def batch_message(p, previous, states):
    # previous is the independently pinned, already recognized state in this reference.
    prev_id = state_id(p,previous)
    if type(states) is not list or not 1<=len(states)<=LIMIT: raise ValueError('batch bound')
    last = previous
    for s in states:
        sid = state_id(p,s)
        if last['kind']=='final' or s['seq']!=last['seq']+1 or s['prev']!=state_id(p,last):
            raise ValueError('noncontiguous or terminal')
        last = s
    return {'format':'qproof-state-batch-v1','scope':scope_id(p),'first':states[0]['seq'],
            'count':len(states),'previous':prev_id,'head':sid,
            'transcript':dual('QPROOF/STATE-TRANSCRIPT/v1',states)}


def head_message(p,state):
    # A separate attestation of only the presented state, not a history certificate.
    return {'format':'qproof-state-head-v1','scope':scope_id(p),'head':state_id(p,state),'seq':state['seq']}


def direct_message(p,state):
    return {'format':'qproof-state-direct-v1','scope':scope_id(p),'state':state}


def ssl(*args):
    return subprocess.run(['openssl',*map(str,args)],check=True,capture_output=True,timeout=20).stdout


def verify_votes(p, ders, message, signatures, context):
    if type(ders) is not list or [keyid(k) for k in ders]!=p['roster'] or type(signatures) is not list or len(signatures)!=2:
        return False
    with tempfile.TemporaryDirectory() as tmp:
        path=pathlib.Path(tmp)
        (path/'m').write_bytes(enc(message))
        for der,sig in zip(ders,signatures):
            if type(sig) is not bytes or len(sig)!=17088: return False
            (path/'k').write_bytes(der); (path/'s').write_bytes(sig)
            try:
                ssl('pkeyutl','-verify','-rawin','-pubin','-inkey',path/'k','-keyform','DER',
                    '-in',path/'m','-sigfile',path/'s','-pkeyopt','context-string:'+context)
            except subprocess.CalledProcessError:
                return False
    return True


def verify_batch(p, previous, states, manifest, ders, signatures):
    try:
        expected=batch_message(p,previous,states)
        return exact(manifest,'format scope first count previous head transcript') and enc(manifest)==enc(expected) and verify_votes(p,ders,expected,signatures,BATCH)
    except (ValueError,TypeError,KeyError,OSError,subprocess.SubprocessError):
        return False


def run():
    groups={}
    def ok(g,v):
        if not v: raise AssertionError(g)
        groups[g]=groups.get(g,0)+1
    with tempfile.TemporaryDirectory() as tmp:
        path=pathlib.Path(tmp)
        def gen(i):
            priv=path/('synthetic-'+str(i)+'.pem')
            ssl('genpkey','-algorithm','SLH-DSA-SHA2-128f','-out',priv)
            der=ssl('pkey','-in',priv,'-pubout','-outform','DER')
            return keyid(der),der,priv
        keys=sorted([gen(0),gen(1),gen(2)])
        ders=[k[1] for k in keys[:2]]
        p={'network':'11'*32,'contract':'22'*32,'funding_txid':'33'*32,'vout':0,'policy':'44'*64,
           'total':100000,'roster':[k[0] for k in keys[:2]]}
        genesis={'seq':0,'prev':'','kind':'genesis','application':'55'*64,'alloc':[50000,49000],'fee':1000}
        def sign(m,context=BATCH,order=(0,1)):
            (path/'m').write_bytes(enc(m))
            return [ssl('pkeyutl','-sign','-rawin','-inkey',keys[i][2],'-in',path/'m','-pkeyopt','context-string:'+context) for i in order]
        states=[]; prev=genesis
        for i in range(1,LIMIT+1):
            s={'seq':i,'prev':state_id(p,prev),'kind':'amend','application':dual('fixture',i),'alloc':[50000-i,49000+i],'fee':1000}
            states.append(s); prev=s
        rows=[]
        for n in (1,4,16,64,256):
            ss=states[:n]; m=batch_message(p,genesis,ss); votes=sign(m)
            ok('batch_crypto',verify_batch(p,genesis,ss,m,ders,votes))
            ok('signature_size',sum(map(len,votes))==34176)
            direct_bytes=34176*n
            batch_bytes=sum(map(len,votes))+len(enc(m))
            rows.append({'states':n,'direct_signature_bytes':direct_bytes,'batch_signature_bytes':sum(map(len,votes)),
                         'batch_manifest_bytes':len(enc(m)),'transcript_bytes':len(enc(ss)),
                         'batch_signature_and_manifest_bytes':batch_bytes})
        ss=states[:4]; m=batch_message(p,genesis,ss); votes=sign(m)
        def check(ss=ss,m=m,der=ders,v=votes,pin=p,prior=genesis): return verify_batch(pin,prior,ss,m,der,v)
        ok('batch_crypto',check())
        for bad in (ss[:-1],ss[1:],ss[:1]+ss[2:],list(reversed(ss)),ss+[ss[-1]],[],states+[states[-1]]):
            ok('history',not check(ss=bad))
        for key,value in [('seq',99),('prev','00'*64),('kind','final'),('application','00'*64),('alloc',[1,2]),('fee',0)]:
            changed=[dict(s) for s in ss]; changed[1][key]=value
            ok('history',not check(ss=changed))
        altered=dict(genesis); altered['application']='00'*64
        ok('history',not check(prior=altered))
        for k,v in [('scope','00'*64),('first',2),('count',3),('previous','00'*64),('head','00'*64),('transcript','00'*64),('format','other')]:
            bad={**m,k:v}
            ok('manifest',not check(m=bad))
            ok('manifest_signed_wrong',not check(m=bad,v=sign(bad)))
        for k,v in [('network','00'*32),('contract','00'*32),('funding_txid','00'*32),('vout',1),('policy','00'*64),('total',100001),('roster',list(reversed(p['roster'])))]:
            ok('scope',not check(pin={**p,k:v}))
        for bad in ([votes[0]],votes[::-1],[votes[0],votes[0]],[votes[0],votes[1][:-1]],
                    [bytes([votes[0][0]^1])+votes[0][1:],votes[1]],sign(m,order=(0,2)),sign(m,HEAD)):
            ok('votes',not check(v=bad))
        ok('votes',not check(der=ders[::-1]))
        ok('votes',not check(der=[ders[0],keys[2][1]]))
        hm=head_message(p,ss[-1]); hv=sign(hm,HEAD)
        ok('head_only',verify_votes(p,ders,hm,hv,HEAD))
        ok('head_only',not check(v=hv))
        ok('head_only',not verify_votes(p,ders,hm,hv,BATCH))
        ok('head_only',not verify_votes(p,ders,hm,votes,HEAD))
        for s in ss:
            dm=direct_message(p,s); dv=sign(dm,DIRECT)
            ok('direct_crypto',verify_votes(p,ders,dm,dv,DIRECT))
            ok('direct_crypto',not check(v=dv))
        last={**ss[-1],'kind':'final'}; terminal=ss[:-1]+[last]
        tm=batch_message(p,genesis,terminal)
        ok('terminal',check(ss=terminal,m=tm,v=sign(tm)))
        ok('terminal',not check(ss=[states[4]],prior=last))
        m2=batch_message(p,ss[-1],states[4:8])
        ok('successor',check(ss=states[4:8],prior=ss[-1],m=m2,v=sign(m2)))
        ok('successor',not check(ss=states[4:8],m=m2,v=sign(m2)))
        return {'status':'SIGNED_BATCH_REFERENCE_PASS','checks':sum(groups.values()),'groups':groups,'rows':rows,
                'openssl':ssl('version').decode().strip(), 'limits':['synthetic two-key unanimous roster and independently pinned prior state',
                'full batch disclosed and approved after its contents are known','no durable journal, chain, timestamp, identity or standing verification',
                'no selective disclosure, spend authority, or production wire format']}


if __name__=='__main__':
    print(json.dumps(run(),sort_keys=True,indent=2))
