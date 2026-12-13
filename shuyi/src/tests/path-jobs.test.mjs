import test from 'node:test';import assert from 'node:assert/strict';
import {searchPath,PathJobs} from '../path-jobs.js';
function graph(count=100){const nodes=Array.from({length:count},(_,id)=>({id,x:id,y:0,z:0,edges:[id-1,id+1].filter(n=>n>=0&&n<count)}));return{nodes,world:{structuralRevision:0},nearest:x=>nodes[Math.round(x)],nodeSupported:n=>!n.dead};}
test('long paths yield and retain their destination',()=>{const nav=graph(),job=searchPath(nav,0,0,99,0);let r,yields=0;do{r=job.next();if(!r.done)yields++;}while(!r.done);assert.ok(yields>0);assert.equal(r.value.length,100);assert.deepEqual(r.value.at(-1),[99,0,0]);});
test('an unsupported node cannot form a walking route',()=>{const nav=graph();nav.nodes[50].dead=true;const job=searchPath(nav,0,0,99,0);let r;do{r=job.next();}while(!r.done);assert.equal(r.value,null);});
test('new goals replace pending requests and reset discards all old callbacks',()=>{const nav=graph(),jobs=new PathJobs(nav),owner={},done=[];jobs.request(owner,[0,0,99,0],p=>done.push(p.at(-1)[0]));jobs.request(owner,[0,0,20,0],p=>done.push(p.at(-1)[0]));jobs.update(100);assert.deepEqual(done,[20]);jobs.request(owner,[0,0,99,0],()=>assert.fail('stale callback'));jobs.clear();jobs.update();assert.equal(jobs.requests.size,0);});

test('unrelated structural changes preserve progress, while destroyed route parents are rejected',()=>{
  const nav=graph(),jobs=new PathJobs(nav);let route;
  jobs.request({},[0,0,99,0],p=>route=p);
  for(let i=0;i<5&&!route;i++){nav.world.structuralRevision++;jobs.update(0);}
  assert.equal(route.length,100);assert.equal(jobs.stats.restarts,0);
  route=undefined;jobs.request({},[0,0,99,0],p=>route=p);jobs.update(0);
  nav.nodes[10].dead=true;nav.world.structuralRevision++;jobs.update(100);
  assert.equal(route,null);assert.equal(jobs.stats.restarts,1);
});

test('a short route does not wait for a long search to complete',()=>{
  const nav=graph(1000),jobs=new PathJobs(nav),done=[];
  jobs.request({},[0,0,999,0],()=>done.push('long'));
  jobs.request({},[0,0,1,0],()=>done.push('short'));
  for(let i=0;i<5;i++)jobs.update(0);assert.deepEqual(done,['short']);
  jobs.update(100);assert.deepEqual(done,['short','long']);
});
