#!/usr/bin/env python3
"""Create, verify and restore offline configuration snapshots into new directories."""
import argparse
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile


MANIFEST_NAME = '_manifest.json'
REQUIRED_TABLES = {'resource.json', 'curve.json', 'global.json'}
SHA256_PATTERN = re.compile(r'[0-9a-f]{64}')
TABLE_PATTERN = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]*\.json')
RESERVED_NAMES = {'CON', 'PRN', 'AUX', 'NUL'} | {
    f'{prefix}{number}' for prefix in ('COM', 'LPT') for number in range(1, 10)
}


class SnapshotError(ValueError):
    pass


def _is_link(info):
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, 'st_file_attributes', 0)
        & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0x400)
    )


def _checked_directory(value):
    directory = Path(os.path.abspath(value))
    for item in reversed((directory, *directory.parents)):
        info = item.lstat()
        if _is_link(info):
            raise SnapshotError(f'Symbolic links/reparse points are not allowed: {item}')
        if not stat.S_ISDIR(info.st_mode):
            raise SnapshotError(f'Not a directory: {item}')
    return directory


def _new_destination(value):
    destination = Path(os.path.abspath(value))
    _checked_directory(destination.parent)
    try:
        destination.lstat()
    except FileNotFoundError:
        return destination
    raise SnapshotError(f'Destination already exists and will not be replaced: {destination}')


def _read_regular(path):
    before = path.lstat()
    if _is_link(before) or not stat.S_ISREG(before.st_mode):
        raise SnapshotError(f'Expected a regular non-linked file: {path}')
    flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0)
    with os.fdopen(os.open(path, flags), 'rb') as stream:
        opened = os.fstat(stream.fileno())
        data = stream.read()
        finished = os.fstat(stream.fileno())
    after = path.lstat()
    identity = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
    # Windows path and handle stats can expose different creation-time precision.
    if (_is_link(after) or not stat.S_ISREG(opened.st_mode)
            or any(identity(info) != identity(before) for info in (opened, finished, after))
            or before.st_ctime_ns != after.st_ctime_ns
            or opened.st_ctime_ns != finished.st_ctime_ns
            or len(data) != before.st_size):
        raise SnapshotError(f'File changed while reading: {path}')
    return data


