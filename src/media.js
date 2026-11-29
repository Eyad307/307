// Media extraction with FFmpeg / ffprobe. Every call uses argument arrays (no shell), so file names cannot inject commands.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

export const LIMITS = {
  maxDurationSec: 600,       // reject longer clips
  motionFps: 10,             // sampling rate for visual change
  motionW: 64,
  motionH: 36,
  audioRate: 16000,
  frameEverySec: 2,          // frames sent to the optional AI reviewer
};

function run(cmd, args, { collect = 'stdout' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    let err = '';
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => { if (err.length < 8000) err += d.toString(); });
    child.on('error', (e) => reject(new Error(`تعذر تشغيل ${cmd}: ${e.code === 'ENOENT' ? 'الأداة غير مثبتة' : e.message}`)));
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`فشل ${path.basename(cmd)} (رمز ${code}): ${err.split('\n').slice(-4).join(' ').trim()}`));
      resolve(collect === 'stdout' ? Buffer.concat(out) : err);
    });
  });
}

export async function probe(file) {
  const raw = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const info = JSON.parse(raw.toString('utf8'));
  const video = info.streams.find((s) => s.codec_type === 'video');
  const audio = info.streams.find((s) => s.codec_type === 'audio');
  if (!video) throw new Error('الملف لا يحتوي على مسار فيديو');
  const [num, den] = (video.avg_frame_rate || '0/1').split('/').map(Number);
  const fps = den ? num / den : 0;
  const duration = Number(info.format.duration || video.duration || 0);
  return {
    durationSec: round(duration, 2),
    width: video.width,
    height: video.height,
    fps: round(fps, 2),
    videoCodec: video.codec_name,
    hasAudio: Boolean(audio),
    audioCodec: audio ? audio.codec_name : null,
    sizeBytes: Number(info.format.size || 0),
    bitrateKbps: info.format.bit_rate ? Math.round(Number(info.format.bit_rate) / 1000) : null,
  };
}

// Returns grayscale frames at a low resolution, sampled at LIMITS.motionFps.
export async function readMotionFrames(file) {
  const { motionFps, motionW, motionH } = LIMITS;
  const buf = await run(FFMPEG, [
    '-v', 'error', '-i', file,
    '-an', '-vf', `fps=${motionFps},scale=${motionW}:${motionH},format=gray`,
    '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1',
  ]);
  const frameSize = motionW * motionH;
  const frames = [];
  for (let off = 0; off + frameSize <= buf.length; off += frameSize) {
    frames.push(buf.subarray(off, off + frameSize));
  }
  return frames;
}

// Returns mono 16-bit PCM samples as Float32Array in [-1, 1], or null if there is no audio stream.
export async function readAudioSamples(file, hasAudio) {
  if (!hasAudio) return null;
  const buf = await run(FFMPEG, [
    '-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(LIMITS.audioRate),
    '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1',
  ]);
  const n = Math.floor(buf.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

// Extracts one JPEG every `frameEverySec` seconds for the optional AI reviewer. Returns [{ index, timeSec, path }].
export async function extractFrames(file, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const every = LIMITS.frameEverySec;
  await run(FFMPEG, [
    '-v', 'error', '-y', '-i', file,
    '-vf', `fps=1/${every},scale=480:-2`, '-q:v', '5',
    path.join(outDir, 'f_%04d.jpg'),
  ], { collect: 'stderr' });
  return fs.readdirSync(outDir)
    .filter((f) => /^f_\d{4}\.jpg$/.test(f))
    .sort()
    .map((f) => {
      const index = Number(f.slice(2, 6)) - 1;
      return { index, timeSec: index * every, path: path.join(outDir, f) };
    });
}

function round(n, d) {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}
