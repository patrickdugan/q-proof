"""Public-vector verifier for Q-Proof P2TR and MuSig2 enrollment research.
No signing, nonce generation, transaction broadcasting, or standing verdicts.
Variable-time arithmetic is for public data only.
"""
import base64
import hashlib
import json

P = 2**256 - 2**32 - 977
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
     0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8)
B = bytes.fromhex


def h(b):
    return hashlib.sha256(b).digest()


def tag(name, data):
    t = h(name.encode('ascii'))
    return h(t+t+data)


def num(b):
    return int.from_bytes(b, 'big')


def xbytes(q):
    if q is None:
        raise ValueError('point at infinity')
    return q[0].to_bytes(32, 'big')


def lift(b):
    x = num(b)
    if len(b) != 32 or x >= P:
        raise ValueError('invalid x')
    c = (x*x*x+7) % P
    y = pow(c, (P+1)//4, P)
    if y*y % P != c:
        raise ValueError('invalid point')
    return x, y if y % 2 == 0 else P-y


def neg(q):
    return None if q is None else (q[0], (-q[1]) % P)


def compressed(b):
    if len(b) != 33 or b[0] not in (2,3):
        raise ValueError('invalid compressed key')
    q = lift(b[1:])
    return q if b[0] == 2 else neg(q)


def add(a,b):
    if a is None: return b
    if b is None: return a
    x,y = a; u,v = b
    if x == u and (y+v) % P == 0: return None
    m = (3*x*x*pow(2*y,-1,P) if x == u else (v-y)*pow(u-x,-1,P)) % P
    r = (m*m-x-u) % P
    return r, (m*(x-r)-y) % P


def mul(k,q):
    out = None
    for _ in range(k.bit_length()):
        if k & 1: out = add(out,q)
        q = add(q,q); k >>= 1
    return out


def schnorr_verify(pub,msg,sig):
    try:
        if len(msg)!=32 or len(sig)!=64: return False
        q = lift(pub); r,s = num(sig[:32]),num(sig[32:])
        if r>=P or s>=N: return False
        e = num(tag('BIP0340/challenge',sig[:32]+pub+msg)) % N
        t = add(mul(s,G),neg(mul(e,q)))
        return t is not None and t[1]%2==0 and t[0]==r
    except (ValueError,TypeError):
        return False


def bip322_digest(spk,msg,hash_type):
    # Simple virtual transaction, one input, zero amount, one OP_RETURN output.
    if len(spk)!=34 or spk[:2]!=B('5120') or hash_type not in (0,1):
        raise ValueError('unsupported simple profile')
    zero = bytes(4)
    challenge = B('0020')+tag('BIP0322-signed-message',msg)
    prev = zero+B('01')+bytes(32)+B('ffffffff')+bytes([len(challenge)])+challenge+zero
    prev += B('01')+bytes(8)+bytes([len(spk)])+spk+zero
    outpoint = h(h(prev))+zero
    output = bytes(8)+B('016a')
    return tag('TapSighash', bytes([0,hash_type])+zero+zero+h(outpoint)+h(bytes(8))+
               h(bytes([len(spk)])+spk)+h(zero)+h(output)+B('00')+zero)


def verify_simple(spk,msg,encoded):
    # Explicit smp only. Unsupported variants, including script paths, fail closed.
    try:
        if type(encoded) is not str or len(encoded)>100 or not encoded.startswith('smp') or len(msg)>4096:
            return False
        w = base64.b64decode(encoded[3:],validate=True)
        if base64.b64encode(w).decode('ascii')!=encoded[3:]: return False
        if len(w)==66 and w[:2]==B('0140'): ht=0
        elif len(w)==67 and w[:2]==B('0141') and w[-1]==1: ht=1
        else: return False
        return schnorr_verify(spk[2:],bip322_digest(spk,msg,ht),w[2:66])
    except (ValueError,TypeError):
        return False


def keyagg(keys):
    # BIP327 ordered compressed-key list. The standard permits repeats.
    if not 1<=len(keys)<=16: raise ValueError('reference key limit')
    second=next((k for k in keys if k!=keys[0]),bytes(33))
    L=tag('KeyAgg list',b''.join(keys)); q=None
    for k in keys:
        a=1 if k==second else num(tag('KeyAgg coefficient',L+k))%N
        q=add(q,mul(a,compressed(k)))
    if q is None: raise ValueError('point at infinity')
    return q


def public_tweak(q,t,xonly):
    if len(t)!=32 or num(t)>=N: raise ValueError('tweak range')
    if xonly and q[1]%2: q=neg(q)
    out=add(q,mul(num(t),G))
    if out is None: raise ValueError('point at infinity')
    return out


def taproot_script(internal,root=b''):
    if len(root) not in (0,32): raise ValueError('root width')
    return B('5120')+xbytes(public_tweak(lift(internal),tag('TapTweak',internal+root),True))


def enrolled_internal(keys):
    # Separate proposed policy: count distinct BIP340 identities, never list entries.
    # Individual identity authentication and signature consent remain external obligations.
    if not 2<=len(keys)<=16 or len({k[1:] for k in keys})!=len(keys):
        raise ValueError('duplicate or unsupported participants')
    return xbytes(keyagg(keys))


def run():
    groups={}
    def ok(group,v):
        if not v: raise AssertionError(group)
        groups[group]=groups.get(group,0)+1
    def rejects(fn):
        try: fn()
        except ValueError: return True
        return False
    # Public-only projections from bitcoin/bips c1adae92e056679a24d0849d46a9909e5f3cbf93.
    keys=list(map(B,[
        '02F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9',
        '03DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
        '023590A94E768F8E1815C2F24B4D80A8E3149316C3518CE7B7AD338368D038CA66',
        '020000000000000000000000000000000000000000000000000000000000000005',
        '02FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC30',
        '04F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9',
        '03935F972DA013F80AE011890FA89B67A27B7BE6CCB24D3274D18B2D4067F261A9',
        '03F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9']))
    cases=[([0,1,2],'90539EEDE565F5D054F32CC0C220126889ED1E5D193BAF15AEF344FE59D4610C'),
           ([2,1,0],'6204DE8B083426DC6EAF9502D27024D53FC826BF7D2012148A0575435DF54B2B'),
           ([0,0,0],'B436E3BAD62B8CD409969A224731C193D051162D8C5AE8B109306127DA3AA935'),
           ([0,0,1,1],'69BC22BFA5D106306E48A20679DE1D7389386124D07571D0D872686028C26A3E'),
           ([0,7],'A886A992E178FB725FA308586018634D0936AE8CC27299675D90947FFCE0B4A6')]
    for inds,want in cases: ok('bip327_valid',xbytes(keyagg([keys[i] for i in inds]))==B(want))
    for inds in ([0,3],[0,4],[5,0]): ok('bip327_invalid',rejects(lambda:keyagg([keys[i] for i in inds])))
    ok('bip327_invalid',rejects(lambda:public_tweak(keyagg(keys[:2]),N.to_bytes(32,'big'),True)))
    ok('bip327_invalid',rejects(lambda:public_tweak(keyagg([keys[6]]),B('252E4BD67410A76CDF933D30EAA1608214037F1B105A013ECCD3C5C184A6110B'),False)))
    ok('participant_policy',enrolled_internal(keys[:3])==B(cases[0][1]))
    ok('participant_policy',enrolled_internal(keys[:3][::-1])==B(cases[1][1]))
    for inds in ([0,0,0],[0,0,1,1],[0,7],[0],[]): ok('participant_policy',rejects(lambda:enrolled_internal([keys[i] for i in inds])))
    # BIP341 vector 0 (no script tree) and vector 1 (one leaf).
    ok('bip341',taproot_script(B('d6889cb081036e0faefa3a35157ad71086b123b2b144b649798b494c300a961d'))==B('512053a1f6e454df1aa2776a2814a721372d6258050de330b3c6d10ee8f4e0dda343'))
    ok('bip341',taproot_script(B('187791b6f712a8ea41c8ecdd0ee77fab3e85263b37e1ec18a3651926b3a6cf27'),B('5b75adecf53548f3ec6ad7d78383bf84cc57b55a3127c72b9a2481752dd88b21'))==B('5120147c9c57132f6e7ecddba9800bb0c4449251c92a1e60371ee77557b6620f3ea3'))
    # BIP322 generated simple P2TR and basic prefixless compatibility vector.
    spk=B('5120c038cb8c0c783475d76fba41a5866f7e80385898f10609855c20d2aced117127')
    msg=b'PURVOQ544B6HUATVBJZN5EZJUU'
    sig='smpAUB6B2Rbupzua8LTQIF06516wzl+cwKy1be8RgoiW0riyXdKwe6GTz/5Hnb37m67pJwIKCh+D5jDueG6KpvYpmu8'
    ok('bip322_public',verify_simple(spk,msg,sig))
    oldspk=B('5120841e2b917f27a9d75f7a32af76369f98991642081a4bd326f901fed20a673a33')
    oldsig='AUCJYOwOjxYAvatTAGYaVlNXBVyFuc4MwNQkOuK2tl8xhfKDONd0NjfYyNSYcRqeCp8hsAnCEPHAVEkO9h6vbQ/R'
    ok('bip322_public',verify_simple(oldspk,b'No prefix fallback','smp'+oldsig))
    ok('profile',not verify_simple(oldspk,b'No prefix fallback',oldsig))
    ok('profile',not verify_simple(spk,msg+b'!',sig))
    ok('profile',not verify_simple(oldspk,msg,sig))
    ok('profile',not verify_simple(B('0020')+spk[2:],msg,sig))
    w=base64.b64decode(sig[3:]); enc=lambda b:'smp'+base64.b64encode(b).decode('ascii')
    for bad in (w+b'\0',w[:-1],B('0040')+w[2:],B('0141')+w[2:]+B('00'),B('0141')+w[2:]+B('02'),B('0240')+w[2:]+B('0100')):
        ok('profile',not verify_simple(spk,msg,enc(bad)))
    for i in (2,17,34,65):
        bad=bytearray(w);bad[i]^=1
        ok('profile',not verify_simple(spk,msg,enc(bad)))
    for s in ('',sig+'=',sig+'\n','ful'+sig[3:]): ok('profile',not verify_simple(spk,msg,s))
    return {'status':'PUBLIC_REFERENCE_PASS','checks':sum(groups.values()),'groups':groups,
            'limitations':['verification only; no private-key operations','BIP322 explicit simple key path only','no valid explicit SIGHASH_ALL fixture tested','BIP327 public aggregation and tweaks only','no Q-Proof receipt, identity enrollment, chain or standing verification']}


if __name__=='__main__':
    print(json.dumps(run(),sort_keys=True,indent=2))
