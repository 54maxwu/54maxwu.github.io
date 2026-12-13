import test from 'node:test';
import assert from 'node:assert/strict';
import {IncrementalSupport} from '../incremental-support.js';

function reference(entries){
  const ids=new Map(entries.map((e,i)=>[e.part,i])),g=entries.map(e=>!!e.root&&!e.part.dead),s=entries.map(()=>false);
  let changed=true;
  while(changed){changed=false;entries.forEach((e,i)=>{
    if(e.part.dead)return;
    if(!g[i]&&(e.below||[]).some(p=>s[ids.get(p)]&&!p.dead)){g[i]=true;changed=true;}
    if(!s[i]&&(g[i]||(e.lateral||[]).some(p=>g[ids.get(p)]&&!p.dead))){s[i]=true;changed=true;}
  });}
  return entries.flatMap((e,i)=>[!e.part.dead&&g[i],!e.part.dead&&s[i]]);
}
function drain(graph,fall=()=>{}){let slices=0;while(graph.pending){graph.advance(0,fall);assert.ok(++slices<100000,'work did not finish');}return slices;}
const part=()=>({dead:false});

test('a disconnected support cycle falls, while a surviving alternate anchor is reused',()=>{
  const a=part(),b=part(),left=part(),right=part();
  const entries=[{part:a,root:true},{part:b,root:true},
    {part:left,below:[a,b],lateral:[right],eligible:true},
    {part:right,below:[left],lateral:[left],eligible:true}];
  const graph=new IncrementalSupport(entries,4),fallen=[];
  a.dead=true;graph.invalidate(a);drain(graph,p=>fallen.push(p));assert.equal(fallen.length,0);
  assert.deepEqual([...graph.supported].map(Boolean),reference(entries));
  b.dead=true;graph.invalidate(b);assert.ok(drain(graph,p=>fallen.push(p))>1);
  assert.deepEqual(new Set(fallen),new Set([left,right]));
  assert.deepEqual([...graph.supported].map(Boolean),reference(entries));
});

test('unrelated buildings stay untouched and reset cancels unfinished work',()=>{
  const a=part(),b=part(),c=part(),d=part();
  const entries=[{part:a,root:true},{part:b,below:[a],eligible:true},{part:c,root:true},{part:d,below:[c],eligible:true}];
  const graph=new IncrementalSupport(entries,1);a.dead=true;graph.invalidate(a);graph.advance(0);
  graph.cancel();assert.equal(graph.pending,false);graph.invalidate(c);assert.equal(graph.pending,false);
  a.dead=false;graph.reset();assert.equal(graph.pending,false);
  assert.deepEqual([...graph.supported].map(Boolean),reference(entries));
  a.dead=true;graph.invalidate(a);drain(graph);
  assert.equal(graph.supported[7],1);assert.ok(graph.stats.invalidated<=4);
});

test('sliced updates and new damage during a solve agree with full recomputation',()=>{
  let rng=7391;const random=()=>((rng=(Math.imul(rng,1664525)+1013904223)>>>0)/4294967296);
  for(let trial=0;trial<30;trial++){
    const parts=Array.from({length:45},part);
    const entries=parts.map((p,i)=>({part:p,root:i<4,eligible:i>=4,
      below:i<4?[]:Array.from({length:2},()=>parts[Math.floor(random()*parts.length)]),
      lateral:i<4?[]:Array.from({length:2},()=>parts[Math.floor(random()*parts.length)])}));
    const graph=new IncrementalSupport(entries,3);
    assert.deepEqual([...graph.supported].map(Boolean),reference(entries));
    for(let k=0;k<12;k++){
      const p=parts[Math.floor(random()*parts.length)];p.dead=true;graph.invalidate(p);
      graph.advance(0,fall=>{
        assert.equal(reference(entries)[parts.indexOf(fall)*2+1],false,'collapsed a supported part');
        fall.dead=true;graph.invalidate(fall);
      });
    }
    drain(graph,fall=>{assert.equal(reference(entries)[parts.indexOf(fall)*2+1],false);fall.dead=true;graph.invalidate(fall);});
    assert.deepEqual([...graph.supported].map(Boolean),reference(entries));
  }
});
