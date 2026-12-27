impl Background {
    /// Four 24-bit color slots and a clock for MP Solo's native scene.
    pub fn party_mesh(palette:[u32;4], time:f32, scale:f32, power:f32, dark:bool) -> Self {
        let mut b=Self::from(if dark {black()} else {white()});
        b.pad=0x4d5001;
        b.gradient_angle_or_pattern_height=time;
        b.colors[0].color=Hsla { h:palette[0] as f32,s:palette[1] as f32,l:palette[2] as f32,a:1. };
        b.colors[0].percentage=scale;
        b.colors[1].color.h=palette[3] as f32;
        b.colors[1].percentage=power;
        b
    }
    /// Explicit material discriminator, so ordinary HSLA colors never sample
    /// the framebuffer. Alpha of the tint and alpha of the view are distinct.
    pub fn party_glass(tint:Hsla, radius:f32, refraction:f32, saturation:f32) -> Self {
        let mut b=Self::from(tint.alpha(1.));
        b.pad=0x4d5003;
        b.colors[0].percentage=tint.a;
        b.colors[1].percentage=radius;
        b.colors[0].color.h=refraction;
        b.colors[0].color.s=saturation;
        b
    }
}


impl Background {
    /// Add a diagonal paper tint range to a sampled glass layer.
    pub fn party_paper(mut self, half_span:f32) -> Self {
        self.colors[1].color.s=half_span;
        self
    }
    /// The disk is drawn analytically so the grooves stay sharp at every DPI.
    pub fn party_vinyl(label: Hsla, turns: f32, dpi: f32) -> Self {
        let mut b = Self::from(label);
        b.pad = 0x4d5004;
        b.gradient_angle_or_pattern_height = turns;
        b.colors[0].percentage = dpi;
        b
    }
}
