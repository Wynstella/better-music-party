#define COBJMACROS
#include <windows.h>
#include <d3dcompiler.h>
#include <stdio.h>
#include <string.h>
int main(int argc,char** argv){
 char *target=NULL,*entry=NULL,*out=NULL,*src=NULL;
 for(int i=1;i<argc;i++){
 if(!strcmp(argv[i],"/T"))target=argv[++i];
 else if(!strcmp(argv[i],"/E"))entry=argv[++i];
 else if(!strcmp(argv[i],"/Fo"))out=argv[++i];
 else if(argv[i][0]!='/')src=argv[i];}
 if(!target||!entry||!out||!src)return 2;
 WCHAR path[4096];MultiByteToWideChar(CP_ACP,0,src,-1,path,4096);
 ID3DBlob *code=0,*messages=0;
 HRESULT hr=D3DCompileFromFile(path,0,D3D_COMPILE_STANDARD_FILE_INCLUDE,entry,target,D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&code,&messages);
 if(messages)fprintf(stderr,"%s\n",(char*)ID3D10Blob_GetBufferPointer(messages));
 if(FAILED(hr))return 1;
 FILE*f=fopen(out,"wb");if(!f)return 3;
 size_t n=ID3D10Blob_GetBufferSize(code);
 int ok=fwrite(ID3D10Blob_GetBufferPointer(code),1,n,f)==n;
 return fclose(f)||!ok;
}
