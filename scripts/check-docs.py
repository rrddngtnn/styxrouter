#!/usr/bin/env python3
"""Check local Markdown links and pinned release images from the repository root."""

import json
import re
import subprocess
import unicodedata
from functools import lru_cache
from html import unescape
from pathlib import Path
from urllib.parse import unquote, urlsplit


IMAGE = re.compile(r"ghcr\.io/[^/\s]+/styxrouter:(v\d+\.\d+\.\d+)\b")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
LINK = re.compile(r'(?<!\\)\]\(\s*|^ {0,3}\[[^\]]+\]:\s*')
DEST = re.compile(r'<([^>]+)>|((?:\\.|[^\s()\\]|\([^()]*\))+)')


def prose(lines):
    fence = None
    for number, line in enumerate(lines, 1):
        marker = FENCE.match(line)
        if fence:
            if marker and marker[1].startswith(fence) and not line[marker.end():].strip():
                fence = None
        elif marker:
            fence = marker[1]
        else:
            yield number, line


def slug(title):
    title = re.sub(r'</?[A-Za-z][\w-]*(?:\s[^>]*)?/?>|\]\([^)]*\)', '', title)
    title = re.sub(r'(?<!\w)(_+)(.+?)\1(?!\w)', r'\2', title)
    return ''.join('-' if c == ' ' else c for c in unescape(title).lower()
                   if c in ' -' or unicodedata.category(c)[0] in 'LMN'
                   or unicodedata.category(c) == 'Pc')


@lru_cache(None)
def anchors(path):
    used = set()
    previous = ''
    last = 0
    for number, line in prose(path.read_text(encoding='utf-8').splitlines()):
        heading = re.match(r'^ {0,3}#{1,6}\s+(.*)', line)
        if heading:
            title = re.sub(r'\s+#+$', '', heading[1].strip())
        elif previous and last == number - 1 and re.fullmatch(r' {0,3}(?:=+|-+)\s*', line):
            title = previous
        else:
            previous, last = line.strip(), number
            continue
        previous = ''
        base = candidate = slug(title)
        suffix = 0
        while candidate in used:
            suffix += 1
            candidate = f'{base}-{suffix}'
        used.add(candidate)
    return used


def links(line):
    line = re.sub(r'(`+).*?\1', 'CODE', line)
    for start in LINK.finditer(line):
        dest = DEST.match(line, start.end())
        if dest and ('[' in start[0] or '[' in line[:start.start()]):
            yield unescape(re.sub(r'\\([()])', r'\1', dest[1] or dest[2]))


def check(path, version):
    lines = path.read_text(encoding='utf-8').splitlines()
    if path.parts[0] == 'docs' or path.name in {'README.md', 'DOCKER.md'}:
        # Docker commands are often fenced, so check tags before filtering code.
        for number, line in enumerate(lines, 1):
            for tag in IMAGE.findall(line):
                if tag != version:
                    yield number, f'image tag {tag} differs from {version}'
    for number, line in prose(lines):
        for link in links(line):
            if link.startswith('/') or re.match(r'^[\w+.-]+:', link):
                continue
            url = urlsplit(link)
            target = (path.parent / unquote(url.path) if url.path else path).resolve()
            if not target.is_relative_to(Path.cwd()) or not target.exists():
                yield number, f'missing target: {link}'
            elif url.fragment and target.suffix.lower() == '.md' and target.is_file():
                if unquote(url.fragment) not in anchors(target):
                    yield number, f'missing heading: {link}'


def main():
    version = 'v' + json.loads(Path('package.json').read_text(encoding='utf-8'))['version']
    files = subprocess.check_output([
        'git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard',
        '--', ':(top,glob)*.md', ':(top,glob)docs/**/*.md',
    ]).decode().split('\0')
    failed = False
    for name in sorted(filter(None, files)):
        path = Path(name)
        if path.is_file():
            for number, message in check(path, version):
                print(f'{path}:{number}: {message}')
                failed = True
    return int(failed)


if __name__ == '__main__':
    raise SystemExit(main())
