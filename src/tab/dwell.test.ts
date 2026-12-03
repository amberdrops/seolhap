import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dwell, type DwellConfig, type DwellPhase } from './dwell';

type Tab = 'apps' | 'links';

function setup(config?: Partial<DwellConfig>) {
  const changes: [Tab | null, DwellPhase][] = [];
  const opens: [Tab, string][] = [];
  const dwell = new Dwell<Tab>({
    onChange: (tab, phase) => changes.push([tab, phase]),
    onOpen: (tab, reason) => opens.push([tab, reason]),
  });
  if (config) dwell.configure(config);
  return { dwell, changes, opens };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('머무르기 상태 기계', () => {
  it('0.5초 머무르면 열린다. 150ms 뒤부터 진행 링을 보인다', () => {
    const { dwell, changes, opens } = setup();
    dwell.enter('links');
    expect(changes).toEqual([['links', 'out']]);

    vi.advanceTimersByTime(149);
    expect(dwell.phase).toBe('out');
    vi.advanceTimersByTime(1);
    expect(changes.at(-1)).toEqual(['links', 'counting']);

    vi.advanceTimersByTime(349);
    expect(opens).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opens).toEqual([['links', 'hover']]);
  });

  it('스쳐 지나가면 열리지 않는다', () => {
    const { dwell, changes, opens } = setup();
    dwell.enter('apps');
    vi.advanceTimersByTime(300);
    dwell.leave('apps');
    expect(changes.at(-1)).toEqual([null, 'rest']);
    vi.advanceTimersByTime(5000);
    expect(opens).toEqual([]);
  });

  it('클릭하면 바로 열린다', () => {
    const { dwell, opens } = setup();
    dwell.enter('apps');
    vi.advanceTimersByTime(50);
    dwell.click('apps');
    expect(opens).toEqual([['apps', 'click']]);
    vi.advanceTimersByTime(5000);
    expect(opens).toHaveLength(1);
  });

  it('다른 탭으로 옮기면 그 탭에서 처음부터 다시 센다', () => {
    const { dwell, opens } = setup();
    dwell.enter('apps');
    vi.advanceTimersByTime(400);
    dwell.leave('apps');
    dwell.enter('links');
    vi.advanceTimersByTime(499);
    expect(opens).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opens).toEqual([['links', 'hover']]);
  });

  it('같은 탭에 들어왔다는 알림이 거듭 와도 다시 세지 않는다', () => {
    const { dwell, opens } = setup();
    dwell.enter('apps');
    vi.advanceTimersByTime(400);
    dwell.enter('apps');
    vi.advanceTimersByTime(100);
    expect(opens).toEqual([['apps', 'hover']]);
  });

  it('나간 탭이 지금 탭이 아니면 무시한다', () => {
    const { dwell, opens } = setup();
    dwell.enter('links');
    dwell.leave('apps');
    vi.advanceTimersByTime(500);
    expect(opens).toEqual([['links', 'hover']]);
  });

  it('여는 방식이 "클릭만"이면 머물러도 열리지 않고 탭만 나온다', () => {
    const { dwell, changes, opens } = setup({ mode: 'click' });
    dwell.enter('apps');
    vi.advanceTimersByTime(5000);
    expect(changes).toEqual([['apps', 'out']]);
    expect(opens).toEqual([]);
    dwell.click('apps');
    expect(opens).toEqual([['apps', 'click']]);
  });

  it('마우스 단추를 누르고 있는 동안에는 머무르기로 열리지 않는다', () => {
    const { dwell, changes, opens } = setup();
    dwell.enter('apps');
    vi.advanceTimersByTime(200);
    dwell.press();
    expect(changes.at(-1)).toEqual(['apps', 'out']);
    vi.advanceTimersByTime(5000);
    expect(opens).toEqual([]);
  });

  it('머무는 시간을 바꾸면 다음부터 그 시간으로 센다', () => {
    const { dwell, opens } = setup({ dwellMs: 1000 });
    expect(dwell.ringMs).toBe(850);
    dwell.enter('apps');
    vi.advanceTimersByTime(999);
    expect(opens).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opens).toEqual([['apps', 'hover']]);
  });

  it('reset하면 쉬는 상태로 돌아가고 세던 것이 사라진다', () => {
    const { dwell, changes, opens } = setup();
    dwell.enter('apps');
    vi.advanceTimersByTime(300);
    dwell.reset();
    expect(changes.at(-1)).toEqual([null, 'rest']);
    expect(dwell.tab).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(opens).toEqual([]);
  });
});
