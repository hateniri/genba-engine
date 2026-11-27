#!/usr/bin/env python3
"""Assemble the static portal from the viewer and its default dataset."""

import argparse
from html.parser import HTMLParser
from pathlib import Path
from shutil import copyfile, copytree, rmtree
from tempfile import TemporaryDirectory, gettempdir
from urllib.parse import unquote, urlsplit
import subprocess
import sys


if __package__:
    from .release_artwork import current_release_artwork
else:
    from release_artwork import current_release_artwork


ROOT = Path(__file__).resolve().parents[1]
FILES = {
    "index.html": "v2.html",
    "style.css": "style.css",
    "v2.css": "v2.css",
    "notes.js": "notes.js",
}
PUBLIC_FILES = {name: source for name, source in FILES.items() if not name.startswith("data/")}
OUTPUT_MARKER = ".genba-portal-build"


def check_output(output):
    if not output.exists():
        return
    if not output.is_dir():
        raise ValueError(f"Output is not a directory: {output}")
    marker = output / OUTPUT_MARKER
    temp = Path(gettempdir()).resolve()
    if (any(output.iterdir()) and not (marker.is_file() and not marker.is_symlink())
            and not (output != temp and output.is_relative_to(temp))):
        raise ValueError(f"Refusing to replace an unmarked, nonempty directory: {output}")


class PortalReferences(HTMLParser):
    def __init__(self, package):
        super().__init__()
        self.package = package

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        # The viewer hides these server-only navigation links in static mode.
        if tag == "a" and (attrs.get("id"), attrs.get("href")) in {
            ("legacyLink", "/legacy/"), ("convertLink", "convert.html"),
        }:
            return
        for attribute in ("src", "href"):
            ref = urlsplit(attrs.get(attribute) or "")
            if ref.scheme or ref.netloc or not ref.path:
                continue
            target = (self.package / unquote(ref.path)).resolve()
            if self.package not in target.parents or not target.is_file():
                raise ValueError(f"index.html: missing packaged reference {attrs[attribute]!r}")


def main(argv=()):
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--public-tree", type=Path, help="Build from the sanitized public tree and its SDK sample")
    cli.add_argument("--output", type=Path)
    args = cli.parse_args(argv)
    public = args.public_tree.resolve() if args.public_tree else ROOT
    app = (public or ROOT) / "app"
    artwork = current_release_artwork(app)
    target = args.output or ROOT / "portal-package"
    output = target.resolve()
    source = (public or ROOT).resolve()
    if target.is_symlink() or source.is_relative_to(output) or output.is_relative_to(app):
        cli.error(f"Output overlaps source or is a symlink: {target}")
    if args.output:
        check_output(output)

    def ignore_old_artwork(path, names):
        return set(names) - {artwork.name} if Path(path) == artwork.parent else ()

    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="portal-package-", dir=output.parent) as staging:
        package = Path(staging) / "package"
        (package / "data").mkdir(parents=True)
        for dest, source in (PUBLIC_FILES if public else FILES).items():
            copyfile(app / source, package / dest)
        if public:
            copyfile(public / "sdk/fixtures/projected.copc.laz", package / "data/sample.copc.laz")
            subprocess.run([sys.executable, str(public / "sdk/make-sample.py"), str(package / "data/sample.gep")],
                           check=True)
            for name in ("LICENSE", "LICENSE-DOCS.md", "THIRD-PARTY-NOTICES.md"):
                copyfile(public / name, package / name)
        for directory in ("v2", "vendor"):
            copytree(app / directory, package / directory, copy_function=copyfile, ignore=ignore_old_artwork)

        parser = PortalReferences(package)
        parser.feed((package / "index.html").read_text(encoding="utf-8"))
        parser.close()

        (package / OUTPUT_MARKER).write_text("Genba Engine static portal\n", encoding="utf-8")
        if args.output:
            check_output(output)
        if output.exists():
            rmtree(output)
        package.rename(output)
    print(f"Built and checked {output}")


if __name__ == "__main__":
    main(sys.argv[1:])
