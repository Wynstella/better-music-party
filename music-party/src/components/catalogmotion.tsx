export function catalogOrigin(trigger:HTMLElement,coverUrl?:string) {
  const row=trigger.closest('.song-row,li,.open-room-song,.catalog-hero');
  const picture=trigger.querySelector('img') || row?.querySelector('img') ||
    (trigger.closest('.open-room-song-meta') ? document.querySelector<HTMLImageElement>('.open-room-art .room-track-art-layer:not([aria-hidden=true]) img') : null);
  const rect=picture?.getBoundingClientRect();
  const visible=picture && picture.complete && picture.naturalWidth && rect && rect.width && rect.height &&
    rect.bottom>0 && rect.top<innerHeight && rect.right>0 && rect.left<innerWidth;
  if(visible)void picture.decode?.().catch(()=>{})
  const source=visible ? picture : trigger;
  return {trigger, source, rect:source.getBoundingClientRect(), image:coverUrl || picture?.currentSrc};
}
export type CatalogOrigin=ReturnType<typeof catalogOrigin>;

let active:{node:HTMLImageElement;stop:()=>void}|undefined;
export function stopCover(){active?.stop()}

// A presentation copy crosses clipping boundaries. Real artwork stays in its layout slot.
export function moveCover(origin:CatalogOrigin|undefined, hero:HTMLElement|null, back=false){
  const interrupted=active?.node.getBoundingClientRect();
  stopCover();
  if(!origin?.image || !(origin.source instanceof HTMLImageElement) || !hero ||
     matchMedia('(prefers-reduced-motion: reduce)').matches || !hero.animate) return false;
  const large=hero.getBoundingClientRect();
  const small=origin.rect;
  if(!large.width || !large.height || !small.width || !small.height || large.bottom<=0 || large.top>=innerHeight)return false;
  const start=interrupted?.width ? interrupted : back?large:small;
  const end=back?small:large;
  const node=document.createElement('img');
  node.decoding='async';
  node.src=origin.source.currentSrc||origin.image;
  node.alt='';
  node.setAttribute('aria-hidden','true');
  node.className='moving-record';
  Object.assign(node.style,{left:large.left+'px',top:large.top+'px',width:large.width+'px',height:large.height+'px'});
  document.body.appendChild(node);
  const host=hero.closest('.record-window');
  const nestedReturn=back && origin.trigger.closest('.record-window')===host;
  if(!nestedReturn)host?.setAttribute('data-flying','');
  if(nestedReturn)origin.source.setAttribute('data-cover-return','');
  const frame=(r:DOMRectReadOnly)=>({
    transform:`translate3d(${r.left-large.left}px,${r.top-large.top}px,0) scale(${r.width/large.width},${r.height/large.height})`,
    borderRadius:Math.min(14,9*large.width/r.width)+'px'
  });
  const anim=node.animate([frame(start),frame(end)],{duration:back?200:290,easing:'cubic-bezier(.22,.72,.23,1)',fill:'both'});
  const stop=()=>{
    if(active?.node!==node)return;
    active=undefined;
    anim.cancel();node.remove();host?.removeAttribute('data-flying');
    origin.source.removeAttribute('data-cover-return');
    window.removeEventListener('resize',stop);
    document.removeEventListener('wheel',stop,true);
  };
  active={node,stop};
  anim.onfinish=stop;
  anim.oncancel=stop;
  node.onerror=stop;
  window.addEventListener('resize',stop);
  document.addEventListener('wheel',stop,true);
  return true;
}
