"""Local synthetic PQ signature comparison, using existing OpenSSL primitives."""
import json
import pathlib
import statistics
import subprocess
import tempfile
import time

CONTEXT = 'QPROOF/STATE-PROFILE/v1'
OTHER = 'QPROOF/STATE-PROFILE/OTHER/v1'
REPS = 5


def cmd(*args, check=True):
    return subprocess.run(['openssl', *map(str,args)], capture_output=True, check=check, timeout=60)


def timed(*args):
    start = time.perf_counter_ns()
    result = cmd(*args)
    return result.stdout, (time.perf_counter_ns()-start)/1e6


def run():
    rows = []
    for alg, expected in [('SLH-DSA-SHA2-128f',17088),('SLH-DSA-SHA2-128s',7856),('ML-DSA-65',3309)]:
        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp)
            key, pub, msg, sig = [p/x for x in ('ephemeral.pem','public.der','message','sig')]
            cmd('genpkey','-algorithm',alg,'-out',key)
            pub.write_bytes(cmd('pkey','-in',key,'-pubout','-outform','DER').stdout)
            sign_ms, verify_ms = [], []
            for i in range(REPS):
                original = json.dumps({'format':'synthetic-profile-v1','sequence':i,'state':'01'*64},sort_keys=True,separators=(',',':')).encode('ascii')
                msg.write_bytes(original)
                s, elapsed = timed('pkeyutl','-sign','-rawin','-inkey',key,'-in',msg,'-pkeyopt','context-string:'+CONTEXT)
                if len(s)!=expected: raise AssertionError('signature size')
                sig.write_bytes(s)
                sign_ms.append(elapsed)
                args = ['pkeyutl','-verify','-rawin','-pubin','-inkey',pub,'-keyform','DER','-in',msg,'-sigfile',sig]
                _, elapsed = timed(*args,'-pkeyopt','context-string:'+CONTEXT)
                verify_ms.append(elapsed)
                if cmd(*args,'-pkeyopt','context-string:'+OTHER,check=False).returncode==0: raise AssertionError('wrong context')
                msg.write_bytes(original+b' ')
                if cmd(*args,'-pkeyopt','context-string:'+CONTEXT,check=False).returncode==0: raise AssertionError('wrong message')
            rows.append({'algorithm':alg,'signature_bytes':expected,'public_der_bytes':pub.stat().st_size,
                         'repetitions':REPS,'checks':REPS*4,'sign_median_ms':round(statistics.median(sign_ms),3),
                         'verify_median_ms':round(statistics.median(verify_ms),3)})
    return {'status':'SYNTHETIC_PROFILE_PASS','openssl':cmd('version').stdout.decode().strip(),
            'checks':sum(r['checks'] for r in rows),'rows':rows,
            'limits':['one host, five messages per scheme, process startup included','no production key material','no upstream interoperability or algorithm policy change']}


if __name__=='__main__':
    print(json.dumps(run(),sort_keys=True,indent=2))
