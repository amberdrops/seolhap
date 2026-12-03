import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { useDrawerFocus, useEscape, useHold } from '../drawer/escape';
import { isIpcError } from '../lib/ipc';
import { addressFromText, callNumber, displayUrl, openedAgo } from '../lib/links';
import type { Category, LinkBrowser, LinkCard } from '../lib/types';

// 카드 앞면: 꺼낸 카드. 서랍 창 안에서 목록 위에 겹쳐 뜬다 (docs/02-ux-spec.md 4절 "카드 앞면").
// 보기(분류번호, 마지막으로 연 때, 이름, 주소, 메모, 단추)와 고치기를 겸한다.
// 시안에서는 서랍 밖 왼쪽에 놓여 있지만, 첫 버전은 서랍 창 안에 띄운다.

const TITLE_MAX = 60;
const MEMO_MAX = 200;
const BADGE_MAX = 2;

const BROWSERS: { value: LinkBrowser; label: string }[] = [
  { value: 'default', label: '기본 브라우저' },
  { value: 'edge', label: '엣지' },
  { value: 'chrome', label: '크롬' },
  { value: 'whale', label: '웨일' },
];

/** 고치기에서 적은 값 */
export interface FaceValues {
  title: string;
  url: string;
  memo: string;
  badge: string;
  browser: LinkBrowser;
  categoryId: string;
}

