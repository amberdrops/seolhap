import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { isIpcError } from '../lib/ipc';

// 한 줄 알림. 서랍 아래쪽에 잠깐 떴다 사라진다 (docs/02-ux-spec.md 3절 "결과와 오류는 … 한 줄로 알린다").

interface Toast {
  text: string;
  tone: 'info' | 'error';
  key: number;
}

export interface ToastApi {
  /** 알림을 띄운다. 오류는 조금 더 오래 보인다 */
  say: (text: string, tone?: Toast['tone']) => void;
  /** 명령이 거절한 까닭을 그대로 보여 준다 (Rust의 `{ code, message }`) */
  fail: (error: unknown) => void;
  /** 서랍 틀 안에 그려 넣을 것 */
  node: ReactNode;
}

export function useToast(): ToastApi {
  const [toast, setToast] = useState<Toast | null>(null);

  const say = useCallback((text: string, tone: Toast['tone'] = 'info') => setToast({ text, tone, key: Date.now() }), []);
  const fail = useCallback((error: unknown) => say(isIpcError(error) ? error.message : '하지 못했어요. 다시 해 주세요', 'error'), [say]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.tone === 'error' ? 7000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const node = toast && (
    <p key={toast.key} className={toast.tone === 'error' ? 'toast toast-error' : 'toast'} role={toast.tone === 'error' ? 'alert' : 'status'}>
      {toast.text}
    </p>
  );
  return { say, fail, node };
}
