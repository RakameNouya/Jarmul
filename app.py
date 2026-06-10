import os
import re
import sys
import uuid
import shutil
import platform
import subprocess
import threading
import time
from pathlib import Path
from flask import Flask, render_template, request, send_file, jsonify, abort

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 500 * 1024 * 1024  # 500 MB

# Absolute paths relative to this file — safe regardless of cwd on Windows
BASE_DIR   = Path(__file__).parent
UPLOAD_DIR = BASE_DIR / "uploads"
OUTPUT_DIR = BASE_DIR / "outputs"
UPLOAD_DIR.mkdir(exist_ok=True)
OUTPUT_DIR.mkdir(exist_ok=True)

# Detect FFmpeg once at startup so we can surface a clear error immediately
FFMPEG_BIN = shutil.which("ffmpeg") or "ffmpeg"
FFMPEG_OK  = shutil.which("ffmpeg") is not None

# Windows: suppress the black console flash that subprocess spawning causes
_WIN_FLAGS = subprocess.CREATE_NO_WINDOW if platform.system() == "Windows" else 0

ALLOWED_AUDIO = {"mp3", "ogg", "wav", "flac", "aac", "m4a", "wma", "opus"}
ALLOWED_VIDEO = {"mp4", "webm", "mkv", "avi", "mov", "flv", "wmv", "m4v"}

FFMPEG_PARAMS = {
    "mp3":  ["-codec:a", "libmp3lame", "-q:a", "2"],
    "ogg":  ["-codec:a", "libvorbis", "-q:a", "6"],
    "wav":  ["-codec:a", "pcm_s16le"],
    "mp4":  ["-vf", "scale=1280:-2", "-codec:v", "libx264", "-preset", "ultrafast", "-crf", "28",
             "-codec:a", "aac", "-b:a", "128k", "-movflags", "+faststart"],
    "webm": ["-codec:v", "libvpx", "-crf", "10", "-b:v", "1000k",
             "-codec:a", "libvorbis", "-b:a", "128k"],
}

SAFE_FILENAME_RE = re.compile(r"^[a-f0-9]{32}_output\.(mp3|ogg|wav|mp4|webm)$")

# Brief user-facing labels for common FFmpeg error patterns
_FFMPEG_ERROR_PATTERNS = [
    ("No such file",          "Input file not found."),
    ("Invalid data",          "Invalid or corrupted media file."),
    ("moov atom not found",   "Video file is incomplete or corrupted."),
    ("codec not currently",   "Codec not supported by your FFmpeg build."),
    ("Permission denied",     "Permission denied reading or writing file."),
]


def _human_ffmpeg_error(stderr: str) -> str:
    for pattern, message in _FFMPEG_ERROR_PATTERNS:
        if pattern.lower() in stderr.lower():
            return message
    lines = stderr.strip().splitlines()
    for line in reversed(lines):
        if any(kw in line for kw in ("Error", "error", "Invalid", "failed", "No such")):
            return line.strip()
    return "Conversion failed — check that the file is a valid media file."


def _purge_old_files():
    while True:
        cutoff = time.time() - 3600
        for folder in (UPLOAD_DIR, OUTPUT_DIR):
            for f in folder.iterdir():
                if f.is_file() and f.stat().st_mtime < cutoff:
                    f.unlink(missing_ok=True)
        time.sleep(300)


threading.Thread(target=_purge_old_files, daemon=True).start()


# ── Routes ──────────────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/status")
def api_status():
    """Polled by the frontend on page load to gate the convert button."""
    return jsonify({
        "ffmpeg": FFMPEG_OK,
        "ffmpeg_path": FFMPEG_BIN if FFMPEG_OK else None,
        "platform": platform.system(),
        "python": sys.version.split()[0],
    })


