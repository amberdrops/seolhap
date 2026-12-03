import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke, isIpcError, isTauri, listen, setBackendForTest } from './ipc';
import { createMockBackend, mergePatch } from './ipc-mock';
import type { IpcError, Library, LibraryStatus, Settings } from './types';

afterEach(() => setBackendForTest(undefined));

describe('ipc (브라우저 모드)', () => {
  it('Tauri 밖에서는 mock을 쓴다', async () => {
    expect(isTauri()).toBe(false);
    const library = await invoke('library_get');
    expect(library.schemaVersion).toBe(1);
    expect(library.apps.compartments.length).toBeGreaterThan(0);
    expect(library.links.categories.length).toBeGreaterThan(0);
  });

  it('설정을 일부만 바꾸면 나머지는 그대로 남고 이벤트가 온다', async () => {
    setBackendForTest(createMockBackend());
    const seen: Settings[] = [];
    const unlisten = await listen('settings://changed', (s) => seen.push(s));

    const before = await invoke('settings_get');
    const after = await invoke('settings_set', { patch: { open: { dwellMs: 800 } } });

    expect(after.open.dwellMs).toBe(800);
    expect(after.open.closeDelayMs).toBe(before.open.closeDelayMs);
    expect(after.hotkeys).toEqual(before.hotkeys);
    expect(seen).toHaveLength(1);
    expect(seen[0].open.dwellMs).toBe(800);

    unlisten();
    await invoke('settings_set', { patch: { open: { dwellMs: 500 } } });
    expect(seen).toHaveLength(1);
  });

  it('돌려받은 데이터를 고쳐도 mock 안의 데이터는 바뀌지 않는다', async () => {
    setBackendForTest(createMockBackend());
    const first = await invoke('library_get');
    first.apps.compartments.length = 0;
    const second = await invoke('library_get');
    expect(second.apps.compartments.length).toBeGreaterThan(0);
  });

  it('없는 명령은 알아볼 수 있는 오류를 낸다', async () => {
    const backend = createMockBackend();
    await expect(backend.invoke('no_such_command')).rejects.toThrow('no_such_command');
  });
});

