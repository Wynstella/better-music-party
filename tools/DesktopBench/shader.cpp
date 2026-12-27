// Minimal GPUI build adapter for machines without Windows SDK fxc.exe.
#include <d3dcompiler.h>
#include <cstdio>
int main(int n,char** a){
 if(n!=11)return 1;
 wchar_t file[4096];MultiByteToWideChar(CP_UTF8,0,a[10],-1,file,4096);
 ID3DBlob *code=nullptr,*error=nullptr;
 auto hr=D3DCompileFromFile(file,nullptr,D3D_COMPILE_STANDARD_FILE_INCLUDE,a[4],a[2],D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&code,&error);
 if(FAILED(hr)){if(error)fwrite(error->GetBufferPointer(),1,error->GetBufferSize(),stderr);return 2;}
 auto out=fopen(a[6],"w"); if(!out)return 3;
 fprintf(out,"const BYTE %s[] = {",a[8]);
 for(size_t i=0;i<code->GetBufferSize();i++)fprintf(out,"%u,",((unsigned char*)code->GetBufferPointer())[i]);
 fprintf(out,"};\n");fclose(out);
}
