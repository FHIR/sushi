import path from 'path';
import process from 'process';
import fs from 'fs-extra';
import readlineSync from 'readline-sync';
import YAML from 'yaml';
import semver from 'semver';
import { execSync } from 'child_process';
import { isPlainObject, padEnd, startCase, sortBy, upperFirst, cloneDeep } from 'lodash';
import { EOL } from 'os';
import table from 'text-table';
import { OptionValues } from 'commander';
import { logger, logMessage } from './FSHLogger';
import { FHIRDefinitions, R5_DEFINITIONS_NEEDED_IN_R4 } from '../fhirdefs';
import {
  FSHTank,
  RawFSH,
  importText,
  ensureConfiguration,
  importConfiguration,
  loadConfigurationFromIgResource
} from '../import';
import { Package } from '../export';
import { Configuration } from '../fshtypes';
import { axiosGet } from './axiosUtils';
import { ImplementationGuideDependsOn } from '../fhirtypes';
import { getFHIRVersionInfo } from '../utils/FHIRVersionUtils';
import { InMemoryVirtualPackage, RegistryClient } from 'fhir-package-loader';
import {
  VersionScopes,
  PackageSpec,
  getTargetVersions,
  getEffectiveVersionDependencies,
  getVersionScopedPackages
} from '../ig';
import {
  AutomaticDependencyPriority,
  getAutomaticDependencies,
  getAutomaticDependencyPriority
} from './AutomaticDependencies';
import type { AutomaticDependencyPriorityAssignment } from './AutomaticDependencies';

export { AUTOMATIC_DEPENDENCIES, AutomaticDependencyPriority } from './AutomaticDependencies';

type FshFhirMapping = {
  fshFile: string;
  fshName: string;
  fshType: string;
  startLine: number;
  endLine: number;
  outputFile: string;
};

export function isSupportedFHIRVersion(version: string): boolean {
  // For now, allow current or any 4.x/5.x/6.x version of FHIR except 4.0.0. This is a quick check; not a guarantee.  If a user passes
  // in an invalid version that passes this test (e.g., 4.99.0), it is still expected to fail when we load dependencies.
  return version !== '4.0.0' && /^(current|[456]\.\d+.\d+(-.+)?)$/.test(version);
}

export function ensureInputDir(input: string): string {
  // If no input folder is specified, set default to current directory
  if (!input) {
    input = '.';
    logger.info('path-to-fsh-defs defaulted to current working directory');
  }
  return input;
}

export function hasFshFiles(path: string): boolean {
  try {
    fs.statSync(path);
    const files = getFilesRecursive(path).filter(file => file.endsWith('.fsh'));
    return files.length > 0;
  } catch {
    return false;
  }
}

export function findInputDir(input: string): string {
  const originalInput = input;

  const inputFshSubdirectoryPath = path.join(originalInput, 'input', 'fsh');
  const fshSubdirectoryPath = path.join(originalInput, 'fsh');
  const rootIgDataPath = path.join(originalInput, 'ig-data');
  const currentTankWithNoFsh =
    !fs.existsSync(inputFshSubdirectoryPath) &&
    !fs.existsSync(fshSubdirectoryPath) &&
    !fs.existsSync(rootIgDataPath) &&
    !hasFshFiles(originalInput);

  // Use input/fsh/ subdirectory if not already specified and present
  // or when in the current tank configuration without FSH files
  if (fs.existsSync(inputFshSubdirectoryPath) || currentTankWithNoFsh) {
    input = path.join(originalInput, 'input', 'fsh');
  }

  // TODO: Error about unsupported features. Remove when message no longer needed.
  // Use fsh/ subdirectory if not already specified and present
  if (!fs.existsSync(inputFshSubdirectoryPath) && !currentTankWithNoFsh) {
    let msg =
      '\n\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!! IMPORTANT !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n';
    if (fs.existsSync(fshSubdirectoryPath)) {
      msg +=
        '\nSUSHI detected a "fsh" directory that will be used in the input path.\n' +
        'Use of this folder is NO LONGER SUPPORTED.\n' +
        'To migrate to the new folder structure, make the following changes:\n' +
        `  - move fsh${path.sep}config.yaml to .${path.sep}sushi-config.yaml\n` +
        `  - move fsh${path.sep}*.fsh files to .${path.sep}input${path.sep}fsh${path.sep}*.fsh\n`;
      if (fs.existsSync(path.join(input, 'fsh', 'ig-data'))) {
        msg += `  - move fsh${path.sep}ig-data${path.sep}* files and folders to .${path.sep}*\n`;
      }
    } else {
      msg +=
        '\nSUSHI has adopted a new folder structure for FSH tanks (a.k.a. SUSHI projects).\n' +
        'Support for other folder structures is NO LONGER SUPPORTED.\n' +
        'To migrate to the new folder structure, make the following changes:\n' +
        `  - rename .${path.sep}config.yaml to .${path.sep}sushi-config.yaml\n` +
        `  - move .${path.sep}*.fsh files to .${path.sep}input${path.sep}fsh${path.sep}*.fsh\n`;
      if (fs.existsSync(path.join(input, 'ig-data'))) {
        msg += `  - move .${path.sep}ig-data${path.sep}* files and folders to .${path.sep}*\n`;
      }
    }
    if (!fs.existsSync(path.join(input, 'ig-data', 'ig.ini'))) {
      msg += `  - if you used the "template" property in your config, remove it and manage .${path.sep}ig.ini directly\n`;
    }
    if (!fs.existsSync(path.join(input, 'ig-data', 'package-list.json'))) {
      msg += `  - if you used the "history" property in your config, remove it and manage .${path.sep}package-list.json directly\n`;
    }
    msg +=
      '  - ensure your .gitignore file is not configured to ignore the sources in their new locations\n' +
      '  - add /fsh-generated to your .gitignore file to prevent SUSHI output from being checked into source control\n\n' +
      `NOTE: After you make these changes, the default output folder for SUSHI will change to .${path.sep}fsh-generated.\n\n` +
      'For detailed migration instructions, see: https://fshschool.org/docs/sushi/migration/\n\n';
    logger.error(msg);
  }
  return input;
}

