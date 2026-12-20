import path from 'path';
import os from 'os';
import {
  BasePackageLoader,
  BasePackageLoaderOptions,
  BuildDotFhirDotOrgClient,
  CurrentBuildClient,
  DefaultRegistryClient,
  DiskBasedPackageCache,
  FindResourceInfoOptions,
  PackageCache,
  PackageDB,
  RegistryClient,
  ResourceInfo,
  SQLJSPackageDB,
  SafeMode,
  byLoadOrder,
  byType
} from 'fhir-package-loader';
import {
  ArtifactScopeKey,
  PREDEFINED_PACKAGE_NAME,
  VersionScopes,
  VersionFamilyToken,
  matchesPackageSpec
} from '../ig';
import { Type, Metadata, Fishable, logger, getFHIRVersionInfo } from '../utils';
import type { FishingDiagnostic } from '../utils/Fishable';
import { sortBy } from 'lodash';
import { AutomaticDependencyPriority } from '../utils/AutomaticDependencies';
import type { AutomaticDependencyPriorityAssignment } from '../utils/AutomaticDependencies';

const FISHING_ORDER = [
  Type.Resource,
  Type.Logical,
  Type.Type,
  Type.Profile,
  Type.Extension,
  Type.ValueSet,
  Type.CodeSystem
];

const DEFAULT_SORT = [byType(...FISHING_ORDER), byLoadOrder(false)];

/**
 * Resolves to `unknown` for a synchronous return type and to `never` for anything thenable, so an
 * `async` or promise-returning callback is rejected where this intersects a function parameter.
 * The `0 extends 1 & T` arm admits `any`: many fishing methods return `any`, and
 * `Extract<any, PromiseLike<unknown>>` is `any` rather than `never`, which would otherwise reject
 * every such callback. NonNullable keeps null and undefined synchronous even with strict null
 * checks disabled.
 */
export type SyncOnly<T> = 0 extends 1 & T
  ? unknown
  : [Extract<NonNullable<T>, PromiseLike<unknown>>] extends [never]
    ? unknown
    : never;

const XVER_EXTENSION_REGEX =
  /^http:\/\/hl7\.org\/fhir\/(\d+\.\d+)\/StructureDefinition\/extension-[^./]+\..+$/;

export class FHIRDefinitions extends BasePackageLoader implements Fishable {
  private fplLogInterceptor: (level: string, message: string) => boolean;
  private fplPackageDB: PackageDB;
  private versionScopes: VersionScopes;
  private targetVersionStack: VersionFamilyToken[][] = [];
  private automaticDependencyPriorities: AutomaticDependencyPriorityAssignment[] = [];
  private fishingDiagnostics?: FishingDiagnostic[];

  constructor(
    // override is mainly intended to be used in unit tests
    override?: {
      packageDB?: PackageDB;
      packageCache?: PackageCache;
      registryClient?: RegistryClient;
      currentBuildClient?: CurrentBuildClient;
      options?: BasePackageLoaderOptions;
    }
  ) {
    let options: BasePackageLoaderOptions = {
      // Analysis of 500 projects shows most only need a cache of 100. Double it for the others.
      resourceCacheSize: 200,
      // Cloning every resource is slow, but we need some safety from unintentional modification.
      safeMode: SafeMode.FREEZE,
      // Use the same logger as SUSHI uses
      log: (level: string, message: string) => {
        // if there is an interceptor, invoke it and suppress the log if appropriate
        if (this.fplLogInterceptor) {
          const continueToLog = this.fplLogInterceptor(level, message);
          if (!continueToLog) {
            return;
          }
        }
        logger.log(level, message);
      }
    };
    if (override?.options) {
      options = Object.assign(options, override.options);
    }
    const packageDB = override?.packageDB ?? new SQLJSPackageDB();
    const fhirCache = path.join(os.homedir(), '.fhir', 'packages');
    const packageCache = override?.packageCache ?? new DiskBasedPackageCache(fhirCache, options);
    const registryClient = override?.registryClient ?? new DefaultRegistryClient(options);
    const buildClient = override?.currentBuildClient ?? new BuildDotFhirDotOrgClient(options);
    super(packageDB, packageCache, registryClient, buildClient, options);
    this.fplPackageDB = packageDB;
  }

  async initialize() {
    if (this.fplPackageDB instanceof SQLJSPackageDB) {
      await this.fplPackageDB.initialize();
    }
  }

  /**
   * An interceptor that can suppress FPL log messages based on level or message. This is
   * primarily used to suppress error logs when loading automatic dependencies.
   * @param interceptor an interceptor method that receives log information and returns true to
   *     continue logging or false to suppress that log statement
   */
  setFHIRPackageLoaderLogInterceptor(interceptor?: (level: string, message: string) => boolean) {
    this.fplLogInterceptor = interceptor;
  }

