"""Build an isolated GPUI 0.2.2 variant without changing the registry."""
from pathlib import Path
import sys, shutil
bench=Path(sys.argv[1])
target=bench/'solo-gpui'
if not target.exists():shutil.copytree(next((bench/'cargo/registry/src').glob('*/gpui-0.2.2')),target)
def patch(name,edits):
    p=target/'src/platform/windows'/name
    data=(next((bench/'cargo/registry/src').glob('*/gpui-0.2.2'))/'src/platform/windows'/name).read_text()
    for a,b in edits:
        assert a in data,a
        data=data.replace(a,b,1)
    if name=='shaders.hlsl':
        data=focus_shader(data)
        data=data.replace("struct MonochromeSprite {", "struct MonochromeSprite {\n    float4 sweep;")
    if name=='../../scene.rs':
        data=data.replace('pub(crate) struct MonochromeSprite {', 'pub(crate) struct MonochromeSprite {\n    pub sweep: [f32;4],')
    if name=='shaders.hlsl':
        data=data.replace('struct Shadow {','struct Shadow {\n    Bounds occluder;')
        data=data.replace('    return input.color * float4(1., 1., 1., alpha);',"""
    // CSS box-shadow is clipped out of the element's own backdrop.
    float2 half_box=shadow.occluder.size*.5;
    float2 rc=abs(input.position.xy-shadow.occluder.origin-half_box)-half_box+corner_radius;
    float d=length(max(rc,0.))+min(max(rc.x,rc.y),0.)-corner_radius;
    return input.color * float4(1.,1.,1.,alpha*saturate(d+.5));""",1)
    if name=='../../scene.rs':
        data=data.replace('pub(crate) struct Shadow {','pub(crate) struct Shadow {\n    pub occluder: Bounds<ScaledPixels>,')
    if name=='../../window.rs':
        data=data.replace('self.next_frame.scene.insert_primitive(Shadow {','self.next_frame.scene.insert_primitive(Shadow {\n                occluder:bounds.scale(scale_factor),')
    if name=='directx_renderer.rs':
        # ResizeBuffers can fail during a zero-sized popup, display change or
        # DWM device reset. Release both references once, even on a retry.
        data=data.replace('ManuallyDrop<ID3D11Texture2D>', 'Option<ID3D11Texture2D>').replace('ManuallyDrop::new(render_target)', 'Some(render_target)')
        data=data[:data.index('impl Drop for DirectXResources {')]+data[data.index('#[inline]\nfn get_comp_device'):]
        data=data.replace('unsafe { ManuallyDrop::drop(&mut self.resources.render_target) };','drop(self.resources.render_target.take());')
        data=data.replace('drop(self.resources.render_target_view[0].take().unwrap());','drop(self.resources.render_target_view[0].take());')
        data=data.replace('self.resources.render_target.GetDesc','self.resources.render_target.as_ref().context("No swap chain target")?.GetDesc')
        data=data.replace('&*self.resources.render_target,0,None','self.resources.render_target.as_ref().context("No swap chain target")?,0,None')
        data=data.replace('self.resources.render_target_view[0].as_ref().unwrap(),','self.resources.render_target_view[0].as_ref().context("No swap chain view")?,')
        data=data.replace('self.resources.height == height {','self.resources.height == height && self.resources.render_target.is_some() {')
        data=data.replace('self.resources.width = width;\n        self.resources.height = height;', '')
        data=data.replace('.recreate_resources(&self.devices, width, height)?;', '.recreate_resources(&self.devices, width, height)?;\n        self.resources.width = width;\n        self.resources.height = height;')
    if p.read_text()!=data:p.write_text(data)
