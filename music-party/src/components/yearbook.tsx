import {getNeteaseVisitorLoginStatus} from '../api/api'
import {Modal,ModalCloseButton,Switch} from '@chakra-ui/react'
import {CSSProperties,useState,useEffect,useMemo,useRef} from 'react'
import {ModalContent,WindowOverlay} from './windowmotion'
import {Diary,Collection,CloudItem,Stats,Track,summarize,freq,poster,date,time,dayMs} from './journal'

const periods=['近七天','本月','今年','全部']
const allow:Record<string,string>={basic:'网易云基本资料',charts:'一周与历史排行',recent:'最近听过的歌曲和专辑',collection:'红心与歌单',portrait:'在此浏览器生成音乐画像',visible:'向在线成员展示音趴前三位歌手',compare:'双方同意后分析共同偏好',offline:'仅使用音趴数据及本地导入，停用报告的网易云请求'}
const catalog={week:'周榜',all:'历史榜',songs:'最近播放',albums:'最近专辑',hearts:'红心',lists:'歌单'}
type Key=keyof typeof catalog
async function call(path='',post=false,body?:unknown){
 const r=await fetch('/api/diary'+path,{cache:'no-store',method:post?'POST':'GET',headers:{'X-Party':'1','Content-Type':'application/json'},body:JSON.stringify(body)})
 if(!r.ok)throw Error()
 return r.json()
}
// One tab, one verified account. No cloud data is written to browser storage.
type Section = Key | 'basic'
type Cache = {scope:string, value:Collection, pending:Map<Section, Promise<any>>}
let cache:Cache|undefined
let expiry:ReturnType<typeof setTimeout>|undefined
function clearCloud(){
 clearTimeout(expiry)
 cache=undefined
}
if(typeof window!=='undefined'){
 window.addEventListener('mp-clear-report',clearCloud)
 window.addEventListener('storage',e=>{if(e.key==='mp-report-clear')clearCloud()})
 window.addEventListener('pagehide',clearCloud)
}
function accountCache(account:string,d:Diary){
 const scope=JSON.stringify([account,d.options])
 if(cache?.scope!==scope){
  clearCloud()
  cache={scope,value:{},pending:new Map()}
  expiry=setTimeout(clearCloud,600000)
 }
 return cache
}
function sectionData(bucket:Cache|undefined,k:Section,refresh=false){
 if(!refresh && bucket?.value[k])return Promise.resolve(bucket.value[k])
 const pending=bucket?.pending.get(k)
 if(pending)return pending
 const request=call('/cloud/'+k,true).then(data=>{
  if(k!=='basic'&&!Array.isArray(k==='hearts'?data?.tracks:data))throw Error()
  if(bucket&&cache===bucket)bucket.value={...bucket.value,[k]:data}
  return data
 }).finally(()=>bucket?.pending.delete(k))
 bucket?.pending.set(k,request)
 return request
}
function label(k:Key,data:any){
 return k==='hearts'?data.count+' 首，展示 '+data.tracks.length:data.length+(k==='albums'?' 张':k==='lists'?' 份':' 首')
}
export function DataSettings(){
 const [d,set]=useState<Diary>(),[busy,wait]=useState(false),[msg,say]=useState('')
 useEffect(()=>{call().then(set).catch(()=>say('暂时无法读取偏好'))},[])
 async function save(options:Diary['options']){
  wait(true)
  try{const value=await call('/options',true,options);set({...d!,options:value});say('已保存，重新打开报告时生效');window.dispatchEvent(new Event('mp-clear-report'));try{localStorage.setItem('mp-report-clear',String(Date.now()))}catch{}}
  catch{say('未能保存，请检查登录状态')}finally{wait(false)}
 }
 return <div className="book-access"><p>只读取本人授权的栏目。通过房间服务器查询，房间部署者有技术能力接触返回内容。打开网易云或音乐画像页会自动加载授权栏目。云端资料仅在本标签页内存中缓存 10 分钟，刷新网页或更改授权即可清除。仅本地模式不影响原有播放和歌单功能。</p>
 {d&&!d.verified?<p>请先在「账号与歌单」扫码登录本人账号。</p>:d&&Object.entries(allow).map(([k,v])=><label key={k}>{v}<Switch aria-label={v} isDisabled={busy||k==='visible'&&!d.options.portrait} isChecked={!!d.options[k]} onChange={e=>save({...d.options,[k]:e.target.checked})}/></label>)}
 <p>关闭授权不会删除音趴收听记录，也不会撤销已发送到聊天的动态。</p>
 {d?.verified&&<button disabled={busy} onClick={()=>save(Object.fromEntries(Object.keys(allow).map(k=>[k,k==='offline'])))}>撤销全部报告授权并清除临时数据</button>}<p role="status">{msg}</p></div>
}
function Count({n}:{n:number}){
 const ref=useRef<HTMLSpanElement>(null)
 useEffect(()=>{const el=ref.current;if(!el||matchMedia('(prefers-reduced-motion: reduce)').matches)return
 let f=0;const start=performance.now()
 const run=(t:number)=>{const k=Math.max(0,1-(t-start)/480);el.textContent=String(Math.round(n*(1-k**3)));if(k>0)f=requestAnimationFrame(run)}
 f=requestAnimationFrame(run);return()=>cancelAnimationFrame(f)},[n])
 return <span ref={ref}>{n}</span>
}
function Rank({title,items}:{title:string,items:[string,number][]}){
 return <section><h3>{title}</h3>{items.slice(0,6).map(([k,v],i)=><div className="bk-row" key={k}><small>0{i+1}</small><b>{k}</b><strong>{v}</strong></div>)}{!items.length&&<p>还没有可用标签</p>}</section>
}
function Bars({values,labels}:{values:number[],labels:string[]}){
 const max=Math.max(1,...values)
 return <div className="bk-bars">{values.map((n,i)=><i key={i} style={{height:Math.max(2,n/max*100)+'%'}} title={labels[i]+' · '+time(n)}/>)}</div>
}
function Rows({rows,play}:{rows:Track[],play:(id:string)=>void}){
 return <>{rows.map((t,i)=><div key={i} className="bk-row">{t.cover?<img alt="" loading="lazy" referrerPolicy="no-referrer" src={t.cover}/>:<small>♫</small>}<b>{t.title}<small>{t.by} · {date(t.at)}</small></b>{t.id&&<button onClick={()=>play(t.id)}>再点</button>}</div>)}</>
}
function Listening({s,play}:{s:Stats,play:(id:string)=>void}){
 const [day,choose]=useState('')
 const max=Math.max(1,...Array.from(s.heat.values()))
 const hours=s.hours.map((_,i)=>i+' 时')
 const group=s.session
 return !s.rows.length?<section>这段时间暂无明细。新版从有效收听开始记录，之前的时长和日历仍在设置中。</section>:<>
 <section className="bk-wide"><h3>听歌日历 <small>最长连续 {s.longest} 天 · 点日期回听</small></h3>
 <div className="bk-heat">{s.trend.map(({v,d})=><button key={d} disabled={!v} onClick={()=>choose(day===d?'':d)} title={d+' · '+time(v)} aria-label={d} style={{opacity:v?.28+.72*Math.sqrt(v/max):.09}}/>)}</div>
 <p>{s.trend[0].d}　—　{s.trend[s.trend.length-1].d}</p>
 {day&&<Rows rows={s.rows.filter(t=>date(t.at)===day)} play={play}/>}</section>
 <section><h3>每日收听</h3><Bars values={s.trend.map(x=>x.v)} labels={s.trend.map(x=>x.d)}/><p>最常听歌的时段 · {hours[s.hours.indexOf(Math.max(...s.hours))]} </p></section>
 <section><h3>一天里的声音</h3><Bars values={s.hours} labels={hours}/><p>零点至清晨五点 · {time(s.hours.slice(0,5).reduce((a,b)=>a+b,0))}</p></section>
 <section className="bk-wide"><h3>反复听的歌 <small>收听达九成 {s.completed} 次 · 房间切歌 {s.rows.filter(x=>x.skip).length} 次</small></h3>
 {s.top.slice(0,6).map(({track:t,count,seconds},i)=><div className="bk-row" key={i}><small>0{i+1}</small>{t.cover&&<img alt="" src={t.cover}/>}<b>{t.title}<small>{t.artists.join(' / ')}</small></b><span>{count} 次 · {time(seconds)}</span>{t.id&&<button onClick={()=>play(t.id)}>再点</button>}</div>)}</section>
 <Rank title="常听歌手" items={s.artists}/><Rank title="常听专辑" items={s.albums}/>
 <section><h3>一起听得最久的人</h3>{s.partners.slice(0,8).map((p,i)=><div key={i} className="bk-row"><b>{p.name}<small>期内首次 {date(p.first)} · {time(p.seconds)}</small>
 {p.compare&&<small>共同点赞 {p.likes} · 共同红心 {p.hearts} · {p.any?'默契度 '+Math.round(100*p.both/p.any)+'%':'暂无互动'} {Array.from(p.artists).slice(0,3).join(' / ')}</small>}</b></div>)}
 <p>{s.partners.length?'默契度按同听时双方都喜欢的次数占任一方喜欢次数计算。':'等一次相遇，记录第一首共同听过的歌。'}</p></section>
 <section><h3>最长的一场音趴</h3>{group?<><strong>{time(group.seconds)}</strong><p>{date(group.start)} · {Array.from(group.members).join(' / ')}</p><details><summary>{group.tracks.length} 首共同回忆</summary><Rows rows={group.tracks} play={play}/></details></>:'尚无共同播放'}<p>同听间隔十分钟以内视作一场，按每首最长共同收听时间估算。</p></section>
 <section className="bk-wide"><h3>朋友点过，我按下了红心</h3>{s.discoveries.length?<Rows rows={s.discoveries} play={play}/>:<p>记录你在这里新加红心、最近一次由他人点播的歌曲。</p>}</section></>
}
function Taste({s,cloud}:{s:Stats,cloud:Collection}){
 const n=s.rows.length||1
 const bpm=s.rows.map(t=>t.bpm).filter(Boolean)
 const fast=bpm.filter(x=>x>=120).length
 const scores=[s.explore/n,s.completed/n,s.rows.filter(t=>t.peers.length).length/n,(s.artists[0]?.[1]||0)/n,s.rows.filter(t=>t.heart||t.liked).length/n,s.hours.slice(0,5).reduce((a,b)=>a+b,0)/(s.seconds||1)]
 const coords=(values:number[])=>values.map((v,i)=>[150+100*v*Math.sin(i*Math.PI/3),130-100*v*Math.cos(i*Math.PI/3)].join(',')).join(' ')
 const titles=['探索','完整','同听','集中','喜欢','夜间']
 const samples=[cloud.week,cloud.all,cloud.songs,cloud.hearts?.tracks].flatMap(x=>x||[])
 const items=Array.from(new Map(samples.map(t=>[t.id||t.title,t])).values())
 const artists=freq(items.flatMap(t=>t.artists||[]))
 const covers=Array.from(new Map(items.filter(x=>x.cover).map(t=>[t.cover,t])).values()).slice(0,8)
 const tags=freq((cloud.lists||[]).flatMap(x=>x.tags||[]))
 const sparse=s.top.length<5||scores.filter(x=>x>0).length<3
 const years=items.map(x=>Number(x.published)).filter(x=>x>0&&x< Date.now()).map(x=>Math.floor(new Date(x).getFullYear()/10)*10+' 年代')
 return <>{items.length>0&&<section className="bk-wide"><h3>收藏与收听 <small>去重后 {items.length} 首 · 与音趴时长分开统计</small></h3>
 <div className="bk-covers">{covers.map((x,i)=><img key={i} alt="" title={x.title} src={x.cover+'?param=200y200'}/>)}</div></section>}
 {sparse?<section><h3>音趴收听分布</h3>{titles.map((label,i)=><div className="bk-meter" key={label}><span>{label}</span><i><b style={{width:Math.round(scores[i]*100)+'%'}}/></i>{Math.round(scores[i]*100)}%</div>)}<p>{s.rows.length?'当前明细 '+s.top.length+' 首，样本充足后展示雷达图。':'暂无明细，收听后开始统计。'}</p></section>:<section><h3>音乐画像</h3><svg viewBox="0 0 300 260" style={{maxHeight:260,width:'100%'}}>{[.25,.5,.75,1].map(x=><polygon key={x} points={coords(scores.map(()=>x))} fill="none" stroke="currentColor" opacity=".2"/>)}<polygon points={coords(scores)} fill="var(--accent)" fillOpacity=".26" stroke="var(--accent)" strokeWidth="2"/>{titles.map((t,i)=><text key={t} x={150+124*Math.sin(i*Math.PI/3)} y={134-120*Math.cos(i*Math.PI/3)} fontSize="11" fill="currentColor" textAnchor="middle">{t}</text>)}</svg>
 <p>探索按期内首次出现的歌曲数占播放次数计算，集中度取最常听歌手的播放占比。只比较已有明细。</p></section>}
 {!s.rows.length?<Rank title="样本中常见的专辑" items={freq(items.map(x=>x.album||""))}/>:<section><h3>听感与节奏</h3><strong>{bpm.length?Math.round(bpm.reduce((a,b)=>a+b,0)/bpm.length)+' BPM':'节奏样本积累中'}</strong><p>{bpm.length?'约 '+bpm.length+' 次可辨识低频节拍，整体偏'+(fast>bpm.length/2?'明快':'舒缓')+'。仅为速度估算，不判断心情。':'开启波形或律动后，有清晰鼓点的歌曲可参与估算。'}</p>
 <h3>封面色谱</h3><div className="bk-colors">{Array.from(new Set([...s.top.map(v=>v.track.cover),...covers.map(t=>t.cover)].filter(Boolean))).slice(0,8).map((v,i)=><i key={i} style={{backgroundImage:'url("'+v+'")'}}/>)}</div></section>}
 {s.rows.length>0&&<Rank title="歌词语言 · 估算" items={freq(s.rows.map(x=>x.language))}/>}<Rank title="发行年代 · 已载入的网易云曲目" items={freq(years)}/>
 {tags.length>0&&<Rank title="风格线索 · 歌单标签" items={tags}/>}
 {artists.length>0&&<Rank title="网易云样本 · 歌手出现次数" items={artists}/>}
 {s.rows.length>0&&items.length>0&&<Rank title="网易云样本 · 专辑出现次数" items={freq(items.map(x=>x.album||""))}/>}
 <section><h3>在音趴与网易云之间</h3><p>{items.length?'已载入的 '+items.length+' 首中，有 '+items.filter(x=>s.rows.some(t=>t.id&&t.id===x.id)).length+' 首也在这里听过。':'在网易云页载入排行或最近曲目，或导入本地清单后比较。'}</p>
 {cloud.week&&cloud.all&&<p>周榜中有 {cloud.week.filter(t=>!cloud.all!.some(a=>a.id===t.id)).length} 首未出现在已加载历史榜中。</p>}
 <p>本期首次记录 {s.explore} 首，之前听过 {s.top.length-s.explore} 首。</p></section></>
}