export function ensureOutputDir(input: string, output: string): string {
  let outDir = output;
  if (!output) {
    // Default output is the parent folder of the input/fsh folder
    outDir = path.join(input, '..', '..');
    logger.info(`No output path specified. Output to ${outDir}`);
  }
  fs.ensureDirSync(outDir);
  // If the outDir contains a fsh-generated folder, we ensure that folder is empty
  const fshGeneratedFolder = path.join(outDir, 'fsh-generated');
  if (fs.existsSync(fshGeneratedFolder)) {
    try {
      fs.emptyDirSync(fshGeneratedFolder);
    } catch (e) {
      logger.error(
        `Unable to empty existing fsh-generated folder because of the following error: ${e.message}`
      );
      if (e.stack) {
        logger.debug(e.stack);
      }
    }
  }
  return outDir;
}

export function readConfig(input: string): Configuration {
  const configPath = ensureConfiguration(input);
  let config: Configuration;
  if (configPath == null || !fs.existsSync(configPath)) {
    config = loadConfigurationFromIgResource(input);
  } else {
    const configYaml = fs.readFileSync(configPath, 'utf8');
    config = importConfiguration(configYaml, configPath);
  }
  if (!config) {
    logger.error(
      `No sushi-config.yaml in ${input} folder, and no configuration could` +
        ' be extracted from an ImplementationGuide resource.'
    );
    throw Error;
  }
  if (!config.fhirVersion.some(v => isSupportedFHIRVersion(v))) {
    logger.error(
      `The ${path.basename(config.filePath)} must specify a supported version of FHIR. Found ${config.fhirVersion}. Be sure to` +
        ` add "fhirVersion: 4.0.1" (or 4.x.y, 5.0.0-snapshot1, etc., as appropriate) to the ${path.basename(
          config.filePath
        )} file.`
    );
    throw Error;
  }
  return config;
}

export function updateConfig(config: Configuration, program: OptionValues): void {
  if (program.config) {
    if (program.config.version) {
      config.version = program.config.version;
    }
    if (program.config.status) {
      config.status = program.config.status;
    }
    if (program.config.releaselabel) {
      const labelIndex = config.parameters.findIndex(p => p.code === 'releaselabel');
      if (labelIndex !== -1) {
        config.parameters[labelIndex].value = program.config.releaselabel;
      } else {
        config.parameters.push({
          code: 'releaselabel',
          value: program.config.releaselabel
        });
      }
    }
  }
}

function updateDependencyVersions(text: string, versions: Map<string, string>): string | null {
  const doc = YAML.parseDocument(text);
  const dependencies = doc.get('dependencies');
  if (doc.errors.length || !YAML.isMap(dependencies) || dependencies.anchor) {
    return null;
  }

  // Serializing the entire document can move comments and reformat unrelated settings.
  // Edit from the end so the original YAML source offsets stay valid for earlier entries.
  const pending = new Map(versions);
  for (const { key, value } of dependencies.items.toReversed()) {
    const packageId = String(key).toLowerCase();
    if (!pending.has(packageId)) {
      continue;
    }
    const version = pending.get(packageId);
    pending.delete(packageId);

    // Editing an anchor could also change unrelated settings that reference it.
    if (YAML.isMap(value) && value.anchor) {
      return null;
    }
    if (YAML.isMap(value) && !value.has('version')) {
      const field = `version: ${YAML.stringify(version).trimEnd()}`;
      const start = value.range[0];
      if (value.flow) {
        const separator = value.items.length ? ', ' : '';
        text = text.slice(0, start + 1) + field + separator + text.slice(start + 1);
      } else {
        const indent = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
        const newline = text.includes('\r\n') ? '\r\n' : '\n';
        text = text.slice(0, start) + field + newline + indent + text.slice(start);
      }
      continue;
    }

    const node = YAML.isMap(value) ? value.get('version', true) : value;
    // Block scalar ranges include the header, comments and trailing newlines.
    if (
      !YAML.isScalar(node) ||
      node.anchor ||
      node.type === 'BLOCK_LITERAL' ||
      node.type === 'BLOCK_FOLDED'
    ) {
      return null;
    }
    const [start, end] = node.range;
    let replacement = YAML.stringify(version, {
      defaultStringType: node.type,
      lineWidth: 0
    }).trimEnd();
    if (start === end) {
      // An empty scalar may touch the colon or the following comment.
      if (text[start - 1] === ':') replacement = ' ' + replacement;
      if (text[end] === '#') replacement += ' ';
    }
    text = text.slice(0, start) + replacement + text.slice(end);
  }
  return pending.size || YAML.parseDocument(text).errors.length ? null : text;
}

