import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { isIpcError } from '../lib/ipc';
import { useDrawerFocus, useEscape, useHold } from './escape';

// 서랍 안에 놓이는 쪽지 모양의 물음 창. 두 서랍이 함께 쓴다.
// 세 가지다: 예·아니오를 묻기(confirm), 글자를 받기(prompt), 여럿 가운데 고르기(choose).
// 열려 있는 동안에는 서랍이 닫히지 않는다. Esc나 "그만두기"로 닫는다.

/** 단추를 눌렀을 때 할 일. 거절되면(Rust의 `{ code, message }`) 그 말을 쪽지에 보여 주고 닫지 않는다 */
type Run = () => void | Promise<unknown>;

export type DialogSpec =
  | { kind: 'confirm'; title: string; body?: string; confirm: string; danger?: boolean; onConfirm: Run }
  | { kind: 'prompt'; title: string; label: string; value: string; max: number; confirm: string; onConfirm: (value: string) => void | Promise<unknown> }
  | { kind: 'choose'; title: string; body?: string; options: { label: string; danger?: boolean; onPick: Run }[] };

interface Props {
  spec: DialogSpec;
  onClose: () => void;
}

export function NoteDialog({ spec, onClose }: Props) {
  const titleId = useId();
  const [value, setValue] = useState(spec.kind === 'prompt' ? spec.value : '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLButtonElement>(null);

  useHold(true, 'dialog');
  useEscape(true, onClose);
  // 글자를 받을 때만 창에 포커스를 가져온다. 나머지는 마우스로 답한다.
  useDrawerFocus(spec.kind === 'prompt');

  useEffect(() => {
    if (spec.kind === 'prompt') {
      input.current?.focus();
      input.current?.select();
    } else {
      first.current?.focus({ preventScroll: true });
    }
  }, [spec.kind]);

  const run = (work: Run) => {
    setBusy(true);
    setProblem('');
    Promise.resolve()
      .then(work)
      .then(onClose)
      .catch((error: unknown) => {
        setProblem(isIpcError(error) ? error.message : '하지 못했어요. 다시 해 주세요');
        setBusy(false);
      });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (spec.kind === 'prompt') run(() => spec.onConfirm(value));
    if (spec.kind === 'confirm') run(spec.onConfirm);
  };

  return (
    <div className="dialog-scrim">
      <form className="paper-note dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={submit}>
        <h2 id={titleId} className="dialog-title">
          {spec.title}
        </h2>
        {spec.kind !== 'prompt' && spec.body && <p className="dialog-body">{spec.body}</p>}

        {spec.kind === 'prompt' && (
          <label className="dialog-field">
            <span>{spec.label}</span>
            <input ref={input} type="text" className="text-input" value={value} maxLength={spec.max} onChange={(e) => setValue(e.target.value)} />
          </label>
        )}

        {spec.kind === 'choose' && (
          <div className="dialog-options">
            {spec.options.map((option, index) => (
              <button
                key={option.label}
                ref={index === 0 ? first : undefined}
                type="button"
                className={option.danger ? 'button button-danger' : 'button'}
                disabled={busy}
                onClick={() => run(option.onPick)}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}

        {problem && (
          <p className="dialog-problem" role="alert">
            {problem}
          </p>
        )}

        <div className="dialog-actions">
          {spec.kind !== 'choose' && (
            <button
              ref={spec.kind === 'confirm' ? first : undefined}
              type="submit"
              className={spec.kind === 'confirm' && spec.danger ? 'button button-danger' : 'button button-primary'}
              disabled={busy || (spec.kind === 'prompt' && value.trim() === '')}
            >
              {spec.confirm}
            </button>
          )}
          <button type="button" className="button" onClick={onClose}>
            그만두기
          </button>
        </div>
      </form>
    </div>
  );
}
