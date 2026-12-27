"""Explicit, read-only public HTTPS audio sources. No account cookies or URL persistence."""
import hashlib,ipaddress,socket,re
from urllib import parse,request
from xml.etree import ElementTree as ET
class Direct(request.HTTPRedirectHandler):
    def redirect_request(self,*a,**k):return None
def checked(url):
    url=url.strip()
    p=parse.urlsplit(url)
    if not p.hostname or p.scheme!='https' or p.port not in (443,None) or p.username is not None or any(ord(v)<33 for v in url) or chr(92) in url:raise ValueError()
    if not all(ipaddress.ip_address(x[4][0]).is_global for x in socket.getaddrinfo(p.hostname,443)):raise ValueError()
    return url
def episode(url,title,author):
    return dict(id='l'+hashlib.sha256(url.encode()).hexdigest()[:20],name=title[:180],artist=author[:120],album='网络音频',dur=0,radio=url,fmt='HTTPS')
def parse_feed(body):
    if b'<!DOCTYPE' in body.upper() or b'<!ENTITY' in body.upper():raise ValueError()
    doc=ET.fromstring(body);name=doc.findtext('./channel/title') or doc.findtext('{*}title') or '播客'
    items={}
    for node in doc.findall('./channel/item')[:30]+doc.findall('{*}entry')[:30]:
        a=node.find('enclosure')
        if a is None:a=node.find("{*}link[@rel='enclosure']")
        if a is None or not a.get('type','audio/').startswith('audio/'):continue
        try:url=checked(a.get('url') or a.get('href') or '')
        except (OSError,ValueError):continue
        items[url]=episode(url,node.findtext('{*}title') or name,name)
    return list(items.values())
def manifest(value):
    import json
    d=json.loads(value)
    if not isinstance(d,dict) or set(d)!={'version','name','url','permissions'} or d['version']!=1 or d['permissions']!=['feed.read']:raise ValueError()
    if not isinstance(d['name'],str) or not 0<len(d['name'])<=32 or not isinstance(d['url'],str):raise ValueError()
    p=parse.urlsplit(d['url'])
    if p.scheme!='https' or not p.hostname or p.username is not None or p.query or p.fragment or p.port not in (443,None) or chr(92) in d['url'] or any(ord(v)<33 for v in d['url']):raise ValueError()
    return dict(name=d['name'],url=d['url'],host=p.hostname)
def discover(url):
    url=checked(url)
    with request.build_opener(Direct).open(request.Request(url,headers={'User-Agent':'MP-Solo/1'}),timeout=7) as r:
        if r.headers.get_content_type().startswith('audio/'):
            return [episode(url,parse.urlsplit(url).hostname,'网络电台')]
        raw=r.read(2_000_001)
        if len(raw)>2_000_000:raise ValueError()
        return parse_feed(raw)
