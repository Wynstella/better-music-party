        // The mesh is the first full-viewport primitive. Rasterize into a
        // bounded texture once per scene tick, then sample it at display rate.
        let mut batch;
        let mut sampling_scene = false;
        let quads = if let Some(index) = quads.iter().position(|q| q.background.pad == 0x4d5001) {
            let ctx = &self.devices.device_context;
            let device = &self.devices.device;
            let viewport = self.resources.viewport[0];
            let factor = (518_400.0 / (viewport.Width * viewport.Height)).sqrt().min(1.);
            let width = (viewport.Width * factor).round().max(1.) as u32;
            let height = (viewport.Height * factor).round().max(1.) as u32;
            if self.resources.mesh.is_none() {
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                unsafe { self.resources.render_target.GetDesc(&mut desc) };
                desc.Width = width;
                desc.Height = height;
                desc.MipLevels = 1;
                desc.BindFlags = (D3D11_BIND_SHADER_RESOURCE.0|D3D11_BIND_RENDER_TARGET.0) as u32;
                desc.MiscFlags = 0;
                let (mut tex,mut view,mut rtv)=(None,None,None);
                unsafe {
                    device.CreateTexture2D(&desc,None,Some(&mut tex))?;
                    let tex=tex.unwrap();
                    device.CreateShaderResourceView(&tex,None,Some(&mut view))?;
                    device.CreateRenderTargetView(&tex,None,Some(&mut rtv))?;
                }
                self.resources.mesh=Some((rtv.unwrap(),view.unwrap(),None));
            }
            let target=self.resources.render_target_view.clone();
            let (rtv,view,stamp)=self.resources.mesh.as_mut().unwrap();
            let key=quads[index].background;
            if *stamp!=Some(key) {
                let mut q=quads[index].clone();
                q.background.colors[1].color.s=width as f32;
                q.background.colors[1].color.l=height as f32;
                self.pipelines.quad_pipeline.update_buffer(device,ctx,&[q])?;
                let small=[D3D11_VIEWPORT{Width:width as f32,Height:height as f32,..viewport}];
                unsafe {ctx.OMSetRenderTargets(Some(&[Some(rtv.clone())]),None)};
                let drawn=self.pipelines.quad_pipeline.draw(ctx,&small,&self.globals.global_params_buffer,
                    D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP,4,1);
                unsafe {ctx.OMSetRenderTargets(Some(&target),None)};
                drawn?;
                *stamp=Some(key);
            }
            unsafe {
                ctx.PSSetShaderResources(4,Some(&[Some(view.clone())]));
                ctx.PSSetSamplers(0,Some(&self.globals.sampler));
            }
            batch = quads.to_vec();
            batch[index].background.pad=0x4d5002;
            sampling_scene=true;
            &batch[..]
        } else { quads };

