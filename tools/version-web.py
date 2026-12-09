#!/usr/bin/env python3
"""Pone la versión (de manifest.json) en la web. Desde 2026-12-09 se instala desde la Chrome Web Store.

Uso, desde la carpeta rodillo-overlay:
    python3 tools/version-web.py
Cambia: docs/index.html (los <span data-v> y el JSON-LD) y docs/llms.txt.
"""
import json, os, re
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
version = json.load(open(os.path.join(ROOT, 'manifest.json'), encoding='utf-8'))['version']

def edit(rel, subs):
    p = os.path.join(ROOT, rel)
    s = open(p, encoding='utf-8').read()
    for pat, new in subs:
        s, n = re.subn(pat, new, s)
        if not n:
            raise SystemExit('No encuentro %r en %s' % (pat, rel))
    open(p, 'w', encoding='utf-8').write(s)

edit('docs/index.html', [
    (r'(<[^>]*data-v>)[^<]*(<)', r'\g<1>' + version + r'\2'),
    (r'("softwareVersion": ")[^"]*(")', r'\g<1>' + version + r'\2'),
])
edit('docs/llms.txt', [(r'Versión actual: [^.]+\.[^.]+\.[0-9]+', 'Versión actual: %s' % version)])
print('Web al día: versión %s' % version)
