"""MusicPilot song maker: the small Python worker that drives ACE-Step 1.5 on this PC.

MusicPilot starts it with its private Python. It reads one JSON request per line on stdin and answers with lines that
start with "@@MP " on stdout (everything ACE-Step prints goes to stderr). Models stay loaded between takes, so
"make another version" is quick.

Requests:
  {"cmd": "load", "plan": {...}}                       load models for this plan (see services/songmaker/gpu.js)
  {"cmd": "generate", "id": "...", "out": "x.wav", "style": "...", "lyrics": "...", "duration": 120, "seed": 123,
   "language": "en", "steps": 8}
  {"cmd": "quit"}
Lyrics are passed through exactly as given. If they are empty the take is an instrumental: nothing ever writes lyrics.
"""
import argparse, json, math, os, shutil, sys, time, traceback

OUT = sys.stdout
sys.stdout = sys.stderr      # keep library chatter out of the answer channel


def emit(**k):
    OUT.write('@@MP ' + json.dumps(k) + '\n'); OUT.flush()


ap = argparse.ArgumentParser()
ap.add_argument('--ace', required=True)
ap.add_argument('--ckpt', required=True)
A = ap.parse_args()
sys.path.insert(0, A.ace)
os.environ['ACESTEP_CHECKPOINTS_DIR'] = A.ckpt
os.environ.setdefault('HF_HUB_OFFLINE', '1')

emit(event='starting')
import torch  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
from acestep.handler import AceStepHandler  # noqa: E402
from acestep.llm_inference import LLMHandler  # noqa: E402
from acestep.inference import GenerationParams, GenerationConfig, generate_music  # noqa: E402


class Handler(AceStepHandler):
    """ACE-Step's handler with two MusicPilot changes: models are downloaded and checked by MusicPilot (so no surprise
    downloads here), and a 'force_fp32' switch for graphics cards that give bad float16 output (GTX 16-series)."""
    force_fp32 = False

    def _ensure_models_present(self, **kw):
        return None

    def _validate_quantization_setup(self, *, quantization, compile_model):
        if self.force_fp32:
            self.dtype = torch.float32
        return super()._validate_quantization_setup(quantization=quantization, compile_model=compile_model)

    def _get_vae_dtype(self, device=None):
        if self.force_fp32:
            return torch.float32
        return super()._get_vae_dtype(device)


def device_info():
    d = {'torch': torch.__version__, 'cuda': torch.cuda.is_available()}
    if d['cuda']:
        p = torch.cuda.get_device_properties(0)
        d.update(name=p.name, vramGB=round(p.total_memory / 2 ** 30, 2), compute=f'{p.major}.{p.minor}', cudaVersion=torch.version.cuda)
    d['threads'] = torch.get_num_threads()
    return d


STATE = {'dit': None, 'llm': None, 'plan': None, 'fp32': False}


def load(plan, fp32=False):
    t0 = time.time()
    unload()
    dev = plan.get('device', 'cpu')
    if dev == 'cuda' and not torch.cuda.is_available():
        emit(event='warning', message='The graphics card is not available to the AI engine, so this take uses the processor (slower).')
        dev = 'cpu'
    h = Handler(); h.force_fp32 = bool(fp32 or plan.get('precision') == 'fp32')
    emit(event='progress', stage='load', p=0.05, message='Loading the song model')
    msg, ok = h.initialize_service(
        project_root=A.ace, config_path=plan['dit'], device=dev, use_flash_attention=False, compile_model=False,
        offload_to_cpu=bool(plan.get('offloadToCpu')) and dev == 'cuda', offload_dit_to_cpu=bool(plan.get('offloadDitToCpu')) and dev == 'cuda',
        quantization=plan.get('quantization') if dev == 'cuda' else None, use_mlx_dit=False)
    if not ok:
        raise RuntimeError('Could not load the song model: ' + str(msg)[-400:])
    llm = None
    if plan.get('lm'):
        emit(event='progress', stage='load', p=0.5, message='Loading the song planner')
        llm = LLMHandler()
        pre_ampere = dev == 'cuda' and torch.cuda.get_device_capability(0)[0] < 8
        lm_dtype = torch.float32 if (dev == 'cpu' or pre_ampere or h.force_fp32) else None
        lmsg, lok = llm.initialize(checkpoint_dir=A.ckpt, lm_model_path=plan['lm'], backend='pt', device=dev,
                                   offload_to_cpu=bool(plan.get('offloadToCpu')) and dev == 'cuda', dtype=lm_dtype)
        if not lok:
            emit(event='warning', message='The song planner did not load, so takes are made without it: ' + str(lmsg)[-200:])
            llm = None
    STATE.update(dit=h, llm=llm, plan=plan, fp32=h.force_fp32, device=dev)
    emit(event='loaded', seconds=round(time.time() - t0, 1), dtype=str(h.dtype).replace('torch.', ''), device=dev, lm=bool(llm), info=device_info())


