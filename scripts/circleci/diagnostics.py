#!/usr/bin/env python3
"""Send complete available job logs to private Serv00, never GitHub/artifact storage."""
import json, os, sys, tempfile, subprocess, zipfile, urllib.request, urllib.parse
from pathlib import Path
from delivery import pub, ROOT

META_KEYS=('CIRCLE_BUILD_NUM','CIRCLE_BUILD_URL','CIRCLE_WORKFLOW_ID','CIRCLE_WORKFLOW_JOB_ID','CIRCLE_PIPELINE_ID','CIRCLE_JOB','CIRCLE_BRANCH','CIRCLE_TAG','CIRCLE_SHA1','CIRCLE_PROJECT_USERNAME','CIRCLE_PROJECT_REPONAME','CIRCLE_NODE_INDEX','CIRCLE_NODE_TOTAL')

def get(url, token=None):
    if urllib.parse.urlsplit(url).scheme!='https': raise ValueError('HTTPS required')
    if token and urllib.parse.urlsplit(url).hostname!='circleci.com': raise ValueError('Refuse sending CircleCI token outside CircleCI')
    req=urllib.request.Request(url,headers={'Circle-Token':token} if token else {})
    if token:
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self,*args,**kwargs):return None
        opener=urllib.request.build_opener(NoRedirect())
        with opener.open(req,timeout=120) as response:return response.read()
    with urllib.request.urlopen(req,timeout=120) as response:return response.read()

def api_collect(folder):
    token=os.getenv('CIRCLECI_API_TOKEN','')
    if not token: return ['CIRCLECI_API_TOKEN absent: setup, checkout and runner output could not be fetched via API.']
    gaps=[];base='https://circleci.com/api/v2';workflow=urllib.parse.quote(os.environ['CIRCLE_WORKFLOW_ID'],safe='')
    def save(name, data): (folder/name).write_bytes(data);return json.loads(data)
    try:
        next_page='';jobs=[];i=0
        while True:
            data=save(f'workflow-jobs-{i}.json',get(f'{base}/workflow/{workflow}/job'+next_page,token));jobs.extend(data.get('items',[]));page=data.get('next_page_token');i+=1
            if not page:break
            next_page='?'+urllib.parse.urlencode({'page-token':page})
        # Store full API metadata independently, even if individual log downloads fail.
        for name,url in [('workflow.json',f'{base}/workflow/{workflow}'),('pipeline.json',f'{base}/pipeline/'+urllib.parse.quote(os.getenv('CIRCLE_PIPELINE_ID',''),safe=''))]:
            if url.endswith('/'):continue
            try:(folder/name).write_bytes(get(url,token))
            except Exception as e:gaps.append(f'{name}: {type(e).__name__}')
        for job in jobs:
            if job.get('name')!='arch-appimage':continue
            n=job.get('job_number')
            if not n:gaps.append('Upstream job has no job number; runner output unavailable');continue
            owner=urllib.parse.quote(os.environ['CIRCLE_PROJECT_USERNAME'],safe='');repo=urllib.parse.quote(os.environ['CIRCLE_PROJECT_REPONAME'],safe='')
            try: detail=save(f'job-{n}.json',get(f'https://circleci.com/api/v1.1/project/github/{owner}/{repo}/{n}',token))
            except Exception as e:gaps.append(f'Job {n} details: {type(e).__name__}');continue
            for si,step in enumerate(detail.get('steps',[])):
                for ai,action in enumerate(step.get('actions',[])):
                    url=action.get('output_url')
                    if not url:gaps.append(f'Job {n} step {si} action {ai}: no output URL');continue
                    try: (folder/f'job-{n}-step-{si}-action-{ai}.json').write_bytes(get(url))
                    except Exception as e:gaps.append(f'Job {n} step {si} action {ai}: {type(e).__name__}')
    except Exception as e:gaps.append(f'Workflow lookup failed: {type(e).__name__}')
    return gaps

def main(mode):
    if os.getenv('ROOZ_DELIVER','true')!='true': print('Validation run: diagnostics delivery disabled');return 0
    with tempfile.TemporaryDirectory() as temp:
        folder=Path(temp);(folder/'metadata.json').write_text(json.dumps({k:os.getenv(k,'') for k in META_KEYS},indent=2),encoding='utf-8')
        gaps=[]
        if mode=='api':gaps=api_collect(folder)
        else:
            with (folder/'host-diagnostics.log').open('wb') as output:
                for cmd in [['uname','-a'],['df','-h'],['free','-m'],['docker','version'],['docker','ps','-a']]:
                    try:subprocess.run(cmd,stdout=output,stderr=subprocess.STDOUT,timeout=30)
                    except Exception as e:output.write(f'{cmd[0]}: {type(e).__name__}\n'.encode())
            gaps=['Local capture cannot include CircleCI runner setup/checkout console; separate API collector attempts those logs.']
        (folder/'coverage.txt').write_text('\n'.join(gaps) or 'All output URLs exposed by API fetched; hidden platform logs cannot be recovered.',encoding='utf-8')
        for gap in gaps:print('LOG COVERAGE:',gap)
        bundle=folder/f'rooz-failure-{os.getenv("CIRCLE_BUILD_NUM","unknown")}-{mode}.zip'
        with zipfile.ZipFile(bundle,'w',zipfile.ZIP_DEFLATED,allowZip64=True) as z:
            for f in folder.iterdir():
                if f!=bundle and f.is_file():z.write(f,f.name)
            if mode=='local':
                for f in (ROOT/'.ci-local/logs').rglob('*'):
                    if f.is_file():z.write(f,'local/'+f.relative_to(ROOT/'.ci-local/logs').as_posix())
        # Unlike releases, diagnostics must still upload if a failed job lacks a commit or tag.
        os.environ.update(GITHUB_REPOSITORY='/'.join([os.getenv('CIRCLE_PROJECT_USERNAME',''),os.getenv('CIRCLE_PROJECT_REPONAME','')]),GITHUB_SHA=os.getenv('CIRCLE_SHA1',''),GITHUB_REF_NAME=os.getenv('CIRCLE_TAG') or os.getenv('CIRCLE_BRANCH',''),GITHUB_RUN_ID=os.getenv('CIRCLE_BUILD_NUM',''),GITHUB_RUN_NUMBER=os.getenv('CIRCLE_BUILD_NUM',''),GITHUB_WORKFLOW=os.getenv('CIRCLE_WORKFLOW_ID',''),GITHUB_JOB=os.getenv('CIRCLE_JOB',''),RELEASE_TAG='diagnostics')
        rows=pub.publish([bundle],[('Serv00 diagnostics',pub.serv00)])
        for row in rows:print(' | '.join(row))
        if not rows or rows[0][2]!='success':print('WARNING: diagnostic upload not confirmed')
    return 0

if __name__=='__main__':
    try:sys.exit(main(sys.argv[1]))
    except Exception as e:print('WARNING: diagnostic collector:',type(e).__name__);sys.exit(0)
