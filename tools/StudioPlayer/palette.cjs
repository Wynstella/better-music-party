// Local pixel analysis only. Same 192px canvas and color roles as the app.
// JPEGs are decoded at the closest larger DCT resolution before 5-bit
// fixed point linear sampling. Full-resolution filtering shifts dominant hues.
globalThis.ImageData = class ImageData {
  constructor(data,width,height) { Object.assign(this,{data,width,height}) }
}
const {coverPalette}=require("./covercolor.cjs")
const src=require("node:fs").readFileSync(0)
const size=192,w=Math.sqrt(src.length/4)
if (!Number.isInteger(w)||w<size||w>2048) process.exit(1)
const data=new Uint8ClampedArray(size*size*4)
const table=Array.from({length:size},(_,i)=>{
  const pos=Math.trunc(((i+.5)*w/size-.5)*32)/32, lo=Math.floor(pos)
  return [lo,Math.min(w-1,lo+1),pos-lo]
})
for(let y=0;y<size;y++){
  const [t,b,ty]=table[y]
  for(let x=0;x<size;x++){
    const [l,r,tx]=table[x]
    for (let c=0;c<3;c++) {
      const top=src[(t*w+l)*4+c]*(1-tx)+src[(t*w+r)*4+c]*tx
      const bottom=src[(b*w+l)*4+c]*(1-tx)+src[(b*w+r)*4+c]*tx
      data[4*(y*size+x)+c]=Math.round(top*(1-ty)+bottom*ty)
    }
    data[4*(y*size+x)+3]=255
  }
}
const pixels=new ImageData(data,size,size)
const result=coverPalette({width:size,height:size,getContext:()=>({getImageData:()=>pixels})})
process.stdout.write(JSON.stringify(result??{}))

