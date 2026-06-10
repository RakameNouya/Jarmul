/* ─── Mode config ────────────────────────────────────────────── */
const MODES = {
  audio_convert: {
    desc:     'Convert audio files between MP3, OGG, and WAV formats.',
    hint:     'Accepts: MP3, OGG, WAV, FLAC, AAC, M4A, WMA, OPUS',
    accept:   '.mp3,.ogg,.wav,.flac,.aac,.m4a,.wma,.opus,audio/*',
    allowed:  new Set(['mp3','ogg','wav','flac','aac','m4a','wma','opus']),
    formats:  [
      { id: 'mp3',  label: 'MP3',  desc: 'Most compatible' },
      { id: 'ogg',  label: 'OGG',  desc: 'Open source' },
      { id: 'wav',  label: 'WAV',  desc: 'Lossless PCM' },
    ],
    iconType: 'audio',
    errHint:  'Please drop an audio file (MP3, WAV, OGG, FLAC, AAC, M4A…).',
  },
  video_convert: {
    desc:     'Convert video files between MP4 and WebM formats.',
    hint:     'Accepts: MP4, WebM, MKV, AVI, MOV, FLV, WMV',
    accept:   '.mp4,.webm,.mkv,.avi,.mov,.flv,.wmv,.m4v,video/*',
    allowed:  new Set(['mp4','webm','mkv','avi','mov','flv','wmv','m4v']),
    formats:  [
      { id: 'mp4',  label: 'MP4',  desc: 'Universal' },
      { id: 'webm', label: 'WebM', desc: 'Web optimized' },
    ],
    iconType: 'video',
    errHint:  'Please drop a video file (MP4, MKV, AVI, MOV, WebM…).',
  },
  extract_audio: {
    desc:     'Extract the audio track from a video as MP3, OGG, or WAV.',
    hint:     'Accepts: MP4, WebM, MKV, AVI, MOV, FLV, WMV',
    accept:   '.mp4,.webm,.mkv,.avi,.mov,.flv,.wmv,.m4v,video/*',
    allowed:  new Set(['mp4','webm','mkv','avi','mov','flv','wmv','m4v']),
    formats:  [
      { id: 'mp3', label: 'MP3', desc: 'Most compatible' },
      { id: 'ogg', label: 'OGG', desc: 'Open source' },
      { id: 'wav', label: 'WAV', desc: 'Lossless PCM' },
    ],
    iconType: 'video',
    errHint:  'Please drop a video file (MP4, MKV, AVI, MOV, WebM…).',
  },
};

/* ─── SVG icons for file preview ────────────────────────────── */
const ICON_AUDIO = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
  <path d="M9 18V5l12-2v13"/>
  <circle cx="6" cy="18" r="3"/>
  <circle cx="18" cy="16" r="3"/>
</svg>`;

const ICON_VIDEO = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
  <rect x="2" y="7" width="15" height="10" rx="2"/>
  <path d="M17 9l5-2v10l-5-2V9Z"/>
</svg>`;

/* ─── State ──────────────────────────────────────────────────── */
let currentMode   = 'audio_convert';
let selectedFile  = null;
let selectedFmt   = null;
let ffmpegOk      = true;   // optimistic; corrected by /api/status

/* ─── DOM refs ───────────────────────────────────────────────── */
const $  = id => document.getElementById(id);
const $$ = sel => document.querySelectorAll(sel);

const ffmpegBanner     = $('ffmpeg-banner');
const fbDismiss        = $('fb-dismiss');
const tabs             = $$('.tab');
const modeDesc         = $('mode-desc');
const dzHint           = $('dz-hint');
const dropzone         = $('dropzone');
const fileInput        = $('file-input');
const formatGrid       = $('format-grid');
const validationError  = $('validation-error');
const validationText   = $('validation-text');
const filePreview      = $('file-preview');
const fpIcon           = $('fp-icon');
const fpName           = $('fp-name');
const fpMeta           = $('fp-meta');
const fpRemove         = $('fp-remove');
const convertBtn       = $('convert-btn');
const btnText          = convertBtn.querySelector('.btn-text');
const progressWrap     = $('progress-wrap');
const progressFill     = $('progress-fill');
const progressLabel    = $('progress-label');
const resultEl         = $('result');
const resultName       = $('result-name');
const resultSize       = $('result-size');
const downloadBtn      = $('download-btn');
const convertAnotherBtn= $('convert-another-btn');
const errorBox         = $('error-box');
const errorText        = $('error-text');

