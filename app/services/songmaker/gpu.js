// Song maker: finds the graphics card at run time and picks the best ACE-Step settings for it.
// The tiers follow ACE-Step 1.5's own GPU tiers (acestep/gpu_config.py, docs/en/GPU_COMPATIBILITY.md at the pinned commit):
//   <=4 GB  tier1: 2B turbo, no song planner (LM), INT8, full CPU offload
//   4-6 GB  tier2: 2B turbo, no LM, INT8, full CPU offload                 <- GTX 1660 Ti (6 GB)
//   6-8 GB  tier3: 2B turbo + 0.6B LM, INT8, CPU offload
//   8-12 GB tier4: 2B turbo + 0.6B LM, INT8, CPU offload
//  12-16 GB tier5: 2B turbo + 1.7B LM, INT8, DiT stays on the card
//  16-20 GB tier6a: XL (4B) turbo + 1.7B LM, INT8, CPU offload
//  20-24 GB tier6b: XL turbo + 1.7B LM, full precision, no offload
//   >24 GB  unlimited: XL turbo + 4B LM, no offload
// No NVIDIA card (or one PyTorch 2.7 + CUDA 12.8 can't use) -> CPU: works, but slowly.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// PyTorch 2.7.1+cu128 (what ACE-Step pins on Windows) is built for compute capability 7.5 and newer (Turing onwards).
const MIN_COMPUTE = 7.5;

const TIERS = [
  { tier: 'tier1', upTo: 4.5, dit: 'dit-turbo', lm: null, quant: true, offload: true, offloadDit: true, maxDuration: 240 },
  { tier: 'tier2', upTo: 6.5, dit: 'dit-turbo', lm: null, quant: true, offload: true, offloadDit: true, maxDuration: 360 },
  { tier: 'tier3', upTo: 8.5, dit: 'dit-turbo', lm: 'lm-0.6B', quant: true, offload: true, offloadDit: true, maxDuration: 360 },
  { tier: 'tier4', upTo: 12.5, dit: 'dit-turbo', lm: 'lm-0.6B', quant: true, offload: true, offloadDit: true, maxDuration: 360 },
  { tier: 'tier5', upTo: 15.5, dit: 'dit-turbo', lm: 'lm-1.7B', quant: true, offload: true, offloadDit: false, maxDuration: 360 },
  { tier: 'tier6a', upTo: 20, dit: 'dit-xl-turbo', lm: 'lm-1.7B', quant: true, offload: true, offloadDit: false, maxDuration: 360 },
  { tier: 'tier6b', upTo: 24.5, dit: 'dit-xl-turbo', lm: 'lm-1.7B', quant: false, offload: false, offloadDit: false, maxDuration: 360 },
  { tier: 'unlimited', upTo: Infinity, dit: 'dit-xl-turbo', lm: 'lm-4B', quant: false, offload: false, offloadDit: false, maxDuration: 360 },
];
const CPU = { tier: 'cpu', dit: 'dit-turbo', lm: null, quant: false, offload: false, offloadDit: false, maxDuration: 240 };
const DIT_NAME = { 'dit-turbo': 'acestep-v15-turbo', 'dit-xl-turbo': 'acestep-v15-xl-turbo' };
const LM_NAME = { 'lm-0.6B': 'acestep-5Hz-lm-0.6B', 'lm-1.7B': 'acestep-5Hz-lm-1.7B', 'lm-4B': 'acestep-5Hz-lm-4B' };
const BASE = ['vae', 'text-encoder'];

// GTX 16-series (TU116/TU117, e.g. 1660 Ti): no tensor cores, and ACE-Step's float16 gives NaN latents on them
// (confirmed on his 1660 Ti, Dec 2026). So these cards run in float32 from the start; other pre-Ampere cards still
// try float16 first and fall back to float32 (and remember it) if a take fails.
const isGtx16 = (name) => /GTX\s*16\d\d/i.test(name || '');

