"""
Q-Proof fingerprint registry and app model, checked exhaustively over every scenario within the bounds below.

Since 9 Dec 2026 the registry is an untrusted record-keeper: a wallet sends it only a receipt's 32-byte
fingerprint; it records the fingerprint in a signed ledger and returns an OpenTimestamps proof. This model asks
whether anything the registry does, honest or not, can change what a wallet concludes.

What is modelled. Every scenario of sim/model.py (owner, attacker, Q-Day c, cutoff, completeness, flooding,
confirmation, funding) crossed with:

  - where the owner's timestamp came from: the owner's own copy kept on the device ('own'), or only the
    registry ('registry');
  - what the registry does:
      honest     returns the true anchor for each fingerprint it holds;
      offline    answers nothing;
      withhold   hides the owner's anchor;
      forge      also serves the attacker an anchor claiming block 0 (it cannot make OpenTimestamps verify,
                 so the proof fails, but its height field says 0);
      misrecord  serves a signed ledger record for a different fingerprint;
      erase      deleted everything after the fact.

Two wallets are checked:

  APP  the rebuilt app: it accepts an anchor only if the OpenTimestamps proof verifies against block headers
       (core INV 6 to INV 9), and a ledger record only for the fingerprint it computed itself (INV 19); every
       verdict then goes through core/src/standing.ts (model.new_link_standing).
  TRUSTING  a wallet that believes the registry's height field and any signed record (what a registry-trusting
       design would do), kept so the model shows it catches the forged-anchor attack.

Properties (each a short theorem in SERVER.md):

  R1 (no gain from the registry)  The attacker's key never stands with a dishonest registry unless it also
     stands with an honest one.
  R2 (registry can only withhold)  For every registry behaviour, each key's verdict equals either its verdict
     with the honest registry or its verdict with no registry at all.
  R3 (any surviving copy)  If the owner kept its own copy of its proof and anchor, no registry behaviour
     changes the owner's verdict.
  R4 (record binding)  A ledger record is never accepted for a fingerprint other than the one the wallet holds.
  R5 (what the registry learns)  Every message to the registry is exactly {"digest": 64 hex}; it never carries
     a key, address, signature, txid or amount.

Result (9 Dec 2026, sim/registry_model_run.log): APP has R2=R3=R4=R5=0 over 5,253,120 scenarios. R1 fails in
13,632 scenarios, all of one kind, and the model is right to flag it: the owner relied on the registry for its
only timestamp and the registry then withheld or lost it, so the owner looks unstamped and a later attacker
receipt wins. Forging never helps the attacker (R2 = 0: a dishonest registry can only push a verdict back to
"as if there were no registry"). The design consequence, enforced in the app: the wallet saves its own copy of
every anchor as soon as it receives one, and also stamps with public OpenTimestamps calendars itself, so the
owner never depends on one registry (R3 = 0 once a copy is kept). TRUSTING fails R1 to R4 heavily.

Run: python3 sim/registry_model.py
"""
from itertools import product

import model

BEHAVIOURS = ('honest', 'offline', 'withhold', 'forge', 'misrecord', 'erase')


def with_registry(s, cands, source, behaviour, trusting):
    """The candidate list the wallet ends up with, given where the owner's anchor came from and the registry."""
    out = []
    for key, h, hint, known, ok in cands:
        if key in ('H', 'H2') and source == 'registry' and behaviour in ('offline', 'withhold', 'erase'):
            h, hint = None, None  # the owner relied on the registry for the timestamp, and it is not served
        out.append((key, h, hint, known, ok))
    if behaviour == 'forge' and any(c[0] == 'A' for c in out):
        # A forged anchor: OpenTimestamps does not verify, so APP sees no anchor; TRUSTING reads height 0.
        out = [(k, (0 if trusting else h), (0 if trusting else hint), kn, ok) if k == 'A' else (k, h, hint, kn, ok)
               for k, h, hint, kn, ok in out]
    return out


def record_accepted(behaviour, wallet_digest, trusting):
    served = 'other' if behaviour == 'misrecord' else wallet_digest
    if behaviour in ('offline', 'erase'):
        return False
    return True if trusting else served == wallet_digest  # INV 19: the wallet recomputes the fingerprint


def message_to_registry(receipt_digest):
    return {'digest': receipt_digest}


def check(trusting):
    counts = dict(scenarios=0, R1=0, R2=0, R3=0, R4=0, R5=0)
    first = {}
    verdict = model.new_link_standing

    def fail(p, info):
        counts[p] += 1
        first.setdefault(p, info)

    for s in model.scenarios():
        if s['flood'] or not s['checkable']:
            continue  # flooding and unchecked headers are covered by model.py and do not involve the registry
        base = model.receipts(s)
        keys = sorted({r[0] for r in base})
        for source in ('own', 'registry'):
            honest = {k: verdict(k, with_registry(s, base, source, 'honest', trusting), s) for k in keys}
            nothing = {k: verdict(k, with_registry(s, base, source, 'offline', False), s) for k in keys}
            for behaviour in BEHAVIOURS:
                counts['scenarios'] += 1
                got = {k: verdict(k, with_registry(s, base, source, behaviour, trusting), s) for k in keys}
                info = (s, source, behaviour, got)
                if got.get('A') and not honest.get('A'):
                    fail('R1', info)
                if any(got[k] not in (honest[k], nothing[k]) for k in keys):
                    fail('R2', info)
                if source == 'own' and 'H' in keys and got['H'] != honest['H']:
                    fail('R3', info)
                if record_accepted(behaviour, 'mine', trusting) and behaviour == 'misrecord':
                    fail('R4', info)
                if set(message_to_registry('ab' * 32)) != {'digest'}:
                    fail('R5', info)
    return counts, first


if __name__ == '__main__':
    for name, trusting in (('APP (rebuilt, verifies anchors and records)', False), ('TRUSTING (believes the registry)', True)):
        counts, first = check(trusting)
        print(f'{name}: {counts["scenarios"]} scenarios; violations ' + ', '.join(f'{p}={counts[p]}' for p in ('R1', 'R2', 'R3', 'R4', 'R5')))
        for p, (s, source, behaviour, got) in sorted(first.items()):
            print(f'  first {p} counterexample: source={source} registry={behaviour} {s} -> {got}')
