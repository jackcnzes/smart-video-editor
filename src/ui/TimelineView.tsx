import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Asset, Clip } from "../model/timeline";
import { clipDuration } from "../model/timeline";
import { PX_PER_SECOND, formatTime } from "./format";

export type LaneItem = { id: string; name: string; startMs: number; durationMs: number };

export function TimelineView(props: {
  clips: Clip[];
  assets: Asset[];
  playheadMs: number;
  selectedId: string | null;
  thumbs: Record<string, string[]>;
  onSelect: (id: string) => void;
  onSeek: (ms: number) => void;
  onTrim: (id: string, patch: { inMs?: number; outMs?: number }) => void;
  onReorder: (from: number, insertAt: number) => void;
  musicLanes: LaneItem[];
  overlayLanes: LaneItem[];
  onLaneMove: (kind: "music" | "overlay", id: string, timelineInMs: number) => void;
}) {
  const { clips, assets, playheadMs, selectedId, thumbs, onSelect, onSeek, onTrim, onReorder, musicLanes, overlayLanes, onLaneMove } = props;
  const contentRef = useRef<HTMLDivElement>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropInsert, setDropInsert] = useState<number | null>(null);
  const offsets: number[] = [];
  let cursor = 0;
  for (const clip of clips) {
    offsets.push(cursor);
    cursor += clipDuration(clip);
  }
  const laneEnd = Math.max(
    0,
    ...musicLanes.map((item) => item.startMs + item.durationMs),
    ...overlayLanes.map((item) => item.startMs + item.durationMs),
  );
  const width = Math.max((Math.max(cursor, laneEnd) / 1000) * PX_PER_SECOND + 48, 480);

  function seekAt(clientX: number) {
    const content = contentRef.current;
    if (!content) return;
    const rect = content.getBoundingClientRect();
    onSeek(((clientX - rect.left) / PX_PER_SECOND) * 1000);
  }

  function insertionIndex(clientX: number, from: number): number {
    const nodes = Array.from(contentRef.current?.querySelectorAll<HTMLElement>("[data-testid=clip]") ?? []);
    let insert = 0;
    for (const node of nodes) {
      const index = Number(node.dataset.index);
      if (index === from) continue;
      const rect = node.getBoundingClientRect();
      if (clientX > rect.left + rect.width / 2) insert += 1;
    }
    return insert;
  }

  function onClipPointerDown(event: ReactPointerEvent<HTMLElement>, index: number) {
    if ((event.target as HTMLElement).closest("[data-handle]")) return;
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 6) {
        dragging = true;
        setDragFrom(index);
      }
      if (dragging) setDropInsert(insertionIndex(ev.clientX, index));
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (dragging) onReorder(index, insertionIndex(ev.clientX, index));
      else onSelect(clips[index].id);
      setDragFrom(null);
      setDropInsert(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function onTrimDown(event: ReactPointerEvent<HTMLElement>, edge: "in" | "out", clip: Clip) {
    event.stopPropagation();
    event.preventDefault();
    const startX = event.clientX;
    const startIn = clip.inMs;
    const startOut = clip.outMs;
    const move = (ev: PointerEvent) => {
      const delta = ((ev.clientX - startX) / PX_PER_SECOND) * 1000;
      if (edge === "in") onTrim(clip.id, { inMs: startIn + delta });
      else onTrim(clip.id, { outMs: startOut + delta });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const ticks: number[] = [];
  const seconds = Math.max(1, Math.ceil(Math.max(cursor, laneEnd) / 1000));
  for (let second = 0; second <= seconds; second += 1) ticks.push(second);

  return (
    <section className="timeline-wrap" aria-label="时间线">
      <div
        className="timeline"
        data-testid="timeline"
        data-px-per-second={PX_PER_SECOND}
        data-playhead-ms={Math.round(playheadMs)}
      >
        <div className="timeline-content" ref={contentRef} style={{ width }} data-testid="timeline-content">
          <div className="ruler" data-testid="ruler" onPointerDown={(event) => seekAt(event.clientX)}>
            {ticks.map((second) => (
              <span key={second} className="tick" style={{ left: second * PX_PER_SECOND }}>
                {formatTime(second * 1000).slice(0, 5)}
              </span>
            ))}
          </div>
          <div
            className="track"
            data-testid="track"
            onPointerDown={(event) => {
              if (event.target !== event.currentTarget) return;
              seekAt(event.clientX);
            }}
          >
            {clips.length === 0 ? <p className="track-empty">时间线是空的</p> : null}
            {clips.map((clip, index) => {
              const asset = assets.find((item) => item.id === clip.assetId);
              const duration = clipDuration(clip);
              return (
                <article
                  key={clip.id}
                  data-testid="clip"
                  data-index={index}
                  data-id={clip.id}
                  data-in-ms={clip.inMs}
                  data-out-ms={clip.outMs}
                  data-selected={clip.id === selectedId ? "true" : "false"}
                  className={clip.id === selectedId ? "clip selected" : "clip"}
                  style={{
                    left: (offsets[index] / 1000) * PX_PER_SECOND,
                    width: Math.max((duration / 1000) * PX_PER_SECOND, 12),
                    opacity: dragFrom === index ? 0.72 : 1,
                  }}
                  onPointerDown={(event) => onClipPointerDown(event, index)}
                >
                  <span className="clip-name">{asset?.name ?? "缺失素材"}</span>
                  <span className="clip-range">
                    {formatTime(clip.inMs)}–{formatTime(clip.outMs)}
                  </span>
                  <div className="filmstrip">
                    {(thumbs[clip.assetId] ?? []).map((url) => (
                      <img key={url} src={url} alt="" draggable={false} />
                    ))}
                  </div>
                  <div
                    className="trim trim-in"
                    data-testid="trim-in"
                    data-handle="in"
                    onPointerDown={(event) => onTrimDown(event, "in", clip)}
                  />
                  <div
                    className="trim trim-out"
                    data-testid="trim-out"
                    data-handle="out"
                    onPointerDown={(event) => onTrimDown(event, "out", clip)}
                  />
                </article>
              );
            })}
            {dragFrom !== null && dropInsert !== null ? (
              <div className="drop-line" style={{ left: gapLeft(clips, dragFrom, dropInsert) }} />
            ) : null}
            <div className="playhead" data-testid="playhead" style={{ left: (playheadMs / 1000) * PX_PER_SECOND }} />
          </div>
          <Lane kind="music" label="音乐" items={musicLanes} selectedId={selectedId} onSelect={onSelect} onMove={onLaneMove} />
          <Lane kind="overlay" label="贴图" items={overlayLanes} selectedId={selectedId} onSelect={onSelect} onMove={onLaneMove} />
        </div>
      </div>
    </section>
  );
}

function Lane(props: {
  kind: "music" | "overlay";
  label: string;
  items: LaneItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onMove: (kind: "music" | "overlay", id: string, timelineInMs: number) => void;
}) {
  const { kind, label, items, selectedId, onSelect, onMove } = props;
  return (
    <div className="lane" data-testid={`${kind}-lane`}>
      <span className="lane-label">{label}</span>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={item.id === selectedId ? "lane-block selected" : "lane-block"}
          data-testid={kind === "music" ? "music-clip" : "overlay-clip"}
          data-id={item.id}
          data-timeline-in={item.startMs}
          data-duration={item.durationMs}
          style={{ left: 28 + (item.startMs / 1000) * PX_PER_SECOND, width: Math.max((item.durationMs / 1000) * PX_PER_SECOND, 12) }}
          onPointerDown={(event) => {
            event.stopPropagation();
            const startX = event.clientX;
            const start = item.startMs;
            const move = (ev: PointerEvent) => {
              const delta = ((ev.clientX - startX) / PX_PER_SECOND) * 1000;
              onMove(kind, item.id, Math.max(0, Math.round(start + delta)));
            };
            const up = () => {
              window.removeEventListener("pointermove", move);
              window.removeEventListener("pointerup", up);
              onSelect(item.id);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
          }}
        >
          {item.name}
        </button>
      ))}
    </div>
  );
}

function gapLeft(clips: Clip[], from: number, insertAt: number): number {
  let seen = 0;
  let ms = 0;
  for (let index = 0; index < clips.length; index += 1) {
    if (index === from) continue;
    if (seen === insertAt) break;
    ms += clipDuration(clips[index]);
    seen += 1;
  }
  return (ms / 1000) * PX_PER_SECOND;
}
