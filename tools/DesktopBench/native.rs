#![windows_subsystem="windows"]
// Standalone Rust + Win32/GDI renderer. No browser runtime.
use std::{ptr::null_mut as nil,io::{Write,Read},net::TcpStream,time::{Instant,Duration},thread};
type H=*mut std::ffi::c_void;
#[repr(C)] struct Class{style:u32,proc:unsafe extern "system" fn(H,u32,usize,isize)->isize,extra:i32,wextra:i32,inst:H,icon:H,cursor:H,brush:H,menu:H,name:*const u16}
#[link(name="user32")]
extern "system" {
 fn RegisterClassW(c:*const Class)->u16;
 fn CreateWindowExW(ex:u32,c:*const u16,title:*const u16,style:u32,x:i32,y:i32,w:i32,h:i32,p:H,menu:H,i:H,arg:H)->H;
 fn DefWindowProcW(w:H,m:u32,p:usize,l:isize)->isize;
 fn GetDC(w:H)->H;fn ReleaseDC(w:H,d:H)->i32;
 fn PeekMessageW(m:H,w:H,a:u32,b:u32,r:u32)->i32;
 fn DispatchMessageW(m:H)->isize;
 fn IsWindow(w:H)->i32;
 fn ShowWindow(w:H,c:i32)->i32;
 fn SetProcessDPIAware()->i32;
 fn AdjustWindowRect(rect:*mut i32,style:u32,menu:i32)->i32;
 fn FillRect(d:H,rect:*const i32,b:H)->i32;
}
#[link(name="kernel32")] extern "system" {fn GetModuleHandleW(n:H)->H;}
#[link(name="winmm")] extern "system" {fn timeBeginPeriod(n:u32)->u32;fn timeEndPeriod(n:u32)->u32;}
#[link(name="gdi32")] extern "system" {
 fn CreateCompatibleDC(d:H)->H;fn CreateCompatibleBitmap(d:H,w:i32,h:i32)->H;
 fn CreateFontW(h:i32,w:i32,e:i32,o:i32,weight:i32,i:u32,u:u32,s:u32,char_set:u32,out:u32,clip:u32,q:u32,p:u32,name:*const u16)->H;
 fn SelectObject(d:H,o:H)->H;fn DeleteObject(o:H)->i32;fn DeleteDC(d:H)->i32;
 fn SetTextColor(d:H,c:u32)->u32;fn SetBkMode(d:H,m:i32)->i32;
 fn SetDCBrushColor(d:H,c:u32)->u32;fn GetStockObject(i:i32)->H;
 fn TextOutW(d:H,x:i32,y:i32,s:*const u16,n:i32)->i32;
 fn BitBlt(d:H,x:i32,y:i32,w:i32,h:i32,src:H,a:i32,b:i32,rop:u32)->i32;
 fn GdiFlush()->i32;
}
fn wide(s:&str)->Vec<u16>{s.encode_utf16().chain([0]).collect()}
fn event(path:&str,data:&str){
 let mut s=TcpStream::connect("127.0.0.1:33671").unwrap();
 s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
 write!(s,"POST /{path} HTTP/1.1\r\nHost: 127.0.0.1:33671\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",data.len()).unwrap();
 let _=s.read(&mut [0;128]);
}
fn main(){unsafe{
 SetProcessDPIAware();
 let name=wide("MP Native Bench");let inst=GetModuleHandleW(nil());
 let cls=Class{style:0,proc:DefWindowProcW,extra:0,wextra:0,inst,icon:nil(),cursor:nil(),brush:nil(),menu:nil(),name:name.as_ptr()};
 assert!(RegisterClassW(&cls)>0);
 let style=0x10ca0000;let mut r=[0,0,960,600];AdjustWindowRect(r.as_mut_ptr(),style,0);
 let w=CreateWindowExW(0,name.as_ptr(),name.as_ptr(),style,180,110,r[2]-r[0],r[3]-r[1],nil(),nil(),inst,nil());
 assert!(!w.is_null());
 let screen=GetDC(w);let d=CreateCompatibleDC(screen);let bmp=CreateCompatibleBitmap(screen,960,600);
 let old=SelectObject(d,bmp);SetBkMode(d,1);
 let fonts=[15,17,21,26,29].map(|h|CreateFontW(-h,0,0,0,400,0,0,0,1,0,0,5,0,wide("Segoe UI").as_ptr()));
 let oldfont=SelectObject(d,fonts[0]);
 let rect=|x:i32,y:i32,a:i32,b:i32,c|{SetDCBrushColor(d,c);FillRect(d,[x,y,x+a,y+b].as_ptr(),GetStockObject(18));};
 let text=|x,y,s:&str,i:usize,bright|{SelectObject(d,fonts[i]);SetTextColor(d,if bright{0xfff6ed}else{0xc4af94});let v=wide(s);TextOutW(d,x,y,v.as_ptr(),v.len() as i32-1);};
 let start=Instant::now();let mut frames=vec![];let mut msg=[0u64;10];let mut next=0.0;
 timeBeginPeriod(1);
 loop{
  while PeekMessageW(msg.as_mut_ptr().cast(),nil(),0,0,1)>0{DispatchMessageW(msg.as_mut_ptr().cast());}
  if IsWindow(w)==0{break}
  let t=start.elapsed().as_secs_f64()*1000.;
  if t+0.3<next{thread::sleep(Duration::from_millis(1));continue}
  next=(((t+0.3)*0.06).floor()+1.)/0.06;
  rect(0,0,960,600,0x362515);rect(52,93,320,320,0x98943e);
  for i in 0..42{let h=(48.+100.*(i as f64*0.134+t*0.0008).sin().abs()).round() as i32;rect(66+i*7,260-h/2,4,h,0xcfeba4);}
  text(52,435,"Twilight / Study 01",3,true);text(53,478,"MP    •    LOCAL  FLAC",0,false);
  for i in 0..7{text(428,110+i*52-((t%1000.)*0.052) as i32,&format!("The city lights    /    0{}",i+1+t as i32/1000),if i==3{4}else{2},i==3);}
  rect(52,532,856,6,0x685231);rect(52,532,(t/12000.*856.) as i32,6,0xcfeba4);
  let s=t%2000.;let p=1f64.min(s/350.).min((2000.-s)/350.);let x=(965.-477.*p*p*(3.-2.*p)).round() as i32;
  if x<960{rect(x,54,420,462,0x5b4326);text(x+24,80,"Up next",3,true);
  for i in 0..8{rect(x+24,137+i*43,29,29,0x98943e);text(x+70,140+i*43,&format!("Studio take    /    0{}",i+1),1,true);}}
  assert!(BitBlt(screen,0,0,960,600,d,0,0,0x00cc0020)!=0);GdiFlush();frames.push(t);
  if frames.len()==2{event("ready","")}
  if t>=8000.{break}
 }
 timeEndPeriod(1);SelectObject(d,old);SelectObject(d,oldfont);for f in fonts{DeleteObject(f);}DeleteObject(bmp);DeleteDC(d);ReleaseDC(w,screen);
 event("frames",&format!("{frames:?}"));ShowWindow(w,6);
 let pause=Instant::now();while pause.elapsed().as_secs()<6{
 while PeekMessageW(msg.as_mut_ptr().cast(),nil(),0,0,1)>0{DispatchMessageW(msg.as_mut_ptr().cast());}thread::sleep(Duration::from_millis(40));}
}}
