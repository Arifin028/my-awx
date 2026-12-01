import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI, Type } from '@google/genai';

const execFileAsync = promisify(execFile);

const app = express();
const PORT = Number(process.env.PORT || 3000);
const YTDLP_PATH = process.env.YTDLP_PATH || 'yt-dlp';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';

const STORAGE_DIR = path.resolve(process.cwd(), 'storage');
const TEMP_DIR = path.join(STORAGE_DIR, 'temp');
const READY_DIR = path.join(STORAGE_DIR, 'ready');

fs.mkdirSync(TEMP_DIR, { recursive: true });
fs.mkdirSync(READY_DIR, { recursive: true });

app.use(express.json({ limit: '10mb' }));

interface ClipPlan {
  title: string;
  startSec: number;
  endSec: number;
  hookSubtitle: string;
}

function sanitizeFilename(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'awx-clip'
  );
}

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, '')
    .replace(/\n/g, ' ')
    .trim();
}

function isValidVideoUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

async function downloadSourceVideo(videoUrl: string, jobId: string): Promise<string> {
  const outputTemplate = path.join(TEMP_DIR, `${jobId}-source.%(ext)s`);
  await execFileAsync(YTDLP_PATH, [
    '--no-playlist',
    '--no-warnings',
    '-f',
    'bestvideo[ext=mp4][height<=1080]+bestaudio[ext=m4a]/best[ext=mp4]/best',
    '--merge-output-format',
    'mp4',
    '-o',
    outputTemplate,
    videoUrl,
  ]);

  const files = fs.readdirSync(TEMP_DIR).filter((f) => f.startsWith(`${jobId}-source`));
  if (files.length === 0) {
    throw new Error('File sumber video tidak ditemukan setelah diunduh.');
  }
  return path.join(TEMP_DIR, files[0]);
}

async function analyzeClipsWithGemini(videoUrl: string): Promise<ClipPlan[]> {
  if (!GEMINI_API_KEY) {
    return [
      {
        title: 'Momen Utama 01',
        startSec: 0,
        endSec: 25,
        hookSubtitle: 'Momen terbaik pilihan otomatis',
      },
      {
        title: 'Momen Utama 02',
        startSec: 25,
        endSec: 50,
        hookSubtitle: 'Highlight penting siap tonton',
      },
    ];
  }

  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: [
      `Analisis tautan video berikut dan rencanakan 2 klip pendek vertikal (durasi 20-35 detik per klip) yang paling menarik.
Berikan judul singkat dan hookSubtitle Bahasa Indonesia yang natural.
URL: ${videoUrl}`,
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            startSec: { type: Type.NUMBER },
            endSec: { type: Type.NUMBER },
            hookSubtitle: { type: Type.STRING },
          },
          required: ['title', 'startSec', 'endSec', 'hookSubtitle'],
        },
      },
    },
  });

  const rawText = response.text || '[]';
  const parsed = JSON.parse(rawText) as ClipPlan[];

  if (!Array.isArray(parsed) || parsed.length === 0) {
    return [
      {
        title: 'Highlight Video',
        startSec: 0,
        endSec: 30,
        hookSubtitle: 'Cuplikan terbaik siap tonton',
      },
    ];
  }

  return parsed.slice(0, 3).map((item, idx) => {
    const start = Math.max(0, Number(item.startSec) || 0);
    const end = Math.max(start + 10, Number(item.endSec) || start + 25);
    return {
      title: item.title || `Klip ${idx + 1}`,
      startSec: start,
      endSec: end,
      hookSubtitle: escapeDrawtext(item.hookSubtitle || item.title || 'Highlight'),
    };
  });
}

async function renderReadyClip(
  sourcePath: string,
  plan: ClipPlan,
  jobId: string,
  index: number
): Promise<{ filename: string; title: string; durationSec: number }> {
  const durationSec = Math.max(5, Math.round(plan.endSec - plan.startSec));
  const safeSlug = sanitizeFilename(plan.title);
  const filename = `${jobId}-${index + 1}-${safeSlug}.mp4`;
  const outputPath = path.join(READY_DIR, filename);

  const safeText = escapeDrawtext(plan.hookSubtitle);
  const vfFilter = [
    'scale=1080:1920:force_original_aspect_ratio=increase',
    'crop=1080:1920',
    `drawtext=text='${safeText}':fontcolor=white:fontsize=46:box=1:boxcolor=black@0.58:boxborderw=18:x=(w-text_w)/2:y=h-280`,
  ].join(',');

  await execFileAsync('ffmpeg', [
    '-y',
    '-ss',
    String(plan.startSec),
    '-t',
    String(durationSec),
    '-i',
    sourcePath,
    '-vf',
    vfFilter,
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '22',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    outputPath,
  ]);

  return { filename, title: plan.title, durationSec };
}

function cleanupTempFiles(jobId: string) {
  if (!fs.existsSync(TEMP_DIR)) return;
  for (const entry of fs.readdirSync(TEMP_DIR)) {
    if (entry.startsWith(jobId)) {
      fs.unlinkSync(path.join(TEMP_DIR, entry));
    }
  }
}

app.post('/api/instant-clip', async (req, res) => {
  const { url } = req.body as { url?: string };

  if (!url || !isValidVideoUrl(url)) {
    return res.status(400).json({
      error: 'Masukkan tautan video yang valid (diawali http:// atau https://).',
    });
  }

  const jobId = `awx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  try {
    const sourcePath = await downloadSourceVideo(url, jobId);
    const plans = await analyzeClipsWithGemini(url);

    const rendered = [];
    for (let i = 0; i < plans.length; i++) {
      const clip = await renderReadyClip(sourcePath, plans[i], jobId, i);
      rendered.push({
        id: `${jobId}-${i + 1}`,
        title: clip.title,
        durationSec: clip.durationSec,
        filename: clip.filename,
        downloadUrl: `/api/download/${encodeURIComponent(clip.filename)}`,
      });
    }

    cleanupTempFiles(jobId);

    return res.json({
      success: true,
      clips: rendered,
    });
  } catch (error) {
    cleanupTempFiles(jobId);
    console.error('Instant clip error:', error);
    return res.status(500).json({
      error:
        'Gagal memproses tautan video secara otomatis. Pastikan yt-dlp & ffmpeg terpasang serta URL dapat diakses.',
    });
  }
});

app.get('/api/download/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(READY_DIR, safeName);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File klip tidak ditemukan.' });
  }

  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('Content-Type', 'video/mp4');
  return res.sendFile(filePath);
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'AWX CLIP Instant 3D Studio' });
});

const distPath = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`AWX CLIP server berjalan di http://localhost:${PORT}`);
});
