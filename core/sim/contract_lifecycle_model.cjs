/** Q-Proof lifecycle model. Synthetic certificate oracle, no cryptographic or chain verdict. */
'use strict';
const MAX = 2_100_000_000_000_000, LIMIT = 32, MAX_SEQ = 16;
const CONTEXT = 'QPROOF/CONTRACT-STATE/v1';
const fields = (x, names) => x !== null && typeof x === 'object' && !Array.isArray(x) &&
  Object.keys(x).length === names.length && names.every(k => Object.hasOwn(x,k));
const int = (x,lo,hi) => Number.isSafeInteger(x) && !Object.is(x,-0) && x>=lo && x<=hi;
const label = x => typeof x==='string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(x);
const pack = parts => parts.map(v=>{const s=String(v);return s.length+':'+s;}).join('');
const clone = x => JSON.parse(JSON.stringify(x));
// Injective length-prefixed symbolic identifiers; not a cryptographic digest or wire encoding.
const bodyId = s => pack([s.format,s.network,s.contract,s.funding,s.policy,s.seq,s.prev,s.kind,
  s.application,s.alloc.length,...s.alloc,s.fee]);
const message = s => pack([CONTEXT,bodyId(s)]);
const bodyFields = ['format','network','contract','funding','policy','seq','prev','kind','application','alloc','fee'];
const within = (s,p) => fields(s,bodyFields) && s.format==='qproof-state-model-v1' &&
  ['network','contract','funding','policy'].every(k=>s[k]===p[k]) &&
  int(s.seq,0,MAX_SEQ) && typeof s.prev==='string' && s.prev.length<=20000 &&
  label(s.application) && Array.isArray(s.alloc) && s.alloc.length===p.keys.length &&
  s.alloc.every(v=>int(v,0,MAX)) && int(s.fee,0,MAX) &&
  s.alloc.reduce((n,v)=>n+BigInt(v),BigInt(s.fee))===BigInt(p.total);
function pinOK(p) {
  return p && ['network','contract','funding','policy'].every(k=>label(p[k])) &&
    int(p.total,1,MAX) && Array.isArray(p.keys) && p.keys.length>=1 && p.keys.length<=8 &&
    p.keys.every((k,i)=>label(k) && (i===0 || p.keys[i-1]<k)) &&
    within(p.genesis,p) && p.genesis.seq===0 && p.genesis.prev==='' && p.genesis.kind==='genesis';
}
function valid(cert,p,verify) {
  try {
    if (!fields(cert,['body','votes']) || !within(cert.body,p)) return false;
    const s=cert.body;
    if (s.seq===0 || s.prev==='' || !['amend','final'].includes(s.kind) ||
        !Array.isArray(cert.votes) || cert.votes.length!==p.keys.length) return false;
    return cert.votes.every((v,i)=>fields(v,['key','token']) && v.key===p.keys[i] &&
      label(v.token) && verify(v.key,message(s),v.token)===true);
  } catch { return false; }
}
const empty = () => ({entries:[],overflow:false});
// Retain every distinct, fully authorized body, including gaps and conflicts.
// Invalid deliveries never create durable evidence. Store original certificates.
function ingest(j,cert,p,verify) {
  if (!pinOK(p) || !valid(cert,p,verify)) return {journal:j,delivery:'ignored'};
  if (j.entries.some(c=>bodyId(c.body)===bodyId(cert.body))) return {journal:j,delivery:'duplicate'};
  if (j.overflow || j.entries.length>=LIMIT)
    return {journal:{entries:j.entries,overflow:true},delivery:'budget'};
  return {journal:{entries:[...j.entries,clone(cert)],overflow:false},delivery:'retained'};
}
function replay(p,j,ack,rootRecognized,verify) {
  // rootRecognized is a mathematical premise supplied by the independent verifier in this model.
  // Real integration must invoke the standing verifier with its own pins and chain snapshot.
  const result = (status,extra={})=>({root_recognized:rootRecognized===true,status,...extra});
  if (!pinOK(p)) return result('unresolved');
  if (j.overflow || j.entries.length>LIMIT) return result('archive-budget');
  if (!j.entries.every(c=>valid(c,p,verify))) return result('archive-invalid');
  const unique = new Map(j.entries.map(c=>[bodyId(c.body),c.body]));
  const slots=new Map(), children=new Map();
  for (const [id,s] of unique) {
    if ((slots.has(s.seq) && slots.get(s.seq)!==id) ||
        (children.has(s.prev) && children.get(s.prev)!==id)) return result('conflict');
    slots.set(s.seq,id); children.set(s.prev,id);
  }
  // Reject any authorized extension of a terminal intent, even when an earlier prefix is missing.
  for (const [id,s] of unique)
    if (s.kind==='final' && children.has(id)) return result('conflict');
  const history=[p.genesis];
  let head=p.genesis;
  for (const s of [...unique.values()].sort((a,b)=>a.seq-b.seq)) {
    if (head.kind==='final') return result('conflict');
    if (s.seq!==head.seq+1 || s.prev!==bodyId(head)) return result('incomplete');
    history.push(s); head=s;
  }
  if (!ack || !int(ack.seq,0,MAX_SEQ) || !history.some(s=>s.seq===ack.seq && bodyId(s)===ack.id))
    return result('checkpoint-missing');
  if (rootRecognized!==true) return result('root-unrecognized');
  // "Known prefix" is deliberately silent on unseen updates or actual settlement.
  return result(head.kind==='final'?'terminal-intent':'known-prefix',
    {seq:head.seq,id:bodyId(head),alloc:[...head.alloc],fee:head.fee});
}

