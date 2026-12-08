import { useEffect, useState } from "react";

export function NumberField(props: {
  testId: string;
  label: string;
  value: number;
  onCommit: (value: number) => void;
}) {
  const { testId, label, value, onCommit } = props;
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [focused, value]);

  function commit(nextDraft = draft) {
    const parsed = Number(nextDraft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    onCommit(Math.round(parsed));
  }

  return (
    <label className="field">
      <span>{label}</span>
      <input
        data-testid={testId}
        type="number"
        inputMode="numeric"
        value={draft}
        onFocus={() => setFocused(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
            event.currentTarget.blur();
          }
        }}
        onWheel={(event) => event.currentTarget.blur()}
      />
    </label>
  );
}
