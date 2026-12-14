import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
const e = JSON.parse(readFileSync('core/formal/RELEASE-EVIDENCE.json','utf8'));
const pin = e.candidate.commit;
assert.equal(e.schema,'qproof-independent-release-review-v1');
assert.equal(e.status,'REVIEW_READY_RELEASE_NOT_QUALIFIED');
assert.equal(e.candidate.workflow.conclusion,'success');
assert.ok(e.candidate.workflow.steps.every(s=>s.conclusion==='success'));
assert.equal(e.source_inventory.files.length,e.source_inventory.changed_files);
assert.equal(new Set(e.source_inventory.files.map(f=>f.path)).size,e.source_inventory.changed_files);
for(const f of e.source_inventory.files){
  assert.equal(git('rev-parse',pin+':'+f.path),f.blob,f.path);
  assert.equal(git('hash-object',f.path),f.blob,f.path);
}
assert.equal(new Set(e.formal.declaration_names).size,e.formal.declarations);
assert.equal(e.formal.conditional_claims+e.formal.bounded_claims,e.formal.claim_count);
assert.equal(e.tests.integrated.reduce((s,x)=>s+x.passed,0),e.tests.integrated_total);
assert.ok(e.tests.integrated.every(x=>x.passed===x.total));
assert.ok(e.gates.every(g=>['open','maintainer_decision'].includes(g.status)));
assert.equal(e.qualifications.release_qualified,false);
const allowed=['core/formal/RELEASE-REVIEW.md','core/formal/RELEASE-EVIDENCE.json','core/formal/verify-release-evidence.mjs'];
const changed=git('diff','--name-only',pin).split('\n').filter(Boolean).sort();
assert.deepEqual(changed,allowed.sort());
console.log(JSON.stringify({status:'PASS',verified_candidate_blobs:e.source_inventory.files.length,release_gates_open:e.gates.length,changed_handoff_files:changed.length,runtime_changes:0}));