def _decode_json(data, name):
    def reject_constant(value):
        raise SnapshotError(f'Non-JSON numeric constant in {name}: {value}')

    def unique_keys(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise SnapshotError(f'Duplicate JSON object key in {name}: {key}')
            result[key] = value
        return result

    try:
        return json.loads(data.decode('utf-8'), parse_constant=reject_constant,
                          object_pairs_hook=unique_keys)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise SnapshotError(f'Invalid UTF-8 JSON in {name}: {error}') from error


def _table_name(name):
    if (not isinstance(name, str) or TABLE_PATTERN.fullmatch(name) is None
            or name.split('.', 1)[0].upper() in RESERVED_NAMES):
        raise SnapshotError(f'Unsafe or unsupported table filename: {name!r}')
    return name


def _require_tables(names):
    if len({name.casefold() for name in names}) != len(names):
        raise SnapshotError('Table filenames collide on a case-insensitive filesystem')
    missing = REQUIRED_TABLES - set(names)
    if missing:
        raise SnapshotError(f'Missing required tables: {sorted(missing)}')


def _source_tables(directory):
    tables = {}
    for entry in sorted(directory.iterdir()):
        if _is_link(entry.lstat()):
            raise SnapshotError(f'Symbolic links/reparse points are not allowed: {entry}')
        if not entry.name.endswith('.json') or entry.name.startswith(('.', '_')):
            continue
        name = _table_name(entry.name)
        data = _read_regular(entry)
        _decode_json(data, name)
        tables[name] = data
    _require_tables(tables)
    return tables


def _sha256(data):
    return hashlib.sha256(data).hexdigest()


def _manifest_bytes(tables):
    manifest = {'formatVersion': 1, 'files': [
        {'name': name, 'bytes': len(data), 'sha256': _sha256(data)}
        for name, data in sorted(tables.items())
    ]}
    return (json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode('utf-8')


def _manifest_entries(raw):
    manifest = _decode_json(raw, MANIFEST_NAME)
    if (not isinstance(manifest, dict) or set(manifest) != {'formatVersion', 'files'}
            or type(manifest['formatVersion']) is not int or manifest['formatVersion'] != 1
            or not isinstance(manifest['files'], list)):
        raise SnapshotError('Unsupported or malformed snapshot manifest')
    entries = {}
    for item in manifest['files']:
        if not isinstance(item, dict) or set(item) != {'name', 'bytes', 'sha256'}:
            raise SnapshotError('Malformed manifest file entry')
        name = _table_name(item['name'])
        if (name in entries or type(item['bytes']) is not int or item['bytes'] < 0
                or not isinstance(item['sha256'], str)
                or SHA256_PATTERN.fullmatch(item['sha256']) is None):
            raise SnapshotError(f'Invalid or duplicate manifest file entry: {name}')
        entries[name] = item
    _require_tables(entries)
    return entries


def _archive_names(directory):
    names = set()
    for entry in directory.iterdir():
        if _is_link(entry.lstat()):
            raise SnapshotError(f'Symbolic links/reparse points are not allowed: {entry}')
        names.add(entry.name)
    return names


def _validated_archive(value, expected_sha256):
    if not isinstance(expected_sha256, str) or SHA256_PATTERN.fullmatch(expected_sha256) is None:
        raise SnapshotError('An explicit lowercase 64-character manifest SHA256 is required')
    archive = _checked_directory(value)
    raw = _read_regular(archive / MANIFEST_NAME)
    if _sha256(raw) != expected_sha256:
        raise SnapshotError('Manifest SHA256 does not match the explicitly pinned value')
    entries = _manifest_entries(raw)
    expected_names = set(entries) | {MANIFEST_NAME}
    if _archive_names(archive) != expected_names:
        raise SnapshotError('Archive file set differs from the pinned manifest')
    tables = {}
    for name, item in entries.items():
        data = _read_regular(archive / name)
        if len(data) != item['bytes'] or _sha256(data) != item['sha256']:
            raise SnapshotError(f'Table size/SHA256 does not match the pinned manifest: {name}')
        _decode_json(data, name)
        tables[name] = data
    if (_archive_names(archive) != expected_names
            or _read_regular(archive / MANIFEST_NAME) != raw
            or any(_read_regular(archive / name) != data for name, data in tables.items())):
        raise SnapshotError('Archive changed during verification')
    return archive, tables


def _write_tables(directory, tables):
    for name, data in tables.items():
        with (directory / name).open('xb') as stream:
            stream.write(data)


def _rename_no_replace(source, target):
    if os.name == 'nt':
        os.rename(source, target)
        return
    # POSIX rename() can silently replace an existing empty directory.
    library = ctypes.CDLL(None, use_errno=True)
    if sys.platform.startswith('linux') and hasattr(library, 'renameat2'):
        rename = library.renameat2
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        result = rename(-100, os.fsencode(source), -100, os.fsencode(target), 1)
    elif sys.platform == 'darwin' and hasattr(library, 'renamex_np'):
        rename = library.renamex_np
        rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        result = rename(os.fsencode(source), os.fsencode(target), 4)
    else:
        raise SnapshotError('Atomic directory rename without replacement is unavailable on this platform')
    if result:
        error = ctypes.get_errno() or errno.EIO
        raise OSError(error, os.strerror(error), str(target))


def _inside(child, parent):
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def _receipt(operation, archive, digest, tables, target=None):
    result = {'operation': operation, 'archive': str(archive), 'manifestSha256': digest,
              'fileCount': len(tables), 'totalBytes': sum(map(len, tables.values())),
              'validationScope': 'JSON and snapshot integrity only; not Java domain validation'}
    if target is not None:
        result['target'] = str(target)
    return result


def create_snapshot(source, archive):
    source = _checked_directory(source)
    archive = _new_destination(archive)
    if _inside(archive, source):
        raise SnapshotError('Archive destination must be outside the source directory')
    tables = _source_tables(source)
    raw = _manifest_bytes(tables)
    digest = _sha256(raw)
    with tempfile.TemporaryDirectory(prefix=f'.{archive.name}.create-', dir=archive.parent) as temporary:
        staging = Path(temporary)
        _write_tables(staging, tables)
        with (staging / MANIFEST_NAME).open('xb') as stream:
            stream.write(raw)
        _validated_archive(staging, digest)
        if _source_tables(source) != tables:
            raise SnapshotError('Source tables changed while creating the snapshot')
        _rename_no_replace(staging, archive)
    return _receipt('create', archive, digest, tables)


def verify_snapshot(archive, manifest_sha256):
    archive, tables = _validated_archive(archive, manifest_sha256)
    return _receipt('verify', archive, manifest_sha256, tables)


def restore_snapshot(archive, manifest_sha256, target):
    target = _new_destination(target)
    archive, tables = _validated_archive(archive, manifest_sha256)
    if _inside(target, archive):
        raise SnapshotError('Restore destination must be outside the archive directory')
    with tempfile.TemporaryDirectory(prefix=f'.{target.name}.restore-', dir=target.parent) as temporary:
        staging = Path(temporary)
        _write_tables(staging, tables)
        if _source_tables(staging) != tables:
            raise SnapshotError('Restored table bytes differ from the verified snapshot')
        _rename_no_replace(staging, target)
    return _receipt('restore', archive, manifest_sha256, tables, target)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    create = commands.add_parser('create')
    create.add_argument('--source', type=Path, required=True)
    create.add_argument('--archive', type=Path, required=True)
    for name in ('verify', 'restore'):
        command = commands.add_parser(name)
        command.add_argument('--archive', type=Path, required=True)
        command.add_argument('--manifest-sha256', required=True)
        if name == 'restore':
            command.add_argument('--target', type=Path, required=True)
    arguments = parser.parse_args(argv)
    try:
        if arguments.command == 'create':
            result = create_snapshot(arguments.source, arguments.archive)
        elif arguments.command == 'verify':
            result = verify_snapshot(arguments.archive, arguments.manifest_sha256)
        else:
            result = restore_snapshot(arguments.archive, arguments.manifest_sha256, arguments.target)
    except (SnapshotError, OSError) as error:
        print(f'[config-snapshot] {error}', file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
