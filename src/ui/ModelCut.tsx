import { useState } from "react";
import { suggestCut } from "../media/client";
import { applyDecision, cutPrompt, extractDecision } from "../model/decisions";
import type { Project } from "../model/timeline";

const BASE_KEY = "sve.modelBase";
const MODEL_KEY = "sve.modelName";

export function ModelCut(props: {
  project: Project;
  disabled: boolean;
  onApply: (project: Project, summary: string) => void;
}) {
  const { project, disabled, onApply } = props;
  const [baseUrl, setBaseUrl] = useState(() => stored(BASE_KEY, "https://api.openai.com/v1"));
  const [model, setModel] = useState(() => stored(MODEL_KEY, "gpt-4o-mini"));
  const [apiKey, setApiKey] = useState("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function onCut() {
    const trimmed = goal.trim();
    if (trimmed.length < 2 || trimmed.length > 500) {
      setNote("请用一两句话写明粗剪目标");
      return;
    }
    if (project.clips.length === 0) {
      setNote("先导入视频");
      return;
    }
    setBusy(true);
    setNote("正在向模型要一版粗剪…");
    try {
      const content = await suggestCut({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey,
        prompt: cutPrompt(project, trimmed),
      });
      const decision = extractDecision(content);
      const next = applyDecision(project, decision, () => crypto.randomUUID());
      window.localStorage.setItem(BASE_KEY, baseUrl.trim());
      window.localStorage.setItem(MODEL_KEY, model.trim());
      onApply(next, decision.summary);
      setNote(decision.summary);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="model-cut">
      <h2>智能粗剪</h2>
      <label className="field">
        <span>接口地址</span>
        <input data-testid="model-base" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
      </label>
      <label className="field">
        <span>模型</span>
        <input data-testid="model-name" value={model} onChange={(event) => setModel(event.target.value)} />
      </label>
      <label className="field">
        <span>密钥</span>
        <input data-testid="model-key" type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
      </label>
      <label className="field">
        <span>目标</span>
        <input data-testid="model-goal" value={goal} onChange={(event) => setGoal(event.target.value)} />
      </label>
      <button type="button" data-testid="model-cut" disabled={disabled || busy} onClick={() => void onCut()}>
        {busy ? "粗剪中" : "按目标粗剪"}
      </button>
      <p className="hint" data-testid="model-note">
        {note || "填写一个 OpenAI 兼容接口。模型只返回剪辑决定，不会直接改文件。密钥只留在这台电脑上，不写入工程。"}
      </p>
    </section>
  );
}

function stored(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}
