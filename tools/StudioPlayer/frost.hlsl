    if (quad.background.pad==0x4d5003) {
        float2 q=abs(center_to_point)-half_size+corner_radius;
        float2 normal=sign(center_to_point)*normalize(max(q,0.0001));
        float radius=quad.background.colors[1].percentage;
        float refraction=quad.background.colors[0].color.h;
        float rim=1-smoothstep(0, min(22.0,half_size.y*0.82),-outer_sdf);
        if (refraction<=0) rim=0;
        float2 p=input.position.xy-normal*(rim*(1-rim)*36+rim*1.8)*refraction;
        float2 span=global_viewport_size;
        float lod=clamp(log2(max(radius*1.40,1.0)),0,6)*(1-rim*.72);
        float2 safe=min(exp2(lod)*.5+1,span*.49);
        float3 c=0;
        // A downsampled pyramid + a small weighted kernel with a sharp rim.
        [unroll] for(int j=-1;j<=1;j++) [unroll] for(int k=-1;k<=1;k++) {
            float2 uv=clamp(p+float2(j,k)*(1-rim)*radius*1.02,safe,span-safe)/span;
            c+=backdrop.SampleLevel(s_sprite,uv,lod).rgb*((j==0?2.:1.)*(k==0?2.:1.)/16.);
        }
        float light=dot(normal,float2(-.55,-.83));
        c=lerp(dot(c,float3(.213,.715,.072)),c,quad.background.colors[0].color.s);
        // CSS linear-gradient(120deg, rgba(..., .52), rgba(..., .68))
        float2 axis=float2(.8660254,.5);
        float across=dot(center_to_point,axis)/max(1.,dot(half_size,axis));
        float tint_alpha=quad.background.colors[0].percentage+across*quad.background.colors[1].color.s;
        background_color.rgb=lerp(c,background_color.rgb,tint_alpha)
                            +rim*rim*(.07*light+.018)*min(1.,refraction);
    }

    if (quad.background.pad==0x4d5004) {
        float2 uv=center_to_point/max(half_size,1.);
        float a=frac(atan2(uv.x,-uv.y)/6.2831853-.06944444-quad.background.gradient_angle_or_pattern_height);
        float r=length(uv);
        float3 v=float3(16,17,20);
        v=lerp(v,float3(115,121,130),saturate(a/.12));
        v=lerp(v,float3(18,21,25),saturate((a-.12)/.09));
        v=lerp(v,float3(6,7,8),saturate((a-.21)/.07));
        v=lerp(v,float3(104,109,119),saturate((a-.28)/.13));
        v=lerp(v,float3(17,18,21),saturate((a-.41)/.09));
        v=lerp(v,float3(137,142,148),saturate((a-.50)/.12));
        v=lerp(v,float3(11,12,15),saturate((a-.62)/.15));
        v=lerp(v,float3(37,40,46),saturate((a-.77)/.15));
        v=lerp(v,float3(16,17,20),saturate((a-.92)/.08))/255.;
        float z=half_size.x/max(0.5,quad.background.colors[0].percentage);
        float g=frac(r*z/3.)*3.;
        v=lerp(v,0,.26*saturate((1.2-g)*3.4));
        v=lerp(v,1,.067*saturate(min(g-1.,2.2-g)*4.));
        v=lerp(v,float3(16,16,20)/255.,saturate((r-1.)*z+3.));
        v=lerp(v,float3(20,22,26)/255.,saturate((.469-r)*z));
        v=lerp(v,background_color.rgb,saturate((.425-r)*z));
        v=lerp(v,float3(29,33,42)/255.,saturate((.044-r)*z));
        background_color.rgb=lerp(v,float3(236,231,219)/255.,saturate((.025-r)*z));
    }