interface ViewProps {
  card: LinkCard;
  category: Category;
  /** 서랍 안쪽(.drawer-inside) 기준의 자리 */
  position: { left: number; top: number };
  /** 꺼내 둔 카드인가. 아니면 마우스를 올려 잠깐 나온 것이라 마우스가 떠나면 들어간다 */
  sticky: boolean;
  /** 윗변에 꽂을 클립 (설정의 links.faceClip) */
  clip: 'flower' | 'plain';
  onOpen: () => void;
  onEdit: () => void;
  onPin: () => void;
  onRemove: () => void;
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

const PETALS = [0, 72, 144, 216, 288];

/**
 * 꺼낸 카드 윗변에 꽂힌 꽃 클립 (장식, 보기에서만). `flower-clip` 에셋이 있으면 그 그림으로 바뀐다.
 * 40×72 상자의 위에서 22px이 카드 윗변이다: 꽃은 카드 밖에, 클립은 카드 위에 걸친다.
 */
function FlowerClip() {
  return (
    <span className="face-clip face-clip-flower" aria-hidden="true">
      <svg viewBox="0 0 40 72">
        <path className="face-clip-wire" d="M22 30V61a4 4 0 0 1-8 0V25a6 6 0 0 1 12 0V65" />
        <path className="face-clip-leaf" d="M20 22c-6 1-9 5-9 9 5-1 8-4 9-9zM20 22c6 1 9 5 9 9-5-1-8-4-9-9z" />
        {PETALS.map((turn) => (
          <ellipse key={turn} className="face-clip-petal" cx="20" cy="7.5" rx="5" ry="6.5" transform={`rotate(${turn} 20 14)`} />
        ))}
        <circle className="face-clip-heart" cx="20" cy="14" r="3.2" />
      </svg>
    </span>
  );
}

/**
 * 꽃 없는 황동 클립 (설정에서 고른다). `paper-clip` 에셋이 있으면 그 그림으로 바뀐다.
 * 24×56 상자의 위에서 16px이 카드 윗변이다.
 */
function PlainClip() {
  return (
    <span className="face-clip face-clip-plain" aria-hidden="true">
      <svg viewBox="0 0 24 56">
        <path className="face-clip-wire" d="M14 16V45a4 4 0 0 1-8 0V9a6 6 0 0 1 12 0V49" />
      </svg>
    </span>
  );
}

/**
 * 보기. 살짝 기울어(−2°) 놓인다.
 * 카드는 `card-face` 에셋의 크기(340×204) 그대로다. 에셋에는 줄과 구멍이 그려져 있어 늘릴 수 없으므로
 * 단추는 카드 밖 아래에 따로 둔다 (docs/05-assets.md 4절).
 */
export function CardFaceView({ card, category, position, sticky, clip, onOpen, onEdit, onPin, onRemove, onClose, onPointerEnter, onPointerLeave }: ViewProps) {
  const titleId = useId();
  // 꺼내 둔 동안에는 서랍이 닫히지 않는다. 바깥을 누르거나 Esc를 누르면 다시 꽂힌다.
  useHold(sticky, 'face');
  useEscape(sticky, onClose);

  return (
    <>
      {sticky && <div className="face-scrim" onPointerDown={onClose} />}
      <div
        className="face-wrap"
        role="dialog"
        aria-labelledby={titleId}
        style={{ ...position, '--category-color': category.color } as CSSProperties}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        <article className="card-face">
          <div className="face-line" aria-hidden="true" />
          <div className="face-top">
            <span>{callNumber(category, card.id)}</span>
            <span>{openedAgo(card.lastOpenedAt)}</span>
          </div>
          <h2 id={titleId} className="face-title" title={card.title}>
            {card.title}
          </h2>
          <span className="face-url" title={card.url}>
            {displayUrl(card.url)}
          </span>
          {card.memo && <p className="face-memo">{card.memo}</p>}
          <div className="face-hole" aria-hidden="true" />
          {clip === 'plain' ? <PlainClip /> : <FlowerClip />}
        </article>
        <div className="face-actions">
          <button type="button" className="button button-primary" onClick={onOpen}>
            열기
          </button>
          <button type="button" className="button" onClick={onEdit}>
            고치기
          </button>
          <button type="button" className="button" aria-pressed={card.pinned} onClick={onPin}>
            {card.pinned ? '고정 풀기' : '고정'}
          </button>
          <button type="button" className="button button-danger" onClick={onRemove}>
            지우기
          </button>
        </div>
      </div>
    </>
  );
}

interface EditProps {
  /** 고칠 카드. 새 카드를 만드는 중이면 null */
  card: LinkCard | null;
  category: Category;
  categories: Category[];
  /** 저장한다. 거절되면(Rust의 `{ code, message }`) 그 말을 카드에 보여 주고 닫지 않는다 */
  onSave: (values: FaceValues) => Promise<void>;
  onClose: () => void;
}

/** 고치기. 같은 카드 위에서 이름, 주소, 메모, 카테고리, 여는 브라우저, 배지 글자를 고친다 */
export function CardFaceEdit({ card, category, categories, onSave, onClose }: EditProps) {
  const titleId = useId();
  const [values, setValues] = useState<FaceValues>({
    title: card?.title ?? '',
    url: card?.url ?? '',
    memo: card?.memo ?? '',
    badge: card?.badge ?? '',
    browser: card?.browser ?? 'default',
    categoryId: category.id,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const first = useRef<HTMLInputElement>(null);

  useHold(true, 'face');
  useEscape(true, onClose);
  // 글자를 받으려고 창에 포커스를 가져온다. 닫히면 쓰던 창에 돌려준다.
  useDrawerFocus(true);

  useEffect(() => {
    first.current?.focus();
    first.current?.select();
  }, []);

  const set = <K extends keyof FaceValues>(key: K, value: FaceValues[K]) => setValues((before) => ({ ...before, [key]: value }));
  const chosen = categories.find((c) => c.id === values.categoryId) ?? category;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // 스킴 없이 적은 주소(example.com)에는 https://를 붙여 준다.
    const url = addressFromText(values.url);
    if (!url) return setProblem('http나 https로 시작하는 주소를 적어 주세요');
    setBusy(true);
    setProblem('');
    onSave({ ...values, url })
      .then(onClose)
      .catch((error: unknown) => {
        setProblem(isIpcError(error) ? error.message : '저장하지 못했어요. 다시 해 주세요');
        setBusy(false);
      });
  };

  return (
    <div className="face-scrim is-editing">
      <form
        className="card-face is-editing"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{ '--category-color': chosen.color } as CSSProperties}
        onSubmit={submit}
      >
        <div className="face-line" aria-hidden="true" />
        <div className="face-top">
          <span>{card ? callNumber(category, card.id) : `${chosen.short}-새 카드`}</span>
          <h2 id={titleId} className="face-heading">
            {card ? '카드 고치기' : '카드 더하기'}
          </h2>
        </div>

        <div className="face-form">
          {/* 새 카드는 주소부터, 있는 카드는 이름부터 고친다 */}
          {!card && (
            <label className="face-field">
              <span>주소</span>
              <input ref={first} type="text" className="text-input" inputMode="url" placeholder="https://" value={values.url} onChange={(e) => set('url', e.target.value)} />
            </label>
          )}
          <label className="face-field">
            <span>이름{!card && ' (비워 두면 주소의 사이트 이름)'}</span>
            <input ref={card ? first : undefined} type="text" className="text-input" maxLength={TITLE_MAX} value={values.title} onChange={(e) => set('title', e.target.value)} />
          </label>
          {card && (
            <label className="face-field">
              <span>주소</span>
              <input type="text" className="text-input" inputMode="url" value={values.url} onChange={(e) => set('url', e.target.value)} />
            </label>
          )}
          <label className="face-field">
            <span>메모</span>
            <textarea className="text-input" maxLength={MEMO_MAX} rows={3} value={values.memo} onChange={(e) => set('memo', e.target.value)} />
          </label>
          <div className="face-field-row">
            <label className="face-field">
              <span>카테고리</span>
              <select className="text-input" value={values.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="face-field">
              <span>여는 브라우저</span>
              <select className="text-input" value={values.browser} onChange={(e) => set('browser', e.target.value as LinkBrowser)}>
                {BROWSERS.map((b) => (
                  <option key={b.value} value={b.value}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="face-field">
            <span>배지 글자 (아이콘이 없을 때, 두 글자까지)</span>
            <input type="text" className="text-input" maxLength={BADGE_MAX} value={values.badge} onChange={(e) => set('badge', e.target.value)} />
          </label>
        </div>

        {problem && (
          <p className="dialog-problem" role="alert">
            {problem}
          </p>
        )}

        <div className="face-actions">
          <button type="submit" className="button button-primary" disabled={busy || values.url.trim() === '' || (card !== null && values.title.trim() === '')}>
            {card ? '저장' : '더하기'}
          </button>
          <button type="button" className="button" onClick={onClose}>
            그만두기
          </button>
        </div>
        <div className="face-hole" aria-hidden="true" />
      </form>
    </div>
  );
}
