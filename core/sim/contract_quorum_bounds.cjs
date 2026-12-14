/** Fixed-membership quorum intersection, finite public combinatorial check. */
'use strict';
function run() {
  const groups={}, examples=[];
  const ok=(g,b)=>{if(!b)throw Error(g);groups[g]=(groups[g]||0)+1;};
  const pop=x=>{let c=0;while(x){c+=x&1;x>>>=1;}return c;};
  for(let n=1;n<=8;n++){
    const all=Array.from({length:1<<n},(_,i)=>i), feasible=[];
    for(let k=1;k<=n;k++){
      const q=all.filter(x=>pop(x)===k);
      let min=n;
      for(const a of q) for(const b of q){
        const overlap=pop(a&b);
        ok('intersection_lower_bound',overlap>=Math.max(0,2*k-n));
        min=Math.min(min,overlap);
      }
      ok('sharp_intersection',min===Math.max(0,2*k-n));
      for(let f=0;f<n;f++){
        const faults=all.filter(x=>pop(x)===f);
        const live=faults.every(bad=>q.some(a=>(a&bad)===0));
        ok('availability',live===(k<=n-f));
        // A minimum-overlap pair can be covered by some f-set iff min <= f.
        // This is structural possibility, not a signature forgery experiment.
        const honestOverlap=min>f;
        ok('honest_overlap',honestOverlap===(2*k>n+f));
        if(live&&honestOverlap)feasible.push([f,k]);
      }
    }
    for(let f=0;f<n;f++){
      const ks=feasible.filter(([bad])=>bad===f).map(([,k])=>k);
      ok('joint_feasibility',(ks.length>0)===(n>3*f));
      ok('feasible_range',JSON.stringify(ks)===JSON.stringify(
        Array.from({length:n},(_,i)=>i+1).filter(k=>2*k>n+f&&k<=n-f)));
      if((n===2&&f===1)||(n===3&&f===1)||(n===4&&f===1)||(n===7&&f===2))
        examples.push({n,f,feasible_thresholds:ks});
    }
  }
  return {status:'FINITE_CHECK_PASS',checks:Object.values(groups).reduce((a,b)=>a+b,0),groups,examples,
    assumptions:['fixed distinct membership','at most f members may equivocate or withhold',
      'honest members never approve incompatible states at the same slot and preserve that rule across restarts',
      'exact common state scope; availability counts responsive honest members, not network liveness'],
    limits:['n at most 8 in executable enumeration','no cryptographic, chain or distributed protocol verification']};
}
if(typeof process!=='undefined')console.log(JSON.stringify(run(),null,2));