/* ─── Helpers ────────────────────────────────────────────────── */
function show(el) { el.classList.remove('hidden'); }
function hide(el) { el.classList.add('hidden'); }

function formatBytes(bytes) {
  if (bytes === 0)           return '0 B';
  if (bytes < 1024)          return bytes + ' B';
  if (bytes < 1024 * 1024)   return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function fileExt(name) {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function clearResults() {
  hide(resultEl);
  hide(errorBox);
  hide(progressWrap);
}

function checkReady() {
  convertBtn.disabled = !(selectedFile && selectedFmt && ffmpegOk);
}

/* ─── FFmpeg status check (called on page load) ──────────────── */
async function checkFFmpegStatus() {
  try {
    const res  = await fetch('/api/status');
    const data = await res.json();
    ffmpegOk = data.ffmpeg === true;
  } catch (_) {
    ffmpegOk = false;
  }

  if (!ffmpegOk) {
    show(ffmpegBanner);
    convertBtn.disabled = true;
    convertBtn.title = 'FFmpeg not found — see the banner above.';
  }

  checkReady();
}

fbDismiss.addEventListener('click', () => hide(ffmpegBanner));

/* ─── Tab switching ──────────────────────────────────────────── */
function switchMode(mode) {
  currentMode = mode;
  const cfg   = MODES[mode];

  modeDesc.textContent    = cfg.desc;
  dzHint.textContent      = cfg.hint;
  fileInput.accept        = cfg.accept;

  tabs.forEach(t => {
    const active = t.dataset.mode === mode;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });

  buildFormatGrid(cfg.formats);
  selectedFmt = cfg.formats[0].id;
  clearResults();
  hide(validationError);

  if (selectedFile) removeFile();
  else checkReady();
}

/* ─── Format grid ────────────────────────────────────────────── */
function buildFormatGrid(formats) {
  formatGrid.innerHTML = '';
  formats.forEach((f, i) => {
    const chip = document.createElement('div');
    chip.className = 'format-chip';
    chip.innerHTML = `
      <input type="radio" name="format" id="fmt-${f.id}" value="${f.id}" ${i === 0 ? 'checked' : ''}>
      <label for="fmt-${f.id}">
        <span class="ext-badge">${f.label}</span>
        ${f.desc}
      </label>`;
    chip.querySelector('input').addEventListener('change', () => {
      selectedFmt = f.id;
      checkReady();
    });
    formatGrid.appendChild(chip);
  });
  selectedFmt = formats[0].id;
}

/* ─── File validation ────────────────────────────────────────── */
function validateFile(file) {
  const ext = fileExt(file.name);
  const cfg = MODES[currentMode];
  if (!cfg.allowed.has(ext)) {
    hide(filePreview);
    show(dropzone);
    validationText.textContent = cfg.errHint + ` Got: .${ext || '(no extension)'}`;
    show(validationError);
    selectedFile = null;
    fileInput.value = '';
    checkReady();
    return false;
  }
  hide(validationError);
  return true;
}

/* ─── File selection ─────────────────────────────────────────── */
function setFile(file) {
  if (!validateFile(file)) return;

  selectedFile = file;
  const isVideo = MODES[currentMode].iconType === 'video';

  fpIcon.innerHTML  = isVideo ? ICON_VIDEO : ICON_AUDIO;
  fpIcon.className  = isVideo ? 'fp-icon video' : 'fp-icon';
  fpName.textContent = file.name;
  fpMeta.textContent = `${formatBytes(file.size)} · .${fileExt(file.name).toUpperCase()}`;

  hide(dropzone);
  show(filePreview);
  clearResults();
  checkReady();
}

function removeFile() {
  selectedFile    = null;
  fileInput.value = '';
  hide(filePreview);
  show(dropzone);
  clearResults();
  hide(validationError);
  checkReady();
}

/* ─── Drop zone events ───────────────────────────────────────── */
dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
});
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) setFile(fileInput.files[0]);
});
dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('drag-over'); });
dropzone.addEventListener('dragleave', e => {
  if (!dropzone.contains(e.relatedTarget)) dropzone.classList.remove('drag-over');
});
dropzone.addEventListener('drop', e => {
  e.preventDefault();
  dropzone.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file) setFile(file);
});

