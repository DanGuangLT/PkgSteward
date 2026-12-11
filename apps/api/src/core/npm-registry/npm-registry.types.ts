export interface IRegistryPackageMetadata {
  versions: string[];
  distTags: Record<string, string>;
  deprecatedVersions?: string[];
}

// Advisory members remain untrusted until the analysis runner validates them.
export type RegistryAdvisories = Record<string, unknown[]>;
export type RegistryVersions = Record<string, string[]>;

export interface IProjectRegistry {
  getPackageMetadata(
    name: string,
    signal: AbortSignal,
  ): Promise<IRegistryPackageMetadata>;
  getBulkAdvisories(
    versions: RegistryVersions,
    signal: AbortSignal,
  ): Promise<RegistryAdvisories>;
}
