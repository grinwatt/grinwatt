#!/usr/bin/env python3
"""Pone la versión (de manifest.json) y el tamaño de docs/grinwatt.zip en la web.

Uso, desde la carpeta rodillo-overlay y después de copiar el zip nuevo a docs/:
    python3 tools/version-web.py
Cambia: docs/index.html (los <span data-v> y <span data-kb>, y el JSON-LD) y docs/llms.txt.
"""
import json, os, re
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
version = json.load(open(os.path.join(ROOT, 'manifest.json'), encoding='utf-8'))['version']
kb = '%d KB' % round(os.path.getsize(os.path.join(ROOT, 'docs', 'grinwatt.zip')) / 1024)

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
    (r'(<[^>]*data-kb>)[^<]*(<)', r'\g<1>' + kb + r'\2'),
    (r'("softwareVersion": ")[^"]*(")', r'\g<1>' + version + r'\2'),
    (r'("fileSize": ")[^"]*(")', r'\g<1>' + kb + r'\2'),
])
edit('docs/llms.txt', [(r'Versión actual: [^ ]+ \(\.zip de [^)]*\)', 'Versión actual: %s (.zip de %s)' % (version, kb))])
print('Web al día: versión %s, zip de %s' % (version, kb))
