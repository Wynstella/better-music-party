// Same physical-pixel bounds across the two GPUI versions, including mixed DPI.
use gpui::Window;
use raw_window_handle::{HasWindowHandle,RawWindowHandle};
use serde_json::{Value,json};
#[link(name="user32")]
unsafe extern "system" {
    fn GetWindowRect(h:isize,r:*mut i32)->i32;
    fn IsZoomed(h:isize)->i32;
    fn ShowWindow(h:isize,cmd:i32)->i32;
    fn SetWindowPos(h:isize,after:isize,x:i32,y:i32,width:i32,height:i32,flags:u32)->i32;
}
fn hwnd(w:&Window)->Option<isize>{
    if let RawWindowHandle::Win32(h)=HasWindowHandle::window_handle(w).ok()?.as_raw(){Some(h.hwnd.get())}else{None}
}
pub fn read(w:&Window)->Value{
    let mut r=[0i32;4];
    if let Some(h)=hwnd(w){unsafe{
        if GetWindowRect(h,r.as_mut_ptr())!=0{
            return json!([r[0],r[1],r[2]-r[0],r[3]-r[1],IsZoomed(h)!=0])
        }
    }}
    Value::Null
}
pub fn apply(w:&Window,v:&Value){
    let Some(h)=hwnd(w) else{return};
    if v.as_array().is_none_or(|a|a.len()!=5){return}
    let [x,y,width,height]=[0,1,2,3].map(|i|v[i].as_i64().unwrap_or_default() as i32);
    if width<=0||height<=0{return}
    unsafe{
        if v[4]==true {
            if IsZoomed(h)==0{SetWindowPos(h,0,x+20,y+20,0,0,0x15);ShowWindow(h,3);}
        }else{
            if IsZoomed(h)!=0{ShowWindow(h,9);}
            SetWindowPos(h,0,x,y,width,height,0x14);
        }
    }
}
