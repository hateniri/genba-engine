"""ZIP package format shared by the server and offline CLI. Requires Python 3.11+."""
from copy import copy
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from hashlib import sha256
import io
import json
import os
import shutil
from pathlib import Path
import re
import secrets
import stat
from threading import Lock
import struct
from tempfile import TemporaryDirectory, mkstemp
import zipfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

PRODUCT_VERSION = '1.0.0'
PACKAGE_FORMAT = 'genba-package'
PACKAGE_FORMATS = (PACKAGE_FORMAT, 'lrtk-package')
FORMAT_VERSION = 1
EXTENSION = 'zip'
PACKAGE_ID = re.compile(r'[0-9]{8}-[0-9]{6}-[a-f0-9]{12}\Z')
MANIFEST = 'manifest.json'
DIGEST = 'manifest.sha256'
CONTROL = {MANIFEST, DIGEST}
COPC = 'data/pointcloud.copc.laz'
DESIGN = 'design/design.xml'
ANNOTATIONS = 'annotations/annotations.json'
SOURCE_SUFFIXES = {'.las', '.laz', '.ply', '.e57'}
CHUNK = 1024 * 1024
JSON_LIMIT = 64 * CHUNK
RESULT_LIMIT = 128 * CHUNK
_output_mode = None
_mode_lock = Lock()


def output_mode():
    global _output_mode
    with _mode_lock:
        if _output_mode is None:
            try:
                status = Path('/proc/self/status').read_bytes()
                mask = re.search(rb'^Umask:\s*([0-7]{4})$', status, re.M)
            except OSError:
                mask = None
            if mask:
                umask = int(mask[1], 8)
            else:
                umask = os.umask(0o777)
                os.umask(umask)
            _output_mode = 0o644 & ~umask
        return _output_mode

HEX = re.compile(r'[a-fA-F0-9]{64}\Z')


class PackageError(ValueError):
    pass


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False).encode('utf-8')


def utc_now():
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


def new_id():
    return datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S-') + secrets.token_hex(6)


def safe_path(name):
    if (not isinstance(name, str) or any(part in ('', '.', '..') or ':' in part or part.endswith((' ', '.'))
                                        for part in name.split('/')) or '\\' in name
            or any(ord(c) < 32 or ord(c) == 127 for c in name)):
        raise PackageError('パッケージのファイル名が無効です。')
    return name


def chunks(stream):
    while block := stream.read(CHUNK):
        yield block


def digest_stream(stream):
    digest = sha256()
    for block in chunks(stream):
        digest.update(block)
    return digest.hexdigest()


def read_small(archive, name, limit=JSON_LIMIT):
    if archive.getinfo(name).file_size > limit:
        raise PackageError(f'{name} が読み取り上限を超えています。')
    return archive.read(name)


def read_manifest(archive):
    entries = {}
    directories = set()
    for info in archive.infolist():
        name = safe_path(info.filename.removesuffix('/') if info.is_dir() else info.filename)
        if name in entries or name in directories or info.flag_bits & 1 or stat.S_ISLNK(info.external_attr >> 16):
            raise PackageError(f'ZIP エントリが無効です（{name}）。')
        if info.is_dir():
            directories.add(name)
        else:
            entries[name] = info
    for name in entries.keys() | directories:
        parts = name.split('/')
        if any('/'.join(parts[:i]) in entries for i in range(1, len(parts))):
            raise PackageError(f'ZIP 内のファイルとディレクトリが衝突しています（{name}）。')
    if MANIFEST not in entries:
        raise PackageError('manifest.json がありません。')
    raw = read_small(archive, MANIFEST)
    if DIGEST in entries:
        expected = read_small(archive, DIGEST, 128).decode('ascii').strip()
        if not HEX.fullmatch(expected) or sha256(raw).hexdigest() != expected.lower():
            raise PackageError('manifest.json の SHA-256 が一致しません。')
    manifest = json.loads(raw, parse_constant=reject_constant)
    if (not isinstance(manifest, dict) or manifest.get('format') not in PACKAGE_FORMATS
            or type(manifest.get('formatVersion')) is not int or manifest['formatVersion'] < 1
            or not isinstance(manifest.get('packageId'), str) or not manifest['packageId']
            or not isinstance(manifest.get('dataset'), dict) or not isinstance(manifest.get('files'), list)):
        raise PackageError('manifest.json の形式が無効です。')
    files = {}
    for record in manifest['files']:
        if not isinstance(record, dict):
            raise PackageError('manifest のファイル一覧が無効です。')
        path = safe_path(record.get('path'))
        digest = record.get('sha256')
        if (path in CONTROL or path in files or path not in entries or type(record.get('size')) is not int
                or record['size'] != entries[path].file_size or not isinstance(digest, str) or not HEX.fullmatch(digest)):
            raise PackageError(f'manifest のファイル情報が無効です（{path}）。')
        files[path] = record
    if files.get(COPC, {}).get('role') != 'pointcloud' or entries[COPC].compress_type != ZIP_STORED:
        raise PackageError('無圧縮の COPC エントリがありません。')
    return manifest, files, entries


