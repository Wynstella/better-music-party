"""Optional short-lived workers. JSON over stdio, no profile access."""
import sys,os,struct,json,datetime,ipaddress
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent/'extra'))
def certificate(req):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes,serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    key=ec.generate_private_key(ec.SECP256R1())
    folder=Path(req['dir']);now=datetime.datetime.now(datetime.timezone.utc)
    name=x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,'MP Solo Remote')])
    cert=(x509.CertificateBuilder().issuer_name(name).subject_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now-datetime.timedelta(minutes=5))
        .not_valid_after(now+datetime.timedelta(hours=5))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(req['host']))]),critical=False)
        .sign(key,hashes.SHA256()))
    (folder/'cert.pem').write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (folder/'key.pem').write_bytes(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
    return dict(fingerprint=cert.fingerprint(hashes.SHA256()).hex().upper())
def dsf(source,target):
    # First-order delta-sigma, offline compatibility sample; LSB first DSF blocks.
    import numpy as np,soundfile as sf
    from scipy.signal import resample_poly
    signal,rate=sf.read(source,frames=44100*10,dtype='float64',always_2d=True)
    if rate!=44100 or signal.shape[1]!=2 or len(signal)<1:raise ValueError()
    n=len(signal)*64;block=4096;size=((n+32767)//32768)*block*2
    with open(target,'xb') as out:
        out.write(struct.pack('<4sQQQ',b'DSD ',28,92+size,0))
        out.write(struct.pack('<4sQIIIIIIQII',b'fmt ',52,1,0,2,2,2822400,1,n,block,0))
        out.write(struct.pack('<4sQ',b'data',12+size))
        total=np.zeros((1,2))
        for start in range(0,len(signal),8192):
            lo=max(0,start-48);hi=min(len(signal),start+8192)
            part=resample_poly(signal[lo:hi+48],64,1,axis=0)[(start-lo)*64:(hi-lo)*64]
            steps=np.cumsum(.5+.25*np.clip(part,-1,1),axis=0)+total
            bits=np.diff(np.floor(steps),axis=0,prepend=np.floor(total)).astype('uint8')
            total=steps[-1:]%1
            packed=np.packbits(bits,axis=0,bitorder='little')
            padding=(-len(packed))%block
            if padding:packed=np.pad(packed,((0,padding),(0,0)),constant_values=0x69)
            out.write(packed.reshape(-1,block,2).transpose(0,2,1).tobytes())
    return dict(samples=n,bytes=92+size)
def main(r):
    a=r['action']
    if a=='certificate':return certificate(r)
    if a=='dsf':return dsf(r['source'],r['target'])
    if a=='vst':
        import pedalboard as pb
        import soundfile as sf,numpy as np
        plugin=pb.load_plugin(r['plugin'])
        audio,rate=sf.read(r['source'],dtype='float32',always_2d=True)
        result=plugin(audio.T.copy(),rate)
        if not np.isfinite(result).all():raise ValueError()
        sf.write(r['target'],np.clip(result.T,-.98,.98),rate,subtype='PCM_24')
        return dict(name=plugin.name,frames=result.shape[-1])
    if a=='scan':
        folder=Path(os.environ.get('CommonProgramFiles','C:/Program Files/Common Files'))/'VST3'
        return dict(plugins=[str(p) for p in folder.rglob('*.vst3') if not p.is_symlink() and p.resolve().is_relative_to(folder.resolve())][:200])
    os.environ['SD_ENABLE_ASIO']='1'
    import sounddevice as sd
    devices={str(i):d['name'] for i,d in enumerate(sd.query_devices()) if sd.query_hostapis(d['hostapi'])['name']=='ASIO' and d['max_output_channels']>=2}
    if a=='devices':return devices
    if a=='asio':
        import numpy as np
        if devices.get(str(r['id']))!=r['name']:raise ValueError()
        with sd.OutputStream(samplerate=r['rate'],device=int(r['id']),channels=2,dtype='float32') as stream:
            stream.write(np.zeros((r['rate']//2,2),dtype='float32'))
        return dict(rate=r['rate'])
    raise ValueError()
if __name__=='__main__':
    print(json.dumps(main(json.load(sys.stdin))))
