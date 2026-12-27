const {Resvg}=require(process.cwd()+"/node_modules/@resvg/resvg-js"),fs=require("fs");
for(let n=0;n<3;n++){
let colors=['#4847a3 #fd8b89 #ffcc96 #25244f','#007e91 #85d7c5 #f4f6c7 #112744','#a03861 #ff7071 #f4c08b #400c27','#273a8b #74bcfd #ffe6af #0f2952','#2e1e69 #c7a8ee #ffe6c0 #25184d'][n%5].split(' ');
 const [a,b,c,d]=colors;let seed=51+n;const rnd=()=>((seed=seed*16807%2147483647)/2147483647)
 let scene='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" width="800" height="800"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="'+a+'"/><stop offset=".51" stop-color="'+b+'"/><stop offset=".65" stop-color="'+c+'"/><stop offset="1" stop-color="'+a+'"/></linearGradient></defs><path fill="url(#sky)" d="M0 0H800V800H0Z"/>';
 let x=520-n%4*80;
 for(let i=0;i<140;i++)scene+='<circle fill="#fff" opacity="'+rnd()+'" cx="'+rnd()*800+'" cy="'+rnd()*330+'" r="'+rnd()*1.65+'"/>';
 scene+='<circle cx="'+x+'" cy="370" r="104" fill="#fff3d6"/>';
 for(let i=0;i<100;i++)scene+='<rect fill="#fff4ce" opacity=".49" x="'+(x-120*rnd())+'" y="'+(460+rnd()*330)+'" width="'+(5+135*rnd())+'" height="'+(1+rnd()*4)+'"/>';
 for(let i=0;i<9;i++){let path='M0 800';let h=0;for(let j=0;j<=800;j+=4){h=h*.89+15*(rnd()-.5);path+=' L'+j+' '+Math.min(474+35*i,330+i*52+h+74*Math.sin(j/157-i*1.4+n)+45*Math.cos(j/83+i))}scene+='<path d="'+path+' V800Z" fill="'+d+'" opacity="'+(.16+i*.1)+'"/>'}
 scene+='<text x="52" y="84" font-family="Georgia" font-size="30" letter-spacing="8" fill="white">DUSK / 0'+(n+1)+'</text><text x="48" y="742" font-family="Georgia" font-style="italic" font-size="68" fill="#fff3df">Letters at dusk</text></svg>';
fs.writeFileSync("art"+n+".png",new Resvg(scene).render().asPng());
}
const glow=(name,stops)=>fs.writeFileSync(name+'.png',new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="1375" height="850">'+stops.map(([x,y,color,opacity],i)=>'<radialGradient id="a'+i+'"><stop stop-color="'+color+'" stop-opacity="'+opacity+'"/><stop offset="1" stop-color="'+color+'" stop-opacity="0"/></radialGradient><ellipse cx="'+x+'" cy="'+y+'" rx="645" ry="530" fill="url(#a'+i+')"/>').join('')+'</svg>').render().asPng());
glow('haze',[[180,450,'#aa8de9',.72],[830,220,'#e090ff',.85],[1230,400,'#fff6bf',.9],[810,780,'#f3aaff',.64]]);
glow('mist',[[50,240,'#67cfdf',.8],[810,510,'#62cfa8',.93],[1180,135,'#f8ffbf',1],[580,740,'#fff3ca',.85]]);
