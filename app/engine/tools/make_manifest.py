#!/usr/bin/env python3
"""Builds app/engine/manifest.json: the exact list of files MusicPilot downloads on first use of "Make a song".

Runs on GitHub Actions (needs internet, uv and Python 3.11+). Everything is pinned and checksummed, so the app on
Jonathan's PC downloads exactly what was tested here:
  - Python 3.11 for Windows (python-build-standalone, from GitHub)
  - the Windows wheels for ACE-Step's inference dependencies (PyTorch 2.7.1 + CUDA 12.8, from download.pytorch.org / PyPI)
  - ACE-Step 1.5 source code at one commit (MIT, from GitHub)
  - the model files (from Hugging Face, pinned to a revision), grouped into components the tier planner picks from

Usage: python make_manifest.py --ace-commit <sha> --out ../manifest.json [--platform windows|linux]
"""
import argparse, hashlib, io, json, os, re, subprocess, sys, tempfile, tomllib, urllib.request, zipfile

HF = 'https://huggingface.co'
UA = {'User-Agent': 'MusicPilot-manifest/1.0'}


def get(url, token=None):
    h = dict(UA)
    if token: h['Authorization'] = 'Bearer ' + token
    with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=120) as r:
        return r.read()


def getjson(url, token=None):
    return json.loads(get(url, token))


