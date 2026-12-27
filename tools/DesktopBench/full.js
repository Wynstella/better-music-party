(async()=>{
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const find=async f=>{for(let i=0;i<140;i++){let v=f();if(v)return v;await pause(50)}throw Error("missing")};
 const button=label=>[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||b.textContent.trim())===label&&!b.disabled);
 const btn=async label=>(await find(()=>button(label))).click();
 const role=new URLSearchParams(location.search).get('role');
 let step='start',frames=[],stats={};
 try{
  await find(()=>button('点歌'));
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  await fetch('/ready');
  if(role!=='listener'){
  step='discover';await btn('点歌');await pause(550);
  step='tab';await btn('搜索歌曲');
  step='input';let input=await find(()=>document.querySelector('input[aria-label="搜索网易云歌曲"]'));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Room integration tone');
  input.dispatchEvent(new Event("input",{bubbles:true}));await pause(120);
  step='search';await btn('搜索');step='enqueue';await btn('点歌 Room integration tone');
  step='close';await btn('关闭点歌');
  }
  step='audio';const a=await find(()=>[...document.querySelectorAll("audio")].find(a=>a.currentTime>0&&!a.paused));
  stats.begin=a.currentTime;stats.epoch=Date.now();stats.role=role;if(role)stats.owner=(await (await fetch('/api/studio/options')).json()).owner;
  step='motion';let active=true;
  function tick(t){if(active){frames.push(t);requestAnimationFrame(tick)}}
  requestAnimationFrame(tick);
  for(let i=0;i<(role?1:4);i++){
   await btn('点歌');await pause(1000);await btn('关闭点歌');await pause(1000);
  }
  active=false;stats.end=a.currentTime;stats.duration=a.duration;stats.windows=role?1:4;stats.viewport=[innerWidth,innerHeight,devicePixelRatio];
 }catch(e){stats.error=step;stats.controls=[...document.querySelectorAll("button")].slice(-22).map(b=>b.getAttribute("aria-label")||b.textContent.trim().slice(0,12));stats.fields=[...document.querySelectorAll('input')].map(x=>x.getAttribute('aria-label'))}
 await fetch('/frames',{method:'POST',body:JSON.stringify({frames,stats})});
 document.title="MP:hide";
})()


