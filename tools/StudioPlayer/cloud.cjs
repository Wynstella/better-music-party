// Parent process supplies a per-user DPAPI-protected session via a private pipe.
const write=process.stdout.write.bind(process.stdout)
console.log=console.info=console.warn=console.error=()=>{}
const api=require('./netease/node_modules/NeteaseCloudMusicApi')
const allowed=new Set(['personal_fm','playmode_intelligence_list','user_cloud','song_detail','song_dynamic_cover','lyric_new','cloudsearch','login_qr_key','login_qr_create','login_qr_check','user_account','user_detail','user_playlist','playlist_track_all','recommend_songs','song_url_v1','song_url','lyric','likelist','like','artists','artist_album','album','album_detail_dynamic','simi_song','artist_sub','album_sub','history_recommend_songs','history_recommend_songs_detail','user_record','record_recent_song','record_recent_album'])
require('readline').createInterface({input:process.stdin}).on('line',async line=>{
 let q=JSON.parse(line),body
 try{
  if(!allowed.has(q.op))throw Error()
  body=(await api[q.op]({...q.args,cookie:q.session||'',timestamp:Date.now()})).body
 }catch{body={code:0}}
 write(JSON.stringify({id:q.id,body})+'\n')
})


