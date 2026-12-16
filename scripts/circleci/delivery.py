#!/usr/bin/env python3
"""CircleCI adapter to the established publisher. Never run on build failure."""
import os, re, sys, json, importlib.util, subprocess, shutil, tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('publisher',ROOT/'scripts/publish-build.py')
pub=importlib.util.module_from_spec(spec);spec.loader.exec_module(pub)

def configure():
    owner=os.getenv('CIRCLE_PROJECT_USERNAME','');repo=os.getenv('CIRCLE_PROJECT_REPONAME','')
    if not re.fullmatch(r'[\w.-]+',owner) or not re.fullmatch(r'[\w.-]+',repo): raise ValueError('CircleCI repository identity unavailable')
    sha=os.getenv('CIRCLE_SHA1','');run=os.getenv('CIRCLE_BUILD_NUM','');workflow=os.getenv('CIRCLE_WORKFLOW_ID','')
    if not re.fullmatch(r'[a-fA-F0-9]{40}',sha) or not run.isdigit(): raise ValueError('CircleCI build identity unavailable')
    version=json.loads((ROOT/'package.json').read_text(encoding='utf-8'))['version']
    os.environ.update(GITHUB_REPOSITORY=f'{owner}/{repo}',GITHUB_SHA=sha,GITHUB_REF_NAME=os.getenv('CIRCLE_TAG') or os.getenv('CIRCLE_BRANCH',''),GITHUB_RUN_ID=run,GITHUB_RUN_NUMBER=run,GITHUB_WORKFLOW=workflow,GITHUB_JOB=os.getenv('CIRCLE_JOB',''),RELEASE_TAG=f'circleci-v{version}-{run}-{sha[:8]}',GH_TOKEN=os.getenv('CI_RELEASE_GITHUB_TOKEN',''))

def main():
    configure()
    output=ROOT/'.ci-local/output';files=list(output.glob('*.AppImage'))
    if len(files)!=1: raise ValueError('Expected exactly one AppImage')
    image=files[0];side=image.with_name(image.name+'.sha256')
    if side.read_text(encoding='ascii').strip()!=f'{pub.checksum(image)}  {image.name}': raise ValueError('Checksum mismatch')
    rows=pub.publish([image,side],[('Serv00',pub.serv00),('GitHub Releases',github_checked)])
    for row in rows: print(' | '.join(row))
    print(f'Delivery confirmed: {sum(row[2]=="success" for row in rows)}/{len(rows)}')
    return 0

def github_checked(files):
    if not os.getenv('CI_RELEASE_GITHUB_TOKEN'): raise ValueError('Missing CI_RELEASE_GITHUB_TOKEN')
    if not shutil.which('gh'):
        # Install only within this destination's worker; Serv00 proceeds concurrently.
        subprocess.run(['sudo','apt-get','update'],check=True,timeout=180,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        subprocess.run(['sudo','apt-get','install','-y','gh'],check=True,timeout=180,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    tag=os.environ['RELEASE_TAG'];repo=os.environ['GITHUB_REPOSITORY'];sha=os.environ['GITHUB_SHA']
    def call(*args):
        result=pub.gh(list(args))
        if result.returncode:raise ValueError('GitHub release operation failed: '+args[1])
        return result.stdout
    view=pub.gh(['release','view',tag,'--repo',repo,'--json','isDraft'])
    if view.returncode:
        call('release','create',tag,'--repo',repo,'--target',sha,'--title',tag,'--notes','Verified CircleCI Arch AppImage and checksum. Desktop hardware acceptance not established.','--draft','--prerelease','--latest=false')
    elif not json.loads(view.stdout)['isDraft']:
        raise ValueError('Refusing to replace a published release')
    # MeshCenter-style draft: validate remote bytes before making release visible.
    call('release','upload',tag,*map(str,files),'--repo',repo,'--clobber')
    with tempfile.TemporaryDirectory() as tmp:
        call('release','download',tag,'--repo',repo,'--pattern','*','--dir',tmp)
        for file in files:
            downloaded=Path(tmp)/file.name
            if not downloaded.is_file() or pub.checksum(downloaded)!=pub.checksum(file):raise ValueError('GitHub remote checksum mismatch: '+file.name)
    call('release','edit',tag,'--repo',repo,'--draft=false','--latest=false')
    return [(f.name,'success',f'https://github.com/{repo}/releases/download/{tag}/{f.name}') for f in files]

if __name__=='__main__': sys.exit(main())