def head_size(url):
    req = urllib.request.Request(url, method='HEAD', headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return int(r.headers.get('Content-Length') or 0)


# ---------------------------------------------------------------- python
def python_standalone(platform, gh_token):
    rel = getjson('https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest', gh_token)
    triple = 'x86_64-pc-windows-msvc' if platform == 'windows' else 'x86_64-unknown-linux-gnu'
    pat = re.compile(r'^cpython-(3\.11\.\d+)\+(\d+)-' + re.escape(triple) + r'-install_only_stripped\.tar\.gz$')
    for a in rel['assets']:
        m = pat.match(a['name'])
        if m:
            data = get(a['browser_download_url'])
            return {'name': a['name'], 'version': m.group(1), 'url': a['browser_download_url'], 'size': len(data),
                    'sha256': hashlib.sha256(data).hexdigest()}
    raise SystemExit('no python-build-standalone asset found for ' + triple)


# ---------------------------------------------------------------- ACE-Step source
def ace_source(commit):
    url = f'https://codeload.github.com/ACE-Step/ACE-Step-1.5/zip/{commit}'
    data = get(url)
    z = zipfile.ZipFile(io.BytesIO(data))
    top = z.namelist()[0].split('/')[0]
    uvlock = z.read(f'{top}/uv.lock').decode()
    pyproject = z.read(f'{top}/pyproject.toml').decode()
    lic = z.read(f'{top}/LICENSE').decode()
    return {'commit': commit, 'url': url, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'top': top,
            'license': 'MIT' if 'MIT License' in lic else 'see LICENSE'}, uvlock, pyproject


# ---------------------------------------------------------------- wheels
def wheels(platform, uvlock, pyproject, req_in):
    work = tempfile.mkdtemp()
    open(os.path.join(work, 'uv.lock'), 'w').write(uvlock)
    open(os.path.join(work, 'pyproject.toml'), 'w').write(pyproject)
    cons = subprocess.run(['uv', 'export', '--frozen', '--no-hashes', '--no-emit-project', '--format', 'requirements.txt'],
                          cwd=work, check=True, capture_output=True, text=True).stdout
    # keep only plain pins (drop editable / path / git lines)
    cons = '\n'.join(l for l in cons.splitlines() if re.match(r'^[A-Za-z0-9_.\-]+==', l.strip()))
    cpath = os.path.join(work, 'constraints.txt'); open(cpath, 'w').write(cons + '\n')
    reqs = open(req_in).read()
    if platform == 'linux':   # CI test lock: same versions, CPU build of torch (no 3 GB of CUDA libraries)
        reqs = reqs.replace('+cu128', '+cpu')
        cons = re.sub(r'^(torch|torchaudio|torchvision)==.*$', '', cons, flags=re.M)
        open(cpath, 'w').write(cons + '\n')
    rpath = os.path.join(work, 'req.in'); open(rpath, 'w').write(reqs)
    lock = os.path.join(work, 'pylock.toml')
    idx = 'https://download.pytorch.org/whl/cu128' if platform == 'windows' else 'https://download.pytorch.org/whl/cpu'
    pyplat = 'x86_64-pc-windows-msvc' if platform == 'windows' else 'x86_64-manylinux_2_28'
    subprocess.run(['uv', 'pip', 'compile', rpath, '-c', cpath, '--python-version', '3.11', '--python-platform', pyplat,
                    '--index-url', 'https://pypi.org/simple', '--extra-index-url', idx, '--index-strategy', 'unsafe-best-match',
                    '--only-binary', ':all:', '--format', 'pylock.toml', '-o', lock, '--no-header'], check=True)
    data = tomllib.load(open(lock, 'rb'))
    out = []
    want_tags = (['win_amd64', 'none-any', 'abi3-win_amd64'] if platform == 'windows' else ['manylinux_2_28_x86_64', 'manylinux_2_17_x86_64', 'manylinux2014_x86_64', 'manylinux_2_27_x86_64', 'manylinux_2_5_x86_64', 'manylinux1_x86_64', 'linux_x86_64', 'none-any'])
    for p in data.get('packages', []):
        ws = p.get('wheels') or []
        def ok(w):
            n = w.get('name') or w['url'].rsplit('/', 1)[-1]
            if not any(t in n for t in want_tags): return False
            if '-cp3' in n and not any(x in n for x in ('-cp311-', 'abi3', '-cp32-', '-cp36-', '-cp37-', '-cp38-', '-cp39-')): return False
            return True
        ws = [w for w in ws if ok(w)]
        if not ws:
            raise SystemExit(f'no usable wheel for {p["name"]} {p.get("version")}')
        # prefer the most specific: cp311 > abi3 > platform wheel of a pure package (e.g. soundfile's win_amd64 wheel
        # carries libsndfile.dll) > any
        ws.sort(key=lambda w: (0 if '-cp311-' in w['url'] else 1 if 'abi3' in w['url'] else 3 if w['url'].endswith('none-any.whl') else 2))
        w = ws[0]
        name = w.get('name') or urllib.request.unquote(w['url'].rsplit('/', 1)[-1].split('#')[0])
        size = w.get('size') or head_size(w['url'])
        sha = (w.get('hashes') or {}).get('sha256')
        if not sha: raise SystemExit('no sha256 for ' + name)
        out.append({'name': name, 'package': p['name'], 'version': p.get('version'), 'url': w['url'], 'size': size, 'sha256': sha})
    return sorted(out, key=lambda x: x['name'].lower())


# ---------------------------------------------------------------- models
SKIP = re.compile(r'(^|/)(\.gitattributes|README\.md|.*\.png|.*\.jpg|.*\.gif|.*\.mp3|.*\.wav)$', re.I)
COMPONENTS = [
    # id, repo, folder in repo ('' = whole repo), folder name under checkpoints/, what it is
    ('vae', 'ACE-Step/Ace-Step1.5', 'vae', 'vae', 'Audio decoder (VAE)'),
    ('text-encoder', 'ACE-Step/Ace-Step1.5', 'Qwen3-Embedding-0.6B', 'Qwen3-Embedding-0.6B', 'Text encoder (reads your style and lyrics)'),
    ('dit-turbo', 'ACE-Step/Ace-Step1.5', 'acestep-v15-turbo', 'acestep-v15-turbo', 'Song model, 2B turbo'),
    ('lm-1.7B', 'ACE-Step/Ace-Step1.5', 'acestep-5Hz-lm-1.7B', 'acestep-5Hz-lm-1.7B', 'Song planner, 1.7B'),
    ('lm-0.6B', 'ACE-Step/acestep-5Hz-lm-0.6B', '', 'acestep-5Hz-lm-0.6B', 'Song planner, 0.6B'),
    ('lm-4B', 'ACE-Step/acestep-5Hz-lm-4B', '', 'acestep-5Hz-lm-4B', 'Song planner, 4B'),
    ('dit-xl-turbo', 'ACE-Step/acestep-v15-xl-turbo', '', 'acestep-v15-xl-turbo', 'Song model, XL 4B turbo'),
]


def models(hf_token):
    comps = {}
    revs = {}
    for cid, repo, sub, dest, label in COMPONENTS:
        if repo not in revs:
            info = getjson(f'{HF}/api/models/{repo}', hf_token)
            revs[repo] = {'sha': info['sha'], 'license': (info.get('cardData') or {}).get('license') or next((t.split(':', 1)[1] for t in info.get('tags', []) if t.startswith('license:')), None)}
        rev = revs[repo]['sha']
        tree = getjson(f'{HF}/api/models/{repo}/tree/{rev}/{sub}?recursive=true' if sub else f'{HF}/api/models/{repo}/tree/{rev}?recursive=true', hf_token)
        files = []
        for t in tree:
            if t.get('type') != 'file' or SKIP.search(t['path']): continue
            rel = t['path'][len(sub) + 1:] if sub else t['path']
            sha = (t.get('lfs') or {}).get('oid')
            files.append({'path': rel, 'size': (t.get('lfs') or {}).get('size') or t['size'], 'sha256': sha,
                          'url': f'{HF}/{repo}/resolve/{rev}/{t["path"]}'})
        if not files: raise SystemExit(f'no files for {cid}')
        comps[cid] = {'label': label, 'repo': repo, 'revision': rev, 'licence': revs[repo]['license'], 'dir': dest,
                      'size': sum(f['size'] for f in files), 'files': sorted(files, key=lambda f: f['path'])}
    return comps


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ace-commit', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--platform', default='windows', choices=['windows', 'linux'])
    a = ap.parse_args()
    gh = os.environ.get('GH_TOKEN'); hft = os.environ.get('HF_TOKEN')
    here = os.path.dirname(os.path.abspath(__file__))
    src, uvlock, pyproject = ace_source(a.ace_commit)
    m = {
        'about': 'Made by app/engine/tools/make_manifest.py on GitHub Actions. Pinned downloads for the Make a song engine. Do not edit by hand.',
        'platform': a.platform,
        'python': python_standalone(a.platform, gh),
        'acestep': src,
        'wheels': wheels(a.platform, uvlock, pyproject, os.path.join(here, '..', 'requirements.in')),
        'models': models(hft),
    }
    m['totals'] = {'python': m['python']['size'], 'wheels': sum(w['size'] for w in m['wheels']), 'acestep': src['size'],
                   'models': {k: v['size'] for k, v in m['models'].items()}}
    json.dump(m, open(a.out, 'w'), indent=1)
    gb = lambda b: f'{b / 1e9:.2f} GB'
    print('python', gb(m['totals']['python']), '| wheels', len(m['wheels']), gb(m['totals']['wheels']), '| acestep', gb(src['size']))
    for k, v in m['models'].items(): print(f'  {k:14s} {gb(v["size"])}  licence={v["licence"]}  {v["repo"]}@{v["revision"][:8]}')


if __name__ == '__main__':
    main()
