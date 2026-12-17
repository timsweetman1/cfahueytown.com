// Bounded, seeded property checks (D03). These are finite checks over the
// cases a seed generates, not a proof. Every suite prints its seed and bounds,
// and every failure names the seed and case, so a failure can be replayed with
// ORIENTATION_PROPERTY_SEED=<seed>.
const fallbackSeed=20261217;
export const propertySeed=(()=>{
  const raw=process.env.ORIENTATION_PROPERTY_SEED;
  if(raw==null||raw==='')return fallbackSeed;
  const seed=Number(raw);
  if(!Number.isSafeInteger(seed)||seed<0)throw new Error('ORIENTATION_PROPERTY_SEED must be a non-negative integer.');
  return seed;
})();

// mulberry32: small, fast and repeatable. Not for anything secret.
export function random(seed){
  let a=seed>>>0;
  const next=()=>{
    a=(a+0x6d2b79f5)>>>0;
    let t=a;
    t=Math.imul(t^(t>>>15),t|1);
    t^=t+Math.imul(t^(t>>>7),t|61);
    return ((t^(t>>>14))>>>0)/4294967296;
  };
  const int=(lo,hi)=>lo+Math.floor(next()*(hi-lo+1));
  const pick=list=>list[int(0,list.length-1)];
  const chance=p=>next()<p;
  // Fisher-Yates on a copy.
  const shuffle=list=>{const out=[...list];for(let i=out.length-1;i>0;i--){const j=int(0,i);[out[i],out[j]]=[out[j],out[i]]}return out};
  const hex=n=>Array.from({length:n},()=>int(0,15).toString(16)).join('');
  const uuid=()=>{const h=hex(32);return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`};
  return {next,int,pick,chance,shuffle,uuid};
}

// One generator per case, derived from the suite seed, so case k replays alone.
export const caseRandom=(seed,label,k)=>{
  let h=seed>>>0;
  for(const ch of `${label}:${k}`)h=Math.imul(h^ch.charCodeAt(0),16777619)>>>0;
  return random(h);
};

export function printBounds(t,label,bounds){
  t.diagnostic(`property ${label}: seed=${propertySeed} ${Object.entries(bounds).map(([k,v])=>`${k}=${v}`).join(' ')}`);
}
export const where=(label,k)=>`${label} case ${k} (ORIENTATION_PROPERTY_SEED=${propertySeed})`;