def reject_constant(value):
    raise PackageError(f'manifest の JSON に無効な数値があります（{value}）。')


def readable_compression(method):
    return method in (ZIP_STORED, ZIP_DEFLATED, zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA,
                      getattr(zipfile, 'ZIP_ZSTANDARD', -1))


def verify(path, *, details=None):
    with ZipFile(path) as archive:
        manifest, files, entries = read_manifest(archive)
        crc_only, unsupported = [], []
        for name, entry in entries.items():
            if name in CONTROL:
                continue
            if not readable_compression(entry.compress_type):
                # Read all stored bytes to check the archive spans, even when no decoder is available.
                compressed_digest(archive, entry)
                unsupported.append(name)
                continue
            with archive.open(entry) as stream:
                actual = digest_stream(stream)
            if name not in files:
                crc_only.append(name)
            elif actual != files[name]['sha256'].lower():
                raise PackageError(f'SHA-256 が一致しません（{name}）。')
        if details is not None:
            details.update(manifestVerified=DIGEST in entries, crcOnly=crc_only, unsupportedCompression=unsupported)
        return manifest


def compressed_chunks(archive, info):
    stream = archive.fp
    stream.seek(info.header_offset)
    header = stream.read(30)
    if len(header) != 30 or header[:4] != b'PK\x03\x04':
        raise PackageError(f'ZIP のローカルヘッダーが無効です（{info.filename}）。')
    flags, method = struct.unpack_from('<HH', header, 6)
    name_size, extra_size = struct.unpack_from('<HH', header, 26)
    name = stream.read(name_size)
    encoding = 'utf-8' if flags & 0x800 else 'cp437'
    if flags & 1 or method != info.compress_type or name.decode(encoding) != info.orig_filename:
        raise PackageError(f'ZIP のローカルヘッダーが目録と一致しません（{info.filename}）。')
    stream.seek(extra_size, 1)
    end = stream.tell() + info.compress_size
    if end > archive.start_dir or end > info._end_offset:
        raise PackageError(f'ZIP のエントリが重なっています（{info.filename}）。')
    remaining = info.compress_size
    while remaining:
        block = stream.read(min(CHUNK, remaining))
        if not block:
            raise PackageError(f'ZIP の圧縮エントリが途切れています（{info.filename}）。')
        remaining -= len(block)
        yield block


def compressed_digest(archive, info):
    digest = sha256()
    for block in compressed_chunks(archive, info):
        digest.update(block)
    return digest.hexdigest()


def copy_compressed_entry(source, info, target, date_time):
    # ZipFile.open does not accept opaque methods. Use its central-directory writer
    # with a new local header and the original compressed bytes and CRC.
    entry = copy(info)
    entry.date_time = date_time
    entry.flag_bits &= ~8
    fields, offset = [], 0
    while offset + 4 <= len(entry.extra):
        field, size = struct.unpack_from('<HH', entry.extra, offset)
        end = offset + 4 + size
        if end > len(entry.extra):
            raise PackageError(f'ZIP の拡張フィールドが無効です（{entry.filename}）。')
        if field != 1:
            fields.append(entry.extra[offset:end])
        offset = end
    if offset != len(entry.extra):
        raise PackageError(f'ZIP の拡張フィールドが無効です（{entry.filename}）。')
    entry.extra = b''.join(fields)
    target.fp.seek(target.start_dir)
    entry.header_offset = target.fp.tell()
    target.fp.write(entry.FileHeader(zip64=True))
    digest = sha256()
    for block in compressed_chunks(source, info):
        target.fp.write(block)
        digest.update(block)
    target.start_dir = target.fp.tell()
    target.filelist.append(entry)
    target.NameToInfo[entry.filename] = entry
    return digest.hexdigest()


