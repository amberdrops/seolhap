// 머무르기 상태 기계 (docs/02-ux-spec.md 1절).
//
//   쉬는 중 ──들어옴──▶ 나옴 ──150ms──▶ 세는 중(진행 링) ──머무는 시간 채움──▶ 서랍 열기
//   어느 상태든 ──나감──▶ 쉬는 중,  어느 상태든 ──클릭──▶ 서랍 열기
//
// 화면과 Rust를 모르는 순수한 로직이다. 그리기와 명령 호출은 main.ts가 hooks로 받는다.

export type DwellPhase = 'rest' | 'out' | 'counting';

export interface DwellConfig {
  /** 'click'이면 머물러도 열리지 않고 탭만 나온다 */
  mode: 'hover' | 'click';
  /** 탭에 들어온 순간부터 세는 시간 */
  dwellMs: number;
  /** 이 시간이 지난 뒤부터 진행 링을 보인다 */
  ringDelayMs: number;
}

export const DEFAULT_DWELL: DwellConfig = { mode: 'hover', dwellMs: 500, ringDelayMs: 150 };

export interface DwellHooks<T> {
  /** 상태가 바뀔 때마다 온다. 쉬는 중이면 tab은 null */
  onChange(tab: T | null, phase: DwellPhase): void;
  onOpen(tab: T, reason: 'hover' | 'click'): void;
}

type Timer = ReturnType<typeof setTimeout>;

export class Dwell<T> {
  private config: DwellConfig;
  private current: T | null = null;
  private state: DwellPhase = 'rest';
  private ringTimer: Timer | undefined;
  private openTimer: Timer | undefined;

  constructor(
    private readonly hooks: DwellHooks<T>,
    config: DwellConfig = DEFAULT_DWELL,
  ) {
    this.config = { ...config };
  }

  get phase(): DwellPhase {
    return this.state;
  }

  get tab(): T | null {
    return this.current;
  }

  /** 설정이 바뀌었을 때. 이미 세고 있던 것은 그대로 둔다. */
  configure(patch: Partial<DwellConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  /** 진행 링이 차는 데 걸리는 시간 */
  get ringMs(): number {
    return Math.max(0, this.config.dwellMs - this.config.ringDelayMs);
  }

  /** 마우스가 탭에 들어왔다 */
  enter(tab: T): void {
    if (this.current === tab && this.state !== 'rest') return;
    this.cancel();
    this.set(tab, 'out');
    if (this.config.mode !== 'hover') return;

    if (this.config.ringDelayMs < this.config.dwellMs) {
      this.ringTimer = setTimeout(() => {
        this.ringTimer = undefined;
        this.set(tab, 'counting');
      }, this.config.ringDelayMs);
    }
    this.openTimer = setTimeout(() => {
      this.openTimer = undefined;
      this.hooks.onOpen(tab, 'hover');
    }, this.config.dwellMs);
  }

  /** 마우스가 탭에서 나갔다. 즉시 취소한다. */
  leave(tab: T): void {
    if (this.current !== tab) return;
    this.reset();
  }

  /** 마우스 단추를 눌렀다. 누르고 있는 동안에는 머무르기로 열리지 않는다 (클릭이나 끌기가 이어진다). */
  press(): void {
    if (this.current === null) return;
    this.cancel();
    this.set(this.current, 'out');
  }

  /** 클릭하면 어느 상태든 바로 연다 */
  click(tab: T): void {
    this.cancel();
    this.hooks.onOpen(tab, 'click');
  }

  /** 쉬는 상태로 돌아간다 (탭 창이 숨겨졌을 때 등) */
  reset(): void {
    this.cancel();
    this.set(null, 'rest');
  }

  private set(tab: T | null, phase: DwellPhase): void {
    if (this.current === tab && this.state === phase) return;
    this.current = tab;
    this.state = phase;
    this.hooks.onChange(tab, phase);
  }

  private cancel(): void {
    clearTimeout(this.ringTimer);
    clearTimeout(this.openTimer);
    this.ringTimer = undefined;
    this.openTimer = undefined;
  }
}
