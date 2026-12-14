"""Experimental Q-Proof range commitments, synthetic off-chain fixtures only."""
import hashlib
import json
import pathlib
import subprocess
import tempfile
from contract_batch_reference import (
    LIMIT, BATCH, enc, dual, exact, hx, integer, keyid, scope_id,
    state_id, batch_message, verify_votes, ssl,
)

CONTEXT = 'QPROOF/STATE-RANGE/v2'
MAX_SEQ = 2**32-1
SIG_BYTES = 17088


def digest(tag, data):
    b = tag.encode('ascii') + b'\n' + data
    return hashlib.sha256(b).digest() + hashlib.sha3_256(b).digest()


def u32(n):
    return n.to_bytes(4, 'big')


def tree(scope, first, ids):
    if not hx(scope,128) or not integer(first,1,MAX_SEQ) or not 1<=len(ids)<=LIMIT or first+len(ids)-1>MAX_SEQ:
        raise ValueError('range bounds')
    if not all(hx(x,128) for x in ids):
        raise ValueError('state IDs')
    n = len(ids)
    prefix = bytes.fromhex(scope)+u32(first)+u32(n)
    leaves = [digest('QPROOF/RANGE-LEAF/v2',prefix+u32(i)+bytes.fromhex(sid)) for i,sid in enumerate(ids)]
    width = 1 << (n-1).bit_length()
    leaves += [digest('QPROOF/RANGE-PAD/v2',prefix+u32(i)) for i in range(n,width)]
    levels = [leaves]
    while len(levels[-1])>1:
        l = levels[-1]
        levels.append([digest('QPROOF/RANGE-NODE/v2',l[i]+l[i+1]) for i in range(0,len(l),2)])
    return levels


def manifest(p, prior, states):
    m = batch_message(p,prior,states)  # validates actual bodies, amounts and continuity
    ids = [state_id(p,s) for s in states]
    return {'format':'qproof-state-range-v2','scope':m['scope'],'first':m['first'],
            'count':len(ids),'previous':m['previous'],'head':ids[-1],
            'terminal':states[-1]['kind']=='final','root':tree(m['scope'],m['first'],ids)[-1][0].hex()}


def header_ok(p,m):
    return (exact(m,'format scope first count previous head terminal root') and
            m['format']=='qproof-state-range-v2' and m['scope']==scope_id(p) and
            integer(m['first'],1,MAX_SEQ) and integer(m['count'],1,LIMIT) and
            m['first']+m['count']-1<=MAX_SEQ and type(m['terminal']) is bool and
            all(hx(m[k],128) for k in ('previous','head','root')))


def signed_header(p,m,ders,votes):
    return header_ok(p,m) and verify_votes(p,ders,m,votes,CONTEXT)


def full_ok(p,prior,states,m,ders,votes):
    try:
        return header_ok(p,m) and enc(m)==enc(manifest(p,prior,states)) and signed_header(p,m,ders,votes)
    except (ValueError,TypeError,KeyError,OSError,subprocess.SubprocessError):
        return False


def index_ok(p,m,ids,head,ders,votes):
    """Authenticate ID index and head body ONLY; not a full transcript replay."""
    try:
        if not header_ok(p,m) or type(ids) is not list or len(ids)!=m['count']:
            return False
        if len(set(ids))!=len(ids) or ids[-1]!=m['head']:
            return False
        if tree(m['scope'],m['first'],ids)[-1][0].hex()!=m['root']:
            return False
        if (state_id(p,head)!=m['head'] or head['seq']!=m['first']+m['count']-1 or
                (head['kind']=='final')!=m['terminal'] or head['prev']!=(ids[-2] if len(ids)>1 else m['previous'])):
            return False
        return signed_header(p,m,ders,votes)
    except (ValueError,TypeError,KeyError,OSError,subprocess.SubprocessError):
        return False


def proof(m,ids,i):
    if not integer(i,0,len(ids)-1): raise ValueError('index')
    levels = tree(m['scope'],m['first'],ids)
    path = []
    for level in levels[:-1]:
        path.append(level[i^1].hex())
        i >>= 1
    return path


