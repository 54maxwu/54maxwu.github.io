import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {Player} from '../game-src/player.js';
import {Actor} from '../game-src/actor.js';
import {StaticSet} from '../game-src/effects.js';
import {soundPriority,voiceVictim} from '../game-src/audio-policy.js';
import {setText} from '../game-src/hud.js';
import {normalizeOptions} from '../game-src/options.js';

test('view input updates without a physics tick and consumes each delta exactly once',()=>{
  const p={game:{opts:{sens:1,fov:78},renderer:{camera:{fov:78}}},alive:true,
    mouse:{dx:10,dy:5},touchLook:{x:2,y:3},lookDX:0,lookDY:0,yaw:0,pitch:0};
  Player.prototype.readLook.call(p);
  assert.equal(p.yaw,-12*.0022);assert.equal(p.pitch,-8*.0022);
  const yaw=p.yaw;Player.prototype.readLook.call(p);assert.equal(p.yaw,yaw);
});

test('static remnants do not upload unchanged matrices while expiry and camera movement still work',()=>{
  const set=new StaticSet(new THREE.Scene(),new THREE.BoxGeometry(),new THREE.MeshBasicMaterial(),4,false,45);
  const cam=new THREE.PerspectiveCamera();
  set.add({p:new THREE.Vector3(),q:new THREE.Quaternion(),s:new THREE.Vector3(1,1,1)});
  set.flush(cam,1);const version=set.mesh.instanceMatrix.version;
  for(let i=0;i<120;i++)set.flush(cam,1/60);
  assert.equal(set.mesh.instanceMatrix.version,version);
  cam.position.x=100;set.flush(cam,1);assert.equal(set.mesh.count,0);
  cam.position.x=0;set.flush(cam,1);assert.equal(set.mesh.count,1);
  set.flush(cam,45);assert.equal(set.items.length,0);
});

test('audio overload protects local cues and nearby threats from distant debris',()=>{
  const own=soundPriority('ak47',0,true),near=soundPriority('step1',6,false),far=soundPriority('collapse',80,false);
  assert.ok(own>near&&near>far);
  assert.equal(voiceVictim([{soundPriority:own},{soundPriority:near}],far),-1);
  assert.equal(voiceVictim([{soundPriority:own},{soundPriority:far}],near),1);
});

test('HUD avoids redundant text mutations and camera motion setting is bounded',()=>{
  let value='',writes=0;const el={get textContent(){return value;},set textContent(v){value=v;writes++;}};
  setText(el,100);setText(el,100);setText(el,99);assert.equal(writes,2);
  assert.equal(normalizeOptions({motion:0}).motion,0);
  assert.equal(normalizeOptions({motion:99}).motion,1);
});

test('jump input survives a short pre-landing touch and coyote jump cannot be repeated in air',()=>{
  const p={touch:{mz:0,mx:0,jump:true},keys:new Set(),yaw:0,
    move(dt,x,z,jump){this.request=jump;}};
  Player.prototype.readMovement.call(p,.01);assert.equal(p.request,true);
  Player.prototype.readMovement.call(p,.01);assert.equal(p.request,true);
  Player.prototype.readMovement.call(p,.2);Player.prototype.readMovement.call(p,.01);assert.equal(p.request,false);
  let jumps=0;const a=Object.assign(Object.create(Actor.prototype),{
    isPlayer:true,inv:[],slot:0,pos:new THREE.Vector3(0,1,0),vel:new THREE.Vector3(),
    onGround:false,coyote:.05,jumpCD:0,slideCD:0,mantleCD:0,tagT:0,eyeH:1.62,
    game:{world:{move(){}},onJump(){jumps++;}},updateStance(){},separateFromOthers(){},countSteps(){}});
  a.move(.01,0,0,true,false,false);assert.equal(jumps,1);assert.ok(a.vel.y>0);
  a.move(.01,0,0,true,false,false);assert.equal(jumps,1);
});