export async function updateExternalDependencies(
  config: Configuration,
  registryClient: RegistryClient
): Promise<boolean> {
  // only try to update if we got the config from sushi-config.yaml, and not from an IG
  const changedVersions: Map<string, string> = new Map();
  if (config.filePath == null) {
    logger.info('Cannot update dependencies: no sushi-config.yaml file available.');
    return true;
  }
  if (!config.dependencies?.length) {
    logger.info('Cannot update dependencies: no dependencies present in configuration.');
    return true;
  }
  const promises = config.dependencies.map(async dep => {
    if (/@npm/.test(dep.packageId)) {
      logger.info(`Skipping dependency version check for NPM aliased package: ${dep.packageId}`);
    }
    // current and dev have special meanings, so don't try to update those dependencies
    else if (dep.version != 'current' && dep.version != 'dev') {
      try {
        const latestVersion = await registryClient.resolveVersion(dep.packageId, 'latest');
        if (dep.version !== latestVersion) {
          changedVersions.set(dep.packageId, latestVersion);
        }
      } catch {
        logger.warn(`Could not determine latest version for package ${dep.packageId}`);
      }
    }
  });
  await Promise.all(promises);
  if (changedVersions.size > 0) {
    // before changing the file, check with the user
    const continuationChoice = readlineSync.keyInYNStrict(
      [
        'Updates to dependency versions detected:',
        ...Array.from(changedVersions.entries()).map(
          ([packageId, version]) => `- ${packageId}: ${version}`
        ),
        'SUSHI can apply these updates to your sushi-config.yaml file.',
        'Do you want to apply these updates?',
        '- [Y]es, apply updates to sushi-config.yaml',
        '- [N]o, quit without applying updates',
        'Choose one: '
      ].join('\n')
    );
    if (continuationChoice === true) {
      const configText = fs.readFileSync(config.filePath, 'utf8');
      const updatedText = updateDependencyVersions(configText, changedVersions);
      if (updatedText == null) {
        logger.error(
          'Could not safely update dependency versions. The configuration file was left unchanged.'
        );
        return false;
      }
      fs.writeFileSync(config.filePath, updatedText, 'utf8');
      for (const dep of config.dependencies) {
        if (changedVersions.has(dep.packageId)) {
          dep.version = changedVersions.get(dep.packageId);
        }
      }
      logger.info('Updated dependency versions in configuration to latest available versions.');
    } else {
      logger.info('Dependencies not updated.');
      return false;
    }
  } else {
    logger.info('No dependency updates available.');
  }
  return true;
}

export async function loadExternalDependencies(
  defs: FHIRDefinitions,
  config: Configuration
): Promise<void> {
  // Check for special npm alias syntax and fix the packageIds as necessary, sorting dependencies with
  // the same package id so the latest version is last (due to FPL's last in first out resolution strategy)
  // See: https://chat.fhir.org/#narrow/channel/179239-tooling/topic/NPM.20Aliases/near/517985527

  // First collect all the packages in a map, grouping multiple versions of the same package together
  const packageIdMap = new Map<string, ImplementationGuideDependsOn[]>();
  (config.dependencies ?? []).forEach(dep => {
    const npmAliasMatcher = dep.packageId?.match(/^([^@]+)@npm:(.+)$/);
    if (npmAliasMatcher) {
      const [alias, packageId] = npmAliasMatcher.slice(1);
      if (!/^[A-Za-z0-9\-\.]+$/.test(alias)) {
        logger.warn(
          `NPM aliases should contain only the following characters: upper- or lower-case ASCII letters ('A'..'Z', and 'a'..'z'), numerals ('0'..'9'), '-' and '.'. Found '${alias}'.`
        );
      }
      dep = Object.assign({}, dep, { packageId });
    }
    if (packageIdMap.has(dep.packageId)) {
      packageIdMap.get(dep.packageId).push(dep);
    } else {
      packageIdMap.set(dep.packageId, [dep]);
    }
  });

  // Then iterate the map in insertion order, preserving original order except packages with multiple versions
  const dependencies: ImplementationGuideDependsOn[] = [];
  packageIdMap.forEach(dependsOns => {
    dependencies.push(...dependsOns.sort((a, b) => semver.compareLoose(a.version, b.version)));
  });

  // Add FHIR to the dependencies so it is loaded
  const fhirVersionInfo = config.fhirVersion
    .map(v => getFHIRVersionInfo(v))
    .find(v => v.isSupported);
  if (fhirVersionInfo.isPreRelease) {
    logger.warn(
      'SUSHI support for pre-release versions of FHIR is experimental. Use at your own risk!'
    );
  }
  dependencies.push({ packageId: fhirVersionInfo.packageId, version: fhirVersionInfo.version });

  // Prepare version-specific dependency loading: record package priorities for scoped lookups
  // in each target FHIR version, and set up replacement loading that preserves the priority
  // rules for configured dependencies, FHIR core, and automatic dependencies.
  const targetVersions = getTargetVersions(config);
  const fixedDependencies = fixCrossVersionDependencies(dependencies, false);
  const priorities: AutomaticDependencyPriorityAssignment[] = [];
  for (const dep of fixedDependencies) {
    const effective = getEffectiveVersionDependencies(dep, targetVersions);
    for (const selection of effective.selections) {
      if (selection.kind === 'selected') {
        priorities.push({
          package: selection.package,
          versions: [selection.version],
          priority:
            getAutomaticDependencyPriority(dep) ??
            getAutomaticDependencyPriority(selection.package) ??
            'ordinary'
        });
      }
    }
  }
  for (const priority of [AutomaticDependencyPriority.Low, AutomaticDependencyPriority.High]) {
    for (const dep of getAutomaticDependencies(fhirVersionInfo.name, dependencies, priority)) {
      if (!dependencies.includes(dep)) {
        priorities.push({
          package: { packageId: dep.packageId, version: dep.version },
          versions: targetVersions,
          priority
        });
      }
    }
  }
  if (fhirVersionInfo.name === 'R4' || fhirVersionInfo.name === 'R4B') {
    priorities.push({
      package: { packageId: 'sushi-r5forR4', version: '1.0.0' },
      versions: targetVersions,
      priority: AutomaticDependencyPriority.Low
    });
  }

  // The most recently loaded package has the highest priority, and loading a package that is
  // already loaded does nothing. If a version-specific replacement package is also listed in its
  // own right (including FHIR core, which is appended to the end of the list), loading it early as
  // a replacement would fix it at the earlier and lower-priority position. So a replacement whose
  // package id and version match one of these entries is skipped here and loads at its own entry.
  const topLevelKeys = new Set(
    fixedDependencies.map(dep => dependencyKey(dep.packageId, dep.version))
  );
  const loadedOverrideKeys = new Set<string>();
  // Load each dependency's version-specific replacement packages right after the dependency
  // itself, so FHIR core, which is appended to the end of the list, still loads last.
  //
  // A replacement for an automatic dependency (for example, hl7.terminology.r4 replacing
  // hl7.terminology.r5 for R4 in an R5 IG) loads with the automatic dependencies of the same
  // priority instead. loadAutomaticDependencies otherwise loads only the package for this IG's own
  // FHIR version, so a replacement for a different FHIR version would never be loaded.
  const loadVersionScopedOverrides = async (
    dep: ImplementationGuideDependsOn,
    priority?: AutomaticDependencyPriority
  ) => {
    if (dep.version == null) {
      return; // loadConfiguredDependencies reports the missing requested version.
    }
    for (const override of getVersionScopedPackages(dep, targetVersions)) {
      const overridePriority =
        getAutomaticDependencyPriority(dep) ?? getAutomaticDependencyPriority(override);
      if (override.version == null || overridePriority !== priority) {
        continue;
      }
      const key = dependencyKey(override.packageId, override.version);
      if (topLevelKeys.has(key) || loadedOverrideKeys.has(key)) {
        continue;
      }
      loadedOverrideKeys.add(key);
      await loadConfiguredPackage(override, defs);
    }
  };

  // First load automatic dependencies with the lowest priority (before configured dependencies and FHIR core)
  await loadAutomaticDependencies(
    fhirVersionInfo.version,
    dependencies,
    defs,
    AutomaticDependencyPriority.Low
  );
  for (const dep of fixedDependencies) {
    await loadVersionScopedOverrides(dep, AutomaticDependencyPriority.Low);
  }

  // Then load configured dependencies and FHIR core (FHIR core is last so it has higher priority in resolution)
  await loadConfiguredDependencies(dependencies, config.filePath, defs, dep =>
    loadVersionScopedOverrides(dep)
  );

  // Then load automatic dependencies with highest priority (taking precedence over even FHIR core)
  // See: https://chat.fhir.org/#narrow/channel/179239-tooling/topic/New.20Implicit.20Package/near/562477575
  await loadAutomaticDependencies(
    fhirVersionInfo.version,
    dependencies,
    defs,
    AutomaticDependencyPriority.High
  );
  for (const dep of fixedDependencies) {
    await loadVersionScopedOverrides(dep, AutomaticDependencyPriority.High);
  }

  installVersionScopes(defs, config, dependencies);
  defs.setAutomaticDependencyPriorities(priorities);
}

