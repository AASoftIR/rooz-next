import importlib.util, tempfile, unittest, os
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('publisher', ROOT/'scripts/publish-build.py');mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
class PublishTest(unittest.TestCase):
    def test_failure_does_not_block_other_destination(self):
        calls=[]
        def fail(files):calls.append('a');raise ValueError('rejected')
        def ok(files):calls.append('b');return [(f.name,'success','https://example.org/a') for f in files]
        paths=[Path('a.AppImage'),Path('a.AppImage.sha256')]
        for targets in [[('Serv00',fail),('GitHub Releases',ok)],[('GitHub Releases',fail),('Serv00',ok)]]:
            rows=mod.publish(paths,targets);self.assertEqual([r[2] for r in rows],['failed','failed','success','success'])
        self.assertEqual(sorted(calls),['a','a','b','b'])
    def test_digest_and_url(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'a.AppImage';p.write_bytes(b'abc');self.assertEqual(mod.checksum(p),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
        self.assertEqual(mod.upload_url('https://example.org/ci.php?api=old'),'https://example.org/ci.php?api=upload')
        with self.assertRaises(ValueError):mod.upload_url('http://example.org')
    def test_pipeline(self):
        wf=(ROOT/'.github/workflows/linux-appimage.yml').read_text(encoding="utf-8");self.assertNotIn('actions/upload-artifact',wf);self.assertNotIn('upload-serv00.sh --check',wf);self.assertIn('cargo tauri build --bundles appimage',wf);self.assertNotIn('--bundles nsis',wf);self.assertEqual(wf.count('scripts/publish-build.py'),1)
if __name__=='__main__':unittest.main(verbosity=2)
