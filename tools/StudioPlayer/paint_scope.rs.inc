impl Scene {
    pub(crate) fn party_mark(&self)->[usize;6] {
        [self.quads.len(),self.shadows.len(),self.underlines.len(),self.monochrome_sprites.len(),
         self.polychrome_sprites.len(),self.paths.len()]
    }

    // Paint-only FLIP. Layout, text shaping, atlas choice and the image cache
    // keep their final geometry for the duration of a transition.
    pub(crate) fn party_finish(&mut self, first:[usize;6], effect:[f32;6], dpi:f32) {
        let [scale,x,y,blur,top,bottom]=effect;
        if blur == -1. {
            // Uniform letter-spacing only on a pre-shaped single line.
            for (i,e) in self.monochrome_sprites[first[3]..].iter_mut().enumerate(){
                e.bounds.origin.x.0+=i as f32*top*dpi;
            }
            return
        }
        if blur == -2. {
            for e in &mut self.monochrome_sprites[first[3]..] {
                e.sweep=[top*dpi,bottom*dpi,scale,x];
            }
            return
        }
        if bottom>top {
            let code=(blur*dpi*12.).round().clamp(0.,255.) as u32
                | (((top*dpi*0.5).round().clamp(0.,4095.) as u32)<<8)
                | (((bottom*dpi*0.5).round().clamp(0.,4095.) as u32)<<20);
            for e in &mut self.monochrome_sprites[first[3]..] { e.pad=(code&!255)|((e.pad&255).max(code&255)) }
        }
        if scale==1. && x==0. && y==0. {return}
        let translate=|p:&mut Point<ScaledPixels>|{
            p.x.0=p.x.0*scale+x*dpi;
            p.y.0=p.y.0*scale+y*dpi;
        };
        let update=|b:&mut Bounds<ScaledPixels>|{
            translate(&mut b.origin);
            b.size.width*=scale;
            b.size.height*=scale;
        };
        let corners=|r:&mut Corners<ScaledPixels>|{
            r.top_left*=scale;r.top_right*=scale;r.bottom_left*=scale;r.bottom_right*=scale;
        };
        for e in &mut self.quads[first[0]..]{
            update(&mut e.bounds);update(&mut e.content_mask.bounds);corners(&mut e.corner_radii);
            e.border_widths.top*=scale;e.border_widths.bottom*=scale;
            e.border_widths.left*=scale;e.border_widths.right*=scale;
        }
        for e in &mut self.shadows[first[1]..] {
            update(&mut e.bounds);update(&mut e.content_mask.bounds);corners(&mut e.corner_radii);
            e.blur_radius*=scale;update(&mut e.occluder);
        }
        for e in &mut self.underlines[first[2]..] {
            update(&mut e.bounds);update(&mut e.content_mask.bounds);e.thickness*=scale;
        }
        for e in &mut self.monochrome_sprites[first[3]..] {
            if e.sweep[1]>e.sweep[0] {
                e.sweep[0]=e.sweep[0]*scale+x*dpi;
                e.sweep[1]=e.sweep[1]*scale+x*dpi;
            }
            update(&mut e.bounds);update(&mut e.content_mask.bounds);
        }
        for e in &mut self.polychrome_sprites[first[4]..] {
            update(&mut e.bounds);update(&mut e.content_mask.bounds);corners(&mut e.corner_radii);
        }
        for e in &mut self.paths[first[5]..] {
            update(&mut e.bounds);update(&mut e.content_mask.bounds);
            for v in &mut e.vertices {translate(&mut v.xy_position);update(&mut v.content_mask.bounds);}
        }
    }
}