/**
 * Builds the version scopes from the same dependency list used for loading (each entry's package
 * id and requested version), installs them on the FHIR definitions, and logs configuration
 * problems. If no dependency uses the ig-dependency-for-version extension, version scoping stays
 * off and definitions resolve exactly as they do for a single-version IG; otherwise it also logs
 * a startup summary.
 */
function installVersionScopes(
  defs: FHIRDefinitions,
  config: Configuration,
  dependencies: ImplementationGuideDependsOn[]
): void {
  // loadConfiguredDependencies already converted this list and warned about each old-style
  // cross-version package (such as hl7.fhir.extensions.r5), so we convert it again here without
  // repeating those warnings. Other warnings, including those below, are still logged.
  const versionScopes = new VersionScopes(config, fixCrossVersionDependencies(dependencies, false));
  defs.setVersionScopes(versionScopes);
  // Log configuration problems before checking whether version scoping is enabled. A mistake such
  // as an inclusion parameter for a version this IG does not target should be reported even when
  // no dependency uses version-specific packages.
  versionScopes.configurationIssues().forEach(({ severity, message }) => {
    if (severity === 'error') {
      logger.error(message);
    } else {
      logger.warn(message);
    }
  });
  if (!versionScopes.isConfigured()) {
    return;
  }
  versionScopes.inconsistentTypePrefixes().forEach(({ id, entries }) => {
    const usages = entries.map(entry => `${entry.version}-inclusion: ${entry.value}`).join(', ');
    logger.warn(
      `Inclusion parameters list id ${id} with more than one resource type (${usages}). ` +
        'This is expected if they are different resources that share an id. If they are meant ' +
        'to be the same resource, use the same Type/id in every entry.'
    );
  });
  const counts = versionScopes.artifactCounts();
  const summary = versionScopes.targetVersions
    .map(version => `${version}: ${counts[version]}`)
    .join(', ');
  logger.info(
    `Version-scoped dependency resolution is enabled. Artifacts listed in inclusion parameters by target version: ${summary}.`
  );
}