/** Pure planner: no hardware access, so it can be unit-tested with made-up cards. */
function choosePlan(hw = {}, remembered = {}) {
  const gpu = (hw.gpus || []).filter((g) => g && g.vendor === 'nvidia').sort((a, b) => b.vramGB - a.vramGB)[0] || null;
  const ramGB = hw.ramGB || 0;
  let base, why;
  if (!gpu) { base = CPU; why = 'No NVIDIA graphics card found, so songs are made on the processor (much slower).'; }
  else if (gpu.compute && gpu.compute < MIN_COMPUTE) { base = CPU; why = `${gpu.name} is too old for the AI engine (needs a GTX 16-series / RTX 20-series or newer), so songs are made on the processor.`; }
  else if (gpu.vramGB < 3.5) { base = CPU; why = `${gpu.name} has only ${gpu.vramGB.toFixed(1)} GB of video memory, so songs are made on the processor.`; }
  else { base = TIERS.find((t) => gpu.vramGB <= t.upTo); why = `${gpu.name} with ${gpu.vramGB.toFixed(1)} GB of video memory.`; }

  const plan = {
    tier: base.tier, device: base.tier === 'cpu' ? 'cpu' : 'cuda', gpuName: gpu ? gpu.name : null, vramGB: gpu ? +gpu.vramGB.toFixed(2) : 0,
    ditComponent: base.dit, dit: DIT_NAME[base.dit], lmComponent: base.lm, lm: base.lm ? LM_NAME[base.lm] : null,
    quantization: base.quant ? 'int8_weight_only' : null, offloadToCpu: base.offload, offloadDitToCpu: base.offloadDit,
    maxDuration: base.maxDuration, batch: 1, why,
    // float16 on pre-Ampere (what ACE-Step does), float32 if a GTX 16 card has already produced a bad take
    precision: 'auto', checkEachTake: false,
  };
  // processor only: compress the song model (INT8) unless there is lots of RAM, so it fits in 16 GB next to Windows
  if (plan.device === 'cpu' && (!ramGB || ramGB < 24)) plan.quantization = 'int8_weight_only';
  if (gpu && gpu.compute && gpu.compute < 8) plan.checkEachTake = true;
  if (gpu && isGtx16(gpu.name)) { plan.checkEachTake = true; plan.precision = 'fp32'; }
  if (gpu && remembered.fp32Gpus && remembered.fp32Gpus.includes(gpu.name)) plan.precision = 'fp32';
  // CPU offload needs room in normal memory: with less than 12 GB of RAM, skip the planner model on small cards
  if (plan.lm && plan.offloadToCpu && ramGB && ramGB < 12) { plan.lmComponent = null; plan.lm = null; plan.why += ' (Song planner left off: less than 12 GB of RAM.)'; }
  plan.components = [...BASE, plan.ditComponent, ...(plan.lmComponent ? [plan.lmComponent] : [])];
  plan.summary = summary(plan);
  return plan;
}

function summary(p) {
  const what = `${p.dit === 'acestep-v15-xl-turbo' ? 'XL (4B) song model' : '2B turbo song model'}${p.lm ? ` + ${p.lm.replace('acestep-5Hz-lm-', '')} song planner` : ''}`;
  if (p.device === 'cpu') return `Processor only: ${what}. Expect several minutes per song.`;
  return `${p.gpuName} (${p.vramGB.toFixed(1)} GB): ${what}${p.quantization ? ', compressed to fit (INT8)' : ''}${p.offloadDitToCpu ? ', parked in normal memory between steps' : p.offloadToCpu ? ', helpers parked in normal memory' : ''}${p.precision === 'fp32' ? ', full precision (safe mode for this card)' : ''}.`;
}

// Fallback plans while a bigger set of models is still downloading (e.g. just after a graphics card upgrade).
function fallbacks(plan) {
  const out = [plan];
  if (plan.lmComponent) out.push({ ...plan, lmComponent: null, lm: null, components: plan.components.filter((c) => !c.startsWith('lm-')) });
  if (plan.ditComponent !== 'dit-turbo') {
    const t = { ...plan, ditComponent: 'dit-turbo', dit: DIT_NAME['dit-turbo'], lmComponent: null, lm: null, quantization: plan.vramGB < 12 ? 'int8_weight_only' : null };
    t.components = [...BASE, 'dit-turbo']; out.push(t);
  }
  return out.map((p) => ({ ...p, summary: summary(p) }));
}

// ---------------------------------------------------------------- hardware detection
function run(cmd, args, timeout = 15000) {
  return new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout }, (err, out) => resolve(err ? null : String(out))));
}
function nvidiaSmiPaths() {
  const out = ['nvidia-smi'];
  if (process.platform === 'win32') {
    const w = process.env.SystemRoot || 'C:\\Windows';
    out.unshift(path.join(w, 'System32', 'nvidia-smi.exe'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'));
  }
  return out;
}
function parseNvidiaSmi(txt) {
  const gpus = [];
  for (const line of String(txt || '').split(/\r?\n/)) {
    const c = line.split(',').map((s) => s.trim()); if (c.length < 2 || !c[0]) continue;
    const mib = parseFloat(c[1]); if (!isFinite(mib)) continue;
    gpus.push({ vendor: 'nvidia', name: c[0], vramGB: mib / 1024, compute: c[2] && isFinite(parseFloat(c[2])) ? parseFloat(c[2]) : null, driver: c[3] || null });
  }
  return gpus;
}
async function detect() {
  if (process.env.MP_FAKE_GPU) {     // tests / CI only: "NVIDIA GeForce GTX 1660 Ti,6144,7.5"
    return { gpus: parseNvidiaSmi(process.env.MP_FAKE_GPU === 'none' ? '' : process.env.MP_FAKE_GPU), ramGB: os.totalmem() / 2 ** 30, source: 'fake' };
  }
  for (const p of nvidiaSmiPaths()) {
    if (p !== 'nvidia-smi' && !fs.existsSync(p)) continue;
    let out = await run(p, ['--query-gpu=name,memory.total,compute_cap,driver_version', '--format=csv,noheader,nounits']);
    if (out == null) out = await run(p, ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);   // old drivers have no compute_cap
    if (out != null) return { gpus: parseNvidiaSmi(out), ramGB: os.totalmem() / 2 ** 30, source: 'nvidia-smi' };
  }
  return { gpus: [], ramGB: os.totalmem() / 2 ** 30, source: 'none' };
}

module.exports = { choosePlan, fallbacks, detect, parseNvidiaSmi, isGtx16, TIERS, MIN_COMPUTE };