  setVersionScopes(scopes?: VersionScopes): void {
    this.versionScopes = scopes;
    this.targetVersionStack = [];
    this.automaticDependencyPriorities = [];
  }

  setAutomaticDependencyPriorities(priorities: AutomaticDependencyPriorityAssignment[]): void {
    this.automaticDependencyPriorities = priorities.map(assignment => ({
      ...assignment,
      package: { ...assignment.package },
      versions: [...assignment.versions]
    }));
  }

  getVersionScopes(): VersionScopes | undefined {
    return this.versionScopes;
  }

  /**
   * Runs `fn` with the target versions derived from `key`.
   *
   * Each `targetVersionStack` entry holds the target versions for one active lookup, not
   * necessarily the IG's complete target list. Nested callbacks temporarily use a different
   * list and restore the caller's target versions as soon as they return or throw.
   *
   * `fn` must be synchronous, enforced at compile time by `SyncOnly<T>`, so the previous
   * target versions can be restored immediately when the callback returns.
   */
  inVersionScopeOf<T>(key: ArtifactScopeKey, fn: (() => T) & SyncOnly<T>): T {
    if (!this.versionScopes?.isConfigured()) {
      return fn();
    }
    return this.inVersionScope(this.versionScopes.versionsForArtifact(key), fn);
  }

  inVersionScope<T>(versions: VersionFamilyToken[], fn: (() => T) & SyncOnly<T>): T {
    if (!this.versionScopes?.isConfigured()) {
      return fn();
    }
    this.targetVersionStack.push([...versions]);
    try {
      return fn();
    } finally {
      this.targetVersionStack.pop();
    }
  }

  withFishingDiagnostics<T>(diagnostics: FishingDiagnostic[], fn: (() => T) & SyncOnly<T>): T {
    const previous = this.fishingDiagnostics;
    this.fishingDiagnostics = diagnostics;
    try {
      return fn();
    } finally {
      this.fishingDiagnostics = previous;
    }
  }

  reportFishingDiagnostic(diagnostic: FishingDiagnostic): void {
    if (this.fishingDiagnostics) {
      this.fishingDiagnostics.push(diagnostic);
    } else {
      logger[diagnostic.severity](diagnostic.message, diagnostic.sourceInfo);
    }
  }

  allPredefinedResources(): any[] {
    // Return in FIFO order to match previous SUSHI behavior
    const options = {
      scope: PREDEFINED_PACKAGE_NAME,
      sort: [byLoadOrder(true)]
    };
    return this.findResourceJSONs('*', options) ?? [];
  }

  fishForPredefinedResource(item: string, ...types: Type[]): any | undefined {
    return this.findResourceJSON(item, {
      type: normalizeTypes(types),
      scope: PREDEFINED_PACKAGE_NAME,
      sort: DEFAULT_SORT
    });
  }

  fishForPredefinedResourceMetadata(item: string, ...types: Type[]): Metadata | undefined {
    const info = this.findResourceInfo(item, {
      type: normalizeTypes(types),
      scope: PREDEFINED_PACKAGE_NAME,
      sort: DEFAULT_SORT
    });
    return convertInfoToMetadata(info);
  }

  fishForPredefinedResourceMetadatas(item: string, ...types: Type[]): Metadata[] {
    const infos = this.findResourceInfos(item, {
      type: normalizeTypes(types),
      scope: PREDEFINED_PACKAGE_NAME,
      sort: DEFAULT_SORT
    });
    return infos.map(info => convertInfoToMetadata(info));
  }

  fishForFHIR(item: string, ...types: Type[]): any | undefined {
    const info = this.rankedScopedResourceInfos(item, types)?.[0];
    const options: FindResourceInfoOptions = {
      type: normalizeTypes(types),
      sort: DEFAULT_SORT
    };
    if (info?.resourcePath) {
      options.scope = scopeForInfo(info);
    }
    const def = this.findResourceJSON(item, options);
    if (def) {
      return def;
    }
    // If it's a cross-version extension, attempt to fix it and/or provide guidance re: xver packages
    if (XVER_EXTENSION_REGEX.test(item) && types.some(t => t === Type.Extension)) {
      const newURL = fixXverURL(item, diagnostic => this.reportFishingDiagnostic(diagnostic));
      if (newURL != item) {
        // We corrected the URL, so try fishing again
        return this.fishForFHIR(newURL, Type.Extension);
      }
      this.logXverExtensionDependencyError(item);
    }
  }

