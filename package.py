#!/usr/bin/env python3
"""Create, extract, inspect and verify viewer ZIP packages. Requires Python 3.11+."""
import argparse
import json
from pathlib import Path
import sys
from zipfile import BadZipFile, ZipFile

from package_format import PackageError, create_package, extract_package, read_manifest, verify


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    create = commands.add_parser('create')
    create.add_argument('directory', type=Path, nargs='?')
    create.add_argument('-o', '--output', type=Path, help='output path (default: package.gep)')
    create.add_argument('--from-package', type=Path)
    create.add_argument('--source', type=Path)
    create.add_argument('--design', type=Path)
    create.add_argument('--result', type=Path, action='append')
    create.add_argument('--annotations', type=Path)
    extract = commands.add_parser('extract')
    extract.add_argument('package', type=Path)
    extract.add_argument('-o', '--output', type=Path, required=True)
    extract.add_argument('--dataset', action='store_true')
    for name in ('manifest', 'verify'):
        commands.add_parser(name).add_argument('package', type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == 'create':
            if args.output is None:
                args.output = Path('package.gep')
                if args.output.exists() or args.output.is_symlink():
                    raise PackageError('package.gep は既にあります。--output で保存先を指定してください。')
            if args.from_package and args.source:
                raise PackageError('--from-package では元の点群原本を引き継ぎます。')
            results = [json.loads(path.read_bytes()) for path in args.result] if args.result else None
            issues = []
            manifest = create_package(args.output, folder=args.directory, from_package=args.from_package,
                                      source=args.source, design=args.design, annotations=args.annotations, results=results,
                                      inherited_result_issues=issues)
            value = dict(ok=True, packageId=manifest['packageId'], output=str(args.output), bytes=args.output.stat().st_size)
            if args.directory:
                value.update(omittedResultCount=len(issues), omittedResults=issues)
        elif args.command == 'extract':
            details = {}
            omitted = extract_package(args.package, args.output, as_dataset=args.dataset, details=details)
            value = dict(ok=True, output=str(args.output), omitted=omitted, **details)
        elif args.command == 'verify':
            details = {}
            manifest = verify(args.package, details=details)
            value = dict(ok=True, packageId=manifest['packageId'], **details)
        else:
            with ZipFile(args.package) as archive:
                value, _, _ = read_manifest(archive)
    except (OSError, ValueError, BadZipFile, KeyError, TypeError) as error:
        print(error, file=sys.stderr)
        return 1
    print(json.dumps(value, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
