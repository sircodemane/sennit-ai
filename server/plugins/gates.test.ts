import { beforeEach, describe, expect, it } from 'vitest';
import type { Ability } from '../../shared/plugins.ts';
import { openDb } from '../db/db.ts';
import { migrate } from '../db/migrations.ts';
import { abilityAction, declareAbilities } from './gates.ts';
import { PluginStore } from './store.ts';

describe('plugin ability gates', () => {
  let store: PluginStore;
  let id: string;
  const save = (abilities: Ability[]) =>
    store.saveVersion(id, { name: 'a', description: '', abilities, commands: {} }, [], '');
  beforeEach(() => {
    const db = openDb(':memory:');
    migrate(db, null);
    store = new PluginStore(db);
    id = store.create('a', '').id;
  });

  it('stores defaults before the first saved version', () => {
    expect(declareAbilities(store, id, ['files.read', 'files.write'])).toEqual([]);
    expect(store.gate(id, 'files.read')).toBe('allow');
    expect(store.gate(id, 'files.write')).toBe('ask');
  });

  it('starts a newly declared ability at ask after the first save', () => {
    save([]);
    expect(declareAbilities(store, id, ['data'])).toEqual(['data']);
    expect(store.gate(id, 'data')).toBe('ask');
  });

  it('leaves a setting the person made alone', () => {
    declareAbilities(store, id, ['files.read']);
    store.setGate(id, 'files.read', 'block', 'person');
    save(['files.read']);
    expect(declareAbilities(store, id, ['files.read'])).toEqual([]);
    expect(store.gate(id, 'files.read')).toBe('block');
  });

  it('keeps the earlier setting when an ability is dropped and declared again', () => {
    declareAbilities(store, id, ['data']);
    store.setGate(id, 'data', 'block', 'person');
    save(['data']);
    save([]);
    declareAbilities(store, id, []);
    save(['data']);
    expect(declareAbilities(store, id, ['data'])).toEqual([]);
    expect(store.gate(id, 'data')).toBe('block');
  });

  it('answers undeclared for an ability not declared, even with a row', () => {
    declareAbilities(store, id, ['data']);
    expect(abilityAction(store, id, [], 'data')).toBe('undeclared');
    expect(abilityAction(store, id, ['data'], 'data')).toBe('allow');
  });

  it('answers ask for a declared ability with no stored row, whatever its default', () => {
    expect(abilityAction(store, id, ['data'], 'data')).toBe('ask');
    expect(abilityAction(store, id, ['files.read'], 'files.read')).toBe('ask');
  });
});
