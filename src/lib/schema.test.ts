import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import librarySample from '../../data-sample/library.sample.json';
import settingsSample from '../../data-sample/settings.sample.json';
import librarySchema from '../../schema/library.schema.json';
import settingsSchema from '../../schema/settings.schema.json';
import { createMockBackend } from './ipc-mock';
import { emptyLibrary } from './mock-library';
import type { Category, Library, Settings } from './types';

// 완료 기준: data-sample/*.json이 schema/*.json 검증을 통과한다 (docs/06-implementation-plan.md 2단계).
// Rust 쪽도 같은 스키마로 자기 출력을 확인한다 (src-tauri/src/library/model.rs, settings.rs의 테스트).

const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv);
const validateLibrary = ajv.compile(librarySchema);
const validateSettings = ajv.compile(settingsSchema);

function errors(validate: typeof validateLibrary, data: unknown): string[] {
  return validate(data) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);
}

describe('예시 데이터와 스키마', () => {
  it('library.sample.json이 library.schema.json을 통과한다', () => {
    expect(errors(validateLibrary, librarySample)).toEqual([]);
  });

  it('settings.sample.json이 settings.schema.json을 통과한다', () => {
    expect(errors(validateSettings, settingsSample)).toEqual([]);
  });

  it('스키마가 어긋난 데이터를 실제로 걸러 낸다', () => {
    const broken = structuredClone(librarySample) as Library;
    broken.links.categories[0].cards[0].url = 'javascript:alert(1)';
    broken.apps.compartments[0].id = 'cmp_BAD';
    expect(errors(validateLibrary, broken)).toHaveLength(2);
    expect(errors(validateLibrary, { ...librarySample, apps: { compartments: [] } })).not.toEqual([]);
    expect(errors(validateSettings, { schemaVersion: 1, open: { dwellMs: 50 } })).not.toEqual([]);
  });
});

describe('mock이 만드는 데이터도 스키마에 맞는다', () => {
  it('빈 서랍', () => {
    expect(errors(validateLibrary, emptyLibrary('2026-11-30T01:00:00Z'))).toEqual([]);
  });

  it('명령으로 추가하고 고치고 옮긴 뒤의 library', async () => {
    const backend = createMockBackend();
    const call = <T>(command: string, args?: Record<string, unknown>) => backend.invoke(command, args) as Promise<T>;
    const before = await call<Library>('library_get');
    const category = await call<Category>('category_add', { name: '새 카테고리' });
    const card = await call<{ id: string }>('link_add', { url: 'https://example.com/new', categoryId: category.id });
    await call('link_update', { id: card.id, patch: { memo: '메모', pinned: true } });
    await call('link_move', { id: card.id, categoryId: before.links.categories[0].id, index: 0 });
    await call('compartment_add', { name: '새 칸' });
    await call('app_move', { id: before.apps.compartments[0].items[0].id, compartmentId: before.apps.compartments[1].id, index: 0 });
    await call('category_remove', { id: before.links.categories[2].id, moveCardsTo: category.id });

    const after = await call<Library>('library_get');
    expect(errors(validateLibrary, after)).toEqual([]);
    expect(after.links.categories[0].cards[0].id).toBe(card.id);
    expect(after.links.categories).toHaveLength(3);
    expect(after.updatedAt).not.toBe(before.updatedAt);
  });

  it('범위를 벗어난 값을 넣은 뒤의 설정', async () => {
    const backend = createMockBackend();
    const after = (await backend.invoke('settings_set', {
      patch: { open: { dwellMs: 9999, closeDelayMs: -5 }, tab: { restThickness: 100 }, links: { visiblePerCategory: 0 }, hotkeys: { apps: null } },
    })) as Settings;
    expect(after.open).toMatchObject({ dwellMs: 1500, closeDelayMs: 0 });
    expect(after.tab.restThickness).toBe(24);
    expect(after.links.visiblePerCategory).toBe(3);
    expect(after.hotkeys.apps).toBe('Ctrl+Alt+Space');
    expect(errors(validateSettings, after)).toEqual([]);
  });
});
