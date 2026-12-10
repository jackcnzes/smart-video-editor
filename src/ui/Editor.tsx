import { useEffect, useMemo, useRef, useState } from "react";
import {
  decodeFrame,
  decodeThumb,
  downloadText,
  exportMovie,
  fetchRemoteAudio,
  isTauri,
  mediaBackend,
  mediaUrl,
  pickAudios,
  pickExportPath,
  pickOpenPath,
  pickSavePath,
  pickStickers,
  pickVideos,
  probeAudio,
  probeMedia,
  probeStill,
  readProjectFile,
  stageLocalFile,
  writeProjectFile,
  type BackendStatus,
} from "../media/client";
import { fitZoom, isEffect, type Effect } from "../model/picture";
import {
  deleteClip,
  emptyProject,
  importMedia,
  locateTime,
  moveClip,
  nudgeClip,
  parseProject,
  pictureAt,
  serializeProject,
  setEffect,
  setZoom,
  splitAt,
  splitBlocker,
  totalDuration,
  trimClip,
  type Asset,
  type Project,
} from "../model/timeline";
import { addKeyframe, addSubtitle, clearKeyframes, deleteSubtitle, setGrade, setTransition, subtitlesAt } from "../model/finish";
import { addMusic, addOverlay, audioUrlError, deleteMusic, deleteOverlay, overlaysAt, placeOverlay, trimMusic } from "../model/tracks";
import { WebGLPreview } from "../preview/webglPreview";
import { FinishFields } from "./FinishFields";
import { fileName, formatTime, stripExtension } from "./format";
import { ModelCut } from "./ModelCut";
import { MusicPlayback } from "./MusicPlayback";
import { NumberField } from "./NumberField";
import { PreviewPane, type FrameView, type NormPoint, type NormRect } from "./PreviewPane";
import { TimelineView } from "./TimelineView";

const emptyFrame: FrameView = { status: "empty", sourceMs: null, checksum: null, glChecksum: null, pixel: null };

export function Editor() {
  if (import.meta.env.PROD && !isTauri()) return <DesktopOnly />;
  return <EditorApp />;
}

function DesktopOnly() {
  return (
    <main className="standalone">
      <h1>智能剪辑</h1>
      <p>请在桌面应用里打开这个界面。</p>
    </main>
  );
}