fpRemove.addEventListener('click', removeFile);

/* ─── Prevent browser opening files dragged outside the zone ─── */
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop',     e => e.preventDefault());

/* ─── Tab events ─────────────────────────────────────────────── */
tabs.forEach(tab => tab.addEventListener('click', () => switchMode(tab.dataset.mode)));

/* ─── Progress animation ─────────────────────────────────────── */
let progressTimer = null;

function startProgress() {
  show(progressWrap);
  progressFill.style.width = '0%';
  progressLabel.textContent = 'Uploading…';

  let pct = 0;
  const stages = [
    { target: 28, label: 'Uploading…',   step: 1.4 },
    { target: 55, label: 'Processing…',  step: 0.7 },
    { target: 80, label: 'Converting…',  step: 0.45 },
    { target: 93, label: 'Finalizing…',  step: 0.22 },
  ];
  let si = 0;

  clearInterval(progressTimer);
  progressTimer = setInterval(() => {
    if (pct < stages[si].target) {
      pct = Math.min(pct + stages[si].step, stages[si].target);
      progressFill.style.width   = pct + '%';
      progressLabel.textContent  = stages[si].label;
    } else if (si < stages.length - 1) {
      si++;
    }
  }, 80);
}

function finishProgress(success) {
  clearInterval(progressTimer);
  progressFill.style.width  = '100%';
  progressLabel.textContent = success ? 'Done!' : 'Failed.';
  setTimeout(() => hide(progressWrap), 700);
}

/* ─── Conversion ─────────────────────────────────────────────── */
convertBtn.addEventListener('click', async () => {
  if (!selectedFile || !selectedFmt || !ffmpegOk) return;

  clearResults();
  convertBtn.classList.add('loading');
  convertBtn.disabled = true;
  btnText.textContent = 'Converting…';

  startProgress();

  const form = new FormData();
  form.append('file',   selectedFile);
  form.append('mode',   currentMode);
  form.append('format', selectedFmt);

  try {
    const res  = await fetch('/convert', { method: 'POST', body: form });
    const data = await res.json();

    finishProgress(res.ok);

    if (!res.ok || data.error) {
      showError(data.error || 'Unexpected server error.');
    } else {
      showResult(data);
    }
  } catch (_) {
    finishProgress(false);
    showError('Network error — is the Flask server running on port 5000?');
  } finally {
    convertBtn.classList.remove('loading');
    convertBtn.disabled = false;
    btnText.textContent = 'Convert File';
    checkReady();
  }
});

function showResult(data) {
  resultName.textContent = data.download_name;
  resultSize.textContent = data.size;
  downloadBtn.href       = `/download/${data.output_file}?name=${encodeURIComponent(data.download_name)}`;
  downloadBtn.download   = data.download_name;
  
  // Preview
  const previewUrl = `/download/${data.output_file}?name=${encodeURIComponent(data.download_name)}`;
  const ext = data.download_name.split('.').pop().toLowerCase();
  const oldPreview = document.getElementById('media-preview');
  if (oldPreview) oldPreview.remove();

  let previewEl = null;
  if (['mp3','ogg','wav'].includes(ext)) {
    previewEl = document.createElement('audio');
    previewEl.controls = true;
    previewEl.style.cssText = 'width:100%;margin-top:10px;';
  } else if (['mp4','webm'].includes(ext)) {
    previewEl = document.createElement('video');
    previewEl.controls = true;
    previewEl.style.cssText = 'width:100%;margin-top:10px;border-radius:8px;';
  }

  if (previewEl) {
    previewEl.id  = 'media-preview';
    previewEl.src = previewUrl;
    resultEl.appendChild(previewEl);
  }

  show(resultEl);
}

function showError(msg) {
  errorText.textContent = msg;
  show(errorBox);
}

/* ─── "Convert another" resets the whole form ───────────────── */
convertAnotherBtn.addEventListener('click', () => {
  removeFile();
  clearResults();
});

/* ─── Init ───────────────────────────────────────────────────── */
switchMode('audio_convert');
checkFFmpegStatus();
