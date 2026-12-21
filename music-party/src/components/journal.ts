export type Track={id:string,title:string,artists:string[],album:string,cover?:string,at:number,by:string,own:boolean,length:number,seconds:number,heart:boolean,liked:boolean,skip?:boolean,language:string,bpm:number,peers:{name:string,seconds:number,compare:boolean,like:boolean,heart:boolean}[]}
export type CloudItem={id?:string,title:string,cover?:string,plays?:string,album?:string,artists?:string[],published?:string,tags?:string[]}
export type Collection={basic?:{name:string,avatar?:string,background?:string,bio?:string,days?:string,count?:string,level?:string},week?:CloudItem[],all?:CloudItem[],songs?:CloudItem[],albums?:CloudItem[],hearts?:{count:number,tracks:CloudItem[]},lists?:CloudItem[]}
export type Diary={tracks:Track[],verified:boolean,options:Record<string,boolean>,shared:{name:string,artists:string[]}[]}
export const date=(at:number)=>new Date(at+28800000).toISOString().slice(0,10)
export const time=(secs:number)=>secs<60?Math.floor(secs)+' 秒':(secs>=3600?Math.floor(secs/3600)+' 小时 ':'')+Math.floor(secs/60)%60+' 分'
export function freq(names:string[]){
 const counts=new Map<string,number>()
 names.filter(Boolean).forEach(n=>counts.set(n,(counts.get(n)||0)+1))
 return Array.from(counts).sort((a,b)=>b[1]-a[1])
}
export const dayMs=86400000
export function summarize(all:Track[],period:number,now=Date.now()){
 const today=date(now),midnight=Date.parse(today)-28800000
 const start=[midnight-6*dayMs,Date.parse(today.slice(0,7)+'-01')-28800000,Date.parse(today.slice(0,4)+'-01-01')-28800000,0][period]
 const rows=all.filter(x=>x.at>=start).sort((a,b)=>a.at-b.at)
 const key=(x:Track)=>x.id||[x.title,...x.artists].join('/')
 const old=new Set(all.filter(x=>x.at<start).map(key))
 const heat=new Map<string,number>(), hours=Array<number>(24).fill(0)
 const songs=new Map<string,{track:Track,count:number,seconds:number}>()
 const people=new Map<string,{name:string,seconds:number,first:number,likes:number,hearts:number,artists:Set<string>,compare:boolean,both:number,any:number}>()
 const sessions:{start:number,end:number,tracks:Track[],members:Set<string>,seconds:number}[]=[]
 let seconds=0,completed=0
 rows.forEach(t=>{
  seconds+=t.seconds
  const d=date(t.at)
  heat.set(d,(heat.get(d)||0)+t.seconds)
  hours[(new Date(t.at).getUTCHours()+8)%24]+=t.seconds
  const k=key(t),v=songs.get(k)||{track:t,count:0,seconds:0}
  v.count++; v.seconds+=t.seconds;songs.set(k,v)
  if(t.length>0&&t.seconds>=t.length*.9)completed++
  if(!t.peers.length)return
  let s=sessions[sessions.length-1]
  if(!s||t.at-s.end>600000){s={start:t.at,end:t.at,tracks:[],members:new Set(),seconds:0};sessions.push(s)}
  s.tracks.push(t);s.end=t.at+t.seconds*1000;s.seconds+=Math.max(...t.peers.map(p=>p.seconds))
  t.peers.forEach(p=>{
   s.members.add(p.name)
   const friend=people.get(p.name)||{name:p.name,first:t.at,seconds:0,likes:0,hearts:0,artists:new Set<string>(),compare:false,both:0,any:0}
   friend.seconds+=p.seconds
   if(p.compare){
    friend.compare=true
    if(p.like&&t.liked)friend.likes++
    if(p.heart&&t.heart)friend.hearts++
    if((p.like||p.heart)&&(t.liked||t.heart)){friend.both++;t.artists.forEach(a=>friend.artists.add(a))}
    if(p.like||p.heart||t.liked||t.heart)friend.any++
   }
   people.set(p.name,friend)
  })
 })
 let streak=0,longest=0,prev=0
 heat.forEach((_,d)=>{const n=Date.parse(d);streak=n-prev===dayMs?streak+1:1;prev=n;longest=Math.max(longest,streak)})
 const top=Array.from(songs.values()).sort((a,b)=>b.count-a.count||b.seconds-a.seconds)
 const artists=freq(rows.flatMap(t=>t.artists))
 const albums=freq(rows.map(t=>t.album))
 const explore=top.filter(v=>!old.has(key(v.track))).length
 const partners=Array.from(people.values()).sort((a,b)=>b.seconds-a.seconds)
 const session=sessions.sort((a,b)=>b.seconds-a.seconds)[0]
 const discoveries=rows.filter(t=>!t.own&&t.heart&&t.by!=='自动续播')
 const end=Date.parse(today)
 const days=Array.from({length:period===0?7:period===1?+today.slice(-2):period===2?Math.round((midnight-start)/dayMs)+1:Math.max(1,Math.round((end-Date.parse(date(rows[0]?.at||now)))/dayMs)+1)},(_,i,)=>i)
 const trend=days.map(i=>{const d=new Date(end-(days.length-1-i)*dayMs).toISOString().slice(0,10);return {d,v:heat.get(d)||0}})
 return {rows,seconds,hours,heat,trend,longest,completed,top,artists,albums,explore,partners,session,discoveries}
}
export type Stats=ReturnType<typeof summarize>
export async function poster(name:string,period:string,s:Stats,color:string,aggregate?:string){
 const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1920
 const g=canvas.getContext('2d')!
 const fill=g.createLinearGradient(0,0,100,1760);fill.addColorStop(0,color);fill.addColorStop(1,'#142337')
 g.fillStyle=fill;g.fillRect(0,0,1080,1920)
 g.fillStyle='#06122155';g.fillRect(0,0,1080,1920)
 function line(t:string,y:number,size=34,x=75){g.font='600 '+size+'px "Microsoft YaHei", sans-serif';g.fillStyle='white';g.fillText(t,x,y,1000-x)}
 line('MP    /    BETTER MUSIC PARTY',120,28)
 line(name+' 的一起听报告',260,62);line(period+'   ·   '+date(Date.now()),330)
 line(aggregate||time(s.seconds),515,92);line('明细 '+time(s.seconds)+'   /   '+s.top.length+' 首歌    /    '+s.heat.size+' 天    /    '+s.artists.length+' 位歌手',600)
 s.hours.forEach((v,i)=>{const h=150*v/Math.max(1,...s.hours);g.fillStyle='#ffffffbb';g.fillRect(76+39*i,840-h,26,h+3)})
 line('00:00                                 12:00                                  24:00',889,25)
 line('反复听的歌',1020,48)
 await Promise.all(s.top.slice(0,5).map(async({track:t,count},i)=>{
   const y=1080+135*i;line('0'+(i+1),y+65,30);line(t.title,y+42,37,275);line(t.artists.join(' / ')+'   × '+count,y+90,26,275)
   if(!t.cover)return
   const im=new Image();im.crossOrigin='anonymous';im.referrerPolicy='no-referrer';im.src=t.cover+'?param=160y160'
   try{await Promise.race([im.decode(),new Promise((_,reject)=>setTimeout(reject,3500))]);g.drawImage(im,145,y,100,100)}catch{}
 }))
 line('最长连续收听 '+s.longest+' 天    ·    深夜 '+time(s.hours.slice(0,5).reduce((a,b)=>a+b,0)),1830,31)
 const a=document.createElement('a');a.download='一起听-'+date(Date.now())+'.png';a.href=canvas.toDataURL();a.click()
}
