"""
Q-Proof root-standing model, checked exhaustively over every scenario within the bounds below.

What is modelled. One Bitcoin output O. An honest owner (shadow key H) and an attacker (shadow key A).
Time is block heights 0..T. Events, in any combination and timing the bounds allow:

  - the owner makes a receipt for O naming H at some height (or never), and has it timestamped in the next
    block (or never);
  - optionally the owner also binds O to a second key H2 (the owner's own mistake), timestamped or not;
  - the attacker learns O's secp256k1 key after block c is mined (Q-Day for this output), or never;
  - after that, the attacker makes receipts for O naming A, timestamped no earlier than block c+1, and may
    write any "block height" hint it likes into the anchor;
  - the verifier's source may hold every receipt (complete) or only some (the attacker may withhold the
    owner's receipt);
  - the verifier's cutoff (its Q-Day) may be unset or any height;
  - the spending transaction may be confirmed or not;
  - the attacker may flood the output with more receipts than a verifier checks;
  - the verifier's headers may not reach back to the owner's timestamp (a recent checkpoint);
  - the output itself may be confirmed at block 0 or block 3.

Three verifiers are checked against the same scenarios. The two weaker ones are there to show that the model
catches what each of the core's rules guards against:

  NAIVE   a signature-valid receipt is a valid root; heights come from the anchor's hint field; competing
          receipts are not consulted.
  WEAKER  the core's rules without the flood, unchecked-evidence and funding-height guards.
  CORE    core/src/standing.ts and custody.ts: clauses S1 to S5 and the confirmation rule.

Properties checked in every scenario (each is a theorem in CORE.md):

  P1 (THM 1, no takeover)  If the owner's receipt is anchored at or before block c, and either the cutoff is
     set at or below c or the source is complete, the attacker's key never gets standing.
  P2 (INV 11, one owner)   For a verifier holding every receipt, at most one key has standing.
  Also counted, not a property: scenarios where verifiers with different, incomplete data reach different
  owners. With the attacker involved this needs the conditions in P6; the rest are owners who bound one
  output to two of their own keys.
  P3 (THM 2, owner keeps standing)  If the owner's receipt is anchored at h <= c (or there is no attacker),
     the owner made no second binding, and the verifier's cutoff is set and >= h, the owner's key has
     standing. (A source's completeness never grants standing.)
  P4 (THM 3, no standing through unconfirmed transactions)  A spend that is not confirmed passes on no
     standing.
  P5 (INV 12, order independence)  The verdict is the same for every order of the candidate list.
  P7 (S4, funding)         With a cutoff set, nothing stands for an output first confirmed after the cutoff.
  P6 (THM 1, sharp form)   The attacker's key gets standing only if the owner had no timestamp at or before
     block c, or the verifier's source is incomplete and its cutoff is set later than c.

Run: python3 sim/model.py            (prints counts, and OLD's first counterexample for each property)
"""
from itertools import permutations, product

T = 6  # heights 0..T
NEVER = None


def scenarios():
    heights = list(range(T + 1))
    for owner_made in [NEVER] + heights:                       # when the owner signs its receipt
        for owner_stamped in (True, False):
            if owner_made is NEVER and owner_stamped:
                continue
            for second in (NEVER, 'unstamped', 'same-block', 'later'):  # owner's own second binding (key H2)
                if owner_made is NEVER and second is not NEVER:
                    continue
                for c in [NEVER] + heights:                     # attacker learns the key after block c
                    for attacker_made in ([NEVER] if c is NEVER else [NEVER] + [h for h in heights if h >= c]):
                        for attacker_stamped in ((False,) if attacker_made is NEVER else (True, False)):
                            for hint in ((NEVER,) if attacker_made is NEVER else (NEVER, 0)):
                                for complete in (True, False):
                                    for cutoff in [NEVER] + heights:
                                        for confirmed in (True, False):
                                          for flood in ((False,) if attacker_made is NEVER else (False, True)):
                                            for checkable in ((True,) if not owner_stamped else (True, False)):
                                              for funded in (0, 3):
                                                yield dict(owner_made=owner_made, owner_stamped=owner_stamped, second=second, c=c,
                                                           attacker_made=attacker_made, attacker_stamped=attacker_stamped,
                                                           hint=hint, complete=complete, cutoff=cutoff, confirmed=confirmed,
                                                           flood=flood, checkable=checkable, funded=funded)


def receipts(s):
    """Candidate receipts as (key, verified_anchor_height or None, hint, known_to_source)."""
    out = []
    if s['owner_made'] is not NEVER:
        h = s['owner_made'] + 1 if s['owner_stamped'] else None
        if h is not None and h > T:
            h = None
        # An incomplete source may withhold the owner's receipt; the worst case for the owner is withheld.
        out.append(('H', h, h, s['complete'], s['checkable']))
        if s['second'] == 'unstamped':
            out.append(('H2', None, None, s['complete'], True))
        elif s['second'] == 'same-block':
            out.append(('H2', h, h, s['complete'], s['checkable']))
        elif s['second'] == 'later' and h is not None and h + 1 <= T:
            out.append(('H2', h + 1, h + 1, s['complete'], s['checkable']))
    if s['attacker_made'] is not NEVER:
        # The attacker's receipt exists only after block c; a verified anchor is therefore at least c+1.
        h = max(s['attacker_made'], s['c']) + 1 if s['attacker_stamped'] else None
        if h is not None and h > T:
            h = None
        hint = s['hint'] if s['hint'] is not NEVER else h
        out.append(('A', h, hint, True, True))  # the attacker always shows its own receipt
    return out