def add_zip64_end(stream):
    """zipfile uses ZIP64 local fields on demand, but omits its end records for small archives."""
    stream.seek(-22, 2)
    end_offset = stream.tell()
    end = stream.read(22)
    sig, disk, cd_disk, local_count, count, size, offset, comment = struct.unpack('<4s4H2IH', end)
    stream.seek(end_offset - 20)
    if stream.read(4) == b'PK\x06\x07':
        return
    if sig != b'PK\x05\x06' or disk or cd_disk or comment:
        raise PackageError('ZIP の終了レコードが無効です。')
    stream.seek(end_offset)
    stream.write(struct.pack('<4sQ2H2I4Q', b'PK\x06\x06', 44, 45, 45, 0, 0,
                             local_count, count, size, offset))
    stream.write(struct.pack('<4sIQI', b'PK\x06\x07', 0, end_offset, 1))
    stream.write(struct.pack('<4s4H2IH', sig, 0, 0, 65535, 65535, 0xffffffff, 0xffffffff, 0))


@contextmanager
def open_payload(value, archive):
    if isinstance(value, bytes):
        with io.BytesIO(value) as stream:
            yield stream
    elif isinstance(value, ZipInfo):
        with archive.open(value) as stream:
            yield stream
    else:
        with value.open('rb') as stream:
            yield stream


@dataclass(frozen=True)
class ResultInput:
    result: dict
    reference: dict | None = None
    job_id: str | None = None


