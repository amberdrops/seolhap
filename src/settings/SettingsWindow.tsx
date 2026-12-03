import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ImportDialog } from '../drawer-links/ImportDialog';
import { captureMessage, comboFromKey } from '../lib/hotkey';
import { invoke, isIpcError, listen, type DeepPartial } from '../lib/ipc';
import { applyAssets, manifest, pickTheme, themeName } from '../lib/assets';
import { applyMotion } from '../lib/motion';
import { soundsAvailable } from '../lib/sound';
import { tabOn } from '../lib/tabs';
import type { AnchorOption, BackupInfo, DrawerKind, HotkeyStatus, Settings } from '../lib/types';
import { useSettings } from '../lib/useLibrary';
import pkg from '../../package.json';

/** 만든 사람 (설정 창의 "정보"). 설치 파일의 게시자와 저작권 표시도 같은 이름이다 (`tauri.conf.json`) */
const CREDIT = 'Ally Hyerim Lee(알리)';

// 설정 창 (docs/02-ux-spec.md 8절). 일반 창이다.
// 고친 것은 그 자리에서 `settings_set`으로 보내고, Rust가 저장한 뒤 모든 창에 알린다.
// 따로 "저장" 단추가 없다.

const DEFAULT_HOTKEYS: Record<DrawerKind, string> = { apps: 'Ctrl+Alt+Space', links: 'Ctrl+Alt+L' };
const PALETTE_MAX = 16;

function report(error: unknown): void {
  console.error('설정 명령이 실패했어요', error);
}

function save(patch: DeepPartial<Settings>): void {
  invoke('settings_set', { patch }).catch(report);
}

const messageOf = (error: unknown, fallback: string): string => (isIpcError(error) ? error.message : typeof error === 'string' ? error : fallback);

