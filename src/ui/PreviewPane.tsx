import { useLayoutEffect, useState, type PointerEvent, type RefObject } from "react";
import { formatTime } from "./format";

export type FrameView = {
  status: "empty" | "decoding" | "ready" | "error";
  sourceMs: number | null;
  checksum: number | null;
  glChecksum: number | null;
  pixel: [number, number, number] | null;
};

export type NormRect = { x: number; y: number; w: number; h: number };
export type NormPoint = { x: number; y: number };
export type OverlayView = { id: string; url: string; x: number; y: number; w: number; h: number };

export function PreviewPane(props: {
  frame: FrameView;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  zoomArmed: boolean;
  zoomDraft: NormRect | null;
  onZoomDown: (point: NormPoint) => void;
  onZoomMove: (point: NormPoint) => void;
  onZoomUp: (point: NormPoint) => void;
  overlays: OverlayView[];
  captions: string[];
}) {
  const { frame, canvasRef, zoomArmed, zoomDraft, onZoomDown, onZoomMove, onZoomUp, overlays, captions } = props;
  const box = useDraftBox(canvasRef, zoomDraft);
  return (
    <section className="preview" aria-label="预览">
      <div className="preview-stage">
        <canvas
          ref={canvasRef}
          data-testid="preview-canvas"
          data-status={frame.status}
          data-source-ms={frame.sourceMs ?? ""}
          data-checksum={frame.checksum ?? ""}
          data-gl-checksum={frame.glChecksum ?? ""}
          data-pixel={frame.pixel ? frame.pixel.join(",") : ""}
          width={16}
          height={9}
        />
        {zoomArmed ? (
          <div
            className="zoom-overlay"
            data-testid="zoom-overlay"
            onPointerDown={(event) => {
              const point = canvasPoint(event, canvasRef.current, false);
              if (!point) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              onZoomDown(point);
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const point = canvasPoint(event, canvasRef.current, true);
              if (point) onZoomMove(point);
            }}
            onPointerUp={(event) => {
              const point = canvasPoint(event, canvasRef.current, true);
              if (point) onZoomUp(point);
            }}
          />
        ) : null}
        {box ? <div className="zoom-box" style={box} /> : null}
        <OverlayImages canvasRef={canvasRef} overlays={overlays} />
        {captions.map((text, index) => (
          <p key={`${text}-${index}`} className="caption" data-testid="caption">
            {text}
          </p>
        ))}
      </div>
      <p className="preview-meta">
        {frame.status === "ready" && frame.sourceMs !== null
          ? `源时间 ${formatTime(frame.sourceMs)}`
          : frame.status === "decoding"
            ? "正在解码…"
            : frame.status === "error"
              ? "这一帧没有解出来"
              : "导入视频后在这里预览"}
      </p>
    </section>
  );
}

function OverlayImages(props: { canvasRef: RefObject<HTMLCanvasElement | null>; overlays: OverlayView[] }) {
  const { canvasRef, overlays } = props;
  const [boxes, setBoxes] = useState<Array<OverlayView & { left: number; top: number; width: number; height: number }>>([]);
  useLayoutEffect(() => {
    const place = () => {
      const canvas = canvasRef.current;
      const stage = canvas?.parentElement;
      if (!canvas || !stage) {
        setBoxes([]);
        return;
      }
      const canvasBox = canvas.getBoundingClientRect();
      const stageBox = stage.getBoundingClientRect();
      setBoxes(
        overlays.map((item) => ({
          ...item,
          left: canvasBox.left - stageBox.left + item.x * canvasBox.width,
          top: canvasBox.top - stageBox.top + item.y * canvasBox.height,
          width: item.w * canvasBox.width,
          height: item.h * canvasBox.height,
        })),
      );
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [canvasRef, overlays]);
  return (
    <>
      {boxes.map((item) => (
        <img
          key={item.id}
          className="overlay-preview"
          data-testid="overlay-preview"
          data-id={item.id}
          src={item.url}
          alt=""
          draggable={false}
          style={{ left: item.left, top: item.top, width: item.width, height: item.height }}
        />
      ))}
    </>
  );
}

function useDraftBox(canvasRef: RefObject<HTMLCanvasElement | null>, draft: NormRect | null) {
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const stage = canvas?.parentElement;
    if (!canvas || !stage || !draft) {
      setBox(null);
      return;
    }
    const canvasBox = canvas.getBoundingClientRect();
    const stageBox = stage.getBoundingClientRect();
    setBox({
      left: canvasBox.left - stageBox.left + draft.x * canvasBox.width,
      top: canvasBox.top - stageBox.top + draft.y * canvasBox.height,
      width: draft.w * canvasBox.width,
      height: draft.h * canvasBox.height,
    });
  }, [canvasRef, draft]);
  return box;
}

function canvasPoint(event: PointerEvent<HTMLElement>, canvas: HTMLCanvasElement | null, clamp: boolean): NormPoint | null {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return null;
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  if (!clamp && (x < 0 || y < 0 || x > 1 || y > 1)) return null;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}
