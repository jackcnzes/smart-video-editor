import { useState } from "react";
import type { Grade } from "../model/picture";
import type { Clip, Subtitle } from "../model/timeline";
import { NumberField } from "./NumberField";

export function FinishFields(props: {
  clip: Clip | null;
  localMs: number | null;
  subtitles: Subtitle[];
  onTransition: (transition: "cut" | "fade" | "dissolve", transitionMs: number) => void;
  onGrade: (grade: Grade) => void;
  onAddKeyframe: () => void;
  onClearKeyframes: () => void;
  onAddSubtitle: (text: string) => void;
  onDeleteSubtitle: (id: string) => void;
}) {
  const { clip, localMs, subtitles, onTransition, onGrade, onAddKeyframe, onClearKeyframes, onAddSubtitle, onDeleteSubtitle } = props;
  const [text, setText] = useState("");
  const grade = clip?.grade ?? { brightness: 0, contrast: 1, saturation: 1 };

  return (
    <>
      {clip ? (
        <>
          <h2>转场和调色</h2>
          <label className="field">
            <span>转场</span>
            <select
              data-testid="transition"
              value={clip.transition}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "cut" || value === "fade" || value === "dissolve") onTransition(value, clip.transitionMs);
              }}
            >
              <option value="cut">硬切</option>
              <option value="fade">淡入</option>
              <option value="dissolve">叠化</option>
            </select>
          </label>
          <NumberField
            testId="transition-ms"
            label="转场毫秒"
            value={clip.transitionMs}
            onCommit={(transitionMs) => onTransition(clip.transition, transitionMs)}
          />
          <NumberField
            testId="grade-brightness"
            label="亮度"
            value={Math.round(grade.brightness * 100)}
            onCommit={(value) => onGrade({ ...grade, brightness: value / 100 })}
          />
          <NumberField
            testId="grade-contrast"
            label="对比度"
            value={Math.round(grade.contrast * 100)}
            onCommit={(value) => onGrade({ ...grade, contrast: value / 100 })}
          />
          <NumberField
            testId="grade-saturation"
            label="饱和度"
            value={Math.round(grade.saturation * 100)}
            onCommit={(value) => onGrade({ ...grade, saturation: value / 100 })}
          />
          <p className="hint" data-testid="keyframe-count" data-count={clip.keyframes.length}>
            {clip.keyframes.length === 0 ? "还没有关键帧。" : `${clip.keyframes.length} 个放大关键帧。`}
            {localMs === null ? "" : ` 播放头在片段内 ${localMs} 毫秒。`}
          </p>
          <div className="zoom-actions">
            <button type="button" data-testid="keyframe-add" onClick={onAddKeyframe}>
              记下放大
            </button>
            <button type="button" data-testid="keyframe-clear" disabled={clip.keyframes.length === 0} onClick={onClearKeyframes}>
              清除关键帧
            </button>
          </div>
        </>
      ) : null}
      <h2>字幕</h2>
      <label className="field">
        <span>字幕</span>
        <input data-testid="subtitle-text" value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <button
        type="button"
        data-testid="subtitle-add"
        onClick={() => {
          const next = text.trim();
          if (!next) return;
          onAddSubtitle(next);
          setText("");
        }}
      >
        加到播放头
      </button>
      <ul className="assets">
        {subtitles.map((item) => (
          <li key={item.id}>
            <span data-testid="subtitle-item">{item.text}</span>
            <button type="button" onClick={() => onDeleteSubtitle(item.id)}>
              删除
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