def result_identity(record):
    kind, computed = record.get('kind'), record.get('computedAt')
    if not isinstance(kind, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', kind):
        raise PackageError('結果の種類が無効です。')
    try:
        instant = datetime.fromisoformat(computed.replace('Z', '+00:00'))
        if instant.tzinfo is None:
            raise ValueError()
    except (ValueError, AttributeError) as exc:
        raise PackageError('結果の計算日時が無効です。') from exc
    return kind, instant.astimezone(timezone.utc)


def result_entries(results, existing):
    payloads, references = {}, list(existing)
    identities, names = set(), set()
    for reference in references:
        try:
            name = resolve_result_reference(reference)
            identity = result_identity(reference)
        except PackageError:
            continue
        names.add(name)
        identities.add(identity)
    for item in results:
        if not isinstance(item, ResultInput):
            item = ResultInput(item)
        result = item.result
        if not isinstance(result, dict) or type(result.get('version')) is not int or result['version'] < 1:
            raise PackageError('結果オブジェクトまたは版が無効です。')
        kind, instant = identity = result_identity(result)
        name = instant.strftime('%Y%m%dT%H%M%S.%fZ') + '-' + kind + '.json'
        if identity in identities or name in names:
            raise PackageError(f'同じ種類と計算日時の結果が複数あります（{kind}）。')
        identities.add(identity)
        names.add(name)
        raw = json.dumps(result, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()
        if len(raw) > RESULT_LIMIT:
            raise PackageError(f'結果が読み取り上限（{RESULT_LIMIT} B）を超えています（{kind}）。')
        payloads['results/' + name] = ('result', raw)
        reference = dict(item.reference or {}, kind=kind, version=result['version'],
                         computedAt=result['computedAt'], fileName=name)
        if reference.get('confirmation') is None and isinstance(result.get('confirmation'), dict):
            reference['confirmation'] = result['confirmation']
        references.append(reference)
    return payloads, references


def read_las_metadata(path):
    with path.open('rb') as stream:
        header = stream.read(375)
        if len(header) < 227 or header[:4] != b'LASF':
            raise PackageError('COPC の LAS ヘッダーが無効です。')
        header_size, point_offset, vlrs = struct.unpack_from('<HII', header, 94)
        count = struct.unpack_from('<I', header, 107)[0]
        if header_size >= 375 and len(header) >= 375:
            count = struct.unpack_from('<Q', header, 247)[0] or count
        extents = struct.unpack_from('<6d', header, 179)
        stream.seek(header_size)
        wkt = None
        copc = False
        for _ in range(vlrs):
            if stream.tell() + 54 > point_offset:
                break
            vlr = stream.read(54)
            if len(vlr) != 54:
                break
            user, record, size = struct.unpack_from('<16sHH', vlr, 2)
            if stream.tell() + size > point_offset:
                break
            user = user.rstrip(b'\0')
            if user == b'copc' and record == 1 and size == 160:
                copc = True
            if user == b'LASF_Projection' and record == 2112:
                wkt = stream.read(size).rstrip(b'\0').decode('utf-8', 'replace')
            else:
                stream.seek(size, 1)
    if not copc:
        raise PackageError('点群に COPC の VLR がありません。')
    return count, {'min': list(extents[1::2]), 'max': list(extents[::2])}, wkt


def find_dataset_source(folder, meta, cloud=None):
    source_name = meta.get('source_file')
    roots = [folder]
    retained = folder / 'src'
    if retained.is_dir() and not retained.is_symlink():
        roots.append(retained)
    if isinstance(source_name, str) and Path(source_name).name == source_name:
        for root in roots:
            path = root / source_name
            if (path.is_file() and not path.is_symlink() and path.suffix.lower() in SOURCE_SUFFIXES
                    and not path.name.lower().endswith('.copc.laz') and path != cloud):
                return path
    candidates = [p for root in roots for p in root.iterdir()
                  if p.is_file() and not p.is_symlink() and p.suffix.lower() in SOURCE_SUFFIXES
                  and not p.name.lower().endswith(('.copc.laz', '.normalized.las'))]
    return candidates[0] if len(candidates) == 1 else None


def dataset_payload(folder, cloud=None, source=None, converted_meta=None):
    folder = Path(folder)
    meta_path = folder / 'meta.json'
    meta = json.loads(meta_path.read_bytes()) if meta_path.is_file() else {}
    if not isinstance(meta, dict):
        raise PackageError('meta.json が無効です。')
    if converted_meta is not None:
        meta = {**meta, **converted_meta}
    if cloud is None:
        name = meta.get('copc_file')
        if name:
            safe_path(name)
            if '/' in name:
                raise PackageError('copc_file が無効です。')
            cloud = folder / name
        else:
            candidates = list(folder.glob('*.copc.laz'))
            cloud = candidates[0] if len(candidates) == 1 else None
    if cloud is None or not cloud.is_file() or cloud.is_symlink():
        raise PackageError('変換済みの COPC がありません。converter.py で変換してください。')
    point_count, bounds, wkt = read_las_metadata(cloud)
    info = cloud.stat()
    identifier = meta.get('id')
    identifier = identifier if isinstance(identifier, str) and HEX.fullmatch(identifier) else None
    dataset = dict(id=identifier, idSource='conversion' if identifier else 'copc-sha256',
                   name=meta.get('source_file') or cloud.name,
                   revision=f'"{info.st_size:x}-{info.st_mtime_ns:x}"',
                   pointCount=point_count, bounds=bounds,
                   coordinates=dict(wkt=wkt or meta.get('wkt'), epsg=meta.get('epsg'),
                                    height=meta.get('height_datum'), unit=meta.get('linear_unit')))
    payloads = {COPC: ('pointcloud', cloud)}
    source_name = meta.get('source_file')
    if source is None:
        source = find_dataset_source(folder, meta, cloud)
    if source is not None:
        if not source.is_file() or source.suffix.lower() not in SOURCE_SUFFIXES:
            raise PackageError('元の点群ファイルの形式が無効です。')
        payloads['data/source' + source.suffix.lower()] = ('source', source)
    for name in ('meta.json', 'trajectory.json', 'traj.csv', 'photos.json', 'mesh.json', 'mesh.bin'):
        path = folder / name
        if path.is_file() and not path.is_symlink():
            payloads['companions/' + name] = ('companion', path)
    if converted_meta is not None:
        payloads['companions/meta.json'] = ('companion', json_bytes(meta))
    photos = folder / 'photos'
    if photos.is_dir() and not photos.is_symlink():
        for path in sorted(photos.iterdir()):
            if path.is_file() and not path.is_symlink():
                payloads['annotations/photos/' + path.name] = ('photo', path)
    result = {}
    manifest_path = folder / MANIFEST
    if manifest_path.is_file() and not manifest_path.is_symlink():
        inherited = json.loads(manifest_path.read_bytes())
        if not isinstance(inherited, dict):
            raise PackageError('データセットの manifest が無効です。')
        result.update(inherited)
    provenance = dict(result.get('provenance') or {})
    provenance.setdefault('sourceFile', source.name if source else source_name)
    provenance.setdefault('acquisition', meta.get('acquisition', '不明'))
    history = list(provenance.get('history') or [])
    if not history and 'convert_revision' in meta:
        history.append(dict(kind='conversion', revision=meta['convert_revision']))
    provenance['history'] = history
    inherited_dataset = result.get('dataset') or {}
    dataset['coordinates'] = {**(inherited_dataset.get('coordinates') or {}), **dataset['coordinates']}
    return {**result, 'dataset': {**inherited_dataset, **dataset}, 'provenance': provenance, 'results': []}, payloads


def inherit_folder_results(folder, payloads, issues):
    folder = Path(folder)
    manifest_path = folder / MANIFEST
    if not manifest_path.is_file() or manifest_path.is_symlink():
        return []
    original = json.loads(manifest_path.read_bytes(), parse_constant=reject_constant)
    references = []
    results = original.get('results', [])
    if not isinstance(results, list):
        issues.append('manifest の結果一覧が無効です。')
        return references
    results_dir = folder / 'results'
    for index, reference in enumerate(results, 1):
        try:
            name = resolve_result_reference(reference)
            path = results_dir / name
            target = 'results/' + name
            if results_dir.is_symlink() or path.is_symlink() or not path.is_file():
                raise PackageError(f'結果ファイルがありません（{name}）。')
            if path.stat().st_size > RESULT_LIMIT:
                raise PackageError(f'結果が読み取り上限を超えています（{name}）。')
            raw = path.read_bytes()
            result = json.loads(raw, parse_constant=reject_constant)
            if not isinstance(result, dict) or any(key not in reference or result.get(key) != reference[key]
                                                   for key in ('kind', 'version', 'computedAt')):
                raise PackageError(f'結果参照とファイルの内容が一致しません（{name}）。')
            if target in payloads:
                raise PackageError(f'結果ファイル名が重複しています（{name}）。')
        except (OSError, ValueError, TypeError) as error:
            issues.append(f'結果 {index}: {error}')
            continue
        references.append(reference)
        payloads[target] = ('result', raw)
    return references


def create_package(output, *, folder=None, cloud=None, source=None, design=None,
                   annotations=None, results=None, from_package=None, package_id=None, converted_meta=None, inherited_result_issues=None):
    output = Path(output)
    if os.path.lexists(output):
        raise PackageError('出力ファイルが既に存在します。')
    if bool(folder) == bool(from_package):
        raise PackageError('基のデータセットまたはパッケージを一つ指定してください。')
    with ExitStack() as stack:
        archive = None
        old_files = {}
        if from_package:
            archive = stack.enter_context(ZipFile(from_package))
            manifest, old_files, entries = read_manifest(archive)
            payloads = {path: (old_files.get(path, {}).get('role', 'unknown'), info)
                        for path, info in entries.items() if path not in CONTROL}
        else:
            manifest, payloads = dataset_payload(folder, cloud, source, converted_meta)
            if inherited_result_issues is not None:
                manifest['results'] = inherit_folder_results(folder, payloads, inherited_result_issues)
        if design is not None:
            payloads = {path: item for path, item in payloads.items()
                        if item[0] != 'design-cache' and path != 'design/design-tin.json'
                        and not (path.startswith('design/surfaces/') and path.endswith('.bin'))}
            payloads[DESIGN] = ('design', design)
        if annotations is not None:
            payloads[ANNOTATIONS] = ('annotations', annotations)
        if results is not None:
            additions, references = result_entries(results, manifest.get('results') or [])
            if payloads.keys() & additions.keys():
                raise PackageError('新しい結果のファイル名が既存エントリと衝突しています。')
            payloads.update(additions)
            manifest['results'] = references
        identifier = package_id or new_id()
        created = utc_now()
        provenance = dict(manifest.get('provenance') or {})
        history = list(provenance.get('history') or [])
        if results:
            history.extend(dict(kind='job', jobId=item.job_id) for item in results
                           if isinstance(item, ResultInput) and item.job_id)
        provenance['history'] = [*history, dict(kind='package', packageId=identifier, createdAt=created)]
        manifest = {**manifest, 'format': PACKAGE_FORMAT, 'formatVersion': manifest.get('formatVersion', FORMAT_VERSION)
                    if from_package else FORMAT_VERSION, 'packageId': identifier, 'createdAt': created,
                    'createdBy': {**(manifest.get('createdBy') or {}), 'name': 'Genba Engine', 'version': PRODUCT_VERSION},
                    'provenance': provenance}
        date_time = datetime.fromisoformat(created).timetuple()[:6]
        needed = len(json_bytes(manifest)) + 64 * 1024
        for path, (role, payload) in payloads.items():
            size = (payload.compress_size if isinstance(payload, ZipInfo) and payload.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                    else payload.file_size if isinstance(payload, ZipInfo)
                    else len(payload) if isinstance(payload, bytes) else payload.stat().st_size)
            needed += size + len(path.encode()) * 2 + 1024
            if role == 'result':
                needed += size // 1000 + 64
        if shutil.disk_usage(output.parent).free < needed:
            raise PackageError(f'パッケージの作成に必要な空き容量がありません（見積もり {needed} B）。')
        fd, filename = mkstemp(dir=output.parent, suffix='.tmp')
        temporary = Path(filename)
        stack.callback(temporary.unlink, missing_ok=True)
        opaque = {}
        with os.fdopen(fd, 'w+b') as stream:
            with ZipFile(stream, 'w', compression=ZIP_STORED, allowZip64=True) as writer:
                records = []
                if archive:
                    for directory in archive.infolist():
                        if directory.is_dir():
                            entry = ZipInfo(directory.filename, date_time)
                            entry.external_attr = directory.external_attr
                            writer.writestr(entry, b'')
                for path, (role, payload) in payloads.items():
                    safe_path(path)
                    old = old_files.get(path)
                    if isinstance(payload, ZipInfo) and payload.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
                        opaque[path] = copy_compressed_entry(archive, payload, writer, date_time)
                        if old:
                            records.append(old)
                        continue
                    digest = sha256()
                    size = 0
                    entry = ZipInfo(path, date_time)
                    entry.compress_type = ZIP_DEFLATED if role == 'result' else ZIP_STORED
                    with open_payload(payload, archive) as src, writer.open(entry, 'w', force_zip64=True) as out:
                        for block in chunks(src):
                            out.write(block)
                            digest.update(block)
                            size += len(block)
                    checksum = digest.hexdigest()
                    inherited = isinstance(payload, ZipInfo)
                    if old and inherited and checksum != old['sha256'].lower():
                        raise PackageError(f'元の SHA-256 が一致しません（{path}）。')
                    if old or not inherited:
                        records.append({**(old or {}), 'path': path, 'role': role, 'size': size, 'sha256': checksum})
                    if path == COPC and not manifest['dataset'].get('id'):
                        manifest['dataset']['id'] = checksum
                manifest['files'] = records
                raw = json_bytes(manifest)
                for path, data in ((MANIFEST, raw), (DIGEST, sha256(raw).hexdigest().encode('ascii'))):
                    with writer.open(ZipInfo(path, date_time), 'w', force_zip64=True) as out:
                        out.write(data)
            add_zip64_end(stream)
        if verify(temporary) != manifest:
            raise PackageError('manifest の往復検証に失敗しました。')
        if opaque:
            with ZipFile(temporary) as written:
                for name, digest in opaque.items():
                    if compressed_digest(written, written.getinfo(name)) != digest:
                        raise PackageError(f'圧縮データの往復検証に失敗しました（{name}）。')
        mode = output_mode()
        temporary.chmod(mode)
        try:
            fd = os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
        except FileExistsError as exc:
            raise PackageError('出力ファイルが既に存在します。') from exc
        os.close(fd)
        try:
            os.replace(temporary, output)
        except OSError:
            output.unlink(missing_ok=True)
            raise
    return manifest


def resolve_result_reference(reference):
    if not isinstance(reference, dict):
        raise PackageError('結果の参照が無効です。')
    name = safe_path(reference.get('fileName'))
    if '/' in name or not name.endswith('.json'):
        raise PackageError('結果ファイル名が無効です。')
    return name


def restore_copc_revision(cloud, revision):
    info = cloud.stat()
    match = re.fullmatch(r'"([0-9a-f]+)-([0-9a-f]+)"', revision) if isinstance(revision, str) else None
    reason = None
    if not match:
        reason = 'manifest の版がサイズと更新時刻の形式ではありません。'
    elif int(match[1], 16) != info.st_size:
        reason = 'manifest の版と COPC のサイズが一致しません。'
    else:
        try:
            os.utime(cloud, ns=(info.st_atime_ns, int(match[2], 16)))
        except (OSError, OverflowError, ValueError):
            reason = 'COPC の更新時刻を設定できませんでした。'
        info = cloud.stat()
        if reason is None and info.st_mtime_ns != int(match[2], 16):
            reason = 'ファイルシステムが更新時刻の精度を保持できません。'
    return dict(restored=reason is None, etag=f'"{info.st_size:x}-{info.st_mtime_ns:x}"', reason=reason)


def extract_package(path, output, as_dataset=False, *, details=None):
    output = Path(output)
    if output.exists():
        raise PackageError('展開先が既に存在します。')
    omitted = []
    with ZipFile(path) as archive, TemporaryDirectory(dir=output.parent) as directory:
        manifest, files, entries = read_manifest(archive)
        stage = Path(directory) / 'dataset'
        stage.mkdir()
        for name in entries:
            record = files.get(name, {})
            role = record.get('role')
            target = name
            if as_dataset:
                if name == COPC:
                    target = 'pointcloud.copc.laz'
                elif name in CONTROL:
                    continue
                elif role == 'design' and name == DESIGN:
                    target = 'design.xml'
                elif role == 'annotations' and name == ANNOTATIONS:
                    target = 'annotations.json'
                elif role == 'photo' and name.startswith('annotations/photos/'):
                    target = name.removeprefix('annotations/')
                elif role == 'companion' and name.startswith('companions/'):
                    target = name.removeprefix('companions/')
                    if target == 'meta.json':
                        continue
                elif role == 'source' and name.startswith('data/source.'):
                    source_name = manifest.get('provenance', {}).get('sourceFile')
                    if not isinstance(source_name, str) or '/' in source_name or '\\' in source_name or source_name in {'.', '..'}:
                        source_name = Path(name).name
                    target = 'src/' + source_name
                elif role != 'result' or not name.startswith('results/'):
                    omitted.append(name)
                    continue
            if not readable_compression(entries[name].compress_type):
                if as_dataset:
                    omitted.append(name)
                    continue
                raise PackageError(f'ZIP の圧縮方式に対応していません（{name}）。')
            dest = stage / safe_path(target)
            dest.parent.mkdir(parents=True, exist_ok=True)
            digest = sha256()
            with archive.open(name) as src, dest.open('xb') as out:
                for block in chunks(src):
                    digest.update(block)
                    out.write(block)
            if record and digest.hexdigest() != record['sha256'].lower():
                raise PackageError(f'SHA-256 が一致しません（{name}）。')
        if as_dataset:
            dataset = manifest['dataset']
            meta_name = 'companions/meta.json'
            meta = {}
            if meta_name in files:
                raw = read_small(archive, meta_name)
                if sha256(raw).hexdigest() != files[meta_name]['sha256'].lower():
                    raise PackageError('meta.json の SHA-256 が一致しません。')
                meta = json.loads(raw)
                if not isinstance(meta, dict):
                    raise PackageError('meta.json は JSON オブジェクトで指定してください。')
            coords = dataset.get('coordinates') or {}
            meta.update(copc_file='pointcloud.copc.laz', output_points=dataset.get('pointCount'),
                        source_file=meta.get('source_file') or dataset.get('name'),
                        bbox_original=dataset.get('bounds'))
            for key, value in (('epsg', coords.get('epsg')), ('linear_unit', coords.get('unit'))):
                if value is not None:
                    meta[key] = value
            meta.pop('packageCopcSnapshot', None)
            revision = restore_copc_revision(stage / meta['copc_file'], dataset.get('revision'))
            if details is not None:
                details['copcRevision'] = revision
            (stage / 'meta.json').write_bytes(json_bytes(meta))
            (stage / MANIFEST).write_bytes(json_bytes(manifest))
        stage.rename(output)
    return omitted