function run() {
  const groups={};
  const ok=(g,b)=>{if(!b) throw Error(g);groups[g]=(groups[g]||0)+1;};
  const p={network:'synthetic-chain',contract:'channel-1',funding:'funding-1:0',
    policy:'fixed-unanimity',keys:['a','b'],total:1000};
  const scoped={format:'qproof-state-model-v1',network:p.network,contract:p.contract,funding:p.funding,policy:p.policy};
  p.genesis={...scoped,seq:0,prev:'',kind:'genesis',application:'initial',alloc:[500,490],fee:10};
  const make=(parent,kind,app,alloc,fee=10)=>({...scoped,seq:parent.seq+1,prev:bodyId(parent),kind,application:app,alloc,fee});
  const s1=make(p.genesis,'amend','state1',[400,590]);
  const s2=make(s1,'amend','state2',[300,690]);
  const fork2=make(s1,'amend','other2',[600,390]);
  const s3=make(s2,'final','close',[300,690]);
  const s4=make(s3,'amend','after-close',[200,790]);
  // Fixture-only exact message oracle. No keys or signatures from any real protocol.
  const issued=new Map();
  const verify=(k,m,t)=>issued.get(t)===pack([k,m]);
  const cert=(s,keys=p.keys)=>{
    return {body:clone(s),votes:keys.map(k=>{
      const t='fixture-'+(issued.size+1);
      issued.set(t,pack([k,message(s)]));return {key:k,token:t};
    })};
  };
  const [a,b,c,d,e]=[s1,s2,fork2,s3,s4].map(s=>cert(s));
  const ack0={seq:0,id:bodyId(p.genesis)}, ack2={seq:2,id:bodyId(s2)};
  const journal=list=>list.reduce((j,r)=>ingest(j,r,p,verify).journal,empty());
  const view=(list,ack=ack0,root=true)=>replay(p,journal(list),ack,root,verify);
  ok('baseline',view([]).status==='known-prefix' && view([]).seq===0);
  ok('baseline',view([a,b]).seq===2);
  ok('baseline',view([a,b,d]).status==='terminal-intent');
  ok('baseline',view([a,c]).status==='known-prefix' && view([a,c]).id===bodyId(fork2));
  ok('baseline',view([a,b,d,e]).status==='conflict');
  ok('baseline',view([d,e]).status==='conflict');
  ok('baseline',view([b]).status==='incomplete');
  ok('baseline',view([a,d]).status==='incomplete');
  ok('baseline',view([a,b,c]).status==='conflict');
  ok('baseline',view([a,b,cert(s2)]).seq===2);
  ok('baseline',view([a,b]).alloc.reduce((n,v)=>n+v,view([a,b]).fee)===p.total);
  for (const [k,v] of Object.entries({network:'other-chain',contract:'other-contract',funding:'other:0',
      policy:'other-policy',seq:2,prev:'wrong',application:'changed',alloc:[100,890],fee:11,kind:'final'})) {
    const tampered={...a,body:{...a.body,[k]:v}};
    ok('scope',ingest(empty(),tampered,p,verify).delivery==='ignored');
  }
  for (const bad of [
    cert(s1,['a']),cert(s1,['a','a']),cert(s1,['b','a']),cert(s1,['a','outsider']),
    {...a,votes:[...a.votes,{key:'outsider',token:'bogus'}]},
    {...a,votes:[a.votes[0],{key:'b',token:'bogus'}]},
    cert({...s1,alloc:[-1,1001],fee:0}),cert({...s1,alloc:[400,591]}),
    cert({...s1,fee:-1}),cert({...s1,seq:0}),cert({...s1,kind:'genesis'}),
    cert({...s1,seq:17}),cert({...s1,extra:'field'}),
    {...a,votes:[{...a.votes[0],token:b.votes[0].token},a.votes[1]]}
  ]) ok('invalid',ingest(empty(),bad,p,verify).delivery==='ignored');
  ok('checkpoint',view([a],ack2).status==='checkpoint-missing');
  ok('checkpoint',view([a,c],ack2).status==='checkpoint-missing');
  ok('checkpoint',view([a,b],ack2).seq===2);
  ok('checkpoint',view([a,b,d],ack2).status==='terminal-intent');
  const retained=journal([a,b,c]);
  ok('retention',ingest(retained,{...a,body:{...a.body,application:'tampered'}},p,verify).journal===retained);
  ok('retention',replay(p,retained,ack0,false,verify).status==='conflict');
  ok('retention',replay(p,retained,ack0,true,verify).status==='conflict');
  ok('retention',view([a,b],ack2,false).status==='root-unrecognized');
  ok('retention',view([a,b],ack2,true).seq===2);
  ok('retention',replay(p,{entries:[{...a,votes:[]}],overflow:false},ack0,true,verify).status==='archive-invalid');
  ok('retention',ingest(journal([a]),cert(s1),p,verify).delivery==='duplicate');
  let large=empty();
  for(let i=0;i<LIMIT+1;i++) large=ingest(large,cert({...s1,application:'variant-'+i}),p,verify).journal;
  ok('budget',large.overflow===true && large.entries.length===LIMIT);
  ok('budget',replay(p,large,ack0,true,verify).status==='archive-budget');
  // Enumerate all delivered subsets and permutations, including withholding and equivocation.
  const all=[a,b,c,d,e], verdicts=[];
  function* perms(xs) {
    if (!xs.length) {yield [];return;}
    for(let i=0;i<xs.length;i++) for(const tail of perms(xs.filter((_,j)=>i!==j))) yield [xs[i],...tail];
  }
  for(let mask=0;mask<32;mask++){
    const list=all.filter((_,i)=>mask&(1<<i));
    const v=view(list); verdicts[mask]=v;
    const bit=i=>!!(mask&(1<<i));
    let expected;
    if ((bit(1)&&bit(2)) || (bit(3)&&bit(4))) expected='conflict';
    else if ((bit(1)||bit(2)||bit(3)||bit(4))&&!bit(0) || (bit(3)&&!bit(1)) || (bit(4)&&!bit(3))) expected='incomplete';
    else expected=bit(3)?'terminal-intent':'known-prefix';
    ok('subset',v.status===expected);
    for(const order of perms(list)) ok('permutation',JSON.stringify(view(order))===JSON.stringify(v));
    if(v.alloc) ok('conservation',v.alloc.reduce((n,x)=>n+x,v.fee)===p.total);
  }
  for(let i=0;i<32;i++) for(let j=0;j<32;j++)
    if((i&j)===i && verdicts[i].status==='conflict')
      ok('conflict_monotone',verdicts[j].status==='conflict');
  return {status:'SYMBOLIC_REFERENCE_PASS',checks:Object.values(groups).reduce((a,b)=>a+b,0),
    groups,scope:'fixed funding, fixed unanimous roster, bounded local archive',
    limitations:['symbolic certificate oracle and identifiers','no real signatures or timestamp proofs',
      'no persistence or rollback-resistant storage','root recognition and identity mapping are external premises',
      'no chain spend, custody or recovery verdict','no unseen-suffix or global conflict guarantee']};
}
if (typeof process !== 'undefined') console.log(JSON.stringify(run(),null,2));
