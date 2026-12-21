const test=require('node:test');
const assert=require('node:assert/strict');
const {readOffset,precisionPlan,delayMs}=require('../music-party/src/utils/precision.ts');
const state={playbackId:'one',position:10,paused:false};
const read=(s=state,live=10.23,delay=180,rtt=100)=>readOffset('one',s,0,rtt,live,delay,180);
const history=(...offsets)=>offsets.map((offset,i)=>({offset,at:1000+i*4000,rtt:24,position:10+i*4}));
test('half round trip and independent output delay cancel out exactly once',()=>{
  assert.equal(read().offset,0);
  assert.equal(read(state,10.3,180).offset,70);
  assert.equal(read(state,9.97,-80).offset,0);
  assert.equal(delayMs(NaN),0);
  assert.equal(delayMs(2600),1000);
  assert.equal(delayMs(-2850),-1000);
});
test('reject stale, absent, paused, unstable, introductory and ending samples',()=>{
  for(const item of [null,{...state,paused:true},{...state,playbackId:'two'},{...state,position:0},{...state,position:179}])
    assert.equal(read(item),undefined);
  assert.equal(read(state,10,0,601),undefined);
  assert.equal(read(state,NaN),undefined);
});
test('isolated spikes never move playback and slow samples cannot force a seek',()=>{
  assert.equal(precisionPlan(history(900),true),undefined);
  assert.equal(precisionPlan(history(100,100,-120),false),undefined);
  assert.equal(precisionPlan(history(70,80,700),false),undefined);
  assert.equal(precisionPlan(history(760,730,710).map(x=>({...x,rtt:300})),false),undefined);
  assert.equal(precisionPlan(history(150,145,140),true),undefined);
  assert.deepEqual(precisionPlan(history(100,95,105),true,false,true),{seek:true,rate:1});
});
test('stable browser drift corrects smoothly while mpv stays at normal speed',()=>{
  const positive=precisionPlan(history(135,120,99),false);
  const negative=precisionPlan(history(-100,-130,-90),false);
  assert.ok(!positive.seek && positive.rate>=.988 && positive.rate<1);
  assert.ok(!negative.seek && negative.rate>1 && negative.rate<=1.012);
  assert.deepEqual(precisionPlan(history(-215,-199,-212),true),{seek:true,rate:1});
  assert.deepEqual(precisionPlan(history(500,501,502),false),{seek:true,rate:1});
  assert.deepEqual(precisionPlan(history(60),true,true),{seek:true,rate:1});
  assert.equal(precisionPlan(history(20),true,true),undefined);
});
