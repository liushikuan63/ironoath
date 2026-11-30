import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).with_name('config-snapshot.py')
SPEC = importlib.util.spec_from_file_location('config_snapshot', SCRIPT)
snapshot = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(snapshot)


class ConfigSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='config-snapshot-test-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / 'source'
        self.source.mkdir()
        self.original = {
            'resource.json': b'{"id":"wood"}\n',
            'curve.json': b'{"levels":[1,2]}\n',
            'global.json': b'{"value":10}\n',
            'season.json': '[{"name":"赛季"}]\n'.encode('utf-8'),
        }
        for name, data in self.original.items():
            (self.source / name).write_bytes(data)
        (self.source / '_draft.json').write_text('not JSON', encoding='utf-8')
        (self.source / '.hidden.json').write_text('not JSON', encoding='utf-8')
        self.archive = self.root / 'archive'
        self.target = self.root / 'restored'

    def make_archive(self):
        receipt = snapshot.create_snapshot(self.source, self.archive)
        return receipt['manifestSha256']

    def repin_manifest(self, edit):
        path = self.archive / snapshot.MANIFEST_NAME
        manifest = json.loads(path.read_text(encoding='utf-8'))
        edit(manifest)
        raw = json.dumps(manifest).encode('utf-8')
        path.write_bytes(raw)
        return hashlib.sha256(raw).hexdigest()

    def assert_rejected(self, digest, pattern):
        before = set(self.root.iterdir())
        with self.assertRaisesRegex((snapshot.SnapshotError, OSError), pattern):
            snapshot.verify_snapshot(self.archive, digest)
        with self.assertRaisesRegex((snapshot.SnapshotError, OSError), pattern):
            snapshot.restore_snapshot(self.archive, digest, self.target)
        self.assertFalse(os.path.lexists(self.target))
        self.assertEqual(before, set(self.root.iterdir()))

    def make_symlink(self, link, target, directory=False):
        try:
            link.symlink_to(target, target_is_directory=directory)
        except (OSError, NotImplementedError) as error:
            self.skipTest(f'Actual symlink creation unavailable: {error}')

    def test_cli_create_verify_restore(self):
        def call(*arguments):
            result = subprocess.run([sys.executable, '-B', str(SCRIPT), *map(str, arguments)],
                                    capture_output=True, text=True, encoding='utf-8')
            self.assertEqual(0, result.returncode, result.stderr)
            return json.loads(result.stdout)

        created = call('create', '--source', self.source, '--archive', self.archive)
        digest = created['manifestSha256']
        self.assertEqual(4, created['fileCount'])
        self.assertEqual(sum(map(len, self.original.values())), created['totalBytes'])
        self.assertEqual(digest, call('verify', '--archive', self.archive,
                                     '--manifest-sha256', digest)['manifestSha256'])
        call('restore', '--archive', self.archive, '--manifest-sha256', digest,
             '--target', self.target)
        restored = {p.name: p.read_bytes() for p in self.target.iterdir()}
        self.assertEqual(self.original, restored)
        manifest = json.loads((self.archive / snapshot.MANIFEST_NAME).read_text(encoding='utf-8'))
        self.assertEqual(1, manifest['formatVersion'])
        self.assertEqual(sorted(self.original), [item['name'] for item in manifest['files']])
        for item in manifest['files']:
            self.assertEqual(len(self.original[item['name']]), item['bytes'])
            self.assertEqual(hashlib.sha256(self.original[item['name']]).hexdigest(), item['sha256'])

    def test_current_repository_tables_round_trip(self):
        source = SCRIPT.parents[2] / 'contract' / 'config'
        original = {p.name: p.read_bytes() for p in source.iterdir()
                    if p.name.endswith('.json') and not p.name.startswith(('.', '_'))}
        self.assertGreater(len(original), 3)
        receipt = snapshot.create_snapshot(source, self.archive)
        snapshot.verify_snapshot(self.archive, receipt['manifestSha256'])
        snapshot.restore_snapshot(self.archive, receipt['manifestSha256'], self.target)
        self.assertEqual(original, {p.name: p.read_bytes() for p in self.target.iterdir()})
        self.assertEqual(original, {source.joinpath(name).name: source.joinpath(name).read_bytes()
                                    for name in original})

    def test_table_corruption_is_rejected(self):
        digest = self.make_archive()
        path = self.archive / 'season.json'
        path.write_bytes(path.read_bytes().replace(b'name', b'lame'))
        self.assert_rejected(digest, 'Table size/SHA256')

    def test_missing_optional_table_is_rejected(self):
        digest = self.make_archive()
        (self.archive / 'season.json').unlink()
        self.assert_rejected(digest, 'file set differs')

    def test_added_optional_table_is_rejected(self):
        digest = self.make_archive()
        (self.archive / 'extra.json').write_bytes(b'{}')
        self.assert_rejected(digest, 'file set differs')

    def test_modified_manifest_is_rejected(self):
        digest = self.make_archive()
        path = self.archive / snapshot.MANIFEST_NAME
        path.write_bytes(path.read_bytes() + b' ')
        self.assert_rejected(digest, 'Manifest SHA256')

    def test_pinned_manifest_rejects_unsafe_paths(self):
        self.make_archive()
        original = (self.archive / snapshot.MANIFEST_NAME).read_bytes()
        names = ('../escape.json', '..\\escape.json', '/escape.json', 'C:\\escape.json',
                 'C:escape.json', '.private.json', '_private.json', 'AUX.json')
        for name in names:
            with self.subTest(name=name):
                (self.archive / snapshot.MANIFEST_NAME).write_bytes(original)
                digest = self.repin_manifest(lambda data: data['files'][0].update(name=name))
                self.assert_rejected(digest, 'Unsafe or unsupported')
        self.assertFalse((self.root / 'escape.json').exists())

    def test_pinned_manifest_rejects_case_collisions(self):
        self.make_archive()
        digest = self.repin_manifest(lambda data: data['files'].append(
            {**data['files'][0], 'name': data['files'][0]['name'].upper().replace('.JSON', '.json')}))
        self.assert_rejected(digest, 'collide')

    def test_pinned_manifest_rejects_duplicate_names(self):
        self.make_archive()
        digest = self.repin_manifest(lambda data: data['files'].append(data['files'][0].copy()))
        self.assert_rejected(digest, 'duplicate manifest')

    def test_hash_valid_invalid_json_is_rejected(self):
        self.make_archive()
        bad = b'{not JSON}'
        (self.archive / 'season.json').write_bytes(bad)
        def edit(data):
            entry = next(row for row in data['files'] if row['name'] == 'season.json')
            entry.update(bytes=len(bad), sha256=hashlib.sha256(bad).hexdigest())
        self.assert_rejected(self.repin_manifest(edit), 'Invalid UTF-8 JSON')

    def test_missing_required_source_is_rejected(self):
        (self.source / 'resource.json').unlink()
        with self.assertRaisesRegex(snapshot.SnapshotError, 'Missing required'):
            snapshot.create_snapshot(self.source, self.archive)
        self.assertFalse(self.archive.exists())

    def test_invalid_source_json_is_rejected(self):
        for bad in (b'{bad}', b'{"v":NaN}', b'{"v":1,"v":2}', b'\xff'):
            with self.subTest(data=bad):
                (self.source / 'season.json').write_bytes(bad)
                with self.assertRaises(snapshot.SnapshotError):
                    snapshot.create_snapshot(self.source, self.archive)
                self.assertFalse(self.archive.exists())

    def test_existing_restore_target_is_unchanged(self):
        digest = self.make_archive()
        self.target.mkdir()
        (self.target / 'keep').write_bytes(b'existing-player-data')
        with self.assertRaisesRegex(snapshot.SnapshotError, 'Destination already exists'):
            snapshot.restore_snapshot(self.archive, digest, self.target)
        self.assertEqual({'keep': b'existing-player-data'},
                         {p.name: p.read_bytes() for p in self.target.iterdir()})

    def test_existing_archive_is_unchanged(self):
        self.archive.mkdir()
        (self.archive / 'keep').write_bytes(b'original')
        with self.assertRaisesRegex(snapshot.SnapshotError, 'Destination already exists'):
            snapshot.create_snapshot(self.source, self.archive)
        self.assertEqual(b'original', (self.archive / 'keep').read_bytes())

    def test_target_appearing_before_rename_is_not_replaced(self):
        digest = self.make_archive()
        rename = snapshot._rename_no_replace
        def race(source, target):
            target.mkdir()
            rename(source, target)
        before = set(self.root.iterdir())
        with patch.object(snapshot, '_rename_no_replace', side_effect=race):
            with self.assertRaises(OSError):
                snapshot.restore_snapshot(self.archive, digest, self.target)
        self.assertEqual([], list(self.target.iterdir()))
        self.assertEqual(before | {self.target}, set(self.root.iterdir()))

    def test_source_drift_leaves_no_archive(self):
        write = snapshot._write_tables
        def drift(staging, tables):
            write(staging, tables)
            (self.source / 'season.json').write_bytes(b'{"changed":true}')
        with patch.object(snapshot, '_write_tables', side_effect=drift):
            with self.assertRaisesRegex(snapshot.SnapshotError, 'Source tables changed'):
                snapshot.create_snapshot(self.source, self.archive)
        self.assertEqual({self.source}, set(self.root.iterdir()))

    def test_bad_staging_leaves_no_restore_target(self):
        digest = self.make_archive()
        write = snapshot._write_tables
        def corrupt(staging, tables):
            write(staging, tables)
            (staging / 'season.json').write_bytes(b'{"changed":true}')
        before = set(self.root.iterdir())
        with patch.object(snapshot, '_write_tables', side_effect=corrupt):
            with self.assertRaisesRegex(snapshot.SnapshotError, 'Restored table bytes differ'):
                snapshot.restore_snapshot(self.archive, digest, self.target)
        self.assertEqual(before, set(self.root.iterdir()))

    def test_source_symlink_is_rejected(self):
        self.make_symlink(self.source / 'link.json', self.source / 'global.json')
        with self.assertRaisesRegex(snapshot.SnapshotError, 'Symbolic links/reparse points'):
            snapshot.create_snapshot(self.source, self.archive)
        self.assertFalse(self.archive.exists())

    def test_archive_table_symlink_is_rejected(self):
        digest = self.make_archive()
        path = self.archive / 'season.json'
        path.unlink()
        self.make_symlink(path, self.source / 'season.json')
        self.assert_rejected(digest, 'Symbolic links/reparse points')

    def test_manifest_symlink_is_rejected(self):
        digest = self.make_archive()
        path = self.archive / snapshot.MANIFEST_NAME
        original = self.root / 'original-manifest'
        original.write_bytes(path.read_bytes())
        path.unlink()
        self.make_symlink(path, original)
        self.assert_rejected(digest, 'regular non-linked file')

    def test_archive_directory_symlink_is_rejected(self):
        digest = self.make_archive()
        link = self.root / 'archive-link'
        self.make_symlink(link, self.archive, directory=True)
        with self.assertRaisesRegex(snapshot.SnapshotError, 'Symbolic links/reparse points'):
            snapshot.verify_snapshot(link, digest)

    def test_path_and_handle_creation_time_precision_may_differ(self):
        path = self.source / 'global.json'
        fstat = snapshot.os.fstat
        def handle_stat(descriptor):
            info = fstat(descriptor)
            fields = {name: getattr(info, name) for name in (
                'st_dev', 'st_ino', 'st_mode', 'st_size', 'st_mtime_ns', 'st_ctime_ns')}
            fields['st_ctime_ns'] += 123
            return SimpleNamespace(**fields)
        with patch.object(snapshot.os, 'fstat', side_effect=handle_stat):
            self.assertEqual(self.original['global.json'], snapshot._read_regular(path))

    def test_handle_creation_time_changes_during_read_are_rejected(self):
        path = self.source / 'global.json'
        fstat = snapshot.os.fstat
        times = iter((1, 2))
        def handle_stat(descriptor):
            info = fstat(descriptor)
            fields = {name: getattr(info, name) for name in (
                'st_dev', 'st_ino', 'st_mode', 'st_size', 'st_mtime_ns', 'st_ctime_ns')}
            fields['st_ctime_ns'] += next(times)
            return SimpleNamespace(**fields)
        with patch.object(snapshot.os, 'fstat', side_effect=handle_stat):
            with self.assertRaisesRegex(snapshot.SnapshotError, 'File changed while reading'):
                snapshot._read_regular(path)

    def test_reparse_points_are_links(self):
        self.assertTrue(snapshot._is_link(SimpleNamespace(
            st_mode=stat.S_IFREG, st_file_attributes=0x400)))
        self.assertFalse(snapshot._is_link(SimpleNamespace(
            st_mode=stat.S_IFREG, st_file_attributes=0)))

    def test_nested_output_is_rejected_without_source_changes(self):
        with self.assertRaisesRegex(snapshot.SnapshotError, 'outside the source'):
            snapshot.create_snapshot(self.source, self.source / 'archive')
        self.assertFalse((self.source / 'archive').exists())
        digest = self.make_archive()
        with self.assertRaisesRegex(snapshot.SnapshotError, 'outside the archive'):
            snapshot.restore_snapshot(self.archive, digest, self.archive / 'restored')
        self.assertFalse((self.archive / 'restored').exists())

    def test_cli_requires_explicit_manifest_pin(self):
        self.make_archive()
        result = subprocess.run([sys.executable, '-B', str(SCRIPT), 'verify', '--archive',
                                 str(self.archive)], capture_output=True, text=True)
        self.assertEqual(2, result.returncode)
        self.assertIn('--manifest-sha256', result.stderr)
        result = subprocess.run([sys.executable, '-B', str(SCRIPT), 'restore', '--archive',
                                 str(self.archive), '--manifest-sha256', '0' * 64,
                                 '--target', str(self.target)], capture_output=True, text=True)
        self.assertEqual(1, result.returncode)
        self.assertIn('Manifest SHA256', result.stderr)
        self.assertFalse(self.target.exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