def path_ok(p,m,seq,sid,path):
    if (not header_ok(p,m) or not integer(seq,m['first'],m['first']+m['count']-1) or
            not hx(sid,128) or type(path) is not list or len(path)!=(m['count']-1).bit_length() or
            not all(hx(x,128) for x in path)):
        return False
    i = seq-m['first']
    if i==m['count']-1 and sid!=m['head']:
        return False
    prefix = bytes.fromhex(m['scope'])+u32(m['first'])+u32(m['count'])
    node = digest('QPROOF/RANGE-LEAF/v2',prefix+u32(i)+bytes.fromhex(sid))
    for sibling in path:
        s = bytes.fromhex(sibling)
        node = digest('QPROOF/RANGE-NODE/v2',s+node if i&1 else node+s)
        i >>= 1
    return node.hex()==m['root']


def opening_ok(p,opening,ders):
    try:
        m,v,seq,sid,path = opening
        return path_ok(p,m,seq,sid,path) and signed_header(p,m,ders,v)
    except (ValueError,TypeError,KeyError,OSError,subprocess.SubprocessError):
        return False


def conflict(p,a,b,ders):
    """Two authenticated, inconsistent slot commitments; no spend verdict."""
    return (opening_ok(p,a,ders) and opening_ok(p,b,ders) and a[2]==b[2] and a[3]!=b[3])


def frame(data):
    return u32(len(data))+data


def full_bytes(m,votes,prior,states):
    return b'QRF2'+frame(enc(m))+b''.join(votes)+frame(enc(prior))+frame(enc(states))


def index_bytes(m,votes,ids,head):
    return b'QRI2'+frame(enc(m))+b''.join(votes)+b''.join(bytes.fromhex(x) for x in ids)+frame(enc(head))


def opening_bytes(o):
    m,v,seq,sid,path = o
    return b'QRO2'+frame(enc(m))+b''.join(v)+u32(seq)+bytes.fromhex(sid)+b''.join(bytes.fromhex(x) for x in path)


