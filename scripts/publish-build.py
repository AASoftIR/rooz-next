#!/usr/bin/env python3
"""Publish an already verified binary and its checksum independently. No artifact storage."""
import hashlib,json,os,subprocess,sys,tempfile,re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit,parse_qsl,urlencode

def checksum(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()

def upload_url(raw):
    p=urlsplit(raw.strip())
    if p.scheme!='https' or not p.hostname or p.username or p.password or p.fragment:raise ValueError('Invalid HTTPS Serv00 endpoint')
    path=p.path.rstrip('/')
    if not path.endswith('.php'):path+='/ci.php'
    return urlunsplit((p.scheme,p.netloc,path,urlencode([(k,v) for k,v in parse_qsl(p.query) if k!='api']+[('api','upload')]),''))

def serv00(files):
    raw=os.environ.get('SERV00_UPLOAD_URL','')
    if not raw.strip():raise ValueError('Missing SERV00_UPLOAD_URL')
    url=upload_url(raw);token=os.environ.get('SERV00_UPLOAD_TOKEN','')
    if not token or '\r' in token or '\n' in token:raise ValueError('Missing or invalid SERV00_UPLOAD_TOKEN')
    results=[]
    for f in files:
        with tempfile.TemporaryDirectory() as tmp:
            response=Path(tmp)/'response.json';headers=Path(tmp)/'headers';headers.write_text('Authorization: Bearer '+token+'\n',encoding='utf-8')
            meta={'repository':os.getenv('GITHUB_REPOSITORY',''),'branch':os.getenv('GITHUB_REF_NAME',''),'commit':os.getenv('GITHUB_SHA',''),'run_id':os.getenv('GITHUB_RUN_ID',''),'run_number':os.getenv('GITHUB_RUN_NUMBER',''),'workflow':os.getenv('GITHUB_WORKFLOW',''),'job':os.getenv('GITHUB_JOB',''),'tag':os.getenv('RELEASE_TAG',''),'sha256':checksum(f)}
            cmd=['curl','--silent','--show-error','--fail-with-body','--retry','2','--connect-timeout','15','--max-time','600','--output',str(response),'--write-out','%{http_code}','--header','@'+str(headers),'--form','file=@'+str(f)+';type=application/octet-stream']
            for k,v in meta.items():cmd+=['--form-string',k+'='+v]
            try:
                p=subprocess.run(cmd+[url],capture_output=True,text=True,timeout=1850)
                if p.returncode:raise ValueError('HTTP '+p.stdout[-3:] if p.stdout[-3:].isdigit() else 'transport failed')
                data=json.loads(response.read_text(encoding='utf-8'))
                if not isinstance(data,dict) or not (data.get('ok') is True or ('ok' not in data and (data.get('success') is True or ('success' not in data and data.get('status') in ('ok','success'))))):raise ValueError('Endpoint did not confirm success')
                artifact=data.get('artifact') or {};link=artifact.get('download_url') or artifact.get('url') if isinstance(artifact,dict) else None
                # Do not leak server response, token, or signed/private download parameters in summaries.
                if not isinstance(link,str) or not link.startswith('https://') or '?' in link or '#' in link or urlsplit(link).username or urlsplit(link).password:link=''
                results.append((f.name,'success',link))
            except Exception as e:results.append((f.name,'failed',str(e) if isinstance(e,ValueError) and not isinstance(e,json.JSONDecodeError) else type(e).__name__))
    return results

def gh(args):return subprocess.run(['gh',*args],capture_output=True,text=True,timeout=900)
def github(files):
    tag=os.environ['RELEASE_TAG'];repo=os.environ['GITHUB_REPOSITORY'];sha=os.environ['GITHUB_SHA']
    if not re.fullmatch(r'[A-Za-z0-9._-]+',tag):raise ValueError('Invalid release tag')
    # Run-specific tags avoid replacing bytes from a different successful build.
    if gh(['release','view',tag,'--repo',repo]).returncode:
        created=gh(['release','create',tag,'--repo',repo,'--target',sha,'--title',tag,'--notes','CI build candidate; native desktop acceptance not yet established.','--prerelease'])
        if created.returncode and gh(['release','view',tag,'--repo',repo]).returncode:raise ValueError('Release creation failed (check token permissions)')
    out=[]
    for f in files:
        result=gh(['release','upload',tag,str(f),'--repo',repo])
        out.append((f.name,'success' if result.returncode==0 else 'failed',f'https://github.com/{repo}/releases/download/{tag}/{f.name}' if result.returncode==0 else 'Release asset upload failed (no overwrite)'))
    return out

def publish(files,targets):
    def one(target):
        label,fn=target
        try:results=fn(files)
        except Exception as e:results=[(f.name,'failed',str(e) if type(e) is ValueError else type(e).__name__) for f in files]
        return [(label,*r) for r in results]
    if not targets:return []
    with ThreadPoolExecutor(max_workers=len(targets)) as executor:
        return [row for result in executor.map(one,targets) for row in result]

def main():
    path=Path(sys.argv[1]);mode=sys.argv[2] if len(sys.argv)>2 else 'both'
    if not path.is_file() or not path.stat().st_size or not (path.name.endswith('.AppImage') or path.name.endswith('-setup.exe')):raise SystemExit('Verified installer missing')
    digest=checksum(path);side=path.with_name(path.name+'.sha256');side.write_text(f'{digest}  {path.name}\n',encoding='ascii')
    files=[path,side];targets=[('Serv00',serv00),('GitHub Releases',github)]
    if mode=='check':targets=[]
    rows=publish(files,targets)
    def safe(s):return str(s).replace('|','\\|').replace('\n',' ').replace('\r',' ')[:500]
    summary=f'\n### {path.name}\n\nSHA-256: `{digest}`\n\n| Destination | File | Status | Result |\n|---|---|---|---|\n'
    for row in rows:summary+='| '+' | '.join(map(safe,row))+' |\n'
    if rows:
        failures=sum(row[2]!='success' for row in rows)
        summary+=f'\nPublication: {len(rows)-failures}/{len(rows)} files confirmed by destinations.\n'
        if failures:
            summary+='Build succeeded, but publication is incomplete. See individual results above.\n'
            if os.getenv('GITHUB_ACTIONS')=='true':print('::warning title=Publication incomplete::Check the separate Serv00 and GitHub Releases results in Job Summary.')
    print(summary)
    if os.getenv('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as f:f.write(summary)
    # Upload errors are deliberately not build failures. Actual build steps are separate.
if __name__=='__main__':main()
