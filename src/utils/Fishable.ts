import { FshCanonical, Instance } from '../fshtypes';
import type { SourceInfo } from '../fshtypes/FshEntity';

/**
 * A fishing warning or error that can be collected instead of logged immediately.
 * Callers can collect these while checking possible instance version memberships, then
 * report the messages relevant to the selected lookup or a resolution failure.
 * Without a collector, reportFishingDiagnostic logs the message normally.
 * This does not intercept other logger calls.
 */
export type FishingDiagnostic = {
  severity: 'warn' | 'error';
  message: string;
  sourceInfo?: SourceInfo;
};

export enum Type {
  Profile = 'Profile',
  Extension = 'Extension',
  ValueSet = 'ValueSet',
  CodeSystem = 'CodeSystem',
  Instance = 'Instance',
  Invariant = 'Invariant', // NOTE: only defined in FSHTanks, not FHIR defs
  RuleSet = 'RuleSet', // NOTE: only defined in FSHTanks, not FHIR defs
  Mapping = 'Mapping', // NOTE: only defined in FSHTanks, not FHIR defs
  Resource = 'Resource',
  Type = 'Type', // NOTE: only defined in FHIR defs, not FSHTanks
  Logical = 'Logical'
}

export interface Metadata {
  id: string;
  name?: string;
  sdType?: string;
  resourceType?: string;
  url?: string;
  parent?: string;
  imposeProfiles?: (string | FshCanonical)[];
  compliesWithProfiles?: (string | FshCanonical)[];
  abstract?: boolean;
  version?: string;
  instanceUsage?: Instance['usage'];
  canBeTarget?: boolean;
  canBind?: boolean;
  resourcePath?: string;
}

export interface Fishable {
  fishForFHIR(item: string, ...types: Type[]): any | undefined;
  fishForMetadata(item: string, ...types: Type[]): Metadata | undefined;
  fishForMetadatas(item: string, ...types: Type[]): Metadata[];
}