def run():
    groups = {}
    def ok(g,b):
        if not b: raise AssertionError(g)
        groups[g] = groups.get(g,0)+1
    with tempfile.TemporaryDirectory() as tmp:
        pth=pathlib.Path(tmp)
        def gen(i):
            k=pth/('fixture-'+str(i)+'.pem'); ssl('genpkey','-algorithm','SLH-DSA-SHA2-128f','-out',k)
            der=ssl('pkey','-in',k,'-pubout','-outform','DER'); return keyid(der),der,k
        keys=sorted(gen(i) for i in range(2)); ders=[k[1] for k in keys]
        p={'network':'11'*32,'contract':'22'*32,'funding_txid':'33'*32,'vout':0,'policy':'44'*64,
           'total':100000,'roster':[k[0] for k in keys]}
        g={'seq':0,'prev':'','kind':'genesis','application':'55'*64,'alloc':[50000,49000],'fee':1000}
        def sign(m,ctx=CONTEXT):
            (pth/'message').write_bytes(enc(m))
            return [ssl('pkeyutl','-sign','-rawin','-inkey',k[2],'-in',pth/'message','-pkeyopt','context-string:'+ctx) for k in keys]
        def next_state(s,name,kind='amend'):
            i=s['seq']+1
            return {'seq':i,'prev':state_id(p,s),'kind':kind,'application':dual('fixture',name),
                    'alloc':[50000-i,49000+i],'fee':1000}
        states=[]; prior=g
        for i in range(LIMIT):
            prior=next_state(prior,'state-'+str(i)); states.append(prior)
        rows=[]
        for n in (1,3,16,64,255,256):
            ss=states[:n]; ids=[state_id(p,s) for s in ss]; m=manifest(p,g,ss); v=sign(m)
            ok('full',full_ok(p,g,ss,m,ders,v))
            ok('index',index_ok(p,m,ids,ss[-1],ders,v))
            for i,sid in enumerate(ids):
                ok('paths',path_ok(p,m,m['first']+i,sid,proof(m,ids,i)))
            o=(m,v,m['first'],ids[0],proof(m,ids,0))
            ok('opening',opening_ok(p,o,ders))
            rows.append({'states':n,'full_bytes':len(full_bytes(m,v,g,ss)),
                         'index_bytes':len(index_bytes(m,v,ids,ss[-1])),
                         'opening_bytes':len(opening_bytes(o)), 'path_bytes':64*len(o[4])})
        # Different segmentation over an already approved identical state.
        m2=manifest(p,states[6],states[7:10]); v2=sign(m2); ids2=[state_id(p,s) for s in states[7:10]]
        a=(m,v,8,ids[7],proof(m,ids,7)); b=(m2,v2,8,ids2[0],proof(m2,ids2,0))
        ok('overlap',opening_ok(p,a,ders) and opening_ok(p,b,ders) and not conflict(p,a,b,ders))
        alt=next_state(states[6],'different approved fixture'); mf=manifest(p,states[6],[alt]); vf=sign(mf)
        f=(mf,vf,8,state_id(p,alt),[])
        ok('overlap',conflict(p,a,f,ders) and conflict(p,f,a,ders))
        other=(m,v,9,ids[8],proof(m,ids,8))
        ok('overlap',not conflict(p,other,f,ders))
        # A selective opening does not disclose the state body or certify its validity.
        invalid_id='aa'*64
        invented={**mf,'head':invalid_id,'root':tree(mf['scope'],8,[invalid_id])[-1][0].hex()}
        iv=sign(invented)
        ok('scope_limit',opening_ok(p,(invented,iv,8,invalid_id,[]),ders))
        ok('scope_limit',not full_ok(p,states[6],[alt],invented,ders,iv))
        ok('scope_limit',not index_ok(p,invented,[invalid_id],alt,ders,iv))
        ok('scope_limit',not full_ok(p,g,states[:-1],m,ders,v))
        for bad in (ids[:-1],ids[::-1],ids[:10]+['00'*64]+ids[11:],ids[:10]+[ids[0]]+ids[11:]):
            ok('negative_index',not index_ok(p,m,bad,states[-1],ders,v))
        ok('negative_index',not index_ok(p,m,ids,states[-2],ders,v))
        ok('negative_index',not index_ok(p,m,ids,{**states[-1],'kind':'final'},ders,v))
        for k,val in [('scope','00'*64),('first',2),('count',255),('previous','00'*64),('head','00'*64),('terminal',True),('root','00'*64),('format','other')]:
            ok('negative_header',not index_ok(p,{**m,k:val},ids,states[-1],ders,v))
        ok('negative_header',not index_ok(p,{**m,'count':True},ids,states[-1],ders,v))
        ok('negative_header',not index_ok(p,{**m,'first':MAX_SEQ},ids,states[-1],ders,v))
        ok('negative_signature',not index_ok(p,m,ids,states[-1],ders,sign(m,BATCH)))
        ok('negative_signature',not index_ok(p,m,ids,states[-1],ders,v[::-1]))
        ok('negative_signature',not index_ok(p,m,ids,states[-1],ders,[v[0]]))
        ok('negative_signature',not opening_ok({**p,'network':'00'*32},a,ders))
        for seq,sid,path in [(9,a[3],a[4]),(8,'00'*64,a[4]),(8,a[3],a[4][:-1]),(8,a[3],a[4]+['00'*64]),
                             (8,a[3],['00'*64]+a[4][1:]),(0,a[3],a[4]),(257,a[3],a[4]),(True,a[3],a[4])]:
            ok('negative_opening',not opening_ok(p,(m,v,seq,sid,path),ders))
        end={**states[3],'kind':'final'}; mt=manifest(p,g,states[:3]+[end]); vt=sign(mt)
        ok('terminal',full_ok(p,g,states[:3]+[end],mt,ders,vt))
        ok('terminal',index_ok(p,mt,[state_id(p,s) for s in states[:3]+[end]],end,ders,vt))
        ok('terminal',not full_ok(p,g,states[:3]+[end,states[4]],mt,ders,vt))
        return {'status':'RANGE_REFERENCE_PASS','checks':sum(groups.values()),'groups':groups,'rows':rows,
                'overlap_conflict_pair_bytes':len(opening_bytes(a))+len(opening_bytes(f)),
                'openssl':ssl('version').decode().strip(),
                'limits':['new signature domain, not compactable STATE-02 signatures',
                          'index and opening authenticate commitments, not full history validity',
                          'full bodies needed for independent semantic replay',
                          'no persistence, standing, chain or payout verdict']}


if __name__=='__main__':
    print(json.dumps(run(),sort_keys=True,indent=2))