here=Path(__file__).resolve().parent
def part(name):return (here/name).read_text(encoding='utf8')
patch('../../color.rs',[
    ('    pad: u32,\n}\n\nimpl std::fmt::Debug for Background', '    pub(crate) pad: u32,\n}\n\n'+part('mesh_color.rs.inc')+'\nimpl std::fmt::Debug for Background')
])
patch('directx_renderer.rs',[
('struct DirectXResources {','''struct DirectXResources {
    mesh: Option<(ID3D11RenderTargetView, ID3D11ShaderResourceView, Option<crate::Background>)>,
    glass: Option<(ID3D11Texture2D, ID3D11ShaderResourceView)>,'''),
('            swap_chain,\n            render_target,\n            render_target_view,\n            path_intermediate_texture,\n            path_intermediate_msaa_texture,\n            path_intermediate_msaa_view,\n            path_intermediate_srv,\n            viewport,','''            glass:None, mesh:None,
            swap_chain,
            render_target,
            render_target_view,
            path_intermediate_texture,
            path_intermediate_msaa_texture,
            path_intermediate_msaa_view,
            path_intermediate_srv,
            viewport,'''),
('self.render_target = render_target;', 'self.mesh=None;self.glass=None;self.render_target = render_target;'),
('self.pipelines.quad_pipeline.update_buffer(',part('mesh_pass.rs.inc')+'''// Only sample our own swapchain, before the marked pane is painted.
        let glass=quads.iter().any(|q|q.background.pad==0x4d5003);
        if glass { unsafe {
            let ctx=&self.devices.device_context;
            if self.resources.glass.is_none(){
                let mut desc=D3D11_TEXTURE2D_DESC::default();
                self.resources.render_target.GetDesc(&mut desc);
                desc.BindFlags=(D3D11_BIND_SHADER_RESOURCE.0|D3D11_BIND_RENDER_TARGET.0) as u32;
                desc.MiscFlags=D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32;
                desc.MipLevels=7.min(desc.Width.max(desc.Height).ilog2()+1);
                let mut tex=None;
                self.devices.device.CreateTexture2D(&desc,None,Some(&mut tex))?;
                let tex=tex.unwrap();
                let mut view=None;
                self.devices.device.CreateShaderResourceView(&tex,None,Some(&mut view))?;
                self.resources.glass=Some((tex,view.unwrap()));
            }
            let(tex,view)=self.resources.glass.as_ref().unwrap();
            ctx.CopySubresourceRegion(tex,0,0,0,0,&*self.resources.render_target,0,None);
            ctx.GenerateMips(view);
            ctx.PSSetShaderResources(3,Some(&[Some(view.clone())]));
            ctx.PSSetSamplers(0,Some(&self.globals.sampler));
        }}
        self.pipelines.quad_pipeline.update_buffer('''),
('            quads.len() as u32,\n        )','''            quads.len() as u32,
        )?;
        if sampling_scene {unsafe{self.devices.device_context.PSSetShaderResources(4,Some(&[None]));}}
        if glass {unsafe{self.devices.device_context.PSSetShaderResources(3,Some(&[None]));}}
        Ok(())''')])
def focus_shader(s):
    a=s.index('struct MonochromeSpriteVertexOutput')
    b=s.index('float sample = t_sprite.Sample(s_sprite, input.tile_position).r;',a)
    c=s.index('}',b)
    source=s[a:b]
    assert source.count('float4 clip_distance: SV_ClipDistance;')==2
    source=source.replace('float4 clip_distance: SV_ClipDistance;',"""
    nointerpolation float4 tile_rect: TEXCOORD2;
    nointerpolation uint fx: TEXCOORD3;
    nointerpolation float4 sweep: TEXCOORD5;
    nointerpolation float2 texel_size: TEXCOORD4;
    float4 clip_distance: SV_ClipDistance;""")
    source=source.replace('    float4 device_position =',"""
    float support=ceil((sprite.pad & 255)/6.0);
    unit_vertex+=(unit_vertex*2-1)*support/max(1.,sprite.bounds.size);
    float4 device_position =""")
    source=source.replace('    output.position = device_position;',"""
    float2 sheet;
    t_sprite.GetDimensions(sheet.x,sheet.y);
    output.texel_size=1./sheet;
    output.tile_rect=float4(to_tile_position(float2(0,0),sprite.tile),to_tile_position(float2(1,1),sprite.tile));
    output.fx=sprite.pad;
    output.sweep=sprite.sweep;
    output.position = device_position;""")
    return s[:a]+source+part('lyric.hlsl')+s[c:]
