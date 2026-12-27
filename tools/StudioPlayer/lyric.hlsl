    float sample = t_sprite.Sample(s_sprite, input.tile_position).r;
    float fade = 1.;
    if (input.fx!=0) {
        float top = 2.*((input.fx>>8)&4095);
        float end = 2.*(input.fx>>20);
        float y = saturate((input.position.y-top)/max(1.,end-top));
        fade = min(1.,min(y/.11,(1.-y)/.13));
        float sigma = (input.fx&255)/12.;
        if(sigma>.1){
            float2 extent=input.tile_rect.zw-input.tile_rect.xy;
            float2 half_px=input.texel_size*.5;
            float4 inner=float4(input.tile_rect.xy+half_px,input.tile_rect.zw-half_px);
            float sum=0.;
            // Separable weights, bounded per-glyph to avoid atlas bleed.
            [unroll] for(int j=-2;j<=2;j++) [unroll] for(int k=-2;k<=2;k++){
                float2 uv=input.tile_position+float2(j,k)*sigma*input.texel_size;
                float2 a=saturate((min(uv-input.tile_rect.xy,input.tile_rect.zw-uv)+half_px)/input.texel_size);
                float wt=exp(-.5*(j*j+k*k))*a.x*a.y;
                sum+=wt*t_sprite.SampleLevel(s_sprite,clamp(uv,inner.xy,inner.zw),0).r;
            }
            sample=sum/6.168924;
        }
    }
    float alpha_corrected = apply_contrast_and_gamma_correction(sample, input.color.rgb, grayscale_enhanced_contrast, gamma_ratios);
    float4 ink=input.color;
    if(input.sweep.y>input.sweep.x){
        float pct=smoothstep(input.sweep.x,input.sweep.y,input.position.x);
        ink.rgb=lerp(ink.rgb,party_rgb(input.sweep.z),pct);
        ink.a*=lerp(1.,input.sweep.w,pct);
    }
    return float4(ink.rgb,ink.a*alpha_corrected*fade);