function EditorApp() {
  const [project, setProject] = useState<Project>(() => emptyProject());
  const [playheadMs, setPlayheadMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState("准备导入");
  const [backend, setBackend] = useState<BackendStatus | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string[]>>({});
  const [frame, setFrame] = useState<FrameView>(emptyFrame);
  const [zoomArmed, setZoomArmed] = useState(false);
  const [zoomDraft, setZoomDraft] = useState<NormRect | null>(null);
  const [exportPath, setExportPath] = useState("");
  const [exporting, setExporting] = useState(false);
  const [musicUrl, setMusicUrl] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const musicRef = useRef<HTMLInputElement>(null);
  const stickerRef = useRef<HTMLInputElement>(null);
  const openRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<WebGLPreview | null>(null);
  const projectRef = useRef(project);
  const playheadRef = useRef(playheadMs);
  const playingRef = useRef(playing);
  const appliedKey = useRef("");
  projectRef.current = project;
  playheadRef.current = playheadMs;
  playingRef.current = playing;
  const browserDev = import.meta.env.DEV && !isTauri();
  const total = totalDuration(project.clips);
  const span = Math.max(
    total,
    ...project.music.map((clip) => clip.timelineInMs + (clip.outMs - clip.inMs)),
    ...project.overlays.map((clip) => clip.timelineInMs + clip.durationMs),
    0,
  );
  const spanRef = useRef(span);
  spanRef.current = span;
  const selected = project.clips.find((clip) => clip.id === selectedId) ?? null;
  const selectedMusic = project.music.find((clip) => clip.id === selectedId) ?? null;
  const selectedOverlay = project.overlays.find((clip) => clip.id === selectedId) ?? null;
  const selectedAsset = project.assets.find((asset) => asset.id === selected?.assetId) ?? null;
  const selectedIndex = project.clips.findIndex((clip) => clip.id === selectedId);

  const sourceRequest = useMemo(() => {
    const located = locateTime(project.clips, playheadMs);
    if (!located) return null;
    const asset = project.assets.find((item) => item.id === located.clip.assetId);
    if (!asset) return null;
    const frameMs = asset.frameRate > 0 ? 1000 / asset.frameRate : 40;
    const quant = playing ? 80 : 1;
    const quantized = playing ? Math.floor(located.sourceMs / quant) * quant : Math.round(located.sourceMs);
    const sourceMs = Math.max(0, Math.min(quantized, Math.round(asset.durationMs - frameMs)));
    return { path: asset.path, assetId: asset.id, sourceMs, key: `${asset.path}|${sourceMs}|${playing ? "play" : "still"}` };
  }, [playheadMs, playing, project]);
  const requestRef = useRef(sourceRequest);
  requestRef.current = sourceRequest;
  const picture = pictureAt(project.clips, playheadMs);
  const pictureRef = useRef(picture);
  pictureRef.current = picture;
  const pictureKey = `${picture.effect}|${
    picture.zoom ? `${picture.zoom.x},${picture.zoom.y},${picture.zoom.w},${picture.zoom.h}` : ""
  }|${picture.grade.brightness},${picture.grade.contrast},${picture.grade.saturation}|${picture.fade}`;
  const zoomDrag = useRef<NormPoint | null>(null);

  useEffect(() => {
    let cancelled = false;
    mediaBackend()
      .then((next) => {
        if (!cancelled) setBackend(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setBackend({ ok: false, message: err instanceof Error ? err.message : String(err) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      previewRef.current = new WebGLPreview(canvas);
      previewRef.current.clear();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
    return () => {
      previewRef.current?.destroy();
      previewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const shot = previewRef.current?.present(pictureRef.current);
    if (!shot) return;
    setFrame((current) => {
      if (current.status !== "ready") return current;
      const samePixel =
        current.pixel?.[0] === shot.pixel[0] && current.pixel[1] === shot.pixel[1] && current.pixel[2] === shot.pixel[2];
      if (current.glChecksum === shot.glChecksum && samePixel) return current;
      return { ...current, glChecksum: shot.glChecksum, pixel: shot.pixel };
    });
  }, [pictureKey]);

  useEffect(() => {
    let stopped = false;
    const pump = async () => {
      while (!stopped) {
        const request = requestRef.current;
        if (!request) {
          if (appliedKey.current !== "") {
            previewRef.current?.clear();
            appliedKey.current = "";
            setFrame(emptyFrame);
          }
        } else if (appliedKey.current !== request.key && previewRef.current) {
          const key = request.key;
          setFrame((current) => ({ ...current, status: "decoding" }));
          try {
            const decoded = await decodeFrame(request.path, request.sourceMs, 640);
            if (stopped) continue;
            const latest = requestRef.current;
            const stillRelevant = Boolean(latest && latest.path === request.path && (playingRef.current || latest.key === key));
            if (!stillRelevant) continue;
            const snapshot = previewRef.current.upload(decoded.width, decoded.height, decoded.rgba, pictureRef.current);
            appliedKey.current = key;
            setFrame({
              status: "ready",
              sourceMs: request.sourceMs,
              checksum: snapshot.checksum,
              glChecksum: snapshot.glChecksum,
              pixel: snapshot.pixel,
            });
          } catch (err) {
            if (stopped) continue;
            const latest = requestRef.current;
            if (!latest || latest.key !== key) continue;
            appliedKey.current = key;
            setFrame({ status: "error", sourceMs: request.sourceMs, checksum: null, glChecksum: null, pixel: null });
            setStatus(err instanceof Error ? err.message : String(err));
          }
        }
        await sleep(playingRef.current ? 20 : 50);
      }
    };
    void pump();
    return () => {
      stopped = true;
    };
  }, []);

  useEffect(() => {
    let frameId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const delta = now - last;
      last = now;
      if (playingRef.current) {
        const duration = spanRef.current;
        const next = playheadRef.current + delta;
        if (next >= duration) {
          playheadRef.current = duration;
          setPlayheadMs(duration);
          setPlaying(false);
        } else {
          playheadRef.current = next;
          setPlayheadMs(next);
        }
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, []);

  useEffect(() => {
    if (playheadMs > span) setPlayheadMs(span);
  }, [playheadMs, span]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.__editor = { getProject: () => projectRef.current };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === " ") {
        event.preventDefault();
        if (totalDuration(projectRef.current.clips) > 0) setPlaying((value) => !value);
      } else if (event.key === "ArrowLeft") {
        seek(playheadRef.current - (event.shiftKey ? 1000 : 100));
      } else if (event.key === "ArrowRight") {
        seek(playheadRef.current + (event.shiftKey ? 1000 : 100));
      } else if (event.key === "Escape") {
        setZoomArmed(false);
        setZoomDraft(null);
        zoomDrag.current = null;
      } else if ((event.key === "Backspace" || event.key === "Delete") && selectedId) {
        const current = projectRef.current;
        const id = selectedId;
        if (current.clips.some((clip) => clip.id === id)) removeClip(id);
        else if (current.music.some((clip) => clip.id === id)) removeMusic(id);
        else if (current.overlays.some((clip) => clip.id === id)) removeOverlay(id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId]);

  function seek(ms: number) {
    const duration = spanRef.current;
    const next = Math.min(Math.max(0, Math.round(ms)), duration);
    playheadRef.current = next;
    setPlayheadMs(next);
  }

  async function importFromPath(path: string, name: string) {
    setStatus(`正在读取 ${name}…`);
    const info = await probeMedia(path);
    const existing = projectRef.current.assets.find((asset) => asset.path === path);
    const asset: Asset = existing ?? {
      id: crypto.randomUUID(),
      name,
      path,
      durationMs: info.durationMs,
      width: info.width,
      height: info.height,
      frameRate: info.frameRate,
    };
    const clipId = crypto.randomUUID();
    setProject((current) => {
      const next = importMedia(current, asset, clipId);
      if (current.assets.length === 0 && current.name === "未命名") {
        return { ...next, name: stripExtension(name) };
      }
      return next;
    });
    setSelectedId(clipId);
    setStatus(`已导入 ${name}`);
    if (!thumbs[asset.id]) void loadThumbs(asset);
  }

  async function loadThumbs(asset: Asset) {
    try {
      const urls: string[] = [];
      for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const timeMs = Math.max(0, Math.min(Math.round(asset.durationMs * fraction), asset.durationMs - 1));
        const jpeg = await decodeThumb(asset.path, timeMs, 72);
        urls.push(URL.createObjectURL(new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" })));
      }
      setThumbs((current) => ({ ...current, [asset.id]: urls }));
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  async function onBrowserFiles(files: File[]) {
    for (const file of files) {
      try {
        const staged = await stageLocalFile(file);
        await importFromPath(staged, file.name);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function onTauriImport() {
    try {
      const paths = await pickVideos();
      for (const path of paths) await importFromPath(path, fileName(path));
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  function onSplit() {
    try {
      const rightId = crypto.randomUUID();
      setPlaying(false);
      setProject((current) => splitAt(current, playheadRef.current, rightId));
      setSelectedId(rightId);
      setStatus("已在播放头剪切");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  function removeClip(id: string) {
    setPlaying(false);
    setProject((current) => deleteClip(current, id));
    setSelectedId((current) => (current === id ? null : current));
    setStatus("已删除片段");
  }

  function removeMusic(id: string) {
    setProject((current) => deleteMusic(current, id));
    setSelectedId((current) => (current === id ? null : current));
    setStatus("已删除音乐");
  }

  function removeOverlay(id: string) {
    setProject((current) => deleteOverlay(current, id));
    setSelectedId((current) => (current === id ? null : current));
    setStatus("已删除贴图");
  }

  async function importAudioPath(path: string, name: string, originUrl: string | null) {
    const info = await probeAudio(path);
    const existing = projectRef.current.musicAssets.find((asset) => asset.path === info.path);
    const clipId = crypto.randomUUID();
    setProject((current) =>
      addMusic(
        current,
        existing ?? { id: crypto.randomUUID(), name, path: info.path, durationMs: info.durationMs, originUrl },
        clipId,
      ),
    );
    setSelectedId(clipId);
    setStatus(`已加入音乐 ${name}`);
  }

  async function importStillPath(path: string, name: string) {
    const info = await probeStill(path);
    const existing = projectRef.current.overlayAssets.find((asset) => asset.path === info.path);
    const clipId = crypto.randomUUID();
    setProject((current) =>
      addOverlay(
        current,
        existing ?? {
          id: crypto.randomUUID(),
          name,
          path: info.path,
          kind: info.kind,
          width: info.width,
          height: info.height,
          durationMs: info.durationMs,
        },
        clipId,
      ),
    );
    setSelectedId(clipId);
    setStatus(`已加入贴图 ${name}`);
  }

  async function onMusicFiles(files: File[]) {
    for (const file of files) {
      try {
        const staged = await stageLocalFile(file);
        await importAudioPath(staged, file.name, null);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function onStickerFiles(files: File[]) {
    for (const file of files) {
      try {
        const staged = await stageLocalFile(file);
        await importStillPath(staged, file.name);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function onTauriMusic() {
    try {
      for (const path of await pickAudios()) await importAudioPath(path, fileName(path), null);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  async function onTauriStickers() {
    try {
      for (const path of await pickStickers()) await importStillPath(path, fileName(path));
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  async function onMusicUrl() {
    const url = musicUrl.trim();
    const problem = audioUrlError(url);
    if (problem) {
      setStatus(problem);
      return;
    }
    try {
      setStatus("正在下载音乐…");
      const info = await fetchRemoteAudio(url);
      const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "音乐");
      await importAudioPath(info.path, name, url);
      setMusicUrl("");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  function onReorder(from: number, insertAt: number) {
    const clip = projectRef.current.clips[from];
    if (!clip) return;
    setPlaying(false);
    setProject((current) => ({ ...current, clips: moveClip(current.clips, from, insertAt) }));
    setSelectedId(clip.id);
    setStatus("已调整片段顺序");
  }

  function nudge(direction: -1 | 1) {
    if (selectedIndex < 0) return;
    setPlaying(false);
    setProject((current) => ({ ...current, clips: nudgeClip(current.clips, selectedIndex, direction) }));
    setStatus(direction < 0 ? "已前移" : "已后移");
  }

  async function onSave() {
    const json = serializeProject(projectRef.current);
    try {
      if (isTauri()) {
        const target = await pickSavePath(`${projectRef.current.name}.json`);
        if (!target) return;
        const path = target.endsWith(".json") ? target : `${target}.json`;
        await writeProjectFile(path, json);
        setStatus(`已保存 ${path}`);
      } else {
        downloadText(`${projectRef.current.name}.json`, json);
        setStatus("已下载工程 JSON");
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  function openText(raw: string) {
    const next = parseProject(raw);
    setProject(next);
    setPlayheadMs(0);
    playheadRef.current = 0;
    setPlaying(false);
    setSelectedId(next.clips[0]?.id ?? null);
    appliedKey.current = "";
    setStatus(`已打开 ${next.name}`);
    for (const asset of next.assets) {
      if (!thumbs[asset.id]) void loadThumbs(asset);
    }
  }

  async function onTauriOpen() {
    try {
      const target = await pickOpenPath();
      if (!target) return;
      openText(await readProjectFile(target));
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  async function onBrowserOpen(file: File | undefined) {
    if (!file) return;
    try {
      openText(await file.text());
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  function commitZoom(part: "x" | "y" | "w" | "h", percent: number) {
    if (!selected) return;
    const current = selected.zoom ?? { x: 0, y: 0, w: 1, h: 1 };
    const next = { ...current, [part]: Math.min(100, Math.max(0, percent)) / 100 };
    const fitted = fitZoom(next.x, next.y, next.x + next.w, next.y + next.h);
    if (!fitted) {
      setStatus("选区太小");
      return;
    }
    const clipId = selected.id;
    setProject((currentProject) => setZoom(currentProject, clipId, fitted));
    setStatus("已设置局部放大");
  }

  function onZoomDown(point: NormPoint) {
    zoomDrag.current = point;
    setZoomDraft({ x: point.x, y: point.y, w: 0, h: 0 });
  }

  function onZoomMove(point: NormPoint) {
    const start = zoomDrag.current;
    if (!start) return;
    setZoomDraft(dragRect(start, point));
  }

  function onZoomUp(point: NormPoint) {
    const start = zoomDrag.current;
    zoomDrag.current = null;
    setZoomDraft(null);
    setZoomArmed(false);
    if (!start || !selected) return;
    const fitted = fitZoom(start.x, start.y, point.x, point.y);
    if (!fitted) {
      setStatus("选区太小");
      return;
    }
    const clipId = selected.id;
    setProject((currentProject) => setZoom(currentProject, clipId, fitted));
    setStatus("已设置局部放大");
  }

  function onEffect(value: string) {
    if (!selected || !isEffect(value)) return;
    const clipId = selected.id;
    const effect: Effect = value;
    setProject((currentProject) => setEffect(currentProject, clipId, effect));
    setStatus(effect === "none" ? "已取消渲染效果" : "已设置渲染效果");
  }

  async function onExport() {
    if (projectRef.current.clips.length === 0 || exporting) return;
    setPlaying(false);
    setExporting(true);
    setStatus("正在导出…");
    try {
      let output: string | undefined;
      if (isTauri()) {
        const picked = await pickExportPath(`${projectRef.current.name}.mp4`);
        if (!picked) {
          setStatus("已取消导出");
          return;
        }
        output = picked.toLowerCase().endsWith(".mp4") ? picked : `${picked}.mp4`;
      }
      const report = await exportMovie(serializeProject(projectRef.current), output);
      setExportPath(report.output);
      setStatus(`已导出 ${report.output}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }

  const blocker = splitBlocker(project, playheadMs);
  const zoomPercent = {
    x: Math.round((selected?.zoom?.x ?? 0) * 100),
    y: Math.round((selected?.zoom?.y ?? 0) * 100),
    w: Math.round((selected?.zoom?.w ?? 1) * 100),
    h: Math.round((selected?.zoom?.h ?? 1) * 100),
  };

  return (
    <main className="editor">
      <header className="toolbar">
        <div className="brand">
          <strong>智能剪辑</strong>
          <span>{project.name}</span>
        </div>
        <div className="toolbar-group">
          {browserDev ? (
            <>
              <button type="button" data-testid="import" disabled={!backend?.ok} onClick={() => importRef.current?.click()}>
                导入
              </button>
              <input
                ref={importRef}
                className="file-input"
                data-testid="import-file"
                type="file"
                accept=".mp4,.mov,.mkv,.webm,.m4v,.avi,video/*"
                multiple
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void onBrowserFiles(files);
                }}
              />
            </>
          ) : (
            <button type="button" data-testid="import" disabled={!backend?.ok} onClick={() => void onTauriImport()}>
              导入
            </button>
          )}
          {browserDev ? (
            <>
              <button type="button" data-testid="import-music" disabled={!backend?.ok} onClick={() => musicRef.current?.click()}>
                音乐
              </button>
              <input
                ref={musicRef}
                className="file-input"
                data-testid="music-file"
                type="file"
                accept=".mp3,.m4a,.wav,.aac,.flac,.ogg,audio/*"
                multiple
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void onMusicFiles(files);
                }}
              />
              <button type="button" data-testid="import-sticker" disabled={!backend?.ok} onClick={() => stickerRef.current?.click()}>
                贴图
              </button>
              <input
                ref={stickerRef}
                className="file-input"
                data-testid="sticker-file"
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.gif,image/*"
                multiple
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void onStickerFiles(files);
                }}
              />
            </>
          ) : (
            <>
              <button type="button" data-testid="import-music" disabled={!backend?.ok} onClick={() => void onTauriMusic()}>
                音乐
              </button>
              <button type="button" data-testid="import-sticker" disabled={!backend?.ok} onClick={() => void onTauriStickers()}>
                贴图
              </button>
            </>
          )}
          <button type="button" data-testid="split" disabled={blocker !== null} onClick={onSplit}>
            剪切
          </button>
          <button
            type="button"
            data-testid="delete"
            disabled={!selected && !selectedMusic && !selectedOverlay}
            onClick={() => {
              if (selected) removeClip(selected.id);
              else if (selectedMusic) removeMusic(selectedMusic.id);
              else if (selectedOverlay) removeOverlay(selectedOverlay.id);
            }}
          >
            删除
          </button>
          <button type="button" data-testid="nudge-earlier" disabled={selectedIndex <= 0} onClick={() => nudge(-1)}>
            前移
          </button>
          <button
            type="button"
            data-testid="nudge-later"
            disabled={selectedIndex < 0 || selectedIndex >= project.clips.length - 1}
            onClick={() => nudge(1)}
          >
            后移
          </button>
        </div>
        <div className="toolbar-group transport">
          <button
            type="button"
            className="primary"
            data-testid="play"
            disabled={total <= 0}
            onClick={() => setPlaying((value) => !value)}
          >
            {playing ? "暂停" : "播放"}
          </button>
          <span className="timecode" data-testid="timecode">
            {formatTime(playheadMs)} / {formatTime(span)}
          </span>
          <NumberField testId="playhead-ms" label="播放头毫秒" value={Math.round(playheadMs)} onCommit={seek} />
        </div>
        <div className="toolbar-group">
          {browserDev ? (
            <>
              <button type="button" data-testid="open" onClick={() => openRef.current?.click()}>
                打开
              </button>
              <input
                ref={openRef}
                className="file-input"
                data-testid="open-file"
                type="file"
                accept=".json,application/json"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  void onBrowserOpen(file);
                }}
              />
            </>
          ) : (
            <button type="button" data-testid="open" onClick={() => void onTauriOpen()}>
              打开
            </button>
          )}
          <button type="button" data-testid="save" onClick={() => void onSave()}>
            保存
          </button>
          <button type="button" data-testid="export" disabled={total <= 0 || exporting} onClick={() => void onExport()}>
            {exporting ? "导出中" : "导出"}
          </button>
        </div>
      </header>
      <section className="workspace">
        <PreviewPane
          frame={frame}
          canvasRef={canvasRef}
          zoomArmed={zoomArmed}
          zoomDraft={zoomDraft}
          onZoomDown={onZoomDown}
          onZoomMove={onZoomMove}
          onZoomUp={onZoomUp}
          captions={subtitlesAt(project.subtitles, playheadMs).map((item) => item.text)}
          overlays={overlaysAt(project.overlays, playheadMs).map((clip) => {
            const asset = project.overlayAssets.find((item) => item.id === clip.assetId);
            return { id: clip.id, url: asset ? mediaUrl(asset.path) : "", x: clip.x, y: clip.y, w: clip.w, h: clip.h };
          })}
        />
        <aside className="inspector">
          <h2>素材</h2>
          {project.assets.length === 0 ? <p className="hint">还没有导入视频。</p> : null}
          <ul className="assets">
            {project.assets.map((asset) => (
              <li key={asset.id}>
                <span>{asset.name}</span>
                <small>
                  {formatTime(asset.durationMs)} · {asset.width}×{asset.height}
                </small>
                <button
                  type="button"
                  onClick={() => {
                    const clipId = crypto.randomUUID();
                    setProject((current) => importMedia(current, asset, clipId));
                    setSelectedId(clipId);
                    setStatus(`已把 ${asset.name} 加到时间线末尾`);
                  }}
                >
                  加入时间线
                </button>
              </li>
            ))}
          </ul>
          <h2>片段</h2>
          {selected && selectedAsset ? (
            <>
              <p className="hint">
                {selectedAsset.name} · 素材 {formatTime(selectedAsset.durationMs)}
              </p>
              <NumberField
                testId="in-ms"
                label="入点毫秒"
                value={selected.inMs}
                onCommit={(inMs) => {
                  setProject((current) => trimClip(current, selected.id, { inMs }));
                  setStatus("已修改入点");
                }}
              />
              <NumberField
                testId="out-ms"
                label="出点毫秒"
                value={selected.outMs}
                onCommit={(outMs) => {
                  setProject((current) => trimClip(current, selected.id, { outMs }));
                  setStatus("已修改出点");
                }}
              />
              <h2>画面</h2>
              <p className="hint" data-testid="zoom-state" data-zoom={selected.zoom ? `${selected.zoom.x},${selected.zoom.y},${selected.zoom.w},${selected.zoom.h}` : ""}>
                {selected.zoom ? "预览和导出会放大这块区域。" : "在画面上拖一个方框，放大那一块。"}
              </p>
              <div className="zoom-actions">
                <button
                  type="button"
                  data-testid="arm-zoom"
                  className={zoomArmed ? "primary" : undefined}
                  onClick={() => {
                    setZoomArmed((armed) => !armed);
                    setZoomDraft(null);
                    zoomDrag.current = null;
                  }}
                >
                  {zoomArmed ? "正在框选" : "局部放大"}
                </button>
                <button
                  type="button"
                  data-testid="clear-zoom"
                  disabled={!selected.zoom}
                  onClick={() => {
                    const clipId = selected.id;
                    setProject((current) => setZoom(current, clipId, null));
                    setStatus("已清除局部放大");
                  }}
                >
                  清除放大
                </button>
              </div>
              <NumberField testId="zoom-x" label="区域左 %" value={zoomPercent.x} onCommit={(value) => commitZoom("x", value)} />
              <NumberField testId="zoom-y" label="区域上 %" value={zoomPercent.y} onCommit={(value) => commitZoom("y", value)} />
              <NumberField testId="zoom-w" label="区域宽 %" value={zoomPercent.w} onCommit={(value) => commitZoom("w", value)} />
              <NumberField testId="zoom-h" label="区域高 %" value={zoomPercent.h} onCommit={(value) => commitZoom("h", value)} />
              <label className="field">
                <span>渲染效果</span>
                <select data-testid="effect" value={selected.effect} onChange={(event) => onEffect(event.target.value)}>
                  <option value="none">无</option>
                  <option value="dim">变暗</option>
                  <option value="mono">黑白</option>
                  <option value="warm">暖色</option>
                </select>
              </label>
            </>
          ) : selectedMusic ? (
            <>
              <h2>音乐</h2>
              <NumberField
                testId="music-start"
                label="起点毫秒"
                value={selectedMusic.timelineInMs}
                onCommit={(timelineInMs) => {
                  setProject((current) => trimMusic(current, selectedMusic.id, { timelineInMs }));
                  setStatus("已移动音乐");
                }}
              />
              <NumberField
                testId="music-gain"
                label="音量 %"
                value={Math.round(selectedMusic.gain * 100)}
                onCommit={(value) => {
                  setProject((current) => trimMusic(current, selectedMusic.id, { gain: value / 100 }));
                  setStatus("已调整音量");
                }}
              />
            </>
          ) : selectedOverlay ? (
            <>
              <h2>贴图</h2>
              <NumberField
                testId="overlay-x"
                label="左边 %"
                value={Math.round(selectedOverlay.x * 100)}
                onCommit={(value) => {
                  setProject((current) => placeOverlay(current, selectedOverlay.id, { x: value / 100 }));
                }}
              />
              <NumberField
                testId="overlay-y"
                label="上边 %"
                value={Math.round(selectedOverlay.y * 100)}
                onCommit={(value) => {
                  setProject((current) => placeOverlay(current, selectedOverlay.id, { y: value / 100 }));
                }}
              />
              <NumberField
                testId="overlay-w"
                label="宽度 %"
                value={Math.round(selectedOverlay.w * 100)}
                onCommit={(value) => {
                  setProject((current) => placeOverlay(current, selectedOverlay.id, { w: value / 100 }));
                }}
              />
              <NumberField
                testId="overlay-h"
                label="高度 %"
                value={Math.round(selectedOverlay.h * 100)}
                onCommit={(value) => {
                  setProject((current) => placeOverlay(current, selectedOverlay.id, { h: value / 100 }));
                }}
              />
            </>
          ) : (
            <p className="hint">选择时间线上的片段后可以改入点和出点。</p>
          )}
          <h2>第三方音乐</h2>
          <label className="field">
            <span>https 音乐链接</span>
            <input data-testid="music-url" value={musicUrl} onChange={(event) => setMusicUrl(event.target.value)} />
          </label>
          <button type="button" data-testid="music-url-add" onClick={() => void onMusicUrl()}>
            添加链接
          </button>
          <FinishFields
            clip={selected}
            localMs={selected ? Math.round(locateTime(project.clips, playheadMs)?.localMs ?? 0) : null}
            subtitles={project.subtitles}
            onTransition={(transition, transitionMs) => {
              if (!selected) return;
              setProject((current) => setTransition(current, selected.id, transition, transitionMs));
            }}
            onGrade={(grade) => {
              if (!selected) return;
              setProject((current) => setGrade(current, selected.id, grade));
            }}
            onAddKeyframe={() => {
              if (!selected) return;
              const located = locateTime(project.clips, playheadMs);
              if (!located || located.clip.id !== selected.id) {
                setStatus("播放头不在这个片段上");
                return;
              }
              setProject((current) => addKeyframe(current, selected.id, Math.round(located.localMs), selected.zoom));
              setStatus("已记下这一帧的放大");
            }}
            onClearKeyframes={() => {
              if (!selected) return;
              setProject((current) => clearKeyframes(current, selected.id));
            }}
            onAddSubtitle={(text) => {
              const id = crypto.randomUUID();
              setProject((current) => addSubtitle(current, { id, text, timelineInMs: playheadMs, durationMs: 2000 }));
              setStatus("已加字幕");
            }}
            onDeleteSubtitle={(id) => setProject((current) => deleteSubtitle(current, id))}
          />
          <ModelCut
            project={project}
            disabled={!backend?.ok}
            onApply={(next, summary) => {
              setPlaying(false);
              setProject(next);
              setSelectedId(next.clips[0]?.id ?? null);
              setPlayheadMs(0);
              playheadRef.current = 0;
              setStatus(summary);
            }}
          />
        </aside>
      </section>
      <TimelineView
        clips={project.clips}
        assets={project.assets}
        playheadMs={playheadMs}
        selectedId={selectedId}
        thumbs={thumbs}
        onSelect={setSelectedId}
        onSeek={seek}
        onTrim={(id, patch) => {
          setProject((current) => trimClip(current, id, patch));
        }}
        onReorder={onReorder}
        musicLanes={project.music.map((clip) => ({
          id: clip.id,
          name: project.musicAssets.find((asset) => asset.id === clip.assetId)?.name ?? "音乐",
          startMs: clip.timelineInMs,
          durationMs: clip.outMs - clip.inMs,
        }))}
        overlayLanes={project.overlays.map((clip) => ({
          id: clip.id,
          name: project.overlayAssets.find((asset) => asset.id === clip.assetId)?.name ?? "贴图",
          startMs: clip.timelineInMs,
          durationMs: clip.durationMs,
        }))}
        onLaneMove={(kind, id, timelineInMs) => {
          setProject((current) =>
            kind === "music" ? trimMusic(current, id, { timelineInMs }) : placeOverlay(current, id, { timelineInMs }),
          );
        }}
      />
      <MusicPlayback clips={project.music} assets={project.musicAssets} playheadMs={playheadMs} playing={playing} />
      <footer className="footer">
        <p data-testid="status">{status}</p>
        <p data-testid="backend" data-ok={backend?.ok ? "true" : "false"}>
          {backend?.message ?? "正在检查 FFmpeg…"}
        </p>
        <p className="export-path" data-testid="export-output" data-path={exportPath}>
          {exportPath ? `成片 ${exportPath}` : ""}
        </p>
      </footer>
    </main>
  );
}

function dragRect(start: NormPoint, end: NormPoint): NormRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(start.x - end.x),
    h: Math.abs(start.y - end.y),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}
