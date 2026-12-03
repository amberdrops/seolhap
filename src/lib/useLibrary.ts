import { useEffect, useState } from 'react';
import { invoke, listen, type Unlisten } from './ipc';
import type { Library, LibraryStatus, Settings } from './types';

// 데이터의 주인은 Rust다. 창은 처음에 한 번 받아 오고, 바뀌었다는 이벤트가 오면 통째로 갈아 끼운다.

export function useLibrary(): Library | null {
  return useRemote(
    () => invoke('library_get'),
    (handler) => listen('library://changed', handler),
  );
}

/** 데이터를 쓸 수 있는 상태인가. 데이터 파일을 읽지 못했으면 `broken`이다. */
export function useLibraryStatus(): LibraryStatus | null {
  return useRemote(
    () => invoke('library_status'),
    (handler) => listen('library://status', handler),
  );
}

export function useSettings(): Settings | null {
  return useRemote(
    () => invoke('settings_get'),
    (handler) => listen('settings://changed', handler),
  );
}

function useRemote<T>(load: () => Promise<T>, watch: (handler: (value: T) => void) => Promise<Unlisten>): T | null {
  const [value, setValue] = useState<T | null>(null);

  useEffect(() => {
    let alive = true;
    let unlisten: Unlisten | undefined;
    const set = (next: T) => {
      if (alive) setValue(next);
    };

    load()
      .then(set)
      .catch((error: unknown) => console.error('데이터를 읽지 못했어요', error));
    watch(set).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    });

    return () => {
      alive = false;
      unlisten?.();
    };
    // load와 watch는 호출하는 쪽에서 고정된 함수다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return value;
}
