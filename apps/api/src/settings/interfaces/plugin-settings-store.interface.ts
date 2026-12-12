import type {
  IPluginsSettings,
  ISettingsOverrides,
} from '@/config/settings-schema';
import type { ISettingsSnapshot } from '@/settings/interfaces/settings.types';

export const PLUGIN_SETTINGS_STORE = Symbol('PLUGIN_SETTINGS_STORE');

export type PluginsOverrides = NonNullable<ISettingsOverrides['plugins']>;

export interface IPluginSettingsStore {
  getPluginsSettings(): Promise<IPluginsSettings>;
  updatePluginsOverrides(
    mutator: (current: PluginsOverrides) => PluginsOverrides,
  ): Promise<IPluginsSettings>;
  getSnapshot(): Promise<ISettingsSnapshot>;
}
