// Native D3D11 translation of Paper Shaders' mesh-gradient (0.0.82).
// See LICENSE-PaperShaders and NOTICE-PaperShaders. Changed sizing, palette
// packing, scene compositing and render-to-texture scheduling for MP Solo.
Texture2D<float4> party_scene: register(t4);

float2 party_rotate(float2 pos, float angle) {
    float s, c;
    sincos(angle, s, c);
    return float2(c*pos.x - s*pos.y, s*pos.x + c*pos.y);
}
float party_hash(float2 p) {
    p = frac(p * float2(0.3183099,0.3678794)) + 0.1;
    p += dot(p,p+19.19);
    return frac(p.x*p.y);
}
float party_noise(float2 p) {
    float2 i=floor(p), f=frac(p);
    float2 u=f*f*(3-2*f);
    return lerp(lerp(party_hash(i),party_hash(i+float2(1,0)),u.x),
                lerp(party_hash(i+float2(0,1)),party_hash(i+1),u.x),u.y);
}
float3 party_rgb(float v) {
    uint b=(uint)v;
    return float3((b>>16)&255,(b>>8)&255,b&255)/255.0;
}
float3 party_gradient(Background bg,float2 pixel) {
    float2 screen=float2(bg.colors[1].color.s,bg.colors[1].color.l);
    float2 xy=pixel/screen;
    float2 logical=global_viewport_size/bg.colors[0].percentage;
    float2 uv=(xy-.5)*float2(logical.x,-logical.y)/(min(logical.x,logical.y)+48)/1.08;
    uv=party_rotate(uv,0.20943951)+.5;
    float2 grain=uv*1000;
    float jitter=.016*(party_noise(grain)-.5);
    float t=(bg.gradient_angle_or_pattern_height+41.5)*.5;
    float radius=smoothstep(0,1,length(uv-.5));
    [unroll] for (int j=1;j<=2;j++) {
        float r=.48*(1-radius)/j;
        float v=j*smoothstep(0,1,uv.y);
        uv.x+=r*sin(t+.4*v)*cos(t*.2+2.4*v);
        uv.y+=r*cos(t+2*j*smoothstep(0,1,uv.x));
    }
    uv=party_rotate(uv-.5,-.96*radius)+.5;
    float3 ramp[4] = {party_rgb(bg.colors[0].color.h), party_rgb(bg.colors[0].color.s),
                      party_rgb(bg.colors[0].color.l), party_rgb(bg.colors[1].color.h)};
    float3 color=0;
    float total=0;
    [unroll] for(int k=0;k<4;++k) {
        float a=k*.37, b=.6+frac(k/3.)*.9, c=.8+frac((k+1)/4.);
        float2 d=uv-.5-.5*float2(sin(t*b+a),cos(t*c+1.5*a))-jitter;
        float wt=1./(pow(dot(d,d),1.75)+.001);
        total+=wt;
        color+=wt*ramp[k];
    }
    color/=max(total,.0001);
    float n=.5*(party_noise(party_rotate(grain,1)+3)+party_noise(party_rotate(grain,2)-1));
    float g=pow(abs(n),1.3)*2-1;
    color=lerp(color,step(0.,g),.35*pow(.05*abs(g),.8));
    // The two arcs and the tint sit over the canvas on the web.
    float2 p=party_rotate((xy-.5)*logical,-.02513274)/logical/1.24+float2(.48,.5);
    float u=length(p/float2(.95,.65));
    color=lerp(color,ramp[3],.26*saturate(min((u-.74)/.16,(.98-u)/.08)));
    color=lerp(color,1.,.086*saturate(min((u-.89)/.0025,(.8955-u)/.003))
                     +.051*saturate(min((u-.91)/.0025,(.9155-u)/.003)));
    float power=bg.colors[1].percentage;
    float3 base=bg.solid.l<.5 ? float3(16,21,32)/255 : float3(211,225,218)/255;
    return power>1 ? saturate(lerp(dot(color,float3(.213,.715,.072)),color,power)) : lerp(base,color,power);
}