describe('데이터 명령 (브라우저 모드)', () => {
  it('카드를 추가하면 돌려주고, 바뀐 데이터가 이벤트로 온다', async () => {
    setBackendForTest(createMockBackend());
    const seen: Library[] = [];
    await listen('library://changed', (l) => seen.push(l));
    const before = await invoke('library_get');

    const card = await invoke('link_add', { url: 'https://example.com/new', title: '새 카드', categoryId: before.links.categories[0].id });
    expect(card).toMatchObject({ title: '새 카드', badge: '새', url: 'https://example.com/new' });
    expect(seen).toHaveLength(1);
    expect(seen[0].links.categories[0].cards.at(-1)?.id).toBe(card.id);
    expect((await invoke('library_get')).links.categories[0].cards).toHaveLength(4);
  });

  it('실패하면 코드와 화면에 보일 말로 거절하고 아무것도 바꾸지 않는다', async () => {
    setBackendForTest(createMockBackend());
    const seen: Library[] = [];
    await listen('library://changed', (l) => seen.push(l));
    const before = await invoke('library_get');

    const duplicate = invoke('link_add', { url: 'https://PORTAL.example.go.kr', categoryId: before.links.categories[1].id });
    await expect(duplicate).rejects.toMatchObject({ code: 'duplicate', message: '이미 있는 주소예요', existingId: before.links.categories[0].cards[0].id });
    const error = (await duplicate.catch((e: unknown) => e)) as IpcError;
    expect(isIpcError(error)).toBe(true);
    expect(isIpcError(new Error('x'))).toBe(false);

    expect(seen).toEqual([]);
    expect(await invoke('library_get')).toEqual(before);
  });

  it('칸을 지우면 지우기 직전 상태가 백업되고, 백업에서 되돌릴 수 있다', async () => {
    setBackendForTest(createMockBackend());
    const before = await invoke('library_get');
    expect(await invoke('backup_list')).toEqual([]);

    await invoke('compartment_remove', { id: before.apps.compartments[0].id, moveItemsTo: null });
    expect((await invoke('library_get')).apps.compartments).toHaveLength(3);
    const [backup] = await invoke('backup_list');
    expect(backup).toMatchObject({ apps: 12, links: 30 });
    expect(backup.name).toMatch(/^library-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json$/);

    await invoke('backup_restore', { name: backup.name });
    expect((await invoke('library_get')).apps.compartments).toHaveLength(4);
    // 되돌리기 직전 상태도 백업된다.
    expect(await invoke('backup_list')).toHaveLength(2);
    await expect(invoke('backup_restore', { name: 'library-none.json' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('처음에는 데이터를 쓸 수 있는 상태다', async () => {
    setBackendForTest(createMockBackend());
    expect(await invoke('library_status')).toEqual({ state: 'ok' });
    await expect(invoke('library_start_empty')).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('데이터 파일을 읽지 못했을 때 (?library=broken)', () => {
  const withQuery = (search: string) => vi.stubGlobal('location', { search, pathname: '/drawer-apps.html', assign: () => undefined });
  afterEach(() => vi.unstubAllGlobals());

  it('정하기 전에는 바꿀 수 없고, 백업에서 읽으면 데이터가 돌아온다', async () => {
    withQuery('?library=broken');
    setBackendForTest(createMockBackend());
    const statuses: LibraryStatus[] = [];
    await listen('library://status', (s) => statuses.push(s));

    const status = await invoke('library_status');
    expect(status).toMatchObject({ state: 'broken', backup: { apps: 12, links: 30 } });
    const empty = await invoke('library_get');
    await expect(invoke('link_add', { url: 'https://example.com', categoryId: empty.links.categories[0].id })).rejects.toMatchObject({ code: 'broken' });
    await expect(invoke('backup_now')).rejects.toMatchObject({ code: 'broken' });

    if (status.state !== 'broken' || !status.backup) throw new Error('백업이 있어야 해요');
    await invoke('backup_restore', { name: status.backup.name });
    expect(statuses).toEqual([{ state: 'ok' }]);
    expect((await invoke('library_get')).apps.compartments).toHaveLength(4);
    // 깨진 상태에서 되돌릴 때는 백업할 "직전 상태"가 없다.
    expect(await invoke('backup_list')).toHaveLength(1);
  });

  it('백업이 없으면 빈 서랍으로 시작한다', async () => {
    withQuery('?library=broken-nobackup');
    setBackendForTest(createMockBackend());
    expect(await invoke('library_status')).toMatchObject({ state: 'broken', backup: null });
    await invoke('library_start_empty');
    expect(await invoke('library_status')).toEqual({ state: 'ok' });
    const library = await invoke('library_get');
    expect(library.apps.compartments.map((c) => c.name)).toEqual(['자주 씀']);
    await invoke('link_add', { url: 'https://example.com', categoryId: library.links.categories[0].id });
  });

  it('더 새 버전의 데이터는 볼 수만 있다', async () => {
    withQuery('?library=newer');
    setBackendForTest(createMockBackend());
    expect(await invoke('library_status')).toEqual({ state: 'newer' });
    const library = await invoke('library_get');
    expect(library.apps.compartments).toHaveLength(4);
    await expect(invoke('link_remove', { id: library.links.categories[0].cards[0].id })).rejects.toMatchObject({ code: 'read_only' });
  });
});

describe('mergePatch', () => {
  it('객체는 깊이 합치고 배열은 통째로 바꾼다', () => {
    const base = { a: { b: 1, c: 2 }, list: [1, 2, 3] };
    expect(mergePatch(base, { a: { b: 9 }, list: [4] })).toEqual({ a: { b: 9, c: 2 }, list: [4] });
    expect(base.a.b).toBe(1);
  });
});

describe('앱 서랍 명령 (브라우저 모드, 3단계)', () => {
  it('놓인 파일을 넣은 것, 이미 있던 것, 받지 않은 것으로 가른다', async () => {
    setBackendForTest(createMockBackend());
    const before = await invoke('library_get');
    const compartment = before.apps.compartments[0];

    const result = await invoke('app_add_paths', {
      paths: ['C:\\Tools\\새 도구.exe', 'C:\\Users\\me\\Desktop\\회의록.lnk', compartment.items[0].target, 'C:\\Users\\me\\Desktop\\자료 폴더.lnk', 'C:\\Users\\me\\Desktop\\포털.url', 'C:\\문서.hwpx'],
      compartmentId: compartment.id,
      index: 0,
    });

    expect(result.added.map((item) => item.name)).toEqual(['새 도구', '회의록']);
    expect(result.duplicates).toEqual([{ path: compartment.items[0].target, existingId: compartment.items[0].id }]);
    expect(result.rejected.map((r) => r.reason)).toEqual(['not_executable', 'link', 'not_executable']);
    expect(result.rejected[0].message).toBe('앱 서랍에는 실행파일만 넣을 수 있어요');
    expect(result.rejected[1]).toMatchObject({ title: '포털', url: expect.stringMatching(/^https:\/\//) });

    // 놓은 순서대로 그 자리부터 들어간다.
    const after = await invoke('library_get');
    expect(after.apps.compartments[0].items.slice(0, 3).map((item) => item.name)).toEqual(['새 도구', '회의록', compartment.items[0].name]);
  });

  it('실행하면 사용 기록이 오르고, 대상이 없으면 target_missing으로 거절한다', async () => {
    vi.stubGlobal('location', { pathname: '/drawer-apps.html', search: '?missing=app_ywb3wk' });
    try {
      setBackendForTest(createMockBackend());
      const launched = (await invoke('library_get')).apps.compartments[3].items[0].launchCount;
      await invoke('launch_app', { id: 'app_w53efr' });
      const library = await invoke('library_get');
      expect(library.apps.compartments[3].items[0]).toMatchObject({ id: 'app_w53efr', launchCount: launched + 1 });

      expect(await invoke('apps_missing')).toEqual(['app_ywb3wk']);
      const error = await invoke('launch_app', { id: 'app_ywb3wk' }).catch((e: unknown) => e as IpcError);
      expect(error).toMatchObject({ code: 'target_missing' });

      // 다시 연결하면 없다는 표시가 풀린다.
      await invoke('app_relink', { id: 'app_ywb3wk', path: 'D:\\Apps\\notepad.exe' });
      expect(await invoke('apps_missing')).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('?library=empty는 칸 하나뿐인 빈 서랍이다', async () => {
    vi.stubGlobal('location', { pathname: '/drawer-apps.html', search: '?library=empty' });
    try {
      setBackendForTest(createMockBackend());
      const library = await invoke('library_get');
      expect(library.apps.compartments.map((c) => [c.name, c.items.length])).toEqual([['자주 씀', 0]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
