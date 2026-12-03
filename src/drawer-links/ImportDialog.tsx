import { useEffect, useId, useState, type FormEvent } from 'react';
import { useEscape, useHold } from '../drawer/escape';
import { invoke, isIpcError } from '../lib/ipc';
import type { BookmarkProfile, BookmarkSelection, ImportResult } from '../lib/types';

// 즐겨찾기 가져오기 (docs/02-ux-spec.md 4절 "넣기", docs/04-data-model.md 8절).
// 크롬·엣지·웨일에서 찾은 즐겨찾기 묶음을 보여 주고, 고른 묶음을 카테고리로 만든다.
// 묶음 하나가 카테고리 하나다. 이미 있는 주소는 건너뛴다.

interface Props {
  onDone: (result: ImportResult) => void;
  onClose: () => void;
  /** 서랍 안에 띄웠는가. 설정 창에서는 닫힘을 막을 서랍이 없다 (기본 true) */
  inDrawer?: boolean;
}

const keyOf = (profile: BookmarkProfile, group: string) => `${profile.browser}\n${profile.profile}\n${group}`;

export function ImportDialog({ onDone, onClose, inDrawer = true }: Props) {
  const titleId = useId();
  const [profiles, setProfiles] = useState<BookmarkProfile[] | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useHold(inDrawer, 'dialog');
  useEscape(true, onClose);

  useEffect(() => {
    let alive = true;
    invoke('bookmarks_scan').then(
      (found) => alive && setProfiles(found),
      (error: unknown) => {
        if (!alive) return;
        setProfiles([]);
        setProblem(isIpcError(error) ? error.message : '즐겨찾기를 읽지 못했어요');
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  const toggle = (key: string, on: boolean) =>
    setPicked((before) => {
      const next = new Set(before);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const toggleAll = (profile: BookmarkProfile, on: boolean) =>
    setPicked((before) => {
      const next = new Set(before);
      for (const group of profile.groups) {
        if (on) next.add(keyOf(profile, group.key));
        else next.delete(keyOf(profile, group.key));
      }
      return next;
    });

  const total = (profiles ?? []).reduce((sum, p) => sum + p.groups.filter((g) => picked.has(keyOf(p, g.key))).reduce((n, g) => n + g.count, 0), 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const selections: BookmarkSelection[] = (profiles ?? [])
      .map((p) => ({ browser: p.browser, profile: p.profile, keys: p.groups.filter((g) => picked.has(keyOf(p, g.key))).map((g) => g.key) }))
      .filter((s) => s.keys.length > 0);
    if (selections.length === 0) return;
    setBusy(true);
    setProblem('');
    invoke('bookmarks_import', { selections }).then(
      (result) => {
        onDone(result);
        onClose();
      },
      (error: unknown) => {
        setProblem(isIpcError(error) ? error.message : '가져오지 못했어요. 다시 해 주세요');
        setBusy(false);
      },
    );
  };

  return (
    <div className="dialog-scrim">
      <form className="paper-note dialog import-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={submit}>
        <h2 id={titleId} className="dialog-title">
          즐겨찾기 가져오기
        </h2>

        {profiles === null && <p className="dialog-body">브라우저의 즐겨찾기를 찾고 있어요.</p>}
        {profiles?.length === 0 && !problem && <p className="dialog-body">크롬, 엣지, 웨일에서 가져올 즐겨찾기를 찾지 못했어요.</p>}
        {profiles && profiles.length > 0 && (
          <>
            <p className="dialog-body">고른 묶음마다 카테고리가 하나씩 생겨요. 이미 있는 주소는 건너뛰어요.</p>
            <div className="import-list">
              {profiles.map((profile) => {
                const all = profile.groups.every((g) => picked.has(keyOf(profile, g.key)));
                return (
                  <fieldset key={`${profile.browser}/${profile.profile}`} className="import-profile">
                    <legend>
                      {profile.browserName} · {profile.profileName}
                    </legend>
                    <label className="import-group">
                      <input type="checkbox" checked={all} onChange={(e) => toggleAll(profile, e.target.checked)} />
                      <span className="import-group-name">모두 고르기</span>
                    </label>
                    {profile.groups.map((group) => (
                      <label key={group.key} className="import-group">
                        <input type="checkbox" checked={picked.has(keyOf(profile, group.key))} onChange={(e) => toggle(keyOf(profile, group.key), e.target.checked)} />
                        <span className="import-group-name">{group.name}</span>
                        <span className="import-group-count">{group.count}개</span>
                      </label>
                    ))}
                  </fieldset>
                );
              })}
            </div>
          </>
        )}

        {problem && (
          <p className="dialog-problem" role="alert">
            {problem}
          </p>
        )}

        <div className="dialog-actions">
          {profiles && profiles.length > 0 && (
            <button type="submit" className="button button-primary" disabled={busy || total === 0}>
              {total > 0 ? `${total}개 가져오기` : '가져오기'}
            </button>
          )}
          <button type="button" className="button" onClick={onClose}>
            {profiles?.length === 0 ? '닫기' : '그만두기'}
          </button>
        </div>
      </form>
    </div>
  );
}
