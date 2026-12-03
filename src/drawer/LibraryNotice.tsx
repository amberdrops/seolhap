import { useState } from 'react';
import { invoke, isIpcError } from '../lib/ipc';
import type { BackupInfo, LibraryStatus } from '../lib/types';

// 데이터 파일을 읽지 못했을 때 서랍 안에 놓이는 쪽지 (docs/04-data-model.md 4·6절).
// 깨진 파일은 Rust가 따로 옮겨 두었고, 사용자가 정하기 전에는 아무것도 저장하지 않는다.

/** `2026-11-29T09:00:00` → `11월 29일 오전 9:00` */
export function formatBackupTime(createdAt: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(createdAt);
  if (!match) return createdAt;
  const [month, day, hour, minute] = match.slice(1).map(Number);
  const half = hour < 12 ? '오전' : '오후';
  return `${month}월 ${day}일 ${half} ${hour % 12 || 12}:${String(minute).padStart(2, '0')}`;
}

function describe(backup: BackupInfo): string {
  const when = `${formatBackupTime(backup.createdAt)}에 만든 것`;
  if (backup.apps === null || backup.links === null) return `가장 최근 백업은 ${when}이에요.`;
  return `가장 최근 백업은 ${when}이고, 앱 ${backup.apps}개와 링크 ${backup.links}개가 들어 있어요.`;
}

export function LibraryNotice({ status }: { status: LibraryStatus }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  if (status.state === 'ok') return null;

  if (status.state === 'newer') {
    return (
      <p className="paper-note library-notice" role="status" data-testid="library-notice">
        더 새 버전의 설합에서 만든 데이터예요. 볼 수만 있고, 바꾼 내용은 저장되지 않아요.
      </p>
    );
  }

  const run = (request: Promise<void>) => {
    setBusy(true);
    setProblem('');
    request
      .catch((error: unknown) => setProblem(isIpcError(error) ? error.message : '하지 못했어요. 다시 눌러 주세요'))
      .finally(() => setBusy(false));
  };
  const { backup, brokenFile } = status;

  return (
    <section className="paper-note library-notice" role="alert" data-testid="library-notice">
      <h2 className="library-notice-title">데이터 파일을 읽지 못했어요</h2>
      <p>
        {brokenFile ? (
          <>
            읽지 못한 파일은 지우지 않고 <strong>{brokenFile}</strong>으로 옮겨 뒀어요.
          </>
        ) : (
          '읽지 못한 파일은 그대로 뒀어요.'
        )}
      </p>
      <p>{backup ? `${describe(backup)} 이 백업을 읽을까요?` : '읽을 수 있는 백업이 없어요. 빈 서랍으로 시작할까요?'}</p>
      <div className="library-notice-actions">
        {backup && (
          <button type="button" className="button button-primary" disabled={busy} onClick={() => run(invoke('backup_restore', { name: backup.name }))}>
            백업에서 읽기
          </button>
        )}
        <button type="button" className={backup ? 'button' : 'button button-primary'} disabled={busy} onClick={() => run(invoke('library_start_empty'))}>
          빈 서랍으로 시작하기
        </button>
      </div>
      {problem && (
        <p className="library-notice-problem" role="status">
          {problem}
        </p>
      )}
    </section>
  );
}