export async function loadAutomaticDependencies(
  fhirVersion: string,
  configuredDependencies: ImplementationGuideDependsOn[],
  defs: FHIRDefinitions,
  priority: AutomaticDependencyPriority
): Promise<void> {
  const fhirVersionName = getFHIRVersionInfo(fhirVersion).name;

  if (
    priority === AutomaticDependencyPriority.Low &&
    (fhirVersionName === 'R4' || fhirVersionName === 'R4B')
  ) {
    // There are several R5 resources that are allowed for use in R4 and R4B.
    // Add them first so they're always available (but are lower priority than
    // any other version loaded from an official package).
    const R5forR4Map = new Map<string, any>();
    R5_DEFINITIONS_NEEDED_IN_R4.forEach(def => R5forR4Map.set(def.id, def));
    const virtualR5forR4Package = new InMemoryVirtualPackage(
      { name: 'sushi-r5forR4', version: '1.0.0' },
      R5forR4Map,
      {
        log: (level: string, message: string) => {
          logMessage(level, message);
        }
      }
    );
    await defs.loadVirtualPackage(virtualR5forR4Package);
  }

  // Gather all automatic dependencies matching this priority, substituting matching configured dependencies where applicable
  const automaticDependencies = getAutomaticDependencies(
    fhirVersionName,
    configuredDependencies,
    priority
  );
  // Load automatic dependencies serially so dependency loading order is predictable and repeatable
  for (const dep of automaticDependencies) {
    const isUserConfigured = configuredDependencies.includes(dep);
    let status: string;
    try {
      // Suppress error logs when loading non-configured automatic dependencies because many IGs can succeed without them
      if (!isUserConfigured) {
        defs.setFHIRPackageLoaderLogInterceptor((level: string) => {
          return level !== 'error';
        });
      }
      status = await defs.loadPackage(dep.packageId, dep.version);
    } catch (e) {
      // This shouldn't happen, but just in case
      status = 'FAILED';
      if (isUserConfigured) {
        logger.error(`Failed to load ${dep.packageId}#${dep.version}: ${e.message}`);
      }
      if (e.stack) {
        logger.debug(e.stack);
      }
    } finally {
      // Unset the log interceptor for non-configured automatic dependencies so it behaves normally after this
      if (!isUserConfigured) {
        defs.setFHIRPackageLoaderLogInterceptor();
      }
    }
    if (status !== 'LOADED' && !isUserConfigured) {
      let message = `Failed to load automatically-provided ${dep.packageId}#${dep.version}`;
      if (process.env.FPL_REGISTRY) {
        message += ` from custom FHIR package registry ${process.env.FPL_REGISTRY}.`;
      }
      logger.warn(message);
    }
  }
}

async function loadConfiguredDependencies(
  dependencies: ImplementationGuideDependsOn[],
  configPath: string,
  defs: FHIRDefinitions,
  loadVersionScopedOverrides: (dep: ImplementationGuideDependsOn) => Promise<void>
): Promise<void> {
  const fixedDependencies = fixCrossVersionDependencies(dependencies);

  // Load dependencies serially so dependency loading order is predictable and repeatable
  for (const dep of fixedDependencies) {
    if (dep.version == null) {
      logger.error(
        `Failed to load ${dep.packageId}: No version specified. To specify the version in your ` +
          `${path.basename(configPath)}, either use the simple dependency format:\n\n` +
          'dependencies:\n' +
          `  ${dep.packageId}: current\n\n` +
          'or use the detailed dependency format to specify other properties as well:\n\n' +
          'dependencies:\n' +
          `  ${dep.packageId}:\n` +
          `    uri: ${dep.uri ?? 'http://my-fhir-ig.org/ImplementationGuide/123'}\n` +
          '    version: current'
      );
      continue;
    } else if (getAutomaticDependencyPriority(dep) != null) {
      // skip configured dependencies that override automatic dependencies; they will be loaded at the end
      // Their version-specific replacement packages load with them (see above).
      continue;
    } else {
      await loadConfiguredPackage({ packageId: dep.packageId, version: dep.version }, defs);
      await loadVersionScopedOverrides(dep);
    }
  }
}

async function loadConfiguredPackage(dep: PackageSpec, defs: FHIRDefinitions): Promise<void> {
  await defs.loadPackage(dep.packageId, dep.version).catch(e => {
    logger.error(`Failed to load ${dep.packageId}#${dep.version}: ${e.message}`);
    if (e.stack) {
      logger.debug(e.stack);
    }
  });
}

function dependencyKey(packageId: string, version?: string): string {
  return version ? `${packageId}|${version}` : packageId;
}

// Replace references to old-style dependencies (e.g., hl7.fhir.extensions.r5#4.0.1) with the latest
// version of the relevant official xversion extension package (e.g., hl7.fhir.uv.xver-r5.r4#latest)
export function fixCrossVersionDependencies(
  dependencies?: ImplementationGuideDependsOn[],
  logWarnings = true
): ImplementationGuideDependsOn[] {
  return dependencies?.map(dep => {
    if (/^hl7\.fhir\.extensions\.r\d+b?$/.test(dep.packageId)) {
      const source = dep.packageId.match(/\.(r\d+b?)$/)?.[1];
      const target = getFHIRVersionInfo(dep.version)?.name?.replace(/D?STU/, 'r').toLowerCase();
      const xverDep = cloneDeep(dep);
      if (source && target) {
        xverDep.packageId = `hl7.fhir.uv.xver-${source}.${target}`;
        xverDep.version = 'latest';
        xverDep.uri = `http://hl7.org/fhir/uv/xver/ImplementationGuide/${xverDep.packageId}`;
        if (logWarnings) {
          logger.warn(
            `Found old-style cross-version extensions package in dependencies: ${dep.packageId}.\n` +
              `  SUSHI will use the official xver package instead: ${xverDep.packageId}.\n` +
              '  Please update your sushi-config.yaml file to reference the new xver package.\n' +
              '  See: https://confluence.hl7.org/spaces/FHIRI/pages/413256623/FAQs'
          );
        }
      }
      return xverDep;
    }
    return dep;
  });
}