const tabs=['音乐概览','一起听报告','网易云','音乐画像']
export function YearBook({name,play,initial,close,total}:{name:string,play:(id:string)=>void,initial:number|null,close:()=>void,total:string}){
 return <Modal isOpen={initial!==null} onClose={close} isCentered scrollBehavior="inside" size="6xl">
 <WindowOverlay/><ModalContent className="yearbook"><ModalCloseButton aria-label="关闭音乐档案"/><Book name={name} total={total} play={play} initial={initial??0}/></ModalContent></Modal>
}
function Book({name,total,play,initial}:{name:string,total:string,play:(id:string)=>void,initial:number}){
 const [tab,go]=useState(initial),[period,pick]=useState(1),[skin,style]=useState(0)
 const [d,set]=useState<Diary>(),[cloud,put]=useState<Collection>({}),[err,msg]=useState(''),[list,show]=useState<Key>('week'),[busy,wait]=useState(false)
 const [counts,setCounts]=useState<Partial<Record<Key,string>>>({})
 const [summary,update]=useState<{seconds:number,partners:{name:string,value:number}[]}>()
 useEffect(()=>{
  update(undefined)
  if(period!==1&&period!==2)return
  const abort=new AbortController()
  fetch('/api/reports/'+date(Date.now()).slice(0,period===1?7:4),{cache:'no-store',signal:abort.signal})
    .then(r=>r.ok?r.json():undefined).then(v=>{if(!abort.signal.aborted&&typeof v?.seconds==='number')update(v)}).catch(()=>{})
  return()=>abort.abort()
 },[period])
 const [color,tint]=useState('#476882')
 const bucket=useRef<Cache>()
 const started=useRef(false)
 const gen=useRef(0)
 useEffect(()=>{
  const reset=()=>{gen.current++;bucket.current=undefined;wait(false);put({});set(undefined);setCounts({});msg('授权已变更，请重新打开')}
  const onStorage=(e:StorageEvent)=>{if(e.key==='mp-report-clear')reset()}
  window.addEventListener('storage',onStorage)
  const id=++gen.current
  const load=async()=>{
    try{
     const [data,login]:[Diary,Awaited<ReturnType<typeof getNeteaseVisitorLoginStatus>>|null]=await Promise.all([
      call(),getNeteaseVisitorLoginStatus().catch(()=>null)
     ])
     if(id!==gen.current)return
     if(data.verified&&!data.options.offline&&login?.authenticated&&login.account){
       bucket.current=accountCache(login.account,data)
       const saved=bucket.current.value
       put(saved)
       setCounts(Object.fromEntries(keys.filter(k=>saved[k]).map(k=>[k,label(k,saved[k])])))
     }else{clearCloud();bucket.current=undefined}
     set(data)
     if(data.verified&&data.options.basic&&!data.options.offline){
       const basic=await sectionData(bucket.current,'basic')
       if(id===gen.current)put(prev=>({...prev,basic}))
     }
    }catch{if(id===gen.current)msg('部分资料暂不可用，音趴记录可独立查看')}
  }
  void load()
  window.addEventListener('mp-clear-report',reset)
  return()=>{gen.current++;window.removeEventListener('storage',onStorage);window.removeEventListener('mp-clear-report',reset)}
 },[])
 const s=useMemo(()=>summarize(d?.tracks||[],period),[d,period])
 const art=s.top.find(v=>v.track.cover)?.track.cover||cloud.week?.[0]?.cover||cloud.hearts?.tracks[0]?.cover
 useEffect(()=>{
  tint('#476882')
  if(!art)return
  const im=new Image();im.crossOrigin='anonymous';im.referrerPolicy='no-referrer'
  im.onload=()=>{try{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1
    const g=canvas.getContext('2d')!;g.drawImage(im,0,0,1,1)
    tint('rgb('+Array.from(g.getImageData(0,0,1,1).data.slice(0,3)).map(x=>Math.round(29+x*.54)).join(',')+')')
  }catch{}}
  im.src=art;return()=>{im.onload=null}
 },[art])
 const [limit,more]=useState(20)
 const [local,imported]=useState(false)
 const profile=cloud.basic
 const active=list==='hearts'?cloud.hearts?.tracks:cloud[list]
 const permission=(k:Key)=>d?.options[k==='week'||k==='all'?'charts':k==='songs'||k==='albums'?'recent':'collection']
 const keys=Object.keys(catalog) as Key[]
 const available=d?.verified&&!d.options.offline&&keys.some(permission)
 const visible=tab===2||tab===3&&d?.options.portrait
 const running=useRef(false)
 async function batch(wanted:Key[],refresh=false){
   if(running.current||!available)return
   const todo=wanted.filter(k=>permission(k)&&(!cloud[k]||refresh)&&!(local&&k==='songs'))
   if(!todo.length)return
   const id=gen.current
   running.current=true;wait(true);msg('')
   const worker=async()=>{
    while(todo.length&&id===gen.current){
     const k=todo.shift()!
     setCounts(v=>({...v,[k]:'读取中'}))
     try{
      const data=await sectionData(bucket.current,k,refresh)
      if(gen.current!==id)return
      put(prev=>({...prev,[k]:data}))
      setCounts(v=>({...v,[k]:label(k,data)}))
     }catch{if(id===gen.current)setCounts(v=>({...v,[k]:cloud[k]?'刷新失败，保留上次结果':'获取失败'}))}
    }
   }
   try{await Promise.all([worker(),worker()])}
   finally{running.current=false;if(id===gen.current)wait(false)}
 }
 useEffect(()=>{
   if(!visible||!available||started.current)return
   started.current=true
   if(!permission(list)&&!local)show(keys.find(permission)!)
   void batch(keys)
 },[visible,available])
 async function load(k:Key){
   more(20);show(k);msg('')
   if(cloud[k])return
   await batch([k])
 }
 async function read(file?:File){
  if(!file||running.current)return
  try{
   if(file.size>3000000)throw Error()
   const json=JSON.parse(await file.text())
   if(!Array.isArray(json))throw Error()
   const songs:CloudItem[]=json.slice(0,2000).filter(x=>x&&typeof (x.title??x.name)==='string').map(x=>({title:String(x.title??x.name).slice(0,160),id:/^\d+$/.test(x.id)?String(x.id):undefined,published:String(x.publishTime||'')}))
   if(!songs.length)throw Error()
   put(prev=>({...prev,songs}));imported(true);show('songs');msg('已在本机读取 '+songs.length+' 首，关闭窗口即清除')
  }catch{msg('请选择小于 3 MB 的 JSON 歌曲数组')}
 }
 const shade=[color,'#6f526e','#23685f'][skin]
 const now=Date.now(),recent=d?.tracks.filter(t=>now-t.at<7*dayMs)||[],prev=d?.tracks.filter(t=>now-t.at>=7*dayMs&&now-t.at<14*dayMs)||[]
 const sum=(ts:Track[])=>ts.reduce((a,t)=>a+t.seconds,0)
 return <div className="bk-shell" data-skin={skin} style={{'--accent':shade} as CSSProperties}>
 <nav>{tabs.map((t,i)=><button key={t} aria-pressed={tab===i} onClick={()=>{go(i);msg('')}}>{t}</button>)}<select aria-label="报告风格" value={skin} onChange={e=>style(+e.target.value)}><option value={0}>封面取色</option><option value={1}>暮色唱片</option><option value={2}>松石画报</option></select></nav>
 <div className="bk-scroll" key={tab}>
 <header style={{backgroundImage:'linear-gradient(105deg,var(--accent) 12%,transparent 170%),url("'+(tab===0&&profile?.background||art||profile?.background||'data:,')+'")'}}>
 <div><small>BETTER MUSIC PARTY　 /　 {tabs[tab]}</small><h2>{profile?.avatar&&<img alt="" src={profile.avatar}/>} {profile?.name||name||'听友'}</h2>
 {tab===0?<><p>{profile?.bio||'在这里，听见彼此。'}</p><p>累计 {total}　{profile?.level&&'Lv.'+profile.level}　{profile?.days&&'注册 '+profile.days+' 天'}　{profile?.count&&'网易云听过 '+profile.count+' 首'}　{cloud.hearts&&'红心 '+cloud.hearts.count+' 首'}</p></>:<><strong>{tab===2?'网易云音乐':period===3?'累计 '+total:summary?time(summary.seconds):s.rows.length?time(s.seconds):'等待收听'}</strong>　{tab!==2&&s.rows.length>0&&<>明细 <Count n={s.top.length}/> 首 · {s.heat.size} 天</>}</>}
 </div>{art&&<img className="bk-art" src={art} alt=""/>}</header>
 {err&&<p role="status">{err}</p>}
 {(tab===1||tab===3)&&<div className="bk-period">{periods.map((v,i)=><button key={v} aria-pressed={period===i} onClick={event=>{pick(i);event.currentTarget.closest(".bk-scroll")?.scrollTo(0,0)}}>{v}</button>)}{tab===1&&<button disabled={!s.rows.length} onClick={()=>poster(name,periods[period],s,shade,period===3?total:summary?time(summary.seconds):undefined).catch(()=>msg('导出失败，请重试'))}>保存长图 ↓</button>}</div>}
 {visible&&available&&<div className="bk-batch"><button disabled={busy} onClick={()=>batch(keys,true)}>{busy?'正在读取…':'刷新已授权栏目'}</button><div>{keys.map(k=>counts[k]&&<span key={k}>{catalog[k]} · {counts[k]}</span>)}</div></div>}
 {!d?!err&&<p>正在整理收听记录…</p>:<div className="bk-grid" key={period}>
 {tab===0&&<><section><h3>最近七天</h3><strong>{time(sum(recent))}</strong><p>{prev.length?'前七天 '+time(sum(prev)):'还没有上周的对照数据'}</p><button onClick={()=>{pick(0);go(1)}}>翻开报告 →</button></section>
 <section><h3>最近一起听</h3><Rows rows={d.tracks.slice(-3).reverse()} play={play}/>{!d.tracks.length&&<p>第一首歌开始播放后，回忆会出现在这里。</p>}</section>
 <section className="bk-wide"><h3>在线听友公开的常听歌手</h3>{d.shared.filter(x=>x.artists.length).map((x,i)=><p key={i}>{x.name}　{ x.artists.join(' / ')}</p>)}{!d.shared.some(x=>x.artists.length)&&<p>暂时没有听友公开自己的画像。</p>}</section></>}
 {tab===1&&summary&&summary.seconds>0&&<section className="bk-wide"><h3>{periods[period]}累计 · {time(summary.seconds)}</h3><p>含旧版有效收听。3.0 曲目明细共 {time(s.seconds)}，以下图表仅统计这部分。</p>{summary.partners?.map((p,i)=><div className="bk-row" key={i}><b>{p.name}</b>同听 {time(p.value)}</div>)}</section>}
 {tab===1&&<Listening key={period} s={s} play={play}/>}
 {tab===2&&<section className="bk-wide"><h3>我的网易云</h3><p>在「设置 → 隐私与数据」逐项授权。已授权栏目会自动加载，在当前标签页缓存 10 分钟。榜单与最近播放最多 100 首，最近专辑、红心样本及歌单最多 50 项。</p>
 <div className="bk-period">{(Object.keys(catalog) as Key[]).map(k=><button key={k} aria-pressed={list===k} disabled={!(local&&k==='songs')&&(!d.verified||!permission(k)||d.options.offline)} onClick={()=>load(k)}>{catalog[k]}</button>)}</div>
 {busy&&<p>正在读取…</p>}{list==='hearts'&&cloud.hearts&&<p>共 {cloud.hearts.count} 首红心</p>}
 {active?.slice(0,limit).map((t,i)=><div key={i} className="bk-row">{t.cover&&<img loading="lazy" src={t.cover} alt=""/>}<b>{t.title}<small>{t.artists?.join(' / ')}</small></b>{t.plays&&<span>{t.plays}{list==='lists'?' 首':' 次'}</span>}{t.id&&<button onClick={()=>play(t.id!)}>点歌</button>}</div>)}{active&&active.length>limit&&<button onClick={()=>more(n=>n+20)}>继续显示 · 还剩 {active.length-limit} 项</button>}{active?.length===0&&<p>此栏目没有可显示的数据</p>}
 <details><summary>仅在浏览器导入 JSON 清单</summary><p>数组中每首包含 id、name，可选 publishTime。最多 2,000 首。清单不会上传，主动点歌会发送该曲 ID。{local&&'当前最近播放来自本地。'}</p><input type="file" disabled={busy} accept=".json" onChange={e=>read(e.target.files?.[0])}/></details></section>}
 {tab===3&&(d.options.portrait?<Taste s={s} cloud={cloud}/>:<section className="bk-wide">在设置的「隐私与数据」中开启音乐画像。分析在浏览器中完成。</section>)}
 </div>}
 <footer>个人明细自 Beta 3.0 起记录 · 北京时间 · {d?.tracks.length?'最早记录 '+date(d.tracks[0].at):'历史汇总保留在设置中'}</footer>
 </div></div>
}