def new_standing(root_key, cands, s):
    """standing.ts: S2..S5 plus the fail-closed rules (flood, unchecked, funding)."""
    if s['flood']:
        return 'conflicts-unknown'  # more receipts than a verifier checks: nobody stands
    known = [r for r in cands if r[3]] + [r for r in cands if not r[3] and r[0] == root_key]
    least, unchecked = {}, {}
    for key, h, _hint, _k, ok in known:
        least.setdefault(key, None)
        if h is not None and ok:
            least[key] = h if least[key] is None else min(least[key], h)
        elif h is not None:
            unchecked[key] = h if key not in unchecked else min(unchecked[key], h)
    mine = least.get(root_key)
    if mine is None:
        return 'unanchored'
    if any(k != root_key and h is not None and h < mine for k, h in least.items()):
        return 'superseded'
    if any(k != root_key and h <= mine for k, h in unchecked.items()):
        return 'conflicts-unknown'
    if any(k != root_key and h == mine for k, h in least.items()):
        return 'tied'
    if s['cutoff'] is not NEVER and (mine > s['cutoff'] or s['funded'] > s['cutoff']):
        return 'after-cutoff'
    if s['cutoff'] is NEVER:
        return 'conflicts-unknown'  # S5: standing only from the verifier's cutoff
    return 'standing'


def round2_standing(root_key, cands, s):
    """The weaker rule: a flood pushes other receipts out of a 256-entry prefix,
    an uncheckable anchor counts as no anchor, and the funding height is not compared with the cutoff."""
    known = [r for r in cands if r[3]] + [r for r in cands if not r[3] and r[0] == root_key]
    if s['flood']:
        known = [r for r in known if r[0] == root_key or r[0] == 'A']  # worst order: the owner's receipts fall outside the prefix
    least = {}
    for key, h, _hint, _k, ok in known:
        least.setdefault(key, None)
        if h is not None and ok:
            least[key] = h if least[key] is None else min(least[key], h)
    mine = least.get(root_key)
    if mine is None:
        return 'unanchored'
    if any(k != root_key and h is not None and h < mine for k, h in least.items()):
        return 'superseded'
    if any(k != root_key and h == mine for k, h in least.items()):
        return 'tied'
    if s['cutoff'] is not NEVER and mine > s['cutoff']:
        return 'after-cutoff'
    if s['cutoff'] is NEVER and not s['complete']:
        return 'conflicts-unknown'
    return 'standing'


def new_link_standing(root_key, cands, s):
    """custody.ts: standing passes through a spend only if the root stands and the spend is confirmed."""
    return new_standing(root_key, cands, s) == 'standing' and s['confirmed']


def round2_link_standing(root_key, cands, s):
    return round2_standing(root_key, cands, s) == 'standing' and s['confirmed']


def old_link_verified(root_key, cands, s):
    """Naive verifyCustody: any signature-valid root verifies; nothing else consulted."""
    return any(r[0] == root_key for r in cands)


def check(verifier):
    counts = dict(scenarios=0, P1=0, P2=0, P3=0, P4=0, P5=0, P6=0, P7=0, views=0)
    first = {}
    for s in scenarios():
        counts['scenarios'] += 1
        cands = receipts(s)
        keys = sorted({r[0] for r in cands})
        stands = {k: verifier(k, cands, s) for k in keys}
        owner_h = next((r[1] for r in cands if r[0] == 'H'), None)
        attacker_present = s['attacker_made'] is not NEVER

        def fail(p):
            counts[p] += 1
            first.setdefault(p, (s, stands))

        pre = owner_h is not None and s['c'] is not NEVER and owner_h <= s['c']
        if pre and attacker_present and ((s['cutoff'] is not NEVER and s['cutoff'] <= s['c']) or s['complete']) and stands.get('A'):
            fail('P1')
        shared = [(k, h, hint, True, ok) for k, h, hint, _, ok in cands]  # one verifier that holds every receipt
        if sum(1 for k in keys if verifier(k, shared, s)) > 1:
            fail('P2')
        if sum(1 for v in stands.values() if v) > 1:
            counts['views'] += 1  # informational: two verifiers with different, incomplete data
            first.setdefault('views', (s, stands))
        owner_ok = owner_h is not None and (not attacker_present or (s['c'] is not NEVER and owner_h <= s['c']))
        if (owner_ok and not s['flood'] and s['checkable'] and s['second'] in (NEVER, 'unstamped', 'later')
                and (s['cutoff'] is NEVER or (s['cutoff'] >= owner_h and s['cutoff'] >= s['funded']))
                and s['cutoff'] is not NEVER and s['confirmed'] and not stands.get('H')):
            fail('P3')
        if stands.get('A') and pre and not (not s['complete'] and s['cutoff'] is not NEVER and s['cutoff'] > s['c']):
            fail('P6')
        if s['cutoff'] is not NEVER and s['funded'] > s['cutoff'] and any(stands.values()):
            fail('P7')
        if not s['confirmed'] and any(stands.values()):
            fail('P4')
        for perm in permutations(cands):
            if {k: verifier(k, list(perm), s) for k in keys} != stands:
                fail('P5')
                break
    return counts, first


if __name__ == '__main__':
    for name, v in (('CORE (core/src)', new_link_standing), ('WEAKER (without the guards)', round2_link_standing), ('NAIVE', old_link_verified)):
        counts, first = check(v)
        print(f'{name}: {counts["scenarios"]} scenarios; violations ' +
              ', '.join(f'{p}={counts[p]}' for p in ('P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7')) + f'; split views (informational) {counts["views"]}')
        for p, (s, stands) in sorted(first.items()):
            shown = {k: v for k, v in s.items()}
            print(f'  first {p} counterexample: {shown} -> {stands}')
