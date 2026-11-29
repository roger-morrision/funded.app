import importlib.util
import io
import os
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('backup', Path(__file__).parents[1] / 'scripts/devnet-backup-restore.py')
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class BackupArchiveTests(unittest.TestCase):
    def test_destination_casing_matches_the_restore_platform(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            archive = root / 'copy.tar'
            with tarfile.open(archive, 'w') as stream:
                for name, data in [('Ledger.json', b'upper'), ('ledger.json', b'lower')]:
                    item = tarfile.TarInfo(name)
                    item.size = len(data)
                    stream.addfile(item, io.BytesIO(data))
            target = root / 'restored'
            if os.path.normcase('Ledger.json') == os.path.normcase('ledger.json'):
                with self.assertRaises(ValueError):
                    backup.safe_extract(archive, target)
                self.assertFalse(target.exists())
            else:
                backup.safe_extract(archive, target)
                self.assertEqual((target / 'Ledger.json').read_bytes(), b'upper')
                self.assertEqual((target / 'ledger.json').read_bytes(), b'lower')

    def test_alias_members_cannot_overwrite_one_restored_destination(self):
        for names in [('ledger.json', './ledger.json'), ('dir/ledger.json', 'dir//ledger.json')]:
            with self.subTest(names=names), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                archive = root / 'copy.tar'
                target = root / 'restored'
                with tarfile.open(archive, 'w') as stream:
                    for name, data in zip(names, [b'original-synthetic-attempt', b'older-synthetic-copy']):
                        item = tarfile.TarInfo(name)
                        item.size = len(data)
                        stream.addfile(item, io.BytesIO(data))
                with self.assertRaises(ValueError):
                    backup.safe_extract(archive, target)
                self.assertFalse(target.exists(), 'Reject the entire archive before extracting its first file')

    def test_docker_style_root_and_dot_prefixed_member_remain_valid(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            archive = root / 'copy.tar'
            with tarfile.open(archive, 'w') as stream:
                item = tarfile.TarInfo('.')
                item.type = tarfile.DIRTYPE
                stream.addfile(item)
                item = tarfile.TarInfo('./ledger.json')
                data = b'{"version":2}'
                item.size = len(data)
                stream.addfile(item, io.BytesIO(data))
            target = root / 'restored'
            backup.safe_extract(archive, target)
            self.assertEqual((target / 'ledger.json').read_bytes(), data)

    def test_exact_duplicate_members_are_rejected_before_any_extraction(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            archive = root / 'copy.tar'
            with tarfile.open(archive, 'w') as stream:
                for _ in range(2):
                    item = tarfile.TarInfo('ledger.json')
                    item.size = 2
                    stream.addfile(item, io.BytesIO(b'{}'))
            target = root / 'restored'
            with self.assertRaises(ValueError):
                backup.safe_extract(archive, target)
            self.assertFalse(target.exists())

    def test_archives_cannot_escape_or_link_to_live_data(self):
        for name, kind in [('../outside', tarfile.REGTYPE), ('/absolute', tarfile.REGTYPE),
                           ('..\\outside', tarfile.REGTYPE), ('C:/outside', tarfile.REGTYPE),
                           ('ledger', tarfile.SYMTYPE), ('ledger', tarfile.LNKTYPE)]:
            with self.subTest(name=name, kind=kind), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                archive = root / 'test.tar'
                with tarfile.open(archive, 'w') as stream:
                    item = tarfile.TarInfo(name)
                    item.type = kind
                    item.linkname = '/live'
                    stream.addfile(item)
                with self.assertRaises(ValueError):
                    backup.safe_extract(archive, root / 'restored')

    def test_hashes_match_restored_files_and_refuse_unfinished_writes(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / 'source'
            source.mkdir()
            (source / 'ledger.json').write_text('{"version":2}')
            archive = root / 'test.tar'
            with tarfile.open(archive, 'w') as stream:
                stream.add(source / 'ledger.json', arcname='ledger.json')
            target = root / 'restore'
            backup.safe_extract(archive, target)
            self.assertEqual(backup.tree_manifest(source), backup.tree_manifest(target))
            (source / 'ledger.json.lock').touch()
            with self.assertRaises(ValueError):
                backup.tree_manifest(source)


if __name__ == '__main__':
    unittest.main()