export function getRawFSHes(input: string): RawFSH[] {
  let files: string[];
  try {
    fs.statSync(input);
    files = getFilesRecursive(input);
  } catch {
    logger.error('Invalid path to FSH definition folder.');
    throw Error;
  }
  const rawFSHes = files
    .filter(file => file.endsWith('.fsh'))
    .map(file => {
      const filePath = path.resolve(file);
      const fileContent = fs.readFileSync(filePath, 'utf8');
      return new RawFSH(fileContent, filePath);
    });
  return rawFSHes;
}

export function fillTank(rawFSHes: RawFSH[], config: Configuration): FSHTank {
  logger.info('Importing FSH text...');
  const docs = importText(rawFSHes);
  return new FSHTank(docs, config);
}

export function checkNullValuesOnArray(resource: any, parentName = '', priorPath = ''): void {
  const resourceName = parentName ? parentName : (resource.id ?? resource.name);
  for (const propertyKey in resource) {
    const property = resource[propertyKey];
    const currentPath = !priorPath ? propertyKey : priorPath.concat(`.${propertyKey}`);
    // If a property's key begins with "_", we'll want to ignore null values on it's top level
    // but still check any nested objects for null values
    if (propertyKey.startsWith('_')) {
      if (isPlainObject(property)) {
        // If we encounter an object property, we'll want to check its properties as well
        checkNullValuesOnArray(property, resourceName, currentPath);
      }
      if (Array.isArray(property)) {
        property.forEach((element: any, index: number) => {
          if (isPlainObject(element)) {
            // If we encounter an object property, we'll want to check its properties as well
            checkNullValuesOnArray(element, resourceName, `${currentPath}[${index}]`);
          }
        });
      }
    } else {
      if (isPlainObject(property)) {
        // If we encounter an object property, we'll want to check its properties as well
        checkNullValuesOnArray(property, resourceName, currentPath);
      }
      if (Array.isArray(property)) {
        const nullIndexes: number[] = [];
        const hasUnderscoreArray = Array.isArray(resource[`_${propertyKey}`]);
        property.forEach((element: any, index: number) => {
          // if property is a primitive array, also check the corresponding index in the underscore property
          if (
            element === null &&
            (!hasUnderscoreArray || resource[`_${propertyKey}`][index] == null)
          ) {
            nullIndexes.push(index);
          }
          if (isPlainObject(element)) {
            // If we encounter an object property, we'll want to check its properties as well
            checkNullValuesOnArray(element, resourceName, `${currentPath}[${index}]`);
          }
        });
        if (nullIndexes.length > 0) {
          logger.warn(
            `The array '${currentPath}' in ${resourceName} is missing values at the following indices: ${nullIndexes}`
          );
        }
      }
    }
  }
}

export function writeFHIRResources(
  outDir: string,
  outPackage: Package,
  defs: FHIRDefinitions,
  snapshot: boolean
) {
  logger.info('Exporting FHIR resources as JSON...');
  let count = 0;
  const skippedResources: string[] = [];
  const predefinedResources = defs.allPredefinedResources();
  const writeResources = (
    resources: {
      getFileName: () => string;
      toJSON: (snapshot: boolean) => any;
      url?: string;
      id?: string;
      resourceType?: string;
    }[]
  ) => {
    const exportDir = path.join(outDir, 'fsh-generated', 'resources');
    resources.forEach(resource => {
      if (
        !predefinedResources.find(
          predef =>
            predef.url === resource.url &&
            predef.resourceType === resource.resourceType &&
            predef.id === resource.id
        )
      ) {
        checkNullValuesOnArray(resource);
        fs.outputJSONSync(path.join(exportDir, resource.getFileName()), resource.toJSON(snapshot), {
          spaces: 2
        });
        count++;
      } else {
        logger.error(
          `Ignoring FSH definition for ${
            resource.url ?? `${resource.resourceType}/${resource.id}`
          } since it duplicates existing pre-defined resource. ` +
            'To use the FSH definition, remove the conflicting file from "input". ' +
            'If you do want the FSH definition to be ignored, please comment the definition out ' +
            'to remove this error.'
        );
        skippedResources.push(resource.getFileName());
      }
    });
  };
  writeResources(outPackage.profiles);
  writeResources(outPackage.extensions);
  writeResources(outPackage.logicals);
  // WARNING: While custom resources are written to disk, the IG Publisher does not
  //          accept newly defined resources. However, it is configured to automatically
  //          search the fsh-generated directory for StructureDefinitions rather than using
  //          the StructureDefinitions defined in the exported implementation guide. So, be
  //          aware that the IG Publisher will attempt to process custom resources.
  //          NOTE: To mitigate against this, the parameter 'autoload-resources = false' is
  //          injected automatically into the IG array pf parameters if the parameter was
  //          not already defined and only if the custom resources were generated by Sushi.
  writeResources(outPackage.resources);
  writeResources([...outPackage.valueSets, ...outPackage.codeSystems]);

  // Filter out inline instances
  writeResources(outPackage.instances.filter(i => i._instanceMeta.usage !== 'Inline'));

  logger.info(`Exported ${count} FHIR resources as JSON.`);
  return { skippedResources };
}