export function SettingsWindow() {
  const settings = useSettings();

  useEffect(() => {
    if (!settings) return;
    applyMotion(settings);
    applyAssets(settings.appearance.theme);
  }, [settings]);

  if (!settings) {
    return (
      <main className="settings">
        <h1>설정</h1>
        <p>불러오는 중이에요.</p>
      </main>
    );
  }

  const hasSound = soundsAvailable();
  // 설정에 적힌 나무 종류가 이 버전에 없으면 기본 종류로 그린다 (값은 그대로 둔다).
  const theme = pickTheme(manifest, settings.appearance.theme);

  return (
    <main className="settings">
      <h1>설정</h1>

      <Section title="위치">
        <AnchorPicker />
        <Choice
          label="켜 둘 탭"
          hint="하나만 켜면 다른 서랍은 탭도 단축키도 쓰지 않아요. 넣어 둔 것은 그대로 남아요."
          value={settings.tab.show}
          options={[
            { value: 'both', label: '둘 다' },
            { value: 'apps', label: '앱만' },
            { value: 'links', label: '링크만' },
          ]}
          onPick={(show) => save({ tab: { show } })}
        />
        <Slider
          label="쉬는 탭의 두께"
          hint="가장자리에 늘 보이는 나무 조각의 두께예요. 창의 스크롤바를 가리면 줄여 보세요."
          value={settings.tab.restThickness}
          min={6}
          max={24}
          step={1}
          unit="px"
          onCommit={(restThickness) => save({ tab: { restThickness } })}
        />
      </Section>

      <Section title="여닫기">
        <Choice
          label="여는 방식"
          value={settings.open.mode}
          options={[
            { value: 'hover', label: '머무르기', hint: '탭에 마우스를 올려 두면 열려요' },
            { value: 'click', label: '클릭만', hint: '탭을 눌러야 열려요' },
          ]}
          onPick={(mode) => save({ open: { mode } })}
        />
        <Slider
          label="머무는 시간"
          hint="탭에 이만큼 머무르면 서랍이 열려요."
          value={settings.open.dwellMs}
          min={200}
          max={1500}
          step={50}
          unit="ms"
          disabled={settings.open.mode === 'click'}
          onCommit={(dwellMs) => save({ open: { dwellMs } })}
        />
        <Slider
          label="닫힘 지연"
          hint="마우스가 서랍을 벗어난 뒤 이만큼 지나면 닫혀요."
          value={settings.open.closeDelayMs}
          min={0}
          max={2000}
          step={50}
          unit="ms"
          onCommit={(closeDelayMs) => save({ open: { closeDelayMs } })}
        />
        <Toggle
          label="실행 후 닫기"
          hint="앱을 실행하거나 링크를 열면 서랍을 닫아요. 고정해 둔 서랍은 닫지 않아요."
          checked={settings.open.closeAfterLaunch}
          onChange={(closeAfterLaunch) => save({ open: { closeAfterLaunch } })}
        />
        <Choice
          label="앱 실행"
          value={settings.open.launchClick}
          options={[
            { value: 'single', label: '한 번 클릭' },
            { value: 'double', label: '두 번 클릭' },
          ]}
          onPick={(launchClick) => save({ open: { launchClick } })}
        />
      </Section>

      <Section title="단축키">
        <Hotkeys hotkeys={settings.hotkeys} show={settings.tab.show} />
      </Section>

      <Section title="링크">
        <Slider
          label="카테고리마다 보이는 카드 수"
          hint="접어 둔 카테고리에서 이만큼만 보이고 나머지는 더미로 모여요."
          value={settings.links.visiblePerCategory}
          min={3}
          max={12}
          step={1}
          unit="장"
          onCommit={(visiblePerCategory) => save({ links: { visiblePerCategory } })}
        />
        <Choice
          label="색 표시 방식"
          value={settings.links.colorMark}
          options={[
            { value: 'stripe', label: '띠' },
            { value: 'tab', label: '탭 전체' },
            { value: 'dot', label: '점' },
          ]}
          onPick={(colorMark) => save({ links: { colorMark } })}
        />
        <Choice
          label="꺼낸 카드의 클립"
          value={settings.links.faceClip}
          options={[
            { value: 'flower', label: '꽃 클립' },
            { value: 'plain', label: '그냥 클립' },
          ]}
          onPick={(faceClip) => save({ links: { faceClip } })}
        />
        <Palette palette={settings.appearance.palette} />
        <Choice
          label="카드에 그릴 것"
          value={settings.links.cardIcon}
          options={[
            { value: 'site', label: '사이트 아이콘' },
            { value: 'letter', label: '글자' },
          ]}
          onPick={(cardIcon) => save({ links: { cardIcon } })}
        />
        <Toggle
          label="인터넷에서 사이트 아이콘 받기"
          hint="사이트 아이콘은 브라우저에 저장된 것을 써요. 켜면 브라우저에 없는 것만 그 사이트에서 받아 와요. 설합이 인터넷을 쓰는 것은 이것 하나뿐이에요."
          checked={settings.links.fetchFaviconOnline}
          onChange={(fetchFaviconOnline) => save({ links: { fetchFaviconOnline } })}
        />
        <ImportBookmarks />
      </Section>

      <Section title="동작">
        <Toggle
          label="전체화면과 발표 중에 숨기기"
          hint="전체화면 프로그램이나 슬라이드 쇼가 떠 있는 동안 탭을 숨기고 머무르기와 단축키를 꺼요."
          checked={settings.behavior.hideOnFullscreen}
          onChange={(hideOnFullscreen) => save({ behavior: { hideOnFullscreen } })}
        />
        <Toggle
          label="Windows 시작 시 실행"
          hint="Windows에 로그인하면 설합을 함께 켜요."
          checked={settings.behavior.autostart}
          onChange={(autostart) => save({ behavior: { autostart } })}
        />
        <Toggle
          label="움직임 줄이기"
          hint="서랍이 미끄러지지 않고 짧게 나타났다 사라져요."
          checked={settings.behavior.reduceMotion}
          onChange={(reduceMotion) => save({ behavior: { reduceMotion } })}
        />
        <Toggle
          label="소리"
          hint={hasSound ? '서랍을 열 때와 카드를 꺼낼 때 작은 소리를 내요.' : '소리 파일이 아직 없어서 켤 수 없어요.'}
          checked={hasSound && settings.behavior.sound}
          disabled={!hasSound}
          onChange={(sound) => save({ behavior: { sound } })}
        />
        <Field label="처음 사용 안내" hint="탭에 마우스를 올리면 나오는 말풍선이에요. 서랍을 세 번 열면 더 나오지 않아요.">
          {(id, hintId) => (
            <button
              id={id}
              type="button"
              className="button"
              aria-label="처음 사용 안내 다시 보기"
              aria-describedby={hintId}
              disabled={settings.hints.dwellHintShown === 0}
              onClick={() => save({ hints: { dwellHintShown: 0 } })}
            >
              다시 보기
            </button>
          )}
        </Field>
      </Section>

      <Section title="모양">
        <Field label="나무 종류" hint={manifest.themes.length > 1 ? '서랍과 탭의 나무를 바꿔요.' : '다른 나무는 아직 준비 중이에요.'}>
          {(id) => (
            <select id={id} className="settings-select" value={theme} onChange={(e) => save({ appearance: { theme: e.target.value } })}>
              {manifest.themes.map((name) => (
                <option key={name} value={name}>
                  {themeName(name)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </Section>

      <Section title="데이터">
        <Backups />
      </Section>

      <Section title="정보">
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-label">설합 {pkg.version}</span>
            <p className="settings-hint">화면 가장자리에서 꺼내 쓰는 서랍 런처예요.</p>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-label">만든 사람</span>
          </div>
          <div className="settings-row-control">
            <span className="settings-label">{CREDIT}</span>
          </div>
        </div>
      </Section>
    </main>
  );
}

// ── 틀 ──

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <div className="settings-rows">{children}</div>
    </section>
  );
}

/** 이름과 설명이 왼쪽, 고치는 것이 오른쪽에 놓이는 한 줄 */
function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string, hintId: string | undefined) => ReactNode }) {
  const id = useId();
  const hintId = useId();
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <label htmlFor={id} className="settings-label">
          {label}
        </label>
        {hint && (
          <p id={hintId} className="settings-hint">
            {hint}
          </p>
        )}
      </div>
      <div className="settings-row-control">{children(id, hint ? hintId : undefined)}</div>
    </div>
  );
}