  fishForMetadata(item: string, ...types: Type[]): Metadata | undefined {
    // An empty scoped result means findResourceInfos with these exact filters returned nothing, so
    // findResourceInfo with the same filters cannot return anything either.
    const scoped = this.rankedScopedResourceInfos(item, types);
    const info = scoped
      ? scoped[0]
      : this.findResourceInfo(item, {
          type: normalizeTypes(types),
          sort: DEFAULT_SORT
        });
    if (info) {
      return convertInfoToMetadata(info);
    }
    // If it's a cross-version extension, attempt to fix it and/or provide guidance re: xver packages
    if (XVER_EXTENSION_REGEX.test(item) && types.some(t => t === Type.Extension)) {
      const newURL = fixXverURL(item, diagnostic => this.reportFishingDiagnostic(diagnostic));
      if (newURL != item) {
        // We corrected the URL, so try fishing again
        return this.fishForMetadata(newURL, Type.Extension);
      }
      this.logXverExtensionDependencyError(item);
    }
  }

  fishForMetadatas(item: string, ...types: Type[]): Metadata[] {
    // `[] ?? x` evaluates to `[]`, so a scoped miss does not fall through to a second query.
    const infos =
      this.rankedScopedResourceInfos(item, types) ??
      this.findResourceInfos(item, {
        type: normalizeTypes(types),
        sort: DEFAULT_SORT
      });
    if (infos.length) {
      return infos.map(info => convertInfoToMetadata(info));
    }
    // If it's a cross-version extension, attempt to fix it and/or provide guidance re: xver packages
    if (XVER_EXTENSION_REGEX.test(item) && types.some(t => t === Type.Extension)) {
      const newURL = fixXverURL(item, diagnostic => this.reportFishingDiagnostic(diagnostic));
      if (newURL != item) {
        // We corrected the URL, so try fishing again
        return this.fishForMetadatas(newURL, Type.Extension);
      }
      this.logXverExtensionDependencyError(item);
    }
    return [];
  }

  private logXverExtensionDependencyError(url: string) {
    const match = decodeURI(url).match(XVER_EXTENSION_REGEX);
    const [, version] = match;
    const source = xverVersionToReleaseTag(version);
    const fhirVersion = this.fishForFHIR('StructureDefinition', Type.Resource)?.fhirVersion;
    const target = getFHIRVersionInfo(fhirVersion)?.name?.replace(/D?STU/, 'r').toLowerCase();
    const xverPackage = `hl7.fhir.uv.xver-${source}.${target}`;
    const xverPackageInfos = this.findPackageInfos(xverPackage);
    if (xverPackageInfos.length) {
      this.reportFishingDiagnostic({
        severity: 'error',
        message:
          `The extension ${url} was not found in the extension package ${xverPackage}. ` +
          'Please check the xver package documentation to ensure you are using the correct URL.\n' +
          `  See: https://hl7.org/fhir/uv/xver-${source}.${target}/${xverPackageInfos[0].version}/`
      });
    } else {
      this.reportFishingDiagnostic({
        severity: 'error',
        message:
          `The extension ${url} requires the cross-version extension package ${xverPackage} ` +
          'to be declared in your sushi-config.yaml file.\n' +
          '  See: https://confluence.hl7.org/spaces/FHIRI/pages/413256623/FAQs'
      });
    }
  }

  private rankedScopedResourceInfos(item: string, types: Type[]): ResourceInfo[] | undefined {
    // undefined means "no scope active"; [] means "scope active, nothing found". The distinction
    // is what lets callers skip a redundant unscoped re-query after a scoped miss.
    if (!this.hasActiveVersionScope()) {
      return;
    }
    return this.rankResourceInfos(
      this.findResourceInfos(item, {
        type: normalizeTypes(types),
        sort: DEFAULT_SORT
      })
    );
  }

  private rankResourceInfos(infos: ResourceInfo[]): ResourceInfo[] {
    const targetVersions = this.targetVersionStack[this.targetVersionStack.length - 1];
    const candidates = infos.map(info => {
      const band = this.versionScopes.packageBandsForVersions(
        targetVersions,
        info.packageName,
        info.packageVersion
      );
      return {
        info,
        band,
        priority: band === 'out-of-version' ? 0 : this.automaticPriorityRank(info, targetVersions)
      };
    });
    return sortBy(candidates, [
      candidate => typeRank(candidate.info),
      candidate => (candidate.band === 'out-of-version' ? 1 : 0),
      candidate => candidate.priority,
      candidate => bandRank(candidate.band)
    ]).map(candidate => candidate.info);
  }