export function writeFSHIndex(
  outDir: string,
  outPackage: Package,
  inputDir: string,
  skippedResources: string[] = []
) {
  const textIndex: string[][] = [];
  const jsonIndex: FshFhirMapping[] = [];
  [...outPackage.fshMap.keys()]
    .filter(fileName => !skippedResources.includes(fileName))
    .sort()
    .forEach(fileName => {
      const fshInfo = outPackage.fshMap.get(fileName);
      const relativeInput = path.relative(inputDir, fshInfo.file);
      textIndex.push([
        fileName,
        fshInfo.fshName,
        fshInfo.fshType,
        relativeInput,
        `${fshInfo.location.startLine} - ${fshInfo.location.endLine}`
      ]);
      jsonIndex.push({
        outputFile: fileName,
        fshName: fshInfo.fshName,
        fshType: fshInfo.fshType,
        fshFile: relativeInput,
        startLine: fshInfo.location.startLine,
        endLine: fshInfo.location.endLine
      });
    });
  // write txt with nice formatting
  textIndex.unshift(['Output File', 'Name', 'Type', 'FSH File', 'Lines']);
  fs.outputFileSync(path.join(outDir, 'fsh-generated', 'fsh-index.txt'), table(textIndex));
  // write json for machine usage. Use the fsh-generated/data folder for the template to pick it up. Ensure the folder exists
  fs.ensureDirSync(path.join(outDir, 'fsh-generated', 'data'));
  fs.outputJsonSync(path.join(outDir, 'fsh-generated', 'data', 'fsh-index.json'), jsonIndex, {
    spaces: 2
  });
}

export function writePreprocessedFSH(outDir: string, inDir: string, tank: FSHTank) {
  const preprocessedPath = path.join(outDir, '_preprocessed');
  fs.ensureDirSync(preprocessedPath);
  // Because this is the FSH that exists after processing, some entities from the original FSH are gone.
  // Specifically, RuleSets have already been applied.
  // Aliases have already been resolved for most cases, but since they may still
  // be used in a slice name, they are included.
  tank.docs.forEach(doc => {
    let fileContent = '';
    // First, get all Aliases. They don't have source information.
    if (doc.aliases.size > 0) {
      doc.aliases.forEach((url, alias) => {
        fileContent += `Alias: ${alias} = ${url}${EOL}`;
      });
      fileContent += EOL;
    }
    // Then, get all other applicable entities. They will have source information.
    const entities = [
      ...doc.profiles.values(),
      ...doc.extensions.values(),
      ...doc.logicals.values(),
      ...doc.resources.values(),
      ...doc.instances.values(),
      ...doc.valueSets.values(),
      ...doc.codeSystems.values(),
      ...doc.invariants.values(),
      ...doc.mappings.values()
    ];
    // Sort entities by original line number, then write them out.
    sortBy(entities, 'sourceInfo.location.startLine').forEach(entity => {
      fileContent += `// Originally defined on lines ${entity.sourceInfo.location.startLine} - ${entity.sourceInfo.location.endLine}${EOL}`;
      fileContent += `${entity.toFSH()}${EOL}${EOL}`;
    });
    if (fileContent.length === 0) {
      fileContent = '// This file has no content after preprocessing.';
    }
    const outPath = path.relative(inDir, doc.file);
    fs.ensureFileSync(path.join(preprocessedPath, outPath));
    fs.writeFileSync(path.join(preprocessedPath, outPath), fileContent);
  });
  logger.info(`Wrote preprocessed FSH to ${preprocessedPath}`);
}

/**
 * Initializes an empty sample FSH within a user specified subdirectory of the current working directory
 */