@app.route("/convert", methods=["POST"])
def convert():
    if not FFMPEG_OK:
        return jsonify({
            "error": (
                "FFmpeg not found in PATH. "
                "Download it from ffmpeg.org, extract it, and add the bin/ folder "
                "to your system PATH, then restart the server."
            )
        }), 503

    if "file" not in request.files:
        return jsonify({"error": "No file provided."}), 400

    file = request.files["file"]
    mode = request.form.get("mode", "")
    fmt  = request.form.get("format", "")

    if not file.filename:
        return jsonify({"error": "No file selected."}), 400
    if "." not in file.filename:
        return jsonify({"error": "File has no extension."}), 400

    ext = file.filename.rsplit(".", 1)[-1].lower()

    if mode == "audio_convert" and ext not in ALLOWED_AUDIO:
        return jsonify({"error": f"Audio Convert needs an audio file (.mp3 .wav .ogg …), got .{ext}"}), 400
    if mode in ("video_convert", "extract_audio") and ext not in ALLOWED_VIDEO:
        return jsonify({"error": f"This mode needs a video file (.mp4 .mkv .avi …), got .{ext}"}), 400
    if fmt not in FFMPEG_PARAMS:
        return jsonify({"error": f"Unsupported output format: {fmt}"}), 400

    uid           = uuid.uuid4().hex
    input_path    = UPLOAD_DIR / f"{uid}_input.{ext}"
    output_path   = OUTPUT_DIR / f"{uid}_output.{fmt}"
    original_stem = Path(file.filename).stem

    file.save(input_path)

    cmd = [FFMPEG_BIN, "-y", "-i", str(input_path)]
    if mode == "extract_audio":
        cmd += ["-vn"] + FFMPEG_PARAMS[fmt]
    else:
        cmd += FFMPEG_PARAMS[fmt]
    cmd.append(str(output_path))

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=600,
            creationflags=_WIN_FLAGS,
        )
    except subprocess.TimeoutExpired:
        input_path.unlink(missing_ok=True)
        return jsonify({"error": "Conversion timed out (max 10 minutes)."}), 500
    except FileNotFoundError:
        input_path.unlink(missing_ok=True)
        return jsonify({"error": "Could not execute FFmpeg. Verify your installation."}), 500
    finally:
        input_path.unlink(missing_ok=True)

    if result.returncode != 0:
        output_path.unlink(missing_ok=True)
        stderr = result.stderr
        # Friendly error: no audio track
        if mode == "extract_audio" and "does not contain any stream" in stderr:
            return jsonify({"error": "This video has no audio track. Please upload a video that contains audio."}), 500
        # Friendly error: killed by OOM
        if result.returncode == -9:
            return jsonify({"error": "Conversion failed: not enough memory. Try a shorter or lower-resolution file."}), 500
        return jsonify({"error": _human_ffmpeg_error(stderr)}), 500

    size_bytes = output_path.stat().st_size
    if size_bytes < 1024 * 1024:
        size_label = f"{size_bytes / 1024:.1f} KB"
    else:
        size_label = f"{size_bytes / (1024 * 1024):.1f} MB"

    return jsonify({
        "success":       True,
        "output_file":   output_path.name,
        "download_name": f"{original_stem}.{fmt}",
        "size":          size_label,
    })


@app.route("/download/<filename>")
def download(filename):
    if not SAFE_FILENAME_RE.match(filename):
        abort(400)
    path = OUTPUT_DIR / filename
    if not path.exists():
        abort(404)
    display_name = request.args.get("name", filename)
    return send_file(path, as_attachment=True, download_name=display_name)


if __name__ == "__main__":
    print("─" * 56)
    print("  MediaTools — UAS Jaringan Multimedia · PENS")
    print("─" * 56)
    if FFMPEG_OK:
        print(f"  ✓ FFmpeg  : {FFMPEG_BIN}")
    else:
        print("  ✗ FFmpeg  : NOT FOUND IN PATH")
        print("    → Download: https://ffmpeg.org/download.html")
        print("    → Add the bin/ folder to PATH, then restart.")
    print(f"  ✓ Platform: {platform.system()} {platform.release()}")
    print(f"  ✓ Python  : {sys.version.split()[0]}")
    print("─" * 56)
    print("  Open  →  http://127.0.0.1:5000")
    print("─" * 56)
    app.run(debug=True, host="0.0.0.0", port=5000, threaded=True)