function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <Field label={label} hint={hint}>
      {(id, hintId) => (
        <input id={id} type="checkbox" className="settings-switch" role="switch" aria-describedby={hintId} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      )}
    </Field>
  );
}

interface SliderProps {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  disabled?: boolean;
  onCommit: (value: number) => void;
}

/** 끄는 동안에는 숫자만 따라가고, 잠깐 멈추면 그 값을 보낸다 (끄는 내내 저장하지 않게). */
function Slider({ label, hint, value, min, max, step, unit, disabled, onCommit }: SliderProps) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const change = (next: number) => {
    setDraft(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onCommit(next), 120);
  };

  return (
    <Field label={label} hint={hint}>
      {(id, hintId) => (
        <>
          <input id={id} type="range" className="settings-range" aria-describedby={hintId} min={min} max={max} step={step} value={draft} disabled={disabled} onChange={(e) => change(Number(e.target.value))} />
          <output htmlFor={id} className="settings-value">
            {draft}
            {unit}
          </output>
        </>
      )}
    </Field>
  );
}

interface ChoiceProps<T extends string> {
  label: string;
  /** 이름 아래에 적는 설명 */
  hint?: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onPick: (value: T) => void;
}

function Choice<T extends string>({ label, hint, value, options, onPick }: ChoiceProps<T>) {
  const name = useId();
  return (
    <fieldset className="settings-row settings-choice">
      <legend className="settings-label">{label}</legend>
      {hint && <p className="settings-hint">{hint}</p>}
      <div className="settings-options">
        {options.map((option) => (
          <label key={option.value} className="settings-option" title={option.hint}>
            <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onPick(option.value)} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ── 위치 ──

/** 탭을 붙일 자리. 다른 모니터와 맞닿지 않은 가장자리만 고를 수 있다 (docs/02-ux-spec.md 6절). */
function AnchorPicker() {
  const name = useId();
  const [options, setOptions] = useState<AnchorOption[] | null>(null);

  const refresh = useCallback(() => {
    invoke('anchor_options').then(setOptions, report);
  }, []);

  useEffect(() => {
    refresh();
    // 설정에서 골랐거나 모니터를 꽂고 뺐을 때 온다.
    const stop = listen('anchor://changed', refresh);
    return () => void stop.then((off) => off());
  }, [refresh]);

  return (
    <fieldset className="settings-row settings-choice">
      <legend className="settings-label">탭을 붙일 자리</legend>
      <p className="settings-hint">다른 모니터와 맞닿은 가장자리에는 둘 수 없어요. 세로 위치는 탭을 위아래로 끌어서 정해요.</p>
      <div className="settings-options" data-testid="anchor-options">
        {options === null && <span>모니터를 읽고 있어요.</span>}
        {options?.length === 0 && <span>모니터를 찾지 못했어요.</span>}
        {options?.map((option) => (
          <label key={`${option.monitor}/${option.edge}`} className="settings-option">
            <input
              type="radio"
              name={name}
              checked={option.current}
              onChange={() => {
                // 고른 것을 먼저 표시해 둔다. 실제로 옮겨지면 `anchor://changed`가 와서 목록을 다시 읽는다.
                setOptions(options.map((o) => ({ ...o, current: o === option })));
                invoke('anchor_set', { monitor: option.monitor, edge: option.edge }).catch(report);
              }}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ── 단축키 ──

function Hotkeys({ hotkeys, show }: { hotkeys: Settings['hotkeys']; show: Settings['tab']['show'] }) {
  const [status, setStatus] = useState<HotkeyStatus | null>(null);

  useEffect(() => {
    invoke('hotkey_status').then(setStatus, report);
    const stop = listen('hotkeys://status', setStatus);
    return () => void stop.then((off) => off());
  }, []);

  return (
    <>
      <HotkeyField kind="apps" label="앱 서랍" combo={hotkeys.apps} bound={status?.apps ?? true} off={!tabOn(show, 'apps')} />
      <HotkeyField kind="links" label="링크 서랍" combo={hotkeys.links} bound={status?.links ?? true} off={!tabOn(show, 'links')} />
      <p className="settings-hint">같은 단축키를 다시 누르면 서랍이 닫혀요. 전체화면과 발표 중에는 듣지 않아요.</p>
    </>
  );
}

interface HotkeyFieldProps {
  kind: DrawerKind;
  label: string;
  combo: string;
  /** 그 조합을 잡았는가. 다른 프로그램이 쓰고 있으면 false */
  bound: boolean;
  /** 꺼 둔 서랍이다 (설정의 `tab.show`). 조합은 고칠 수 있지만 켤 때까지 듣지 않는다 */
  off: boolean;
}

function HotkeyField({ kind, label, combo, bound, off }: HotkeyFieldProps) {
  const [capturing, setCapturing] = useState(false);
  const [note, setNote] = useState('');
  const set = (value: string | null) => save({ hotkeys: { [kind]: value } });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'Escape') {
      setCapturing(false);
      setNote('');
      return;
    }
    const captured = comboFromKey(e);
    if (!captured.ok) {
      setNote(captureMessage(captured.why));
      return;
    }
    setCapturing(false);
    setNote('');
    set(captured.combo);
  };

  // 잡지 못한 조합은 줄을 긋고 까닭을 적는다 (서랍의 검색창과 같은 표시).
  // 꺼 둔 서랍의 조합은 일부러 잡지 않은 것이니 다른 프로그램 탓으로 적지 않는다.
  const busy = combo !== '' && !bound && !off;
  const shown = capturing ? '누를 조합…' : combo || '없음';

  return (
    <div className="settings-row" data-testid={`hotkey-${kind}`}>
      <div className="settings-row-text">
        <span className="settings-label">{label}</span>
        {capturing && (
          <p className="settings-hint" role="status">
            {note || captureMessage('waiting')}
          </p>
        )}
        {!capturing && busy && (
          <p className="settings-problem" role="alert">
            다른 프로그램이 쓰고 있어서 이 단축키는 지금 쓸 수 없어요. 다른 조합으로 바꿔 주세요.
          </p>
        )}
        {!capturing && off && <p className="settings-hint">꺼 둔 서랍이에요. 다시 켜면 이 단축키를 들어요.</p>}
        {!capturing && !off && combo === '' && <p className="settings-hint">단축키 없이 써요.</p>}
      </div>
      <div className="settings-row-control">
        <button
          type="button"
          className={`button hotkey-button${(busy || off) && !capturing ? ' is-off' : ''}${capturing ? ' is-capturing' : ''}`}
          aria-label={`${label} 단축키 바꾸기. 지금은 ${combo || '없음'}`}
          onClick={() => {
            setCapturing(true);
            setNote('');
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setCapturing(false)}
        >
          {shown}
        </button>
        <button type="button" className="button" disabled={combo === ''} onClick={() => set('')}>
          지우기
        </button>
        <button type="button" className="button" disabled={combo === DEFAULT_HOTKEYS[kind]} onClick={() => set(null)}>
          기본값
        </button>
      </div>
    </div>
  );
}

// ── 링크 ──

/** 새 카테고리에 차례로 주는 기본 색 목록 */
function Palette({ palette }: { palette: string[] }) {
  const set = (next: string[] | null) => save({ appearance: { palette: next } });
  return (
    <div className="settings-row settings-palette">
      <div className="settings-row-text">
        <span className="settings-label">기본 색 목록</span>
        <p className="settings-hint">새 카테고리를 만들 때 이 색을 차례로 줘요. 이미 만든 카테고리의 색은 바뀌지 않아요.</p>
      </div>
      <ul className="palette-list" data-testid="palette">
        {palette.map((color, at) => (
          <li key={at} className="palette-item">
            <input type="color" aria-label={`${at + 1}번째 색`} value={color.toLowerCase()} onChange={(e) => set(palette.map((c, i) => (i === at ? e.target.value : c)))} />
            <button type="button" className="icon-button" aria-label={`${at + 1}번째 색 빼기`} disabled={palette.length <= 1} onClick={() => set(palette.filter((_, i) => i !== at))}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
      <div className="settings-actions">
        <button type="button" className="button" disabled={palette.length >= PALETTE_MAX} onClick={() => set([...palette, '#44617a'])}>
          색 더하기
        </button>
        <button type="button" className="button" onClick={() => set(null)}>
          처음 색으로
        </button>
      </div>
    </div>
  );
}

function ImportBookmarks() {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open]);

  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-label">즐겨찾기 가져오기</span>
        <p className="settings-hint">크롬, 엣지, 웨일의 즐겨찾기를 링크 서랍으로 가져와요. 가져오기 직전 상태는 백업해 둬요.</p>
        {note && (
          <p className="settings-note" role="status">
            {note}
          </p>
        )}
      </div>
      <div className="settings-row-control">
        <button type="button" className="button" onClick={() => setOpen(true)}>
          가져오기
        </button>
      </div>
      {open && (
        <div className="settings-overlay">
          <ImportDialog
            inDrawer={false}
            onClose={() => setOpen(false)}
            onDone={(result) =>
              setNote(
                result.added > 0
                  ? `카드 ${result.added}장을 넣었어요${result.skipped > 0 ? `. 이미 있던 ${result.skipped}개는 건너뛰었어요` : ''}`
                  : '새로 넣을 것이 없었어요. 모두 이미 있는 주소예요',
              )
            }
          />
        </div>
      )}
    </div>
  );
}

// ── 데이터 ──

/** 2026-11-15T09:00:00 → 2026-11-15 09:00 */
const when = (createdAt: string): string => createdAt.replace('T', ' ').slice(0, 16);

function Backups() {
  const [list, setList] = useState<BackupInfo[] | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);

  const refresh = useCallback(() => {
    invoke('backup_list').then(setList, report);
  }, []);

  useEffect(() => {
    refresh();
    // 다른 창에서 큰 변경을 하면 백업이 생긴다 (칸 지우기, 즐겨찾기 가져오기).
    const stop = listen('library://changed', refresh);
    return () => void stop.then((off) => off());
  }, [refresh]);

  const run = (work: Promise<unknown>, done: string, failed: string) => {
    work.then(
      () => setNote({ text: done, bad: false }),
      (error: unknown) => setNote({ text: messageOf(error, failed), bad: true }),
    );
    void work.then(refresh, refresh);
  };

  return (
    <>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-label">데이터 폴더</span>
          <p className="settings-hint">앱과 링크, 설정, 아이콘, 백업이 이 PC의 이 폴더에만 있어요.</p>
        </div>
        <div className="settings-row-control">
          <button type="button" className="button" onClick={() => run(invoke('data_dir_open'), '', '폴더를 열지 못했어요')}>
            데이터 폴더 열기
          </button>
          <button type="button" className="button" onClick={() => run(invoke('backup_now'), '지금 상태를 백업했어요', '백업하지 못했어요')}>
            지금 백업
          </button>
        </div>
      </div>
      {note?.text && (
        <p className={note.bad ? 'settings-problem' : 'settings-note'} role={note.bad ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}

      <div className="settings-row settings-backups">
        <div className="settings-row-text">
          <span className="settings-label">백업에서 되돌리기</span>
          <p className="settings-hint">고른 백업의 앱과 링크로 바꿔요. 바꾸기 직전 상태도 백업해 두니 다시 되돌릴 수 있어요. 최근 14개까지 남아요.</p>
        </div>
        {list === null && <p>백업을 읽고 있어요.</p>}
        {list?.length === 0 && <p>아직 백업이 없어요.</p>}
        {list && list.length > 0 && (
          <ul className="backup-list" data-testid="backups">
            {list.map((backup) => {
              const readable = backup.apps !== null && backup.links !== null;
              return (
                <li key={backup.name} className="backup-item">
                  <span className="backup-when">{when(backup.createdAt)}</span>
                  <span className="backup-count">{readable ? `앱 ${backup.apps}개 · 링크 ${backup.links}개` : '읽을 수 없는 백업이에요'}</span>
                  {asking === backup.name ? (
                    <span className="backup-ask">
                      <span>이 백업으로 바꿀까요?</span>
                      <button
                        type="button"
                        className="button button-primary"
                        onClick={() => {
                          setAsking(null);
                          run(invoke('backup_restore', { name: backup.name }), `${when(backup.createdAt)}의 백업으로 되돌렸어요`, '되돌리지 못했어요');
                        }}
                      >
                        되돌리기
                      </button>
                      <button type="button" className="button" onClick={() => setAsking(null)}>
                        그만두기
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="button" disabled={!readable} onClick={() => setAsking(backup.name)}>
                      되돌리기
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