export async function init(
  name: string = null,
  options: { config?: OptionValues; default?: boolean; autoInitialize?: boolean } = {}
): Promise<void> {
  console.log(
    '\n╭───────────────────────────────────────────────────────────╮\n' +
      '│ This interactive tool will use your answers to create a   │\n' +
      "│ working SUSHI project configured with your project's      │\n" +
      '│ basic information. Any answers provided as command line   │\n' +
      '│ options will be used automatically.                       │\n' +
      '╰───────────────────────────────────────────────────────────╯\n'
  );

  const configDoc = YAML.parseDocument(
    fs.readFileSync(path.join(__dirname, 'init-project', 'sushi-config.yaml'), 'utf-8')
  );
  // Accept user input for certain fields directly or from CLI options
  ['name', 'id', 'canonical', 'status', 'version', 'releaseLabel'].forEach(field => {
    let userValue: string;
    if (options.config?.[field.toLowerCase()] != null) {
      userValue = options.config[field.toLowerCase()];
      console.log(`${startCase(field)}: ${options.config[field.toLowerCase()]}`);
    } else if (field === 'name' && name != null) {
      // name is an argument on the CLI (not an option) so handle it separately
      userValue = name;
      console.log(`Name: ${name}`);
    } else if (options.default) {
      console.log(`${startCase(field)}: ${configDoc.get(field)}`);
    } else {
      userValue = readlineSync.question(`${startCase(field)} (Default: ${configDoc.get(field)}): `);
    }
    if (userValue) {
      configDoc.set(field, userValue);
    }
  });

  // And for nested publisher fields
  ['name', 'url'].forEach(field => {
    let userValue: string;
    if (options.config?.[`publisher-${field}`] != null) {
      userValue = options.config[`publisher-${field}`];
      console.log(`Publisher ${upperFirst(field)}: ${options.config[`publisher-${field}`]}`);
    } else if (options.default) {
      console.log(`Publisher ${upperFirst(field)}: ${configDoc.getIn(['publisher', field])}`);
    } else {
      userValue = readlineSync.question(
        `Publisher ${upperFirst(field)} (Default: ${configDoc.getIn(['publisher', field])}): `
      );
    }
    if (userValue) {
      configDoc.setIn(['publisher', field], userValue);
    }
  });

  // Ensure copyrightYear is accurate
  configDoc.set('copyrightYear', `${new Date().getFullYear()}+`);
  const projectName = String(configDoc.get('name'));

  // Write init directory out, including user made sushi-config.yaml and files in utils/init-project
  const outputDir = path.resolve('.', projectName);
  const initProjectDir = path.join(__dirname, 'init-project');
  if (options.autoInitialize) {
    console.log(`SUSHI project will be created in ${outputDir}`);
  } else if (!readlineSync.keyInYN(`SUSHI project will be created in ${outputDir}. Proceed?`)) {
    console.log('\nAborting Initialization.\n');
    return;
  }

  // Add index.md content, updating to reflect the user given name
  const indexPageContent = fs
    .readFileSync(path.join(initProjectDir, 'index.md'), 'utf-8')
    .replace('ExampleIG', projectName);
  fs.ensureDirSync(path.join(outputDir, 'input', 'pagecontent'));
  fs.writeFileSync(path.join(outputDir, 'input', 'pagecontent', 'index.md'), indexPageContent);
  // Add ig.ini, updating to reflect the user given id
  const iniContent = fs
    .readFileSync(path.join(initProjectDir, 'ig.ini'), 'utf-8')
    .replace('fhir.example', String(configDoc.get('id')));
  fs.writeFileSync(path.join(outputDir, 'ig.ini'), iniContent);
  // Add the config
  fs.writeFileSync(path.join(outputDir, 'sushi-config.yaml'), configDoc.toString());
  // Copy over remaining static files
  fs.ensureDirSync(path.join(outputDir, 'input', 'fsh'));
  fs.copyFileSync(
    path.join(initProjectDir, 'patient.fsh'),
    path.join(outputDir, 'input', 'fsh', 'patient.fsh')
  );
  fs.copyFileSync(
    path.join(initProjectDir, 'init-gitignore.txt'),
    path.join(outputDir, '.gitignore')
  );
  fs.copyFileSync(
    path.join(initProjectDir, 'ignoreWarnings.txt'),
    path.join(outputDir, 'input', 'ignoreWarnings.txt')
  );
  // Add the _build script
  console.log('Downloading _build scripts from https://github.com/HL7/ig-publisher-scripts');
  for (const script of ['_build.bat', '_build.sh']) {
    const url = `https://raw.githubusercontent.com/HL7/ig-publisher-scripts/main/${script}`;
    try {
      const res = await axiosGet(url);
      fs.writeFileSync(path.join(outputDir, script), res.data);
      if (script.endsWith('.sh')) {
        fs.chmodSync(path.join(outputDir, script), 0o755);
      }
    } catch (e) {
      logger.error(`Unable to download ${script} from ${url}: ${e.message}`);
      if (e.stack) {
        logger.debug(e.stack);
      }
    }
  }
  const maxLength = 32;
  const printName =
    projectName.length > maxLength ? projectName.slice(0, maxLength - 3) + '...' : projectName;
  console.log(
    '\n╭───────────────────────────────────────────────────────────╮\n' +
      `│ Project initialized at: ./${padEnd(printName, maxLength)}│\n` +
      '├───────────────────────────────────────────────────────────┤\n' +
      '│ Now try this:                                             │\n' +
      '│                                                           │\n' +
      `│ > cd ${padEnd(printName, maxLength + 21)}│\n` +
      '│ > sushi                                                   │\n' +
      '│                                                           │\n' +
      '│ For guidance on project structure and configuration see   │\n' +
      '│ the SUSHI documentation: https://fshschool.org/docs/sushi │\n' +
      '╰───────────────────────────────────────────────────────────╯\n'
  );
}

export function getFilesRecursive(dir: string): string[] {
  // always return absolute paths
  const absPath = path.resolve(dir);
  try {
    if (fs.statSync(absPath).isDirectory()) {
      const descendants = fs
        .readdirSync(absPath, 'utf8')
        .map(f => getFilesRecursive(path.join(absPath, f)));
      return [].concat(...descendants);
    } else {
      return [absPath];
    }
  } catch {
    return [];
  }
}

export function getLocalSushiVersion(): string {
  const packageJSONPath = path.join(__dirname, '..', '..', 'package.json');
  if (fs.existsSync(packageJSONPath)) {
    return fs.readJSONSync(packageJSONPath)?.version;
  }
  return null;
}

async function getLatestSushiVersionFallback(): Promise<string> {
  logger.info('Attempting fallback to determine version of sushi.');
  try {
    const res = await axiosGet('https://registry.npmjs.org/fsh-sushi');
    const latestVer = res.data['dist-tags'].latest;
    if (latestVer.match(/^[0-9\.]*$/)) {
      return latestVer;
    } else {
      logger.warn('Unable to determine the latest version of sushi.');
    }
  } catch (e) {
    logger.warn(`Unable to determine the latest version of sushi: ${e.message}`);
    if (e.stack) {
      logger.debug(e.stack);
    }
  }
}

export async function getLatestSushiVersion(): Promise<string | undefined> {
  let latestVer: string | undefined = undefined;

  const getRegistryCmd = 'npm view fsh-sushi version';
  try {
    const execResult = execSync(getRegistryCmd, { timeout: 5000 })?.toString()?.replace(/\s*$/, '');
    if (execResult.match(/^[0-9\.]*$/)) {
      latestVer = execResult;
    }
  } catch (e) {
    logger.info(`Unable to determine the latest version of sushi: ${e.message}`);
    if (e.stack) {
      logger.debug(e.stack);
    }
  }

  if (latestVer === undefined) {
    latestVer = await getLatestSushiVersionFallback();
  }
  return latestVer;
}

export async function checkSushiVersion(): Promise<{
  latest: string | undefined;
  current: string;
}> {
  const latest = await getLatestSushiVersion();
  const current = getLocalSushiVersion();

  return { latest, current };
}
