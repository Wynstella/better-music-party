// Ephemeral, local, synthetic-only. No production server or accounts.
const http=require("http"),fs=require("fs"),path=require("path"),{spawn}=require("child_process");
const home=process.cwd(),pack=path.resolve(__dirname,"../../MusicPartyLauncher/beta-3.1"),origin="http://127.0.0.1:33671";
const next="http://127.0.0.1:33672";
const children=[];
function launch(exe,args,cwd,env={}){
 const child=spawn(exe,args,{cwd,windowsHide:true,env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});
 children.push(child);child.stderr.on("data",()=>{});return child;
}
const studio=process.argv.includes("--studio");
let backend,session,listener,mode=studio?"full":"small";
const html=fs.readFileSync(path.join(__dirname,"scene.html"));
const hooks=fs.readFileSync(path.join(__dirname,"full.js"),"utf8");
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,origin);
 if(req.headers.host!=="127.0.0.1:33671"||u.origin!==origin){res.writeHead(403).end();return}
 if(u.pathname==="/ready"||u.pathname==="/frames"){
  let s="";for await(const chunk of req){s+=chunk;if(s.length>200000)return res.writeHead(413).end()}
  fs.writeFileSync(home+"/"+u.pathname.slice(1)+".txt",s||"true");return res.end("ok");
 }
 if(u.pathname==='/app-mode'){mode=u.search==='?full'?'full':'small';return res.end(mode)}
 if(u.pathname==='/finish'){res.end("bye");setTimeout(()=>{for(const c of children)c.kill();process.exit()},150);return}
 if(mode==="small"){res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});res.end(html);return}
 const dest=/^\/(api\/|music($|\/)|fixture\/)/.test(u.pathname)?backend:next;
 if(!dest)return res.writeHead(503).end();
 const headers={...req.headers,"accept-encoding":"identity"};
 const guest=/\bmpdemo=listener\b/.test(req.headers.cookie||"");
 if(dest===backend)headers.cookie=guest?listener:session;
 const out=http.request(dest,{path:req.url,method:req.method,headers},r=>{
  if(u.pathname==='/'){
   let s="";r.setEncoding("utf8");r.on("data",v=>s+=v);r.on("end",()=>{const role=u.searchParams.get("role")==="listener"?"listener":"owner";
    res.writeHead(200,{"Content-Type":"text/html;charset=utf-8","Cache-Control":"no-store",...(studio?{"Set-Cookie":"mpdemo="+role+"; Path=/; HttpOnly; SameSite=Strict"}:{})});
    res.end(studio&&!u.searchParams.has("test")?s:s.replace("</body>","<script>"+hooks+"</script></body>"))});return;
  }
  res.writeHead(r.statusCode,r.headers);r.pipe(res);
 });out.on("error",()=>res.destroy());res.on("close",()=>out.destroy());req.pipe(out);
});
server.listen(33671,'127.0.0.1',()=>{
 const data=fs.mkdtempSync(path.join(home,"test-room-"));
 const svc=launch(path.join(home,"room/RoomIntegration.exe"),[data,origin],home);
 const ui=launch(path.join(pack,"runtime/node.exe"),["server.js"],path.join(pack,"web"),{PORT:"33672",HOSTNAME:"127.0.0.1"});
 ui.stdout.resume();
 svc.stdout.on("data",async b=>{
 const m=b.toString().match(/ROOM_INTEGRATION_READY (http:\/\/127\.0\.0\.1:\d+)/);if(!m)return;
 backend=m[1];const r=await fetch(backend+"/fixture/session/fixture-owner",{method:"POST"});
 session=r.headers.get("set-cookie").split(";")[0];if(studio){const lr=await fetch(backend+"/fixture/session/fixture-listener",{method:"POST"});listener=lr.headers.get("set-cookie").split(";")[0];}
 console.log("room-ready",r.status);
 });
});
process.on("exit",()=>{for(const c of children)c.kill()});

