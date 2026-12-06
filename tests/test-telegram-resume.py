#!/usr/bin/env python3
"""Execute the actual document resume functions with a fake Telegram iterator."""
import ast, asyncio, json, os, tempfile
from pathlib import Path
from types import SimpleNamespace
root=Path(__file__).resolve().parents[1]
source=(root/'src-tauri/python/telegram_worker.py').read_text()
module=ast.parse(source)
names={'resume_offset','download_document'}
ns={'Path':Path,'json':json,'os':os,'asyncio':asyncio,'DOWNLOAD_CHUNK':512*1024}
exec(compile(ast.Module(body=[n for n in module.body if getattr(n,'name',None) in names],type_ignores=[]),'<resume>','exec'),ns)
CHUNK=ns['DOWNLOAD_CHUNK']; data=b'A'*CHUNK+b'B'*CHUNK+b'C'*91
class Stream:
 def __init__(self,offset,fail):self.offset=offset;self.fail=fail;self.count=0;self.closed=False
 def __aiter__(self):return self
 async def __anext__(self):
  if self.fail and self.count==1:raise ConnectionError('simulated interruption')
  if self.offset>=len(data):raise StopAsyncIteration
  chunk=data[self.offset:self.offset+CHUNK];self.offset+=len(chunk);self.count+=1;return chunk
 async def close(self):self.closed=True
class Client:
 def __init__(self,fail=False):self.fail=fail
 def iter_download(self,media,**kw):self.offset=kw['offset'];self.stream=Stream(self.offset,self.fail);return self.stream
async def test():
 with tempfile.TemporaryDirectory() as tmp:
  part=Path(tmp)/'file.part'; meta=Path(tmp)/'file.json'; ident={'document':1,'size':len(data)}
  async def progress(a,b):pass
  args=(SimpleNamespace(media=object()),part,meta,ident,len(data),progress)
  first=Client(True)
  try:await ns['download_document'](first,*args)
  except ConnectionError:pass
  else:raise AssertionError('expected interruption')
  assert first.stream.closed and part.stat().st_size==CHUNK
  with part.open('ab') as f:f.write(b'bad incomplete bytes')
  second=Client(); resumed=await ns['download_document'](second,*args)
  assert resumed==CHUNK and second.offset==CHUNK and second.stream.closed and part.read_bytes()==data
  assert ns['resume_offset'](part,meta,{'document':2},len(data))==0
  assert ns['resume_offset'](part,meta,ident,len(data))==len(data)
  meta.write_text('broken'); assert ns['resume_offset'](part,meta,ident,len(data))==0
  part.unlink();part.symlink_to(meta)
  try:ns['resume_offset'](part,meta,ident,len(data))
  except RuntimeError:pass
  else:raise AssertionError('symlink accepted')
asyncio.run(test())
print('Telegram resume: interrupted transfer, aligned restart, exact payload, changed identity and symlink checks PASS')