  private automaticPriorityRank(info: ResourceInfo, versions: VersionFamilyToken[]): number {
    const applicable = this.automaticDependencyPriorities.filter(
      assignment =>
        matchesPackageSpec(assignment.package, info.packageName, info.packageVersion) &&
        assignment.versions.some(
          version =>
            versions.includes(version) &&
            this.versionScopes.packageBandFor(version, info.packageName, info.packageVersion) !==
              'out-of-version'
        )
    );
    if (applicable.length === 0) {
      return 1;
    }
    return Math.min(
      ...applicable.map(assignment =>
        assignment.priority === AutomaticDependencyPriority.High
          ? 0
          : assignment.priority === AutomaticDependencyPriority.Low
            ? 2
            : 1
      )
    );
  }

  private hasActiveVersionScope(): boolean {
    return this.versionScopes?.isConfigured() && this.targetVersionStack.length > 0;
  }
}

export async function createFHIRDefinitions(
  // override is mainly intended to be used in unit tests
  override?: {
    packageDB?: PackageDB;
    packageCache?: PackageCache;
    registryClient?: RegistryClient;
    currentBuildClient?: CurrentBuildClient;
    options?: BasePackageLoaderOptions;
  }
) {
  const fhirDefinitions = new FHIRDefinitions(override);
  await fhirDefinitions.initialize();
  return fhirDefinitions;
}

function normalizeTypes(types?: Type[]): undefined | string[] {
  // Instance is like a wildcard, allowing anything -- so treat it like no types are passed in at all
  return types?.some(t => t === Type.Instance) ? undefined : types;
}

function convertInfoToMetadata(info: ResourceInfo): Metadata {
  if (info) {
    // Note: explicitly return undefined instead of null to keep tests happy
    return {
      id: info.id || undefined,
      name: info.name || undefined,
      sdType: info.sdType || undefined,
      url: info.url || undefined,
      parent: info.sdBaseDefinition || undefined,
      imposeProfiles: info.sdImposeProfiles || undefined,
      compliesWithProfiles: info.sdCompliesWithProfiles || undefined,
      abstract: info.sdAbstract != null ? info.sdAbstract : undefined,
      version: info.version || undefined,
      resourceType: info.resourceType || undefined,
      canBeTarget: logicalCharacteristic(info, 'can-be-target'),
      canBind: logicalCharacteristic(info, 'can-bind'),
      resourcePath: info.resourcePath || undefined
    };
  }
}

function scopeForInfo(info: ResourceInfo): string {
  return info.packageVersion ? `${info.packageName}|${info.packageVersion}` : info.packageName;
}

function typeRank(info: ResourceInfo): number {
  // Match FPL's byType, which compiles to ORDER BY (field = :sortType0 OR NULL) DESC and therefore
  // sorts types absent from FISHING_ORDER (e.g. Type.Instance) last, since SQLite orders NULLs last
  // under DESC.
  const rank = FISHING_ORDER.indexOf(infoType(info));
  return rank === -1 ? FISHING_ORDER.length : rank;
}

function infoType(info: ResourceInfo): Type {
  switch (info.resourceType) {
    case 'ValueSet':
      return Type.ValueSet;
    case 'CodeSystem':
      return Type.CodeSystem;
    case 'StructureDefinition':
      if (info.sdKind === 'resource' && info.sdDerivation !== 'constraint') {
        return Type.Resource;
      }
      if (info.sdKind === 'logical') {
        return Type.Logical;
      }
      if (info.sdKind === 'primitive-type' || info.sdKind === 'complex-type') {
        return Type.Type;
      }
      return info.sdType === 'Extension' ? Type.Extension : Type.Profile;
    default:
      return Type.Instance;
  }
}

function bandRank(band: ReturnType<VersionScopes['packageBandsForVersions']>): number {
  switch (band) {
    case 'in-scope':
      return 0;
    case 'broad':
      return 1;
    default:
      return 2;
  }
}

function logicalCharacteristic(info: ResourceInfo, characteristic: string) {
  // return true or false for logicals, otherwise leave it undefined
  if (info.sdKind === 'logical') {
    return info.sdCharacteristics?.some(c => c === characteristic) ?? false;
  }
}

function fixXverURL(url: string, report: (diagnostic: FishingDiagnostic) => void) {
  const match = url.match(/^(.+)(\[x\]|%5Bx%5D)$/);
  if (match) {
    const newURL = match[1];
    report({
      severity: 'warn',
      message:
        'Cross-version extensions for choice elements should omit the [x] suffix.\n' +
        `  Found URL:     ${url}\n` +
        `  Corrected URL: ${newURL}\n` +
        '  SUSHI will use the corrected URL, but authors should fix the URL in their FSH source.'
    });
    return newURL;
  }
  return url;
}

function xverVersionToReleaseTag(xverVersion: string): string {
  switch (xverVersion) {
    case '1.0':
      return 'r2';
    case '4.3':
      return 'r4b';
    default:
      return `r${xverVersion.match(/^(\d+)/)![1]}`;
  }
}
