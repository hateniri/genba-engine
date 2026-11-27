"""Locate the current splash artwork declared by the viewer."""

import re


def current_release_artwork(app):
    source = app / 'v2' / 'release-info.js'
    pattern = r"""^\s*artwork:\s*new URL\(['"]\./splash/([\w.-]+\.png)['"],\s*import\.meta\.url\)\.href,"""
    matches = re.findall(pattern, source.read_text(encoding='utf-8'), re.MULTILINE)
    if len(matches) != 1:
        raise ValueError(f'{source}: expected one splash PNG reference')
    artwork = app / 'v2' / 'splash' / matches[0]
    if not artwork.is_file():
        raise ValueError(f'{source}: missing current artwork {artwork}')
    return artwork
