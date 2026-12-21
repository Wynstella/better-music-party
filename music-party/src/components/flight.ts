export function queueFlight(){
 const source=document.activeElement?.closest('.song-row,li,.catalog-hero')?.querySelector('img')
 const dest=document.querySelector('.room-queue-button')
 if(!(source instanceof HTMLImageElement)||!dest||!source.complete||matchMedia('(prefers-reduced-motion: reduce)').matches)return ()=>{}
 const a=source.getBoundingClientRect(),b=dest.getBoundingClientRect(),src=source.currentSrc
 return ()=>{
  if(!a.width||!b.width||!src||document.querySelector('.mp-fly'))return
  const im=new Image();im.src=src;im.alt='';im.className='mp-fly'
  Object.assign(im.style,{position:'fixed',width:'42px',height:'42px',pointerEvents:'none',borderRadius:'10px',zIndex:2500,left:a.left+'px',top:a.top+'px'})
  document.body.append(im)
  const dx=b.left+b.width/2-a.left-21,dy=b.top+b.height/2-a.top-21
  im.animate([{transform:'translate(0,0)'},{transform:'translate('+dx*.45+'px,'+(dy*.4-42)+'px) scale(.8)'},{transform:'translate('+dx+'px,'+dy+'px) scale(.25)',opacity:0}],{duration:440,easing:'cubic-bezier(.28,.55,.46,1)'}).finished.finally(()=>im.remove())
 }
}
