import type { PluginManifestFormat } from '@/core/plugins/plugin-catalog.types';
import type { RiskLevel } from '@/core/risk/interfaces/risk.types';

export type PluginRiskCode =
  | 'PLUGIN_INSTALL_REMOTE'
  | 'PLUGIN_SANDBOX_SCRIPT'
  | 'PLUGIN_OVERWRITE'
  | 'PLUGIN_UNINSTALL';

export interface IPluginRiskReason {
  code: PluginRiskCode;
  level: RiskLevel;
  message: string;
}

export interface IPluginRisk {
  level: RiskLevel;
  reasons: IPluginRiskReason[];
}

export interface IPluginInstallPreviewResponse {
  previewId: string;
  action: 'install';
  expiresAt: string;
  sourceKind: 'file' | 'url';
  sourceLabel: string;
  pluginId: string;
  pluginName: string;
  version: string;
  format: PluginManifestFormat;
  entryKind: string;
  fileCount: number;
  totalBytes: number;
  willOverwrite: boolean;
  risk: IPluginRisk;
}

export interface IPluginUninstallPreviewResponse {
  previewId: string;
  action: 'uninstall';
  expiresAt: string;
  pluginId: string;
  pluginName: string;
  preinstalled: boolean;
  targetDir: string;
  risk: IPluginRisk;
}

export interface IPluginSandboxDocumentResponse {
  pluginId: string;
  entryFile: string;
  html: string;
}
