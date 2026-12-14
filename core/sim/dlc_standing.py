"""Enumerated DLC entitlement reference. Synthetic fixtures only; no Bitcoin spending or custody verdict."""
import hashlib
import itertools
import json
import pathlib
import re
import subprocess
import tempfile

MAX_SATS = 2_100_000_000_000_000
MAX_RECORDS = 32
CONTEXT = 'QPROOF/DLC-ORACLE-OUTCOME/v1'
DER_PREFIX = bytes.fromhex('3030300b0609608648016503040315032100')


def canonical(x):
    return json.dumps(x, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')


def dual(b):
    return hashlib.sha256(b).hexdigest() + hashlib.sha3_256(b).hexdigest()


def hexof(x, n):
    return type(x) is str and re.fullmatch('[0-9a-f]{'+str(n)+'}', x) is not None


def keyid(der):
    if type(der) is not bytes or len(der) != 50 or not der.startswith(DER_PREFIX):
        raise ValueError('unsupported key')
    return 'key_' + hashlib.sha384(der).hexdigest()


def integer(x, lo, hi):
    return type(x) is int and lo <= x <= hi


def label(x):
    return type(x) is str and re.fullmatch('[A-Za-z0-9_.-]{1,64}', x) is not None


def fields(x, names):
    return type(x) is dict and set(x) == set(names.split())


def script(x):
    return (hexof(x, 68) and x.startswith('5120')) or (hexof(x, 44) and x.startswith('0014'))


def terms_ok(t):
    if not fields(t, 'format network event_id announcement oracle_key_id funding_sats parties outcomes cet_height refund_height'):
        return False
    if not (t['format'] == 'qproof-enumerated-dlc-terms-v1' and hexof(t['network'],64) and
            hexof(t['event_id'],64) and hexof(t['announcement'],128) and
            type(t['oracle_key_id']) is str and t['oracle_key_id'].startswith('key_') and hexof(t['oracle_key_id'][4:],96) and
            integer(t['funding_sats'],1,MAX_SATS) and integer(t['cet_height'],0,499_999_999) and
            integer(t['refund_height'],t['cet_height']+1,499_999_999)):
        return False
    ps, os = t['parties'], t['outcomes']
    if type(ps) is not list or len(ps)!=2 or type(os) is not list or not 1<=len(os)<=256:
        return False
    for p in ps:
        if not (fields(p,'id payout_script collateral_sats') and hexof(p['id'],64) and
                script(p['payout_script']) and integer(p['collateral_sats'],1000,MAX_SATS)):
            return False
    if ps[0]['id']>=ps[1]['id'] or ps[0]['payout_script']==ps[1]['payout_script']:
        return False
    principal = sum(p['collateral_sats'] for p in ps)
    if principal > t['funding_sats']:
        return False
    prev = ''
    for o in os:
        if not (fields(o,'label payouts') and label(o['label']) and o['label']>prev and
                type(o['payouts']) is list and len(o['payouts'])==2 and
                all(integer(v,0,MAX_SATS) and (v==0 or v>=1000) for v in o['payouts']) and
                sum(o['payouts'])==principal):
            return False
        prev=o['label']
    return True


def application_digest(t):
    if not terms_ok(t):
        raise ValueError('invalid terms')
    return dual(b'QPROOF/DLC-TERMS/v1\n'+canonical(t))


def outcome_message(t, outcome):
    # Shared event message: no contract identifier, payout or collateral leaks to the oracle.
    return {'format':'qproof-dlc-oracle-outcome-v1','network':t['network'], 'event_id':t['event_id'],
            'announcement':t['announcement'],'oracle_key_id':t['oracle_key_id'],'outcome':outcome}


def ssl(*args):
    return subprocess.run(['openssl',*map(str,args)],check=True,capture_output=True,timeout=15).stdout


def verify_outcome(t, der, record):
    if not fields(record,'statement signature'):
        return None
    s, sig = record['statement'], record['signature']
    if not fields(s,'format network event_id announcement oracle_key_id outcome') or type(sig) is not bytes or len(sig)!=17088:
        return None
    result = s['outcome']
    if not label(result) or s != outcome_message(t,result) or result not in {o['label'] for o in t['outcomes']}:
        return None
    with tempfile.TemporaryDirectory() as tmp:
        p=pathlib.Path(tmp)
        (p/'key.der').write_bytes(der); (p/'message').write_bytes(canonical(s)); (p/'signature').write_bytes(sig)
        try:
            ssl('pkeyutl','-verify','-rawin','-pubin','-inkey',p/'key.der','-keyform','DER','-in',p/'message',
                '-sigfile',p/'signature','-pkeyopt','context-string:'+CONTEXT)
            return result
        except subprocess.CalledProcessError:
            return None


def allocation(t, amounts):
    return {'payouts':[{'id':p['id'],'script':p['payout_script'],'sats':v} for p,v in zip(t['parties'],amounts)],
            'fee_reserve_sats':t['funding_sats']-sum(amounts)}


def select(t, observed, height):
    """Pure semantics for already authenticated event labels on one local view."""
    known={o['label']:o['payouts'] for o in t['outcomes']}
    if not observed <= set(known):
        raise ValueError('unsupported outcome')
    refund=allocation(t,[p['collateral_sats'] for p in t['parties']]) if height>=t['refund_height'] else None
    if len(observed)>1:
        return {'status':'oracle-conflict','event':None,'refund_schedule_eligible':refund}
    if not observed or height<t['cet_height']:
        return {'status':'pending','event':None,'refund_schedule_eligible':refund}
    event=next(iter(observed))
    return {'status':'event-entitlement','event':event,'allocation':allocation(t,known[event]),'refund_schedule_eligible':refund}


def evaluate(t, expected_application_digest, expected_funding_sats, der, records, height):
    """Caller pins terms/amount independently from qualified contract agreement and a fixed chain view.
    No proof of that provenance here; no confirmation, unspentness or exclusive refund verdict.
    """
    try:
        if (application_digest(t)!=expected_application_digest or type(expected_funding_sats) is not int or
            t['funding_sats']!=expected_funding_sats or keyid(der)!=t['oracle_key_id'] or
            not integer(height,0,499_999_999) or type(records) is not list or len(records)>MAX_RECORDS):
            return {'status':'unresolved'}
        results=set()
        for r in records:
            event=verify_outcome(t,der,r)
            if event is not None: results.add(event)
        return select(t,results,height)
    except (ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError):
        return {'status':'unresolved'}


def run():
    groups={}
    def ok(group, b):
        if not b: raise AssertionError(group)
        groups[group]=groups.get(group,0)+1
    with tempfile.TemporaryDirectory() as tmp:
        p=pathlib.Path(tmp)
        def gen(name):
            k=p/(name+'.pem'); ssl('genpkey','-algorithm','SLH-DSA-SHA2-128f','-out',k)
            return k,ssl('pkey','-in',k,'-pubout','-outform','DER')
        k,der=gen('oracle'); other,other_der=gen('other')
        def sign(s, key=k, ctx=CONTEXT):
            (p/'msg').write_bytes(canonical(s))
            return {'statement':s,'signature':ssl('pkeyutl','-sign','-rawin','-inkey',key,'-in',p/'msg','-pkeyopt','context-string:'+ctx)}
        t={'format':'qproof-enumerated-dlc-terms-v1','network':'01'*32,'event_id':'02'*32,
           'announcement':dual(b'fixture announcement'),'oracle_key_id':keyid(der),'funding_sats':100_500,
           'parties':[{'id':'03'*32,'payout_script':'5120'+'11'*32,'collateral_sats':40_000},
                      {'id':'04'*32,'payout_script':'0014'+'22'*20,'collateral_sats':60_000}],
           'outcomes':[{'label':'DOWN','payouts':[100_000,0]},{'label':'FLAT','payouts':[40_000,60_000]},
                       {'label':'UP','payouts':[0,100_000]}],'cet_height':100,'refund_height':120}
        digest=application_digest(t)
        def ev(records,h=110,terms=t,pin=digest,amount=100_500,key=der): return evaluate(terms,pin,amount,key,records,h)
        a,b,c=[sign(outcome_message(t,x)) for x in ('DOWN','FLAT','UP')]
        for record,label_ in zip((a,b,c),('DOWN','FLAT','UP')):
            r=ev([record]); ok('real_slh',r['status']=='event-entitlement' and r['event']==label_)
            ok('real_slh',sum(v['sats'] for v in r['allocation']['payouts'])+r['allocation']['fee_reserve_sats']==100_500)
        ok('real_slh',len(a['signature'])==17088 and len(der)==50)
        for field,new in [('network','00'*32),('event_id','00'*32),('announcement','00'*64),('oracle_key_id',keyid(other_der)),('outcome','OTHER'),('format','v2')]:
            bad={**a['statement'],field:new}; ok('scope',ev([sign(bad)])['status']=='pending')
        ok('scope',ev([sign(a['statement'],other)])['status']=='pending')
        ok('scope',ev([sign(a['statement'],ctx='QPROOF/OUTPUT/v5')])['status']=='pending')
        ok('scope',ev([{**a,'signature':bytes([a['signature'][0]^1])+a['signature'][1:]}])['status']=='pending')
        ok('scope',ev([{**a,'statement':b['statement']}])['status']=='pending')
        ok('pins',ev([a],pin='00'*64)['status']=='unresolved')
        ok('pins',ev([a],amount=100_501)['status']=='unresolved')
        ok('pins',ev([a],key=other_der)['status']=='unresolved')
        for bad in ({**t,'refund_height':99},{**t,'funding_sats':99_999},{**t,'extra':1},
                    {**t,'outcomes':list(reversed(t['outcomes']))},{**t,'outcomes':[{'label':'DOWN','payouts':[1,99_999]}]},
                    {**t,'outcomes':[{'label':'DOWN','payouts':[99_000,0]}]},
                    {**t,'parties':[t['parties'][0],t['parties'][0]]}, {**t,'cet_height':True}):
            ok('schema',ev([a],terms=bad)['status']=='unresolved')
        ok('budget',ev([a]*33)['status']=='unresolved')
        ok('order',ev([a,b])==ev([b,a]) and ev([a,b])['status']=='oracle-conflict')
        ok('order',ev([a,a])==ev([a]))
        ok('order',ev([a,c,b])['status']=='oracle-conflict')
        ok('refund',ev([a],99)['status']=='pending')
        ok('refund',ev([],120)['refund_schedule_eligible'] is not None)
        r=ev([a],120); ok('refund',r['status']=='event-entitlement' and r['refund_schedule_eligible'] is not None)
        ok('refund',ev([a,b],120)['status']=='oracle-conflict')
        labels=['DOWN','FLAT','UP']
        for bits in itertools.product((0,1),repeat=3):
            obs={x for x,v in zip(labels,bits) if v}
            for h in range(95,126):
                r=select(t,obs,h)
                expect='oracle-conflict' if len(obs)>1 else 'event-entitlement' if len(obs)==1 and h>=100 else 'pending'
                ok('bounded_semantics',r['status']==expect and (r['refund_schedule_eligible'] is not None)==(h>=120))
                for alloc in (r.get('allocation'),r['refund_schedule_eligible']):
                    if alloc is not None: ok('conservation',sum(v['sats'] for v in alloc['payouts'])+alloc['fee_reserve_sats']==t['funding_sats'])
        return {'status':'REFERENCE_PASS','checks':sum(groups.values()),'groups':groups,'oracle_signature_bytes':len(a['signature']),
                'oracle_der_bytes':len(der),'openssl':ssl('version').decode().strip(),
                'limitations':['single oracle, enumerated outcomes, height-only schedule','caller-pinned terms and funding amount',
                'no DLC TLV or adaptor signature verification','no live chain, OTS, transaction or custody verification','local delivered evidence only']}


if __name__=='__main__':
    print(json.dumps(run(),sort_keys=True,indent=2))
