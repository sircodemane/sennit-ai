import { ABILITY_DEFAULTS, type Ability } from '../../shared/plugins.ts';
import type { GateAction } from '../../shared/types.ts';
import type { PluginStore } from './store.ts';

/**
 * Stores a gate row for each declared ability that has none. Before the plugin's
 * first saved version a new row starts at the ability's default; after it, at 'ask'.
 * Existing rows are never touched. Returns the abilities newly stored after the first save.
 */
export function declareAbilities(store: PluginStore, id: string, abilities: Ability[]): Ability[] {
  const saved = store.get(id)?.currentVersion != null || store.versions(id).length > 0;
  const added: Ability[] = [];
  for (const a of abilities) {
    if (store.gate(id, a) !== undefined) continue;
    store.setGate(id, a, saved ? 'ask' : ABILITY_DEFAULTS[a], 'default');
    if (saved) added.push(a);
  }
  return added;
}

export function abilityAction(
  store: PluginStore,
  id: string,
  declared: Ability[],
  ability: Ability,
): GateAction | 'undeclared' {
  if (!declared.includes(ability)) return 'undeclared';
  // Every declared ability gets a row when it is declared; a missing one fails closed.
  return store.gate(id, ability) ?? 'ask';
}
