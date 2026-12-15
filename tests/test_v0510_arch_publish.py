"""Offline regression of the Arch-only build and unconditional two-destination publisher."""
import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('publisher510',ROOT/'scripts/publish-build.py')
p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)

class ArchPublish(unittest.TestCase):
    def test_workflow(self):
        wf=(ROOT/'.github/workflows/linux-appimage.yml').read_text(encoding='utf-8')
        for expected in ('image: archlinux:base-devel','test "$ID" = arch','pacman -Syu','github-cli','cargo tauri build --bundles appimage','contents: write','workflow_dispatch:','branches: [main, master]','GH_TOKEN: ${{ github.token }}','secrets.SERV00_UPLOAD_TOKEN','secrets.SERV00_UPLOAD_URL'):
            self.assertIn(expected,wf)
        for forbidden in ('inputs.publish','apt-get','--bundles nsis','windows-latest','actions/upload-artifact','always()','continue-on-error'):
            self.assertNotIn(forbidden,wf)
        publish=wf.split('      - name: Publish verified AppImage and checksum to both destinations',1)[1]
        self.assertNotIn('        if:',publish) # default success() only
        self.assertIn('python3 scripts/publish-build.py',publish)
        self.assertLess(wf.index('bash scripts/verify-appimage.sh'),wf.index('python3 scripts/publish-build.py'))
    def test_real_publisher_control_flow_mock_transport(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); image=root/'Rooz.AppImage';image.write_bytes(b'fake binary')
            summary=root/'summary';calls=[]
            def transport(cmd,**kwargs):
                if cmd[0]=='curl':
                    body=Path(cmd[cmd.index('--output')+1]); header=Path(cmd[cmd.index('--header')+1][1:]);self.assertEqual(header.read_text(encoding='utf-8'),'Authorization: Bearer dummy\n')
                    part=cmd[cmd.index('--form')+1].split('=@',1)[1].split(';type=',1)[0];file=Path(part)
                    self.assertIn('sha256='+p.checksum(file),cmd)
                    calls.append(('serv',file.name));body.write_text(json.dumps({'ok':True,'artifact':{'download_url':'https://example.org/'+file.name}}),encoding='utf-8');return subprocess.CompletedProcess(cmd,0,'200','')
                self.assertEqual(cmd[0],'gh')
                if cmd[2]=='view':return subprocess.CompletedProcess(cmd,1,'','')
                if cmd[2]=='create':return subprocess.CompletedProcess(cmd,0,'','')
                if cmd[2]=='upload':calls.append(('gh',Path(cmd[4]).name));return subprocess.CompletedProcess(cmd,0,'','')
                raise AssertionError(cmd)
            env={'SERV00_UPLOAD_URL':'https://example.org/ci.php','SERV00_UPLOAD_TOKEN':'dummy','GITHUB_REPOSITORY':'owner/repo','GITHUB_SHA':'abc','RELEASE_TAG':'build-v0.5.10-123-1','GITHUB_STEP_SUMMARY':str(summary)}
            with patch.dict(os.environ,env,clear=True),patch.object(p.subprocess,'run',side_effect=transport),patch.object(p.sys,'argv',['publish-build.py',str(image)]):p.main()
            self.assertCountEqual(calls,[(target,name) for target in ('serv','gh') for name in (image.name,image.name+'.sha256')]);self.assertIn('4/4',summary.read_text(encoding='utf-8'));self.assertEqual((root/'Rooz.AppImage.sha256').read_text(encoding='ascii'),p.checksum(image)+'  Rooz.AppImage\n')
    def test_missing_secret_does_not_block_github(self):
        files=[Path('a.AppImage'),Path('a.AppImage.sha256')]
        def github(files):return [(f.name,'success','confirmed') for f in files]
        with patch.dict(os.environ,{},clear=True):rows=p.publish(files,[('Serv00',p.serv00),('GitHub Releases',github)])
        self.assertEqual([r[2] for r in rows],['failed','failed','success','success']);self.assertIn('SERV00_UPLOAD_URL',rows[0][3])
    def test_missing_binary_is_hard_failure(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(p.sys,'argv',['publish-build.py',str(Path(tmp)/'missing.AppImage')]):
            with self.assertRaises(SystemExit):p.main()

if __name__=='__main__':unittest.main(verbosity=2)