patch('shaders.hlsl',[
('        unrounded) {','        unrounded && quad.background.pad!=0x4d5003) {'),
('if (is_within_inner_straight_border && !is_near_rounded_corner)', 'if (is_within_inner_straight_border && !is_near_rounded_corner && quad.background.pad!=0x4d5003)'),
('Texture2D<float4> t_sprite:', 'Texture2D<float4> backdrop: register(t3);\nTexture2D<float4> t_sprite:'),
('float4 quad_fragment(',part('mesh.hlsl')+'\nfloat4 quad_fragment('),
('    float4 background_color = gradient_color(quad.background,', '''    if(quad.background.pad==0x4d5001)
        return float4(party_gradient(quad.background,input.position.xy),1);
    if(quad.background.pad==0x4d5002)
        return party_scene.SampleLevel(s_sprite,input.position.xy/global_viewport_size,0);
    float4 background_color = gradient_color(quad.background,'''),
('    float4 color = background_color;',part("frost.hlsl")+'\n    float4 color = background_color;')])

# Keep CJK fallbacks local to this window. The stock backend only considers
# system-installed fonts for fallback mappings.
patch('direct_write.rs',[
('''            let font_set = &self.system_font_collection.GetFontSet()?;
            for family_name in fallbacks.fallback_list() {''','''            for family_name in fallbacks.fallback_list() {
                let collection = if matches!(family_name.as_str(),"Noto Sans SC" | "Noto Serif SC" | "Shippori Mincho"){
                    &self.custom_font_collection
                }else{&self.system_font_collection};
                let font_set=&collection.GetFontSet()?;'''),
('''                    &[target_family_name.as_ptr()],
                    None,''','''                    &[target_family_name.as_ptr()],
                    collection,''')])

patch('../../scene.rs',[('impl Scene {',part('paint_scope.rs.inc')+'\nimpl Scene {')])
patch('../../elements/div.rs',[
('''pub fn div() -> Div {
    Div {''','''pub fn div() -> Div {
    Div {
        party_effect:None,'''),
('pub struct Div {\n    interactivity:', 'pub struct Div {\n    party_effect:Option<[f32;6]>,\n    interactivity:'),
('impl Div {\n    /// Add a listener', '''impl Div {
    /// Letter spacing in logical pixels on a single shaped line.
    pub fn party_tracking(mut self, tracking:f32)->Self {
        self.party_effect=Some([1.,0.,0.,-1.,tracking,0.]);self
    }
    /// Fade from the active lyric ink into the unfilled ink.
    pub fn party_sweep(mut self,x0:f32,x1:f32,color:u32,opacity:f32)->Self {
        self.party_effect=Some([color as f32,opacity,0.,-2.,x0,x1]);self
    }
    /// Uniform paint transform in logical window coordinates.
    pub fn party_transform(mut self, s:f32, x:f32, y:f32)->Self {
        self.party_effect=Some([s,x,y,0.,0.,0.]);self
    }
    /// Soft text with a stage-edge opacity mask.
    pub fn party_focus(mut self,radius:f32,top:f32,bottom:f32)->Self {
        self.party_effect=Some([1.,0.,0.,radius,top,bottom]);self
    }
    /// Add a listener'''),
('''        window.with_image_cache(image_cache, |window| {
            self.interactivity.paint(''','''        let mark=self.party_effect.map(|fx|(fx,window.next_frame.scene.party_mark()));
        window.with_image_cache(image_cache, |window| {
            self.interactivity.paint('''),
('''        });
    }
}

impl IntoElement for Div {''','''        });
        if let Some((fx,idx))=mark{
            let dpi=window.scale_factor();
            window.next_frame.scene.party_finish(idx,fx,dpi);
        }
    }
}

impl IntoElement for Div {''')])


patch('../../window.rs',[
('self.next_frame.scene.insert_primitive(MonochromeSprite {\n                order: 0,','self.next_frame.scene.insert_primitive(MonochromeSprite {\n                sweep:[0.;4],order: 0,'),
('self.next_frame.scene.insert_primitive(MonochromeSprite {\n            order: 0,','self.next_frame.scene.insert_primitive(MonochromeSprite {\n            sweep:[0.;4],order: 0,')])
# This GPUI variant only ever creates a PopUp for its own mini player.
patch('window.rs', [
 ('(WS_EX_TOOLWINDOW, WINDOW_STYLE(0x0))','(WS_EX_TOOLWINDOW | WS_EX_TOPMOST, WS_POPUP)'),
 ('                CW_USEDEFAULT,\n'*4, ''.join('                if params.kind == WindowKind::PopUp { '+str(n)+' } else { CW_USEDEFAULT },\n' for n in [0,0,386,104]))
])

