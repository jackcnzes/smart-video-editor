import type { RefObject } from "react";
import { formatTime } from "./format";

export type FrameView = {
  status: "empty" | "decoding" | "ready" | "error";
  sourceMs: number | null;
  checksum: number | null;
  glChecksum: number | null;
};

export function PreviewPane(props: { frame: FrameView; canvasRef: RefObject<HTMLCanvasElement | null> }) {
  const { frame, canvasRef } = props;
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
          width={16}
          height={9}
        />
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