def unload():
    for k in ('dit', 'llm'):
        STATE[k] = None
    import gc; gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def check_audio(path):
    """True if the take is real audio: finite numbers and not silence (float16 trouble shows up as NaN or silence)."""
    x, sr = sf.read(path, dtype='float32', always_2d=True)
    if x.size == 0:
        return False, 'empty', 0, 0
    finite = bool(np.isfinite(x).all())
    rms = float(np.sqrt(np.mean(np.nan_to_num(x) ** 2)))
    peak = float(np.max(np.abs(np.nan_to_num(x))))
    ok = finite and rms > 1e-4 and peak > 1e-3
    return ok, ('ok' if ok else 'not finite' if not finite else 'silent'), rms, x.shape[0] / sr


def one_take(req, save_dir):
    lyrics = (req.get('lyrics') or '').strip()
    instrumental = not lyrics
    plan = STATE['plan']
    steps = int(req.get('steps') or (8 if 'turbo' in plan['dit'] else 50))
    params = GenerationParams(
        task_type='text2music', caption=req.get('style') or '', lyrics=lyrics if lyrics else '[Instrumental]', instrumental=instrumental,
        vocal_language=req.get('language') or ('unknown' if instrumental else 'en'), duration=float(req['duration']),
        inference_steps=steps, seed=int(req['seed']), guidance_scale=1.0 if 'turbo' in plan['dit'] else 7.0,
        thinking=bool(STATE['llm']), use_cot_lyrics=False, use_cot_caption=False, use_cot_language=False,
        use_cot_metas=bool(STATE['llm']),
    )
    config = GenerationConfig(batch_size=1, use_random_seed=False, seeds=[int(req['seed'])], audio_format='wav')

    def progress(value, desc=None, **_):
        try:
            emit(event='progress', stage='generate', id=req.get('id'), p=float(value), message=desc or '')
        except Exception:
            pass

    res = generate_music(STATE['dit'], STATE['llm'], params=params, config=config, save_dir=save_dir, progress=progress)
    if not res.success or not res.audios:
        raise RuntimeError(res.error or res.status_message or 'the engine made no audio')
    a = res.audios[0]
    src = a.get('path')
    if not src or not os.path.exists(src):
        tensor = a.get('tensor'); sr = a.get('sample_rate', 48000)
        if tensor is None:
            raise RuntimeError('the engine returned no audio file')
        arr = tensor.float().cpu().numpy(); arr = arr.T if arr.ndim == 2 and arr.shape[0] <= 2 else arr
        src = os.path.join(save_dir, 'take.wav'); sf.write(src, arr, sr, subtype='FLOAT')
    meta = {k: v for k, v in (res.extra_outputs or {}).items() if isinstance(v, (str, int, float, bool)) and k in ('bpm', 'keyscale', 'timesignature', 'duration')}
    meta['steps'] = steps
    return src, a.get('params') or {}, meta


def generate(req):
    t0 = time.time()
    out = req['out']; save_dir = out + '.tmpdir'
    shutil.rmtree(save_dir, ignore_errors=True); os.makedirs(save_dir, exist_ok=True)
    try:
        retried = False
        try:
            src, used, meta = one_take(req, save_dir)
            ok, why, rms, secs = check_audio(src)
        except RuntimeError as e:
            # ACE-Step raises 'NaN or Inf latents' itself when float16 overflows (pre-Ampere cards): treat like a bad take
            if 'nan or inf' not in str(e).lower() or STATE.get('device') != 'cuda' or STATE['fp32']:
                raise
            src, ok, why = None, False, 'broken (float16 gave NaN numbers)'
        if not ok and STATE.get('device') == 'cuda' and not STATE['fp32']:
            # known float16 problem on some cards (e.g. GTX 1660 Ti): reload in full precision and try once more
            emit(event='fp32-fallback', reason=why)
            load(STATE['plan'], fp32=True)
            shutil.rmtree(save_dir, ignore_errors=True); os.makedirs(save_dir, exist_ok=True)
            src, used, meta = one_take(req, save_dir)
            ok, why, rms, secs = check_audio(src)
            retried = True
        if not ok:
            raise RuntimeError(f'the take came out {why}')
        os.makedirs(os.path.dirname(out), exist_ok=True)
        shutil.move(src, out)
        emit(event='done', id=req.get('id'), out=out, seconds=round(time.time() - t0, 1), audioSeconds=round(secs, 2), rms=round(rms, 5),
             precision='float32' if STATE['fp32'] else str(STATE['dit'].dtype).replace('torch.', ''), device=STATE.get('device'),
             fp32Fallback=retried, seed=int(req['seed']), steps=meta.get('steps'), meta=meta)
    finally:
        shutil.rmtree(save_dir, ignore_errors=True)


def main():
    emit(event='ready', info=device_info())
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = None
        try:
            req = json.loads(line)
            cmd = req.get('cmd')
            if cmd == 'quit':
                break
            if cmd == 'load':
                load(req['plan'])
            elif cmd == 'generate':
                if STATE['dit'] is None:
                    raise RuntimeError('models not loaded')
                generate(req)
            elif cmd == 'info':
                emit(event='info', info=device_info())
        except Exception as e:  # report and keep serving
            emit(event='error', id=req.get('id') if isinstance(req, dict) else None, message=str(e)[-600:],
                 oom=isinstance(e, torch.cuda.OutOfMemoryError) or 'out of memory' in str(e).lower(), trace=traceback.format_exc()[-3000:])
    emit(event='bye')


if __name__ == '__main__':
    main()
