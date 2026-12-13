import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {GpuTimer} from '../game-src/gpu-timing.js';
import {DecalLayer} from '../game-src/effects.js';

test('GPU timing is optional, asynchronous, bounded and discards disjoint measurements',()=>{
  let created=0,deleted=0,disjoint=false;
  const gl={QUERY_RESULT_AVAILABLE:1,QUERY_RESULT:2,getExtension:()=>({TIME_ELAPSED_EXT:3,GPU_DISJOINT_EXT:4}),
    isContextLost:()=>false,getParameter:()=>disjoint,createQuery:()=>({id:++created,ready:false}),
    beginQuery(){},endQuery(){},deleteQuery(){deleted++;},getQueryParameter:(q,key)=>key===1?q.ready:2e6};
  const timer=new GpuTimer(gl,true);
  for(let i=0;i<10;i++){timer.begin();timer.end();}
  assert.equal(created,4);assert.equal(timer.pending.length,4);assert.equal(timer.lastMs,null);
  timer.pending[0].ready=true;timer.begin();timer.end();assert.equal(timer.lastMs,2);assert.equal(deleted,1);
  disjoint=true;timer.begin();assert.equal(timer.pending.length,0);assert.equal(timer.lastMs,null);
  const off=new GpuTimer({getExtension(){assert.fail('disabled timer must not query capabilities');}});
  off.begin();off.end();assert.equal(off.supported,false);
});

test('spatial decal cleanup matches full scanning after ring-buffer overwrites',()=>{
  const layer=new DecalLayer(new THREE.Scene(),null,30),matrix=new THREE.Matrix4();
  for(let i=0;i<80;i++)layer.add(new THREE.Vector3((i%15)-7,1+(i%3),Math.floor(i/15)-4),new THREE.Vector3(0,1,0),.1);
  for(const b of [{x:0,y:2,z:0,sx:7,sy:8,sz:7},{x:-6,y:2,z:-2,sx:2,sy:1,sz:2},{x:10,y:2,z:10,sx:2,sy:2,sz:2}]){
    const before=Array.from({length:layer.mesh.count},(_,i)=>{layer.mesh.getMatrixAt(i,matrix);return [...matrix.elements];});
    layer.clearIn(b);
    before.forEach((m,i)=>{layer.mesh.getMatrixAt(i,matrix);const hit=Math.abs(m[12]-b.x)<b.sx/2+.15&&Math.abs(m[13]-b.y)<b.sy/2+.15&&Math.abs(m[14]-b.z)<b.sz/2+.15;
      if(hit)assert.equal(matrix.elements[0]+matrix.elements[5]+matrix.elements[10],0);else assert.deepEqual([...matrix.elements],m);});
  }
  assert.ok([...layer.cells.values()].reduce((n,s)=>n+s.size,0)<=30);
});

