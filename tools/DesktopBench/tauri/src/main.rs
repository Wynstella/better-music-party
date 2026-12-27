#![windows_subsystem="windows"]
use tauri::{WebviewUrl,WebviewWindowBuilder};
fn main(){
 tauri::Builder::default().setup(|app|{
    let url="http://127.0.0.1:33671/".parse().unwrap();
    let dir=std::path::PathBuf::from(std::env::var("BENCH_PROFILE").unwrap());
    let (x,y)=if std::env::var("BENCH_MODE").as_deref()==Ok("small"){(640.,400.)}else{(960.,600.)};
    WebviewWindowBuilder::new(app,"main",WebviewUrl::External(url))
      .data_directory(dir).title("MP • Tauri benchmark").inner_size(x,y)
      .resizable(false).center()
      .on_document_title_changed(|w,t|if t=="MP:hide" {
        let _=w.minimize();
        std::thread::spawn(move||{std::thread::sleep(std::time::Duration::from_secs(6));let _=w.close();});
      }).additional_browser_args("--autoplay-policy=no-user-gesture-required --mute-audio")
      .on_navigation(|url|url.origin().ascii_serialization()=="http://127.0.0.1:33671").build()?;
    Ok(())
 }).run(tauri::generate_context!()).expect("tauri");
}

