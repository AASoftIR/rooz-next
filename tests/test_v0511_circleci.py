import importlib.util, json, os, subprocess, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/circleci'))
import delivery, diagnostics

class CircleTests(unittest.TestCase):
    def test_config_policy(self):
        config=(ROOT/'.circleci/config.yml').read_text(encoding='utf-8')
        self.assertEqual(config.count('context: aasoft-delivery'),2)
        for key in ('when: on_fail','arch-appimage: [failed, canceled, unauthorized, not_run]','scripts/circleci/build-host.sh','scripts/circleci/deliver.sh','scripts/circleci/diagnostics.py api'):
            self.assertIn(key,config)
        for key in ('store_artifacts','persist_to_workspace','<<EOF','CI_RELEASE_GITHUB_TOKEN:'):
            self.assertNotIn(key,config)
        for path in (ROOT/'scripts/circleci').glob('*.sh'):subprocess.run(['bash','-n',str(path)],check=True)
    def test_context_mapping(self):
        with patch.dict(os.environ,{'CIRCLE_PROJECT_USERNAME':'AASoftIR','CIRCLE_PROJECT_REPONAME':'rooz-next','CIRCLE_SHA1':'a'*40,'CIRCLE_BUILD_NUM':'42','CIRCLE_BRANCH':'main','CI_RELEASE_GITHUB_TOKEN':'test-only'},clear=True):
            delivery.configure();self.assertEqual(os.environ['GH_TOKEN'],'test-only');self.assertEqual(os.environ['GITHUB_REPOSITORY'],'AASoftIR/rooz-next');self.assertEqual(os.environ['RELEASE_TAG'],'circleci-v0.5.11-42-aaaaaaaa')
    def test_full_api_output_and_gaps(self):
        raw=b'[{"message":"first\\nsecond\\nlast"}]';calls=[]
        def fetch(url,token=None):
            calls.append((url,token))
            if '/workflow/' in url and url.endswith('/job'):return json.dumps({'items':[{'name':'arch-appimage','job_number':42}],'next_page_token':None}).encode()
            if '/api/v1.1/' in url:return json.dumps({'steps':[{'actions':[{'output_url':'https://logs.example.org/a'},{}]}]}).encode()
            return raw
        with tempfile.TemporaryDirectory() as tmp,patch.dict(os.environ,{'CIRCLECI_API_TOKEN':'test-only','CIRCLE_WORKFLOW_ID':'workflow','CIRCLE_PROJECT_USERNAME':'AASoftIR','CIRCLE_PROJECT_REPONAME':'rooz-next'},clear=True),patch.object(diagnostics,'get',side_effect=fetch):
            folder=Path(tmp);gaps=diagnostics.api_collect(folder);self.assertEqual((folder/'job-42-step-0-action-0.json').read_bytes(),raw);self.assertTrue(any('no output URL' in gap for gap in gaps));self.assertIsNone(calls[-1][1])
    def test_no_api_token_and_no_external_validation_upload(self):
        with tempfile.TemporaryDirectory() as tmp,patch.dict(os.environ,{'ROOZ_DELIVER':'false'},clear=True),patch.object(diagnostics.pub,'publish') as publish:
            self.assertIn('absent',diagnostics.api_collect(Path(tmp))[0]);self.assertEqual(diagnostics.main('api'),0);publish.assert_not_called()
    def test_github_draft_remote_verification(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);image=root/'app.AppImage';image.write_bytes(b'verified');side=root/'app.AppImage.sha256';side.write_bytes(b'checksum');files=[image,side];calls=[]
            def gh(args):
                calls.append(args)
                if args[1]=='view':return subprocess.CompletedProcess(args,1,'','')
                if args[1]=='download':
                    dest=Path(args[args.index('--dir')+1]);[(dest/f.name).write_bytes(f.read_bytes()) for f in files]
                return subprocess.CompletedProcess(args,0,'','')
            env={'CI_RELEASE_GITHUB_TOKEN':'test-only','GITHUB_REPOSITORY':'AASoftIR/rooz-next','GITHUB_SHA':'a'*40,'RELEASE_TAG':'test'}
            with patch.dict(os.environ,env,clear=True),patch.object(delivery.shutil,'which',return_value='/mock/gh'),patch.object(delivery.pub,'gh',side_effect=gh):
                rows=delivery.github_checked(files);self.assertEqual(len(rows),2);self.assertEqual([c[1] for c in calls],['view','create','upload','download','edit']);self.assertIn('--draft',calls[1]);self.assertIn('--draft=false',calls[-1])
            def bad(args):
                result=gh(args)
                if args[1]=='download':(Path(args[args.index('--dir')+1])/image.name).write_bytes(b'bad')
                return result
            calls.clear()
            with patch.dict(os.environ,env,clear=True),patch.object(delivery.shutil,'which',return_value='/mock/gh'),patch.object(delivery.pub,'gh',side_effect=bad):
                with self.assertRaisesRegex(ValueError,'checksum mismatch'):delivery.github_checked(files)
                self.assertNotIn('edit',[c[1] for c in calls])
    def test_local_diagnostics_complete_zip_only_serv00(self):
        import zipfile
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);logs=root/'.ci-local/logs';logs.mkdir(parents=True);raw=b'first\n'+b'x'*100000+b'\nlast';(logs/'build.log').write_bytes(raw)
            def send(files,targets):
                self.assertEqual([t[0] for t in targets],['Serv00 diagnostics'])
                with zipfile.ZipFile(files[0]) as bundle:self.assertEqual(bundle.read('local/build.log'),raw);self.assertIn('metadata.json',bundle.namelist())
                return [('Serv00 diagnostics',files[0].name,'success','mock')]
            with patch.dict(os.environ,{'ROOZ_DELIVER':'true','CIRCLE_BUILD_NUM':'77'},clear=True),patch.object(diagnostics,'ROOT',root),patch.object(diagnostics.subprocess,'run'),patch.object(diagnostics.pub,'publish',side_effect=send):
                self.assertEqual(diagnostics.main('local'),0)
    def test_independent_delivery(self):
        files=[Path('app.AppImage'),Path('app.AppImage.sha256')]
        def fail(files):raise ValueError('offline')
        def success(files):return [(f.name,'success','ok') for f in files]
        for targets in [[('Serv00',fail),('GitHub',success)],[('Serv00',success),('GitHub',fail)]]:
            rows=delivery.pub.publish(files,targets);self.assertEqual(sum(r[2]=='success' for r in rows),2)

if __name__=='__main__':unittest.main(verbosity=2)
