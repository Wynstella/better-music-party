export type Peer = {name:string; offsetMs:number|null; rttMs:number|null; me:boolean};
export type ClockReply = { playbackId:string; position:number; paused:boolean; peers?:Peer[]|null };
export type Sampler = (id:string, offset:number|null, rtt:number|null, peers:boolean)=>Promise<ClockReply|null>;
export type Reading = { offset:number; rtt:number; at:number; position:number };

export function delayMs(value:number) {
  return Number.isFinite(value) ? Math.max(-1000,Math.min(1000,Math.round(value/5)*5)) : 0;
}

// Positive delay describes sound arriving late: advance the decoded audio.
// Neither client nor server needs to know the other's wall clock.
export function readOffset(id:string, reply:ClockReply|null, sent:number, at:number, live:number|undefined,
  compensation:number, duration:number):Reading|undefined {
  const rtt=at-sent;
  if (!reply || reply.playbackId!==id || reply.paused || !id || !Number.isFinite(rtt) || rtt<0 || rtt>500 ||
    !Number.isFinite(reply.position) || live===undefined || !Number.isFinite(live)) return;
  const position=reply.position+rtt/2000;
  if (position<2.5 || live<2 || (duration>0 && Math.max(position,live)>duration-3.5)) return;
  const offset=Math.round(1000*(live-position)-delayMs(compensation)) || 0;
  if(Math.abs(offset)>30000) return;
  return {offset, rtt:Math.round(rtt),at,position};
}

export function precisionPlan(samples:Reading[], mpv:boolean, manual=false, compensating=false) {
  const current=samples.at(-1);
  if(!current) return;
  const {offset,rtt,at}=current;
  if(manual) return Math.abs(offset)>=Math.max(38, rtt*.65) ? {seek:true, rate:1} : undefined;
  const recent=samples.slice(-3);
  if(recent.length<3 || at-recent[0].at>15500 || recent.some((s,i)=>
      s.rtt>260 || (i>0 && s.at-recent[i-1].at<600) || s.offset*offset<=0)) return;
  const middle=recent.map(s=>s.offset).sort((a,b)=>a-b)[1];
  if (Math.abs(offset-middle)>Math.max(60, Math.abs(middle)*.35)) return;
  const minimum=Math.max(compensating?40:mpv?180:55,...recent.map(s=>s.rtt*.75));
  if(Math.min(Math.abs(offset),Math.abs(middle))<minimum) return;
  if(mpv || Math.abs(middle)>=450) return {seek:true, rate:1};
  return {seek:false,rate:1-Math.sign(offset)*Math.min(.012,Math.abs(offset)/9500)};
}
