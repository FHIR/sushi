import { FHIRDefinitions, createFHIRDefinitions } from '../../src/fhirdefs/FHIRDefinitions';
import { Type, FishingDiagnostic } from '../../src/utils/Fishable';
import { stats } from '../../src/utils/FSHLogger';
import { getLocalVirtualPackage, loggerSpy, testDefsPath } from '../testhelpers';
import { R5_DEFINITIONS_NEEDED_IN_R4 } from '../../src/fhirdefs/R5DefsForR4';
import { InMemoryVirtualPackage } from 'fhir-package-loader';
import { StructureDefinition, ValueSet, CodeSystem } from '../../src/fhirtypes';
import {
  PREDEFINED_PACKAGE_NAME,
  PREDEFINED_PACKAGE_VERSION,
  VERSION_SCOPE_EXTENSION,
  VersionScopes
} from '../../src/ig';
import { logMessage } from '../../src/utils';
import { Configuration } from '../../src/fshtypes';
import { AutomaticDependencyPriority } from '../../src/utils/AutomaticDependencies';
import type { AutomaticDependencyPriorityAssignment } from '../../src/utils/AutomaticDependencies';

describe('FHIRDefinitions', () => {
  let defs: FHIRDefinitions;
  let r4bDefs: FHIRDefinitions;
  let r5Defs: FHIRDefinitions;
  beforeAll(async () => {
    defs = await createFHIRDefinitions();
    // Add the R5toR4 resources. This mirrors what happens in Processing.ts.
    const R5forR4Map = new Map<string, any>();
    R5_DEFINITIONS_NEEDED_IN_R4.forEach(def => R5forR4Map.set(def.id, def));
    const virtualR5forR4Package = new InMemoryVirtualPackage(
      { name: 'sushi-r5forR4', version: '1.0.0' },
      R5forR4Map
    );
    await defs.loadVirtualPackage(virtualR5forR4Package);
    const virtualXverR5forR4Package = new InMemoryVirtualPackage(
      { name: 'hl7.fhir.uv.xver-r5.r4', version: '0.1.0' },
      new Map<string, any>([
        [
          'ext-R5-Observation.value',
          {
            resourceType: 'StructureDefinition',
            id: 'ext-R5-Observation.value',
            url: 'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.value',
            fhirVersion: '4.0.1',
            kind: 'complex-type',
            type: 'Extension',
            baseDefinition: 'http://hl7.org/fhir/StructureDefinition/Extension|4.0.1',
            derivation: 'constraint'
          }
        ]
      ])
    );
    await defs.loadVirtualPackage(virtualXverR5forR4Package);
    await defs.loadVirtualPackage(getLocalVirtualPackage(testDefsPath('r4-definitions')));
    r4bDefs = await createFHIRDefinitions();
    await r4bDefs.loadVirtualPackage(virtualR5forR4Package);
    await r4bDefs.loadVirtualPackage(getLocalVirtualPackage(testDefsPath('r4b-definitions')));
    r5Defs = await createFHIRDefinitions();
    await r5Defs.loadVirtualPackage(getLocalVirtualPackage(testDefsPath('r5-definitions')));
    // Add custom/predefined resources. This approximates SUSHI behavior by using the special package name.
    const predefinedResourceMap = new Map<string, any>();
    const myPredefinedProfile = new StructureDefinition();
    myPredefinedProfile.name = 'MyPredefinedProfile';
    myPredefinedProfile.id = 'my-predefined-profile';
    myPredefinedProfile.url = 'http://example.com/StructureDefinition/my-predefined-profile';
    predefinedResourceMap.set('my-predefined-profile', myPredefinedProfile.toJSON(true));
    const someCodesPredefinedValueSet = new ValueSet();
    someCodesPredefinedValueSet.name = 'SomeCodes';
    someCodesPredefinedValueSet.id = 'some-codes';
    someCodesPredefinedValueSet.url = 'http://example.com/ValueSet/some-codes';
    predefinedResourceMap.set('some-codes-vs', someCodesPredefinedValueSet);
    const someCodesPredefinedCodeSystem = new CodeSystem();
    someCodesPredefinedCodeSystem.name = 'SomeCodes';
    someCodesPredefinedCodeSystem.id = 'some-codes';
    someCodesPredefinedCodeSystem.url = 'http://example.com/CodeSystem/some-codes';
    predefinedResourceMap.set('some-codes-cs', someCodesPredefinedCodeSystem);
    const predefinedPkg = new InMemoryVirtualPackage(
      { name: PREDEFINED_PACKAGE_NAME, version: PREDEFINED_PACKAGE_VERSION },
      predefinedResourceMap,
      { log: logMessage, allowNonResources: true }
    );
    await defs.loadVirtualPackage(predefinedPkg);
  });

  beforeEach(() => {
    loggerSpy.reset();
  });

  describe('#fishForFHIR()', () => {
    it('should find base FHIR resources', () => {
      const conditionByID = defs.fishForFHIR('Condition', Type.Resource);
      expect(conditionByID.url).toBe('http://hl7.org/fhir/StructureDefinition/Condition');
      expect(conditionByID.fhirVersion).toBe('4.0.1');
      expect(
        defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/Condition', Type.Resource)
      ).toEqual(conditionByID);
    });

    it('should find base FHIR logical models', () => {
      const eLTSSServiceModelByID = defs.fishForFHIR('eLTSSServiceModel', Type.Logical);
      expect(eLTSSServiceModelByID.url).toBe(
        'http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel'
      );
      expect(eLTSSServiceModelByID.version).toBe('0.1.0');
      expect(
        defs.fishForFHIR(
          'http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel',
          Type.Logical
        )
      ).toEqual(eLTSSServiceModelByID);
    });

    it('should find base FHIR primitive types', () => {
      const booleanByID = defs.fishForFHIR('boolean', Type.Type);
      expect(booleanByID.url).toBe('http://hl7.org/fhir/StructureDefinition/boolean');
      expect(booleanByID.fhirVersion).toBe('4.0.1');
      expect(
        defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/boolean', Type.Type)
      ).toEqual(booleanByID);
    });

    it('should find base FHIR complex types', () => {
      const addressByID = defs.fishForFHIR('Address', Type.Type);
      expect(addressByID.url).toBe('http://hl7.org/fhir/StructureDefinition/Address');
      expect(addressByID.fhirVersion).toBe('4.0.1');
      expect(
        defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/Address', Type.Type)
      ).toEqual(addressByID);
    });

    it('should find base FHIR profiles', () => {
      const vitalSignsByID = defs.fishForFHIR('vitalsigns', Type.Profile);
      expect(vitalSignsByID.url).toBe('http://hl7.org/fhir/StructureDefinition/vitalsigns');
      expect(vitalSignsByID.fhirVersion).toBe('4.0.1');
      expect(defs.fishForFHIR('observation-vitalsigns', Type.Profile)).toEqual(vitalSignsByID);
      expect(
        defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/vitalsigns', Type.Profile)
      ).toEqual(vitalSignsByID);
    });

    it('should find base FHIR profiles of logical models', () => {
      const serviceProfileByID = defs.fishForFHIR('service-profile', Type.Profile);
      expect(serviceProfileByID.url).toBe(
        'http://hl7.org/fhir/some/example/StructureDefinition/ServiceProfile'
      );
      expect(serviceProfileByID.fhirVersion).toBe('4.0.1');
      expect(defs.fishForFHIR('ServiceProfile', Type.Profile)).toEqual(serviceProfileByID);
      expect(
        defs.fishForFHIR(
          'http://hl7.org/fhir/some/example/StructureDefinition/ServiceProfile',
          Type.Profile
        )
      ).toEqual(serviceProfileByID);
    });

    it('should find base FHIR extensions', () => {
      const maidenNameExtensionByID = defs.fishForFHIR('patient-mothersMaidenName', Type.Extension);
      expect(maidenNameExtensionByID.url).toBe(
        'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName'
      );
      expect(maidenNameExtensionByID.fhirVersion).toBe('4.0.1');
      expect(defs.fishForFHIR('mothersMaidenName', Type.Extension)).toEqual(
        maidenNameExtensionByID
      );
      expect(
        defs.fishForFHIR(
          'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName',
          Type.Extension
        )
      ).toEqual(maidenNameExtensionByID);
    });

    it('should log message that xver extensions package is needed for cross-version extension URLs without xver package loaded', () => {
      const patientAnimalExtensionDSTU2 = defs.fishForFHIR(
        'http://hl7.org/fhir/1.0/StructureDefinition/extension-Patient.animal',
        Type.Extension
      );
      expect(patientAnimalExtensionDSTU2).toBeUndefined();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/1\.0\/StructureDefinition\/extension-Patient\.animal requires .+ hl7\.fhir\.uv\.xver-r2\.r4 /
      );

      const patientAnimalExtensionSTU3 = defs.fishForFHIR(
        'http://hl7.org/fhir/3.0/StructureDefinition/extension-Patient.animal',
        Type.Extension
      );
      expect(patientAnimalExtensionSTU3).toBeUndefined();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/3\.0\/StructureDefinition\/extension-Patient\.animal requires .+ hl7\.fhir\.uv\.xver-r3\.r4 /
      );

      const evidenceAssertionExtensionR4B = defs.fishForFHIR(
        'http://hl7.org/fhir/4.3/StructureDefinition/extension-Evidence.assertion',
        Type.Extension
      );
      expect(evidenceAssertionExtensionR4B).toBeUndefined();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/4\.3\/StructureDefinition\/extension-Evidence\.assertion requires .+ hl7\.fhir\.uv\.xver-r4b\.r4 /
      );
    });

    it('should log message that cross-version extension was not found in xver package when correct xver package is loaded', () => {
      const observationFooExtensionR5 = defs.fishForFHIR(
        'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.foo',
        Type.Extension
      );
      expect(observationFooExtensionR5).toBeUndefined();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.foo was not found in the extension package hl7\.fhir\.uv\.xver-r5\.r4\./
      );
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /See: https:\/\/hl7\.org\/fhir\/uv\/xver-r5\.r4\/0\.1\.0\//
      );
    });

    it('should log message that incorrect cross-version choice extension URL should be fixed and use the correct URL for resolution', () => {
      const observationValueExtensionR5 = defs.fishForFHIR(
        'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.value[x]',
        Type.Extension
      );
      expect(observationValueExtensionR5).toBeDefined();
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Cross-version extensions for choice elements should omit the \[x\] suffix./
      );
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Found URL:     http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.value\[x\]$/m
      );
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Corrected URL: http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.value$/m
      );
      expect(loggerSpy.getAllLogs('error')).toBeEmpty();
    });

    it('should find base FHIR value sets', () => {
      const allergyStatusValueSetByID = defs.fishForFHIR(
        'allergyintolerance-clinical',
        Type.ValueSet
      );
      expect(allergyStatusValueSetByID.url).toBe(
        'http://hl7.org/fhir/ValueSet/allergyintolerance-clinical'
      );
      // For some reason, value sets don't specify a fhirVersion, but in this case the business
      // version is the FHIR version, so we'll verify that instead
      expect(allergyStatusValueSetByID.version).toBe('4.0.1');
      expect(defs.fishForFHIR('AllergyIntoleranceClinicalStatusCodes', Type.ValueSet)).toEqual(
        allergyStatusValueSetByID
      );
      expect(
        defs.fishForFHIR('http://hl7.org/fhir/ValueSet/allergyintolerance-clinical', Type.ValueSet)
      ).toEqual(allergyStatusValueSetByID);
    });

    it('should find base FHIR code sytems', () => {
      // Surprise!  It turns out that the AllergyIntolerance status value set and code system
      // have the same ID!
      const allergyStatusCodeSystemByID = defs.fishForFHIR(
        'allergyintolerance-clinical',
        Type.CodeSystem
      );
      expect(allergyStatusCodeSystemByID.url).toBe(
        'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical'
      );
      // For some reason, code systems don't specify a fhirVersion, but in this case the business
      // version is the FHIR version, so we'll verify that instead
      expect(allergyStatusCodeSystemByID.version).toBe('4.0.1');
      expect(defs.fishForFHIR('AllergyIntoleranceClinicalStatusCodes', Type.CodeSystem)).toEqual(
        allergyStatusCodeSystemByID
      );
      expect(
        defs.fishForFHIR(
          'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
          Type.CodeSystem
        )
      ).toEqual(allergyStatusCodeSystemByID);
    });

    it('should find other types when the fished type is Type.Instance', () => {
      const individualGenderSearchParamByID = defs.fishForFHIR('individual-gender', Type.Instance);
      expect(individualGenderSearchParamByID.url).toBe(
        'http://hl7.org/fhir/SearchParameter/individual-gender'
      );
      expect(individualGenderSearchParamByID.version).toBe('4.0.1');
      expect(defs.fishForFHIR('gender', Type.Instance)).toEqual(individualGenderSearchParamByID);
      expect(
        defs.fishForFHIR('http://hl7.org/fhir/SearchParameter/individual-gender', Type.Instance)
      ).toEqual(individualGenderSearchParamByID);
    });

    it('should find the time-traveling R5 FHIR resources when R4 is loaded', () => {
      ['ActorDefinition', 'Requirements', 'SubscriptionTopic', 'TestPlan'].forEach(r => {
        const resourceById = defs.fishForFHIR(r, Type.Resource);
        expect(resourceById).toBeDefined();
        expect(resourceById.id).toBe(r);
        expect(resourceById.url).toBe(`http://hl7.org/fhir/StructureDefinition/${r}`);
        expect(resourceById.fhirVersion).toBe('5.0.0');
        expect(resourceById._timeTraveler).toBeTrue();
        expect(defs.fishForFHIR(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          resourceById
        );
      });
    });

    it('should find the time-traveling R5 FHIR types when R4 is loaded', () => {
      ['Base', 'CodeableReference', 'DataType'].forEach(r => {
        const typeById = defs.fishForFHIR(r, Type.Type);
        expect(typeById).toBeDefined();
        expect(typeById.id).toBe(r);
        expect(typeById.url).toBe(`http://hl7.org/fhir/StructureDefinition/${r}`);
        expect(typeById.fhirVersion).toBe('5.0.0');
        expect(typeById._timeTraveler).toBeTrue();
        expect(defs.fishForFHIR(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(typeById);
      });
    });

    it('should find the time-traveling R5 FHIR resources when R4B is loaded', () => {
      ['ActorDefinition', 'Requirements', 'TestPlan'].forEach(r => {
        const resourceById = r4bDefs.fishForFHIR(r, Type.Resource);
        expect(resourceById).toBeDefined();
        expect(resourceById.id).toBe(r);
        expect(resourceById.url).toBe(`http://hl7.org/fhir/StructureDefinition/${r}`);
        expect(resourceById.fhirVersion).toBe('5.0.0');
        expect(resourceById._timeTraveler).toBeTrue();
        expect(r4bDefs.fishForFHIR(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          resourceById
        );
      });
    });

    it('should overwrite time-traveling R5 FHIR resources that are in R4B when R4B is loaded', () => {
      ['SubscriptionTopic'].forEach(r => {
        const resourceById = r4bDefs.fishForFHIR(r, Type.Resource);
        expect(resourceById).toBeDefined();
        expect(resourceById.id).toBe(r);
        expect(resourceById.url).toBe(`http://hl7.org/fhir/StructureDefinition/${r}`);
        expect(resourceById.fhirVersion).toBe('4.3.0');
        expect(resourceById._timeTraveler).toBeUndefined();
        expect(r4bDefs.fishForFHIR(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          resourceById
        );
      });
    });

    it('should find the time-traveling R5 FHIR types when R4B is loaded', () => {
      ['Base', 'DataType'].forEach(r => {
        const typeById = r4bDefs.fishForFHIR(r, Type.Type);
        expect(typeById).toBeDefined();
        expect(typeById.id).toBe(r);
        expect(typeById.url).toBe(`http://hl7.org/fhir/StructureDefinition/${r}`);
        expect(typeById.fhirVersion).toBe('5.0.0');
        expect(typeById._timeTraveler).toBeTrue();
        expect(r4bDefs.fishForFHIR(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          typeById
        );
      });
    });

    it('should overwrite time-traveling R5 FHIR types that are in R4B when R4B is loaded', () => {
      ['CodeableReference'].forEach(r => {
        const typeById = r4bDefs.fishForFHIR(r, Type.Type);
        expect(typeById).toBeDefined();
        expect(typeById.id).toBe(r);
        expect(typeById.url).toBe(`http://hl7.org/fhir/StructureDefinition/${r}`);
        expect(typeById.fhirVersion).toBe('4.3.0');
        expect(typeById._timeTraveler).toBeUndefined();
        expect(r4bDefs.fishForFHIR(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          typeById
        );
      });
    });

    it('should overwrite time-traveling R5 FHIR Resources when R5 is loaded', () => {
      ['ActorDefinition', 'Requirements', 'SubscriptionTopic', 'TestPlan'].forEach(r => {
        const resourceById = r5Defs.fishForFHIR(r, Type.Resource);
        expect(resourceById).toBeDefined();
        expect(resourceById.id).toBe(r);
        expect(resourceById.url).toBe(`http://hl7.org/fhir/StructureDefinition/${r}`);
        expect(resourceById.fhirVersion).toBe('5.0.0');
        expect(resourceById._timeTraveler).toBeUndefined();
        expect(r5Defs.fishForFHIR(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          resourceById
        );
      });
    });

    it('should overwrite time-traveling R5 FHIR Types when R5 is loaded', () => {
      ['Base', 'CodeableReference', , 'DataType'].forEach(r => {
        const typeById = r5Defs.fishForFHIR(r, Type.Type);
        expect(typeById).toBeDefined();
        expect(typeById.id).toBe(r);
        expect(typeById.url).toBe(`http://hl7.org/fhir/StructureDefinition/${r}`);
        expect(typeById.fhirVersion).toBe('5.0.0');
        expect(typeById._timeTraveler).toBeUndefined();
        expect(r5Defs.fishForFHIR(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          typeById
        );
      });
    });

    it('should find definitions by the enforced type order', () => {
      // NOTE: There are two things with id allergyintolerance-clinical (the ValueSet and CodeSystem)
      const allergyStatusValueSetByID = defs.fishForFHIR(
        'allergyintolerance-clinical',
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(allergyStatusValueSetByID.resourceType).toBe('ValueSet');

      const allergyStatusCodeSystemByID = defs.fishForFHIR(
        'allergyintolerance-clinical',
        Type.CodeSystem,
        Type.ValueSet
      );
      expect(allergyStatusCodeSystemByID.resourceType).toBe('ValueSet');
    });

    it('should not find the definition when the type is not requested', () => {
      const conditionByID = defs.fishForFHIR(
        'Condition',
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(conditionByID).toBeUndefined();

      const booleanByID = defs.fishForFHIR(
        'boolean',
        Type.Resource,
        Type.Logical,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(booleanByID).toBeUndefined();

      const addressByID = defs.fishForFHIR(
        'Address',
        Type.Resource,
        Type.Logical,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(addressByID).toBeUndefined();

      const vitalSignsProfileByID = defs.fishForFHIR(
        'vitalsigns',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(vitalSignsProfileByID).toBeUndefined();

      const maidenNameExtensionByID = defs.fishForFHIR(
        'patient-mothersMaidenName',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(maidenNameExtensionByID).toBeUndefined();

      // NOTE: There are two things with id allergyintolerance-clinical (the ValueSet and CodeSystem)
      const allergyStatusValueSetByID = defs.fishForFHIR(
        'allergyintolerance-clinical',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.Extension
      );
      expect(allergyStatusValueSetByID).toBeUndefined();

      const w3cProvenanceCodeSystemByID = defs.fishForFHIR(
        'w3c-provenance-activity-type',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.Extension,
        Type.ValueSet
      );
      expect(w3cProvenanceCodeSystemByID).toBeUndefined();

      const eLTSSServiceModelByID = defs.fishForFHIR(
        'eLTSSServiceModel',
        Type.Resource,
        Type.Type,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(eLTSSServiceModelByID).toBeUndefined();

      const individualGenderSearchParamByID = defs.fishForFHIR(
        'individual-gender',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(individualGenderSearchParamByID).toBeUndefined();
    });

    it('should globally find any definition', () => {
      const conditionByID = defs.fishForFHIR('Condition');
      expect(conditionByID.kind).toBe('resource');
      expect(conditionByID.fhirVersion).toBe('4.0.1');
      expect(defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/Condition')).toEqual(
        conditionByID
      );

      const booleanByID = defs.fishForFHIR('boolean');
      expect(booleanByID.kind).toBe('primitive-type');
      expect(booleanByID.fhirVersion).toBe('4.0.1');
      expect(defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/boolean')).toEqual(
        booleanByID
      );

      const addressByID = defs.fishForFHIR('Address');
      expect(addressByID.kind).toBe('complex-type');
      expect(addressByID.fhirVersion).toBe('4.0.1');
      expect(defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/Address')).toEqual(
        addressByID
      );

      const vitalSignsProfileByID = defs.fishForFHIR('vitalsigns');
      expect(vitalSignsProfileByID.type).toBe('Observation');
      expect(vitalSignsProfileByID.kind).toBe('resource');
      expect(vitalSignsProfileByID.derivation).toBe('constraint');
      expect(vitalSignsProfileByID.fhirVersion).toBe('4.0.1');
      expect(defs.fishForFHIR('observation-vitalsigns')).toEqual(vitalSignsProfileByID);
      expect(defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/vitalsigns')).toEqual(
        vitalSignsProfileByID
      );

      const maidenNameExtensionByID = defs.fishForFHIR('patient-mothersMaidenName');
      expect(maidenNameExtensionByID.type).toBe('Extension');
      expect(maidenNameExtensionByID.fhirVersion).toBe('4.0.1');
      expect(defs.fishForFHIR('mothersMaidenName')).toEqual(maidenNameExtensionByID);
      expect(
        defs.fishForFHIR('http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName')
      ).toEqual(maidenNameExtensionByID);

      // NOTE: There are two things with id allergyintolerance-clinical (the ValueSet and CodeSystem)
      // When doing a non-type-specific search, we favor the ValueSet
      const allergyStatusValueSetByID = defs.fishForFHIR('allergyintolerance-clinical');
      expect(allergyStatusValueSetByID.resourceType).toBe('ValueSet');
      // For some reason, value sets don't specify a fhirVersion, but in this case the business
      // version is the FHIR version, so we'll verify that instead
      expect(allergyStatusValueSetByID.version).toBe('4.0.1');
      expect(defs.fishForFHIR('AllergyIntoleranceClinicalStatusCodes')).toEqual(
        allergyStatusValueSetByID
      );
      expect(defs.fishForFHIR('http://hl7.org/fhir/ValueSet/allergyintolerance-clinical')).toEqual(
        allergyStatusValueSetByID
      );

      const w3cProvenanceCodeSystemByID = defs.fishForFHIR('w3c-provenance-activity-type');
      expect(w3cProvenanceCodeSystemByID.resourceType).toBe('CodeSystem');
      // For some reason, code systems don't specify a fhirVersion, but in this case the business
      // version is the FHIR version, so we'll verify that instead
      expect(w3cProvenanceCodeSystemByID.version).toBe('4.0.1');
      expect(defs.fishForFHIR('W3cProvenanceActivityType')).toEqual(w3cProvenanceCodeSystemByID);
      expect(defs.fishForFHIR('http://hl7.org/fhir/w3c-provenance-activity-type')).toEqual(
        w3cProvenanceCodeSystemByID
      );

      const eLTSSServiceModelByID = defs.fishForFHIR('eLTSSServiceModel');
      expect(eLTSSServiceModelByID.kind).toBe('logical');
      expect(eLTSSServiceModelByID.derivation).toBe('specialization');
      expect(
        defs.fishForFHIR('http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel')
      ).toEqual(eLTSSServiceModelByID);

      const individualGenderSearchParamByID = defs.fishForFHIR('individual-gender');
      expect(individualGenderSearchParamByID.url).toBe(
        'http://hl7.org/fhir/SearchParameter/individual-gender'
      );
      expect(individualGenderSearchParamByID.version).toBe('4.0.1');
      expect(defs.fishForFHIR('gender')).toEqual(individualGenderSearchParamByID);
      expect(defs.fishForFHIR('http://hl7.org/fhir/SearchParameter/individual-gender')).toEqual(
        individualGenderSearchParamByID
      );
    });
  });

  describe('#fishForMetadata()', () => {
    it('should find base FHIR resources', () => {
      const conditionByID = defs.fishForMetadata('Condition', Type.Resource);
      expect(conditionByID).toEqual({
        abstract: false,
        id: 'Condition',
        name: 'Condition',
        sdType: 'Condition',
        url: 'http://hl7.org/fhir/StructureDefinition/Condition',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/DomainResource',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-Condition.json')}`
      });
      expect(
        defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/Condition', Type.Resource)
      ).toEqual(conditionByID);
    });

    it('should find profiles with declared imposeProfiles', () => {
      const namedAndGenderedPatientByID = defs.fishForMetadata(
        'named-and-gendered-patient',
        Type.Profile
      );
      expect(namedAndGenderedPatientByID).toEqual({
        abstract: false,
        id: 'named-and-gendered-patient',
        name: 'NamedAndGenderedPatient',
        sdType: 'Patient',
        url: 'http://example.org/impose/StructureDefinition/named-and-gendered-patient',
        version: '0.1.0',
        parent: 'http://hl7.org/fhir/StructureDefinition/Patient',
        resourceType: 'StructureDefinition',
        imposeProfiles: [
          'http://example.org/impose/StructureDefinition/named-patient',
          'http://example.org/impose/StructureDefinition/gendered-patient'
        ],
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-named-and-gendered-patient.json')}`
      });
      expect(defs.fishForMetadata('NamedAndGenderedPatient', Type.Profile)).toEqual(
        namedAndGenderedPatientByID
      );
      expect(
        defs.fishForMetadata(
          'http://example.org/impose/StructureDefinition/named-and-gendered-patient',
          Type.Profile
        )
      ).toEqual(namedAndGenderedPatientByID);
    });

    it('should find profiles with declared compliesWithProfiles', () => {
      const complyingObservation = defs.fishForMetadata('complying-observation', Type.Profile);
      expect(complyingObservation).toEqual({
        abstract: false,
        id: 'complying-observation',
        name: 'ComplyingObservation',
        sdType: 'Observation',
        url: 'http://example.org/complies/StructureDefinition/complying-observation',
        version: '0.1.0',
        parent: 'http://hl7.org/fhir/StructureDefinition/Observation',
        resourceType: 'StructureDefinition',
        compliesWithProfiles: ['http://hl7.org/fhir/StructureDefinition/bp'],
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-complying-observation.json')}`
      });
      expect(defs.fishForMetadata('ComplyingObservation', Type.Profile)).toEqual(
        complyingObservation
      );
      expect(
        defs.fishForMetadata(
          'http://example.org/complies/StructureDefinition/complying-observation',
          Type.Profile
        )
      ).toEqual(complyingObservation);
    });

    it('should find base FHIR logical models', () => {
      const eLTSSServiceModelByID = defs.fishForMetadata('eLTSSServiceModel', Type.Logical);
      expect(eLTSSServiceModelByID).toEqual({
        abstract: false,
        id: 'eLTSSServiceModel',
        name: 'ELTSSServiceModel',
        sdType: 'eLTSSServiceModel',
        url: 'http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel',
        version: '0.1.0',
        parent: 'http://hl7.org/fhir/StructureDefinition/Element',
        resourceType: 'StructureDefinition',
        canBeTarget: false,
        canBind: false,
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-eLTSSServiceModel.json')}`
      });
      expect(
        defs.fishForMetadata(
          'http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel',
          Type.Logical
        )
      ).toEqual(eLTSSServiceModelByID);
    });

    it('should find base FHIR primitive types', () => {
      const booleanByID = defs.fishForMetadata('boolean', Type.Type);
      expect(booleanByID).toEqual({
        abstract: false,
        id: 'boolean',
        name: 'boolean',
        sdType: 'boolean',
        url: 'http://hl7.org/fhir/StructureDefinition/boolean',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/Element',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-boolean.json')}`
      });
      expect(
        defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/boolean', Type.Type)
      ).toEqual(booleanByID);
    });

    it('should find base FHIR complex types', () => {
      const addressByID = defs.fishForMetadata('Address', Type.Type);
      expect(addressByID).toEqual({
        abstract: false,
        id: 'Address',
        name: 'Address',
        sdType: 'Address',
        url: 'http://hl7.org/fhir/StructureDefinition/Address',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/Element',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-Address.json')}`
      });
      expect(
        defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/Address', Type.Type)
      ).toEqual(addressByID);
    });

    it('should find base FHIR profiles', () => {
      const vitalSignsByID = defs.fishForMetadata('vitalsigns', Type.Profile);
      expect(vitalSignsByID).toEqual({
        abstract: false,
        id: 'vitalsigns',
        name: 'observation-vitalsigns',
        sdType: 'Observation',
        url: 'http://hl7.org/fhir/StructureDefinition/vitalsigns',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/Observation',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-vitalsigns.json')}`
      });
      expect(defs.fishForMetadata('observation-vitalsigns', Type.Profile)).toEqual(vitalSignsByID);
      expect(
        defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/vitalsigns', Type.Profile)
      ).toEqual(vitalSignsByID);
    });

    it('should find base FHIR extensions', () => {
      const maidenNameExtensionByID = defs.fishForMetadata(
        'patient-mothersMaidenName',
        Type.Extension
      );
      expect(maidenNameExtensionByID).toEqual({
        abstract: false,
        id: 'patient-mothersMaidenName',
        name: 'mothersMaidenName',
        sdType: 'Extension',
        url: 'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/Extension',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-patient-mothersMaidenName.json')}`
      });
      expect(defs.fishForMetadata('mothersMaidenName', Type.Extension)).toEqual(
        maidenNameExtensionByID
      );
      expect(
        defs.fishForMetadata(
          'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName',
          Type.Extension
        )
      ).toEqual(maidenNameExtensionByID);
    });

    it('should log message that xver extensions package is needed for cross-version extension URLs without xver package loaded', () => {
      const patientAnimalExtensionDSTU2 = defs.fishForMetadata(
        'http://hl7.org/fhir/1.0/StructureDefinition/extension-Patient.animal',
        Type.Extension
      );
      expect(patientAnimalExtensionDSTU2).toBeUndefined();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/1\.0\/StructureDefinition\/extension-Patient\.animal requires .+ hl7\.fhir\.uv\.xver-r2\.r4 /
      );

      const patientAnimalExtensionSTU3 = defs.fishForMetadata(
        'http://hl7.org/fhir/3.0/StructureDefinition/extension-Patient.animal',
        Type.Extension
      );
      expect(patientAnimalExtensionSTU3).toBeUndefined();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/3\.0\/StructureDefinition\/extension-Patient\.animal requires .+ hl7\.fhir\.uv\.xver-r3\.r4 /
      );

      const evidenceAssertionExtensionR4B = defs.fishForMetadata(
        'http://hl7.org/fhir/4.3/StructureDefinition/extension-Evidence.assertion',
        Type.Extension
      );
      expect(evidenceAssertionExtensionR4B).toBeUndefined();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/4\.3\/StructureDefinition\/extension-Evidence\.assertion requires .+ hl7\.fhir\.uv\.xver-r4b\.r4 /
      );
    });

    it('should log message that cross-version extension was not found in xver package when correct xver package is loaded', () => {
      const observationFooExtensionR5 = defs.fishForMetadata(
        'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.foo',
        Type.Extension
      );
      expect(observationFooExtensionR5).toBeUndefined();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.foo was not found in the extension package hl7\.fhir\.uv\.xver-r5\.r4\./
      );
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /See: https:\/\/hl7\.org\/fhir\/uv\/xver-r5\.r4\/0\.1\.0\//
      );
    });

    it('should log message that incorrect cross-version choice extension URL should be fixed and use the correct URL for resolution', () => {
      const observationValueExtensionR5 = defs.fishForMetadata(
        'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.value[x]',
        Type.Extension
      );
      expect(observationValueExtensionR5).toBeDefined();
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Cross-version extensions for choice elements should omit the \[x\] suffix./
      );
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Found URL:     http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.value\[x\]$/m
      );
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Corrected URL: http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.value$/m
      );
      expect(loggerSpy.getAllLogs('error')).toBeEmpty();
    });

    it('should find base FHIR value sets', () => {
      const allergyStatusValueSetByID = defs.fishForMetadata(
        'allergyintolerance-clinical',
        Type.ValueSet
      );
      expect(allergyStatusValueSetByID).toEqual({
        id: 'allergyintolerance-clinical',
        name: 'AllergyIntoleranceClinicalStatusCodes',
        url: 'http://hl7.org/fhir/ValueSet/allergyintolerance-clinical',
        version: '4.0.1',
        resourceType: 'ValueSet',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'ValueSet-allergyintolerance-clinical.json')}`
      });
      expect(defs.fishForMetadata('AllergyIntoleranceClinicalStatusCodes', Type.ValueSet)).toEqual(
        allergyStatusValueSetByID
      );
      expect(
        defs.fishForMetadata(
          'http://hl7.org/fhir/ValueSet/allergyintolerance-clinical',
          Type.ValueSet
        )
      ).toEqual(allergyStatusValueSetByID);
    });

    it('should find base FHIR code sytems', () => {
      const allergyStatusCodeSystemByID = defs.fishForMetadata(
        'allergyintolerance-clinical',
        Type.CodeSystem
      );
      expect(allergyStatusCodeSystemByID).toEqual({
        id: 'allergyintolerance-clinical',
        name: 'AllergyIntoleranceClinicalStatusCodes',
        url: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
        version: '4.0.1',
        resourceType: 'CodeSystem',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'CodeSystem-allergyintolerance-clinical.json')}`
      });
      expect(
        defs.fishForMetadata('AllergyIntoleranceClinicalStatusCodes', Type.CodeSystem)
      ).toEqual(allergyStatusCodeSystemByID);
      expect(
        defs.fishForMetadata(
          'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
          Type.CodeSystem
        )
      ).toEqual(allergyStatusCodeSystemByID);
    });

    it('should find other types when the fished type is Type.Instance', () => {
      const individualGenderSearchParamByID = defs.fishForMetadata(
        'individual-gender',
        Type.Instance
      );
      expect(individualGenderSearchParamByID).toEqual({
        id: 'individual-gender',
        name: 'gender',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'SearchParameter-individual-gender.json')}`,
        resourceType: 'SearchParameter',
        url: 'http://hl7.org/fhir/SearchParameter/individual-gender',
        version: '4.0.1'
      });
      expect(defs.fishForMetadata('gender', Type.Instance)).toEqual(
        individualGenderSearchParamByID
      );
      expect(
        defs.fishForMetadata('http://hl7.org/fhir/SearchParameter/individual-gender', Type.Instance)
      ).toEqual(individualGenderSearchParamByID);
    });

    it('should find the time-traveling R5 FHIR resources when R4 is loaded', () => {
      ['ActorDefinition', 'Requirements', 'SubscriptionTopic', 'TestPlan'].forEach(r => {
        const resourceById = defs.fishForMetadata(r, Type.Resource);
        expect(resourceById).toEqual({
          abstract: false,
          id: r,
          name: r,
          sdType: r,
          url: `http://hl7.org/fhir/StructureDefinition/${r}`,
          version: '5.0.0',
          parent: 'http://hl7.org/fhir/StructureDefinition/DomainResource',
          resourceType: 'StructureDefinition',
          resourcePath: `virtual:sushi-r5forR4#1.0.0:${r}`
        });
        expect(defs.fishForMetadata(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          resourceById
        );
      });
    });

    it('should find the time-traveling R5 FHIR types when R4 is loaded', () => {
      ['Base', 'CodeableReference', 'DataType'].forEach(r => {
        const typeById = defs.fishForMetadata(r, Type.Type);
        expect(typeById).toEqual({
          abstract: r !== 'CodeableReference',
          id: r,
          name: r,
          sdType: r,
          url: `http://hl7.org/fhir/StructureDefinition/${r}`,
          version: '5.0.0',
          parent:
            r === 'Base'
              ? undefined
              : r === 'CodeableReference'
                ? 'http://hl7.org/fhir/StructureDefinition/DataType'
                : 'http://hl7.org/fhir/StructureDefinition/Element',
          resourceType: 'StructureDefinition',
          resourcePath: `virtual:sushi-r5forR4#1.0.0:${r}`
        });
        expect(defs.fishForMetadata(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          typeById
        );
      });
    });

    it('should find the time-traveling R5 FHIR resources when R4B is loaded', () => {
      ['ActorDefinition', 'Requirements', 'SubscriptionTopic', 'TestPlan'].forEach(r => {
        const resourceById = r4bDefs.fishForMetadata(r, Type.Resource);
        expect(resourceById).toEqual({
          abstract: false,
          id: r,
          name: r,
          sdType: r,
          url: `http://hl7.org/fhir/StructureDefinition/${r}`,
          version: r === 'SubscriptionTopic' ? '4.3.0' : '5.0.0',
          parent: 'http://hl7.org/fhir/StructureDefinition/DomainResource',
          resourceType: 'StructureDefinition',
          resourcePath:
            r === 'SubscriptionTopic'
              ? `virtual:sushi-test-1#0.0.1:${testDefsPath('r4b-definitions', 'package', 'StructureDefinition-SubscriptionTopic.json')}`
              : `virtual:sushi-r5forR4#1.0.0:${r}`
        });
        expect(r4bDefs.fishForMetadata(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          resourceById
        );
      });
    });

    it('should find the time-traveling R5 FHIR types when R4B is loaded', () => {
      ['Base', 'CodeableReference', 'DataType'].forEach(r => {
        const typeById = r4bDefs.fishForMetadata(r, Type.Type);
        expect(typeById).toEqual({
          abstract: r !== 'CodeableReference',
          id: r,
          name: r,
          sdType: r,
          url: `http://hl7.org/fhir/StructureDefinition/${r}`,
          version: r === 'CodeableReference' ? '4.3.0' : '5.0.0',
          parent: r === 'Base' ? undefined : 'http://hl7.org/fhir/StructureDefinition/Element',
          resourceType: 'StructureDefinition',
          resourcePath:
            r === 'CodeableReference'
              ? `virtual:sushi-test-1#0.0.1:${testDefsPath('r4b-definitions', 'package', 'StructureDefinition-CodeableReference.json')}`
              : `virtual:sushi-r5forR4#1.0.0:${r}`
        });
        expect(r4bDefs.fishForMetadata(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          typeById
        );
      });
    });

    it('should find the time-traveling R5 FHIR resources when R5 is loaded', () => {
      ['ActorDefinition', 'Requirements', 'SubscriptionTopic', 'TestPlan'].forEach(r => {
        const resourceById = r5Defs.fishForMetadata(r, Type.Resource);
        expect(resourceById).toEqual({
          abstract: false,
          id: r,
          name: r,
          sdType: r,
          url: `http://hl7.org/fhir/StructureDefinition/${r}`,
          version: '5.0.0',
          parent: 'http://hl7.org/fhir/StructureDefinition/DomainResource',
          resourceType: 'StructureDefinition',
          resourcePath: `virtual:sushi-test-2#0.0.1:${testDefsPath('r5-definitions', 'package', `StructureDefinition-${r}.json`)}`
        });
        expect(r5Defs.fishForMetadata(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          resourceById
        );
      });
    });

    it('should find the time-traveling R5 FHIR types when R5 is loaded', () => {
      ['Base', 'CodeableReference', 'DataType'].forEach(r => {
        const typeById = r5Defs.fishForMetadata(r, Type.Type);
        expect(typeById).toEqual({
          abstract: r !== 'CodeableReference',
          id: r,
          name: r,
          sdType: r,
          url: `http://hl7.org/fhir/StructureDefinition/${r}`,
          version: '5.0.0',
          parent:
            r === 'Base'
              ? undefined
              : r === 'CodeableReference'
                ? 'http://hl7.org/fhir/StructureDefinition/DataType'
                : 'http://hl7.org/fhir/StructureDefinition/Element',
          resourceType: 'StructureDefinition',
          resourcePath: `virtual:sushi-test-2#0.0.1:${testDefsPath('r5-definitions', 'package', `StructureDefinition-${r}.json`)}`
        });
        expect(r5Defs.fishForMetadata(`http://hl7.org/fhir/StructureDefinition/${r}`)).toEqual(
          typeById
        );
      });
    });

    it('should find definitions by the enforced type order', () => {
      // NOTE: There are two things with id allergyintolerance-clinical (the ValueSet and CodeSystem)
      const allergyStatusValueSetByID = defs.fishForMetadata(
        'allergyintolerance-clinical',
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(allergyStatusValueSetByID.url).toBe(
        'http://hl7.org/fhir/ValueSet/allergyintolerance-clinical'
      );

      const allergyStatusCodeSystemByID = defs.fishForMetadata(
        'allergyintolerance-clinical',
        Type.CodeSystem,
        Type.ValueSet
      );
      expect(allergyStatusCodeSystemByID.url).toBe(
        'http://hl7.org/fhir/ValueSet/allergyintolerance-clinical'
      );
    });

    it('should not find the definition when the type is not requested', () => {
      const conditionByID = defs.fishForMetadata(
        'Condition',
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(conditionByID).toBeUndefined();

      const booleanByID = defs.fishForMetadata(
        'boolean',
        Type.Resource,
        Type.Logical,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(booleanByID).toBeUndefined();

      const addressByID = defs.fishForMetadata(
        'Address',
        Type.Resource,
        Type.Logical,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(addressByID).toBeUndefined();

      const vitalSignsProfileByID = defs.fishForMetadata(
        'vitalsigns',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(vitalSignsProfileByID).toBeUndefined();

      const maidenNameExtensionByID = defs.fishForMetadata(
        'patient-mothersMaidenName',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(maidenNameExtensionByID).toBeUndefined();

      // NOTE: There are two things with id allergyintolerance-clinical (the ValueSet and CodeSystem)
      const allergyStatusValueSetByID = defs.fishForMetadata(
        'allergyintolerance-clinical',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.Extension
      );
      expect(allergyStatusValueSetByID).toBeUndefined();

      const w3cProvenanceCodeSystemByID = defs.fishForMetadata(
        'w3c-provenance-activity-type',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.Extension,
        Type.ValueSet
      );
      expect(w3cProvenanceCodeSystemByID).toBeUndefined();

      const eLTSSServiceModelByID = defs.fishForMetadata(
        'eLTSSServiceModel',
        Type.Resource,
        Type.Type,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(eLTSSServiceModelByID).toBeUndefined();

      const individualGenderSearchParamByID = defs.fishForFHIR(
        'individual-gender',
        Type.Resource,
        Type.Logical,
        Type.Type,
        Type.Profile,
        Type.Extension,
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(individualGenderSearchParamByID).toBeUndefined();
    });

    it('should globally find any definition', () => {
      const conditionByID = defs.fishForMetadata('Condition');
      expect(conditionByID).toEqual({
        abstract: false,
        id: 'Condition',
        name: 'Condition',
        sdType: 'Condition',
        url: 'http://hl7.org/fhir/StructureDefinition/Condition',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/DomainResource',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-Condition.json')}`
      });
      expect(defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/Condition')).toEqual(
        conditionByID
      );

      const booleanByID = defs.fishForMetadata('boolean');
      expect(booleanByID).toEqual({
        abstract: false,
        id: 'boolean',
        name: 'boolean',
        sdType: 'boolean',
        url: 'http://hl7.org/fhir/StructureDefinition/boolean',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/Element',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-boolean.json')}`
      });
      expect(defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/boolean')).toEqual(
        booleanByID
      );

      const addressByID = defs.fishForMetadata('Address');
      expect(addressByID).toEqual({
        abstract: false,
        id: 'Address',
        name: 'Address',
        sdType: 'Address',
        url: 'http://hl7.org/fhir/StructureDefinition/Address',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/Element',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-Address.json')}`
      });
      expect(defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/Address')).toEqual(
        addressByID
      );

      const vitalSignsProfileByID = defs.fishForMetadata('vitalsigns');
      expect(vitalSignsProfileByID).toEqual({
        abstract: false,
        id: 'vitalsigns',
        name: 'observation-vitalsigns',
        sdType: 'Observation',
        url: 'http://hl7.org/fhir/StructureDefinition/vitalsigns',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/Observation',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-vitalsigns.json')}`
      });
      expect(defs.fishForMetadata('observation-vitalsigns')).toEqual(vitalSignsProfileByID);
      expect(defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/vitalsigns')).toEqual(
        vitalSignsProfileByID
      );

      const maidenNameExtensionByID = defs.fishForMetadata('patient-mothersMaidenName');
      expect(maidenNameExtensionByID).toEqual({
        abstract: false,
        id: 'patient-mothersMaidenName',
        name: 'mothersMaidenName',
        sdType: 'Extension',
        url: 'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/Extension',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-patient-mothersMaidenName.json')}`
      });
      expect(defs.fishForMetadata('mothersMaidenName')).toEqual(maidenNameExtensionByID);
      expect(
        defs.fishForMetadata('http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName')
      ).toEqual(maidenNameExtensionByID);

      // NOTE: There are two things with id allergyintolerance-clinical (the ValueSet and CodeSystem)
      // When doing a non-type-specific search, we favor the ValueSet
      const allergyStatusValueSetByID = defs.fishForMetadata('allergyintolerance-clinical');
      expect(allergyStatusValueSetByID).toEqual({
        id: 'allergyintolerance-clinical',
        name: 'AllergyIntoleranceClinicalStatusCodes',
        url: 'http://hl7.org/fhir/ValueSet/allergyintolerance-clinical',
        version: '4.0.1',
        resourceType: 'ValueSet',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'ValueSet-allergyintolerance-clinical.json')}`
      });
      expect(defs.fishForMetadata('AllergyIntoleranceClinicalStatusCodes')).toEqual(
        allergyStatusValueSetByID
      );
      expect(
        defs.fishForMetadata('http://hl7.org/fhir/ValueSet/allergyintolerance-clinical')
      ).toEqual(allergyStatusValueSetByID);

      const w3cProvenanceCodeSystemByID = defs.fishForMetadata('w3c-provenance-activity-type');
      expect(w3cProvenanceCodeSystemByID).toEqual({
        id: 'w3c-provenance-activity-type',
        name: 'W3cProvenanceActivityType',
        url: 'http://hl7.org/fhir/w3c-provenance-activity-type',
        version: '4.0.1',
        resourceType: 'CodeSystem',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'CodeSystem-w3c-provenance-activity-type.json')}`
      });
      expect(defs.fishForMetadata('W3cProvenanceActivityType')).toEqual(
        w3cProvenanceCodeSystemByID
      );
      expect(defs.fishForMetadata('http://hl7.org/fhir/w3c-provenance-activity-type')).toEqual(
        w3cProvenanceCodeSystemByID
      );

      const eLTSSServiceModelByID = defs.fishForMetadata('eLTSSServiceModel');
      expect(eLTSSServiceModelByID).toEqual({
        abstract: false,
        id: 'eLTSSServiceModel',
        name: 'ELTSSServiceModel',
        parent: 'http://hl7.org/fhir/StructureDefinition/Element',
        sdType: 'eLTSSServiceModel',
        url: 'http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel',
        version: '0.1.0',
        resourceType: 'StructureDefinition',
        canBeTarget: false,
        canBind: false,
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-eLTSSServiceModel.json')}`
      });
      expect(defs.fishForMetadata('ELTSSServiceModel')).toEqual(eLTSSServiceModelByID);
      expect(
        defs.fishForMetadata('http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel')
      ).toEqual(eLTSSServiceModelByID);

      const individualGenderSearchParamByID = defs.fishForMetadata('individual-gender');
      expect(individualGenderSearchParamByID).toEqual({
        id: 'individual-gender',
        name: 'gender',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'SearchParameter-individual-gender.json')}`,
        resourceType: 'SearchParameter',
        url: 'http://hl7.org/fhir/SearchParameter/individual-gender',
        version: '4.0.1'
      });
      expect(defs.fishForMetadata('gender')).toEqual(individualGenderSearchParamByID);
      expect(defs.fishForMetadata('http://hl7.org/fhir/SearchParameter/individual-gender')).toEqual(
        individualGenderSearchParamByID
      );
    });

    it('should find logical models with the can-bind type characteristic extension', () => {
      const bindableLMById = defs.fishForMetadata('BindableLM', Type.Logical);
      expect(bindableLMById).toEqual({
        abstract: false,
        id: 'BindableLM',
        name: 'BindableLM',
        sdType: 'http://example.org/StructureDefinition/BindableLM',
        url: 'http://example.org/StructureDefinition/BindableLM',
        parent: 'http://hl7.org/fhir/StructureDefinition/Base',
        resourceType: 'StructureDefinition',
        canBeTarget: false,
        canBind: true, // BindableLM has can-bind type-characteristics extension
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-BindableLM.json')}`
      });
      expect(
        defs.fishForMetadata('http://example.org/StructureDefinition/BindableLM', Type.Logical)
      ).toEqual(bindableLMById);
    });
  });

  describe('#fishForMetadatas', () => {
    it('should return all matches when there are multiple matches', () => {
      const allergyStatusValueSetByID = defs.fishForMetadatas(
        'allergyintolerance-clinical',
        Type.ValueSet,
        Type.CodeSystem
      );
      expect(allergyStatusValueSetByID).toEqual([
        {
          id: 'allergyintolerance-clinical',
          name: 'AllergyIntoleranceClinicalStatusCodes',
          url: 'http://hl7.org/fhir/ValueSet/allergyintolerance-clinical',
          version: '4.0.1',
          resourceType: 'ValueSet',
          resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'ValueSet-allergyintolerance-clinical.json')}`
        },
        {
          id: 'allergyintolerance-clinical',
          name: 'AllergyIntoleranceClinicalStatusCodes',
          url: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
          version: '4.0.1',
          resourceType: 'CodeSystem',
          resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'CodeSystem-allergyintolerance-clinical.json')}`
        }
      ]);
      expect(
        defs.fishForMetadatas(
          'AllergyIntoleranceClinicalStatusCodes',
          Type.ValueSet,
          Type.CodeSystem
        )
      ).toEqual(allergyStatusValueSetByID);
      expect(
        defs.fishForMetadatas(
          'http://hl7.org/fhir/ValueSet/allergyintolerance-clinical',
          Type.ValueSet,
          Type.CodeSystem
        )
      ).toEqual(allergyStatusValueSetByID.slice(0, 1));
      expect(
        defs.fishForMetadatas(
          'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
          Type.ValueSet,
          Type.CodeSystem
        )
      ).toEqual(allergyStatusValueSetByID.slice(1, 2));
    });

    it('should return one match when there is a single match', () => {
      const conditionByID = defs.fishForMetadatas('Condition', Type.Resource);
      expect(conditionByID).toHaveLength(1);
      expect(conditionByID[0]).toEqual({
        abstract: false,
        id: 'Condition',
        name: 'Condition',
        sdType: 'Condition',
        url: 'http://hl7.org/fhir/StructureDefinition/Condition',
        version: '4.0.1',
        parent: 'http://hl7.org/fhir/StructureDefinition/DomainResource',
        resourceType: 'StructureDefinition',
        resourcePath: `virtual:hl7.fhir.r4.core#4.0.1:${testDefsPath('r4-definitions', 'package', 'StructureDefinition-Condition.json')}`
      });
      expect(
        defs.fishForMetadatas('http://hl7.org/fhir/StructureDefinition/Condition', Type.Resource)
      ).toEqual(conditionByID);
    });

    it('should return empty array when there are no matches', () => {
      const packageMetadatas = defs.fishForMetadatas('NonExistentThing');
      expect(packageMetadatas).toBeEmpty();
    });

    it('should log message that xver extensions package is needed for cross-version extension URLs without xver package loaded', () => {
      const patientAnimalExtensionDSTU2 = defs.fishForMetadatas(
        'http://hl7.org/fhir/1.0/StructureDefinition/extension-Patient.animal',
        Type.Extension
      );
      expect(patientAnimalExtensionDSTU2).toBeEmpty();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/1\.0\/StructureDefinition\/extension-Patient\.animal requires .+ hl7\.fhir\.uv\.xver-r2\.r4 /
      );

      const patientAnimalExtensionSTU3 = defs.fishForMetadatas(
        'http://hl7.org/fhir/3.0/StructureDefinition/extension-Patient.animal',
        Type.Extension
      );
      expect(patientAnimalExtensionSTU3).toBeEmpty();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/3\.0\/StructureDefinition\/extension-Patient\.animal requires .+ hl7\.fhir\.uv\.xver-r3\.r4 /
      );

      const evidenceAssertionExtensionR4B = defs.fishForMetadatas(
        'http://hl7.org/fhir/4.3/StructureDefinition/extension-Evidence.assertion',
        Type.Extension
      );
      expect(evidenceAssertionExtensionR4B).toBeEmpty();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/4\.3\/StructureDefinition\/extension-Evidence\.assertion requires .+ hl7\.fhir\.uv\.xver-r4b\.r4 /
      );
    });

    it('should log message that cross-version extension was not found in xver package when correct xver package is loaded', () => {
      const observationFooExtensionR5 = defs.fishForMetadatas(
        'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.foo',
        Type.Extension
      );
      expect(observationFooExtensionR5).toBeEmpty();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The extension http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.foo was not found in the extension package hl7\.fhir\.uv\.xver-r5\.r4\./
      );
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /See: https:\/\/hl7\.org\/fhir\/uv\/xver-r5\.r4\/0\.1\.0\//
      );
    });

    it('should log message that incorrect cross-version choice extension URL should be fixed and use the correct URL for resolution', () => {
      const observationValueExtensionR5 = defs.fishForMetadatas(
        'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.value[x]',
        Type.Extension
      );
      expect(observationValueExtensionR5).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Cross-version extensions for choice elements should omit the \[x\] suffix./
      );
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Found URL:     http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.value\[x\]$/m
      );
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Corrected URL: http:\/\/hl7\.org\/fhir\/5\.0\/StructureDefinition\/extension-Observation\.value$/m
      );
      expect(loggerSpy.getAllLogs('error')).toBeEmpty();
    });
  });

  describe('#allPredefinedResources', () => {
    it('should return all predefined resources', () => {
      const results = defs.allPredefinedResources();
      expect(results).toEqual([
        expect.objectContaining({
          resourceType: 'StructureDefinition',
          id: 'my-predefined-profile'
        }),
        expect.objectContaining({
          resourceType: 'ValueSet',
          id: 'some-codes'
        }),
        expect.objectContaining({
          resourceType: 'CodeSystem',
          id: 'some-codes'
        })
      ]);
    });
  });

  describe('version-scoped fishing', () => {
    let scopedDefs: FHIRDefinitions;
    const config = {
      canonical: 'http://example.org',
      fhirVersion: ['5.0.0'],
      parameters: [
        { code: 'generate-version', value: 'r4' },
        { code: 'generate-version', value: 'r4b' },
        { code: 'r4-inclusion', value: 'StructureDefinition/r4-artifact' },
        { code: 'r4b-inclusion', value: 'StructureDefinition/r4b-artifact' },
        { code: 'r5-inclusion', value: 'StructureDefinition/r5-artifact' }
      ],
      dependencies: [
        {
          packageId: 'example.r4',
          version: '1.0.0',
          extension: [
            {
              url: VERSION_SCOPE_EXTENSION,
              extension: [{ url: 'fhirVersion', valueCode: 'r4' }]
            }
          ]
        },
        {
          packageId: 'example.r4b',
          version: '1.0.0',
          extension: [
            {
              url: VERSION_SCOPE_EXTENSION,
              extension: [{ url: 'fhirVersion', valueCode: 'r4b' }]
            }
          ]
        },
        {
          packageId: 'example.base',
          version: '1.0.0',
          extension: [
            {
              url: VERSION_SCOPE_EXTENSION,
              extension: [
                { url: 'fhirVersion', valueCode: 'r4' },
                { url: 'packageId', valueId: 'example.override.r4' },
                { url: 'version', valueString: '2.0.0' }
              ]
            }
          ]
        }
      ]
    } as Configuration;

    beforeAll(async () => {
      scopedDefs = await createFHIRDefinitions();
      const makeProfile = (
        id: string,
        type: string,
        packageTag: string,
        url = 'http://example.org/StructureDefinition/collision'
      ) => ({
        resourceType: 'StructureDefinition',
        id,
        name: id,
        url,
        fhirVersion: '5.0.0',
        kind: type === 'Extension' ? 'complex-type' : 'resource',
        type,
        baseDefinition: `http://hl7.org/fhir/StructureDefinition/${type}`,
        derivation: 'constraint',
        packageTag
      });
      await scopedDefs.loadVirtualPackage(
        new InMemoryVirtualPackage(
          { name: 'example.r4', version: '1.0.0' },
          new Map<string, any>([
            ['r4-profile', makeProfile('r4-profile', 'Basic', 'r4')],
            [
              'instance-rank-sp',
              {
                resourceType: 'SearchParameter',
                id: 'instance-rank-sp',
                name: 'instance-rank-sp',
                url: 'http://example.org/SearchParameter/instance-rank',
                status: 'active',
                code: 'instance-rank',
                base: ['Basic'],
                type: 'token',
                packageTag: 'r4'
              }
            ],
            [
              'resource-first',
              {
                ...makeProfile(
                  'type-rank',
                  'Patient',
                  'resource',
                  'http://example.org/StructureDefinition/type-rank'
                ),
                derivation: undefined
              }
            ]
          ])
        )
      );
      await scopedDefs.loadVirtualPackage(
        new InMemoryVirtualPackage(
          { name: 'example.broad', version: '1.0.0' },
          new Map<string, any>([
            ['broad-profile', makeProfile('broad-profile', 'Observation', 'broad')],
            [
              'instance-rank-profile',
              makeProfile(
                'instance-rank-profile',
                'Observation',
                'broad',
                'http://example.org/SearchParameter/instance-rank'
              )
            ],
            [
              'override-broad',
              makeProfile(
                'override-broad',
                'Basic',
                'broad',
                'http://example.org/StructureDefinition/override-collision'
              )
            ]
          ])
        )
      );
      await scopedDefs.loadVirtualPackage(
        new InMemoryVirtualPackage(
          { name: 'example.r4b', version: '1.0.0' },
          new Map<string, any>([
            ['r4b-profile', makeProfile('r4b-profile', 'SubscriptionStatus', 'r4b')],
            [
              'profile-second',
              makeProfile(
                'type-rank',
                'Observation',
                'profile',
                'http://example.org/StructureDefinition/type-rank'
              )
            ]
          ])
        )
      );
      await scopedDefs.loadVirtualPackage(
        new InMemoryVirtualPackage(
          { name: 'example.base', version: '1.0.0' },
          new Map<string, any>([
            [
              'authored-profile',
              makeProfile(
                'authored-profile',
                'Basic',
                'authored',
                'http://example.org/StructureDefinition/override-collision'
              )
            ]
          ])
        )
      );
      await scopedDefs.loadVirtualPackage(
        new InMemoryVirtualPackage(
          { name: 'example.override.r4', version: '2.0.0' },
          new Map<string, any>([
            [
              'override-profile',
              makeProfile(
                'override-profile',
                'Basic',
                'override',
                'http://example.org/StructureDefinition/override-collision'
              )
            ]
          ])
        )
      );
      scopedDefs.setVersionScopes(new VersionScopes(config, config.dependencies));
    });

    // The configuration replaces example.base with example.override.r4 for R4 only. For an R4
    // artifact, the replacement's definition is used. For an R5 artifact, neither example.base nor
    // its R4 replacement applies, so example.broad's definition is used, even though example.base
    // was loaded after example.broad. These packages are loaded directly, so
    // this test checks which definition is chosen, not how configuration loads packages.
    it('uses a replacement package in its version and not the replaced package elsewhere', () => {
      const inScope = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r4-artifact' },
        () => scopedDefs.fishForFHIR('http://example.org/StructureDefinition/override-collision')
      );

      expect(inScope.packageTag).toBe('override');

      const replaced = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r5-artifact' },
        () => scopedDefs.fishForFHIR('http://example.org/StructureDefinition/override-collision')
      );

      expect(replaced.packageTag).toBe('broad');
    });

    it('does not re-query the package database after a scoped miss', () => {
      const infoSpy = jest.spyOn(scopedDefs, 'findResourceInfo');
      const infosSpy = jest.spyOn(scopedDefs, 'findResourceInfos');
      try {
        const result = scopedDefs.inVersionScopeOf(
          { resourceType: 'StructureDefinition', id: 'r4-artifact' },
          () => scopedDefs.fishForMetadata('http://example.org/StructureDefinition/nonexistent')
        );

        expect(result).toBeUndefined();
        expect(infosSpy).toHaveBeenCalled();
        expect(infoSpy).not.toHaveBeenCalled();
      } finally {
        infoSpy.mockRestore();
        infosSpy.mockRestore();
      }
    });

    it('rejects an asynchronous callback at compile time', () => {
      // @ts-expect-error version scopes must restore target versions synchronously
      scopedDefs.inVersionScopeOf({ id: 'r4-artifact' }, async () => 1);

      expect(scopedDefs.inVersionScopeOf({ id: 'r4-artifact' }, () => 42)).toBe(42);
    });

    it('prefers in-version candidates over broad and out-of-version candidates', () => {
      const result = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r4-artifact' },
        () => scopedDefs.fishForFHIR('http://example.org/StructureDefinition/collision')
      );

      expect(result.packageTag).toBe('r4');
    });

    it('demotes explicitly out-of-version candidates below untagged packages', () => {
      const result = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r5-artifact' },
        () => scopedDefs.fishForFHIR('http://example.org/StructureDefinition/collision')
      );

      expect(result.packageTag).toBe('broad');
    });

    // Publisher multi-version-IGs.md section 4: an artifact listed in no inclusion set belongs to
    // every target version, so every version-scoped package remains in scope for it.
    it('treats an artifact in no inclusion list as a member of every target version', () => {
      const result = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'unlisted-artifact' },
        () => scopedDefs.fishForFHIR('http://example.org/StructureDefinition/collision')
      );

      expect(result.packageTag).toBe('r4b');
    });

    it('keeps type rank ahead of version package band', () => {
      const result = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r4b-artifact' },
        () =>
          scopedDefs.fishForFHIR(
            'http://example.org/StructureDefinition/type-rank',
            Type.Resource,
            Type.Profile
          )
      );

      expect(result.packageTag).toBe('resource');
    });

    // FISHING_ORDER has no entry for Type.Instance, so a resource that is not a definition (here, a
    // SearchParameter in the in-version R4 package) sorts after every StructureDefinition type,
    // matching FPL's byType ordering when no version scope is active.
    it('ranks a non-definition resource below StructureDefinitions with the same URL', () => {
      const untyped = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r4-artifact' },
        () => scopedDefs.fishForFHIR('http://example.org/SearchParameter/instance-rank')
      );

      expect(untyped.packageTag).toBe('broad');

      // Any type list containing Type.Instance is normalized to "no filter", which is the shape
      // InstanceExporter and ElementDefinition use on real paths.
      const withInstanceType = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r4-artifact' },
        () =>
          scopedDefs.fishForFHIR(
            'http://example.org/SearchParameter/instance-rank',
            Type.Instance,
            Type.Profile
          )
      );

      expect(withInstanceType.packageTag).toBe('broad');
    });

    // The key has an id but no resource type, as for an instance whose type is not yet known. The id
    // matches the r5-inclusion entry StructureDefinition/r5-artifact, so the lookup is limited to
    // R5 and example.broad wins. The typed key in 'demotes explicitly out-of-version candidates
    // below untagged packages' reaches the same result; this test covers the id-only input. Without
    // the match, the artifact would belong to every version and an R4 or R4B package would win.
    it('applies a Type/id inclusion entry to a key that has only an id', () => {
      const result = scopedDefs.inVersionScopeOf({ id: 'r5-artifact' }, () =>
        scopedDefs.fishForFHIR('http://example.org/StructureDefinition/collision')
      );

      expect(result.packageTag).toBe('broad');
    });

    it('returns scoped metadata lists in ranked order', () => {
      const result = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r4b-artifact' },
        () => scopedDefs.fishForMetadatas('http://example.org/StructureDefinition/collision')
      );

      expect(result.map(metadata => metadata.resourcePath)).toEqual([
        expect.stringContaining('example.r4b'),
        expect.stringContaining('example.broad'),
        expect.stringContaining('example.r4')
      ]);
    });

    it('preserves package loader order for candidates in the same band', () => {
      const result = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r5-artifact' },
        () => scopedDefs.fishForMetadatas('http://example.org/StructureDefinition/collision')
      );

      expect(result.map(metadata => metadata.resourcePath)).toEqual([
        expect.stringContaining('example.broad'),
        expect.stringContaining('example.r4b'),
        expect.stringContaining('example.r4')
      ]);
    });

    // Version scoping is configured, but this lookup is not made while exporting a scoped artifact.
    // It must resolve as SUSHI normally does: the most recently loaded package with this URL
    // (example.r4b) wins, even though example.broad is the package available to every version.
    it('uses normal package order when no artifact is being scoped', () => {
      const result = scopedDefs.fishForFHIR('http://example.org/StructureDefinition/collision');

      expect(result.packageTag).toBe('r4b');
    });

    it('restores the previous target versions when callbacks throw', () => {
      expect(() =>
        scopedDefs.inVersionScopeOf(
          { resourceType: 'StructureDefinition', id: 'r4-artifact' },
          () => {
            scopedDefs.inVersionScopeOf(
              { resourceType: 'StructureDefinition', id: 'r4b-artifact' },
              () => {
                throw new Error('test error');
              }
            );
          }
        )
      ).toThrow('test error');
      const result = scopedDefs.inVersionScopeOf(
        { resourceType: 'StructureDefinition', id: 'r4-artifact' },
        () => scopedDefs.fishForFHIR('http://example.org/StructureDefinition/collision')
      );

      expect(result.packageTag).toBe('r4');
    });

    it('performs one JSON lookup on a scoped miss', () => {
      const lookup = jest.spyOn(scopedDefs, 'findResourceJSON');
      try {
        expect(
          scopedDefs.inVersionScopeOf({ id: 'r4-artifact' }, () =>
            scopedDefs.fishForFHIR('missing')
          )
        ).toBeUndefined();
        expect(lookup).toHaveBeenCalledTimes(1);
      } finally {
        lookup.mockRestore();
      }
    });

    it('keeps a corrected cross-version URL retry distinct from its scoped miss', () => {
      const lookup = jest.spyOn(defs, 'findResourceJSON');
      defs.setVersionScopes(new VersionScopes(config));
      const url = 'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.value';
      try {
        const result = defs.inVersionScopeOf({ id: 'r4-artifact' }, () =>
          defs.fishForFHIR(`${url}[x]`, Type.Extension)
        );
        expect(result.url).toBe(url);
        expect(lookup.mock.calls.map(([key]) => key)).toEqual([`${url}[x]`, url]);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      } finally {
        lookup.mockRestore();
        defs.setVersionScopes();
      }
    });

    it('restores target versions across nested version-list and artifact-based scopes', () => {
      const url = 'http://example.org/StructureDefinition/collision';
      const winner = () => scopedDefs.fishForFHIR(url).packageTag;
      // inVersionScope takes a version list; inVersionScopeOf derives versions from the artifact.
      scopedDefs.inVersionScope(['r4'], () => {
        expect(winner()).toBe('r4');
        scopedDefs.inVersionScopeOf({ id: 'r4b-artifact' }, () => {
          expect(winner()).toBe('r4b');
          scopedDefs.inVersionScope(['r5'], () => expect(winner()).toBe('broad'));
          expect(winner()).toBe('r4b');
        });
        expect(() =>
          scopedDefs.inVersionScope(['r4b'], () => {
            throw new Error('nested');
          })
        ).toThrow('nested');
        expect(winner()).toBe('r4');
      });
      expect(winner()).toBe('r4b');
    });

    it.each([undefined, null, false, 0, ''])(
      'invokes a version-list scope callback exactly once for %s',
      value => {
        const callback = jest.fn(() => value);
        expect(scopedDefs.inVersionScope(['r4'], callback)).toBe(value);
        expect(callback).toHaveBeenCalledTimes(1);
      }
    );

    it('copies the supplied membership without mutating it or following later caller mutations', () => {
      const versions = ['r4'];
      scopedDefs.inVersionScope(versions, () => {
        expect(versions).toEqual(['r4']);
        versions.push('r4b');
        expect(
          scopedDefs.fishForFHIR('http://example.org/StructureDefinition/collision').packageTag
        ).toBe('r4');
      });
      expect(versions).toEqual(['r4', 'r4b']);
    });

    it('keeps version-list scopes a no-op when scoping is unconfigured', () => {
      const lookup = jest.spyOn(defs, 'findResourceInfos');
      const callback = jest.fn((): null => null);
      try {
        expect(defs.inVersionScope(['r5'], callback)).toBeNull();
        expect(callback).toHaveBeenCalledTimes(1);
        expect(lookup).not.toHaveBeenCalled();
      } finally {
        lookup.mockRestore();
      }
    });

    it('rejects asynchronous and thenable version-scope and diagnostic callbacks', () => {
      // @ts-expect-error version scopes cannot outlive asynchronous callbacks
      scopedDefs.inVersionScope(['r4'], async () => 1);
      const thenable: PromiseLike<number> = Promise.resolve(1);
      // @ts-expect-error structural thenables cannot outlive the version scope either
      scopedDefs.inVersionScope(['r4'], () => thenable);
      const maybeThenable = (): number | PromiseLike<number> => 1;
      // @ts-expect-error a possibly asynchronous result cannot outlive the version scope
      scopedDefs.inVersionScope(['r4'], maybeThenable);
      // @ts-expect-error diagnostic collectors must restore their caller synchronously
      scopedDefs.withFishingDiagnostics([], async () => 1);
      // @ts-expect-error diagnostic collectors reject structural thenables too
      scopedDefs.withFishingDiagnostics([], () => thenable);
      // @ts-expect-error collectors reject possibly asynchronous results too
      scopedDefs.withFishingDiagnostics([], maybeThenable);
    });

    describe('automatic dependency priority', () => {
      const url = 'http://example.org/StructureDefinition/collision';
      const assignment = (
        packageId: string,
        priority: AutomaticDependencyPriorityAssignment['priority'],
        versions = ['r5', 'r4', 'r4b']
      ): AutomaticDependencyPriorityAssignment => ({
        package: { packageId, version: '1.0.0' },
        versions,
        priority
      });
      const winner = (id: string) =>
        scopedDefs.inVersionScopeOf({ id }, () => scopedDefs.fishForFHIR(url).packageTag);

      beforeEach(() => scopedDefs.setVersionScopes(new VersionScopes(config)));
      afterEach(() => scopedDefs.setVersionScopes(new VersionScopes(config)));

      it('keeps Low in-scope packages below ordinary broad packages', () => {
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.r4', AutomaticDependencyPriority.Low, ['r4'])
        ]);
        expect(winner('r4-artifact')).toBe('broad');
      });

      it('prefers eligible High packages across membership bands with consistent JSON and metadata', () => {
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.broad', AutomaticDependencyPriority.High)
        ]);
        scopedDefs.inVersionScopeOf({ id: 'r4-artifact' }, () => {
          expect(scopedDefs.fishForFHIR(url).packageTag).toBe('broad');
          expect(scopedDefs.fishForMetadata(url).id).toBe('broad-profile');
          expect(scopedDefs.fishForMetadatas(url).map(metadata => metadata.id)).toEqual([
            'broad-profile',
            'r4-profile',
            'r4b-profile'
          ]);
        });
      });

      it('never promotes an out-of-version High package above an eligible same-type package', () => {
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.r4b', AutomaticDependencyPriority.High, ['r4b'])
        ]);
        expect(winner('r4-artifact')).toBe('r4');
        expect(winner('r5-artifact')).toBe('broad');
      });

      it('retains FHIR type precedence ahead of eligibility and automatic priority', () => {
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.r4', AutomaticDependencyPriority.Low, ['r4']),
          assignment('example.r4b', AutomaticDependencyPriority.High, ['r4b'])
        ]);
        const result = scopedDefs.inVersionScopeOf({ id: 'r4b-artifact' }, () =>
          scopedDefs.fishForFHIR(
            'http://example.org/StructureDefinition/type-rank',
            Type.Resource,
            Type.Profile
          )
        );
        expect(result.packageTag).toBe('resource');
      });

      it('uses the most preferred applicable role across active targets, including ordinary roles', () => {
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.broad', AutomaticDependencyPriority.Low, ['r4']),
          assignment('example.broad', AutomaticDependencyPriority.High, ['r4b']),
          assignment('example.broad', 'ordinary', ['r5'])
        ]);
        expect(winner('r4-artifact')).toBe('r4');
        expect(winner('r4b-artifact')).toBe('broad');
        expect(winner('r5-artifact')).toBe('broad');
        expect(winner('unlisted-artifact')).toBe('broad');

        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.r4', AutomaticDependencyPriority.Low, ['r4']),
          assignment('example.r4', AutomaticDependencyPriority.High, ['r4b'])
        ]);
        expect(winner('unlisted-artifact')).toBe('r4b');
      });

      it('keeps out-of-version fallback ties in loader order', () => {
        scopedDefs.setVersionScopes(
          new VersionScopes({
            ...config,
            dependencies: [
              ...config.dependencies,
              {
                packageId: 'example.broad',
                version: '1.0.0',
                extension: [
                  {
                    url: VERSION_SCOPE_EXTENSION,
                    extension: [{ url: 'fhirVersion', valueCode: 'r4' }]
                  }
                ]
              }
            ]
          })
        );
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.r4', AutomaticDependencyPriority.High, ['r4']),
          assignment('example.r4b', AutomaticDependencyPriority.Low, ['r4b'])
        ]);
        expect(winner('r5-artifact')).toBe('r4b');
      });

      it('does not apply automatic priority without an active configured version scope', () => {
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.broad', AutomaticDependencyPriority.High)
        ]);
        expect(scopedDefs.fishForFHIR(url).packageTag).toBe('r4b');
        scopedDefs.setVersionScopes(new VersionScopes({ ...config, dependencies: [] }));
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.broad', AutomaticDependencyPriority.High)
        ]);
        expect(winner('r4-artifact')).toBe('r4b');
      });

      it('clears priority provenance when scopes are replaced or cleared', () => {
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.r4', AutomaticDependencyPriority.Low, ['r4'])
        ]);
        expect(winner('r4-artifact')).toBe('broad');
        scopedDefs.setVersionScopes(new VersionScopes(config));
        expect(winner('r4-artifact')).toBe('r4');
        scopedDefs.setAutomaticDependencyPriorities([
          assignment('example.r4', AutomaticDependencyPriority.Low, ['r4'])
        ]);
        scopedDefs.setVersionScopes();
        expect(winner('r4-artifact')).toBe('r4b');
        scopedDefs.setVersionScopes(new VersionScopes(config));
        expect(winner('r4-artifact')).toBe('r4');
      });
    });
  });

  describe('fishing diagnostic collection', () => {
    const corrected = 'http://hl7.org/fhir/5.0/StructureDefinition/extension-Observation.value';

    it.each(['fishForFHIR', 'fishForMetadata', 'fishForMetadatas'] as const)(
      'collects correction diagnostics from %s without changing logger counts',
      method => {
        const diagnostics: FishingDiagnostic[] = [];
        const warningsBefore = stats.numWarn;
        defs.withFishingDiagnostics(diagnostics, () =>
          defs[method](`${corrected}[x]`, Type.Extension)
        );
        expect(diagnostics).toEqual([
          {
            severity: 'warn',
            message: expect.stringContaining(`Corrected URL: ${corrected}`)
          }
        ]);
        expect(stats.numWarn).toBe(warningsBefore);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      }
    );

    it('collects both missing-package and missing-extension errors', () => {
      const diagnostics: FishingDiagnostic[] = [];
      defs.withFishingDiagnostics(diagnostics, () => {
        defs.fishForMetadata(
          'http://hl7.org/fhir/4.3/StructureDefinition/extension-Patient.missing',
          Type.Extension
        );
        defs.fishForFHIR(
          'http://hl7.org/fhir/5.0/StructureDefinition/extension-Patient.missing',
          Type.Extension
        );
      });
      expect(diagnostics).toEqual([
        {
          severity: 'error',
          message: expect.stringContaining(
            'requires the cross-version extension package hl7.fhir.uv.xver-r4b.r4'
          )
        },
        {
          severity: 'error',
          message: expect.stringContaining(
            'was not found in the extension package hl7.fhir.uv.xver-r5.r4'
          )
        }
      ]);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('restores nested collectors on success and throw, then resumes ordinary logging', () => {
      const outer: FishingDiagnostic[] = [];
      const inner: FishingDiagnostic[] = [];
      const fish = () => defs.fishForMetadata(`${corrected}[x]`, Type.Extension);
      const warningsBefore = stats.numWarn;
      defs.withFishingDiagnostics(outer, () => {
        fish();
        expect(() =>
          defs.withFishingDiagnostics(inner, () => {
            fish();
            throw new Error('diagnostic test');
          })
        ).toThrow('diagnostic test');
        expect(defs.withFishingDiagnostics(inner, (): null => null)).toBeNull();
        fish();
      });
      expect(outer).toHaveLength(2);
      expect(inner).toHaveLength(1);
      expect(stats.numWarn).toBe(warningsBefore);
      fish();
      expect(stats.numWarn).toBe(warningsBefore + 1);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
    });
  });

  describe('#fishForPredefinedResource', () => {
    it('should find a matching predefined resource', () => {
      const result = defs.fishForPredefinedResource('MyPredefinedProfile');
      expect(result).toMatchObject({
        resourceType: 'StructureDefinition',
        id: 'my-predefined-profile'
      });
      // Check snapshot just to confirm it's really the full JSON, not just metadata
      expect(result.snapshot).toBeDefined();
      expect(defs.fishForPredefinedResource('my-predefined-profile')).toEqual(result);
      expect(
        defs.fishForPredefinedResource(
          'http://example.com/StructureDefinition/my-predefined-profile'
        )
      ).toEqual(result);
    });

    it('should return undefined when there is no match', () => {
      const result = defs.fishForPredefinedResource('NonExistentItem');
      expect(result).toBeUndefined();
    });
  });

  describe('#fishForPredefinedResourceMetadata', () => {
    it('should find metadata for a matching predefined resource', () => {
      const result = defs.fishForPredefinedResourceMetadata('MyPredefinedProfile');
      expect(result).toEqual({
        resourceType: 'StructureDefinition',
        id: 'my-predefined-profile',
        name: 'MyPredefinedProfile',
        url: 'http://example.com/StructureDefinition/my-predefined-profile',
        abstract: false,
        resourcePath: 'virtual:sushi-local#LOCAL:my-predefined-profile'
      });
      expect(defs.fishForPredefinedResourceMetadata('my-predefined-profile')).toEqual(result);
      expect(
        defs.fishForPredefinedResourceMetadata(
          'http://example.com/StructureDefinition/my-predefined-profile'
        )
      ).toEqual(result);
    });

    it('should return undefined when there is no match', () => {
      const result = defs.fishForPredefinedResourceMetadata('NonExistentItem');
      expect(result).toBeUndefined();
    });
  });

  describe('#fishForPredefinedResourceMetadatas', () => {
    it('should return all matches when there are multiple matches', () => {
      const results = defs.fishForPredefinedResourceMetadatas('SomeCodes');
      expect(results).toHaveLength(2);
      expect(results).toEqual([
        {
          resourceType: 'ValueSet',
          id: 'some-codes',
          name: 'SomeCodes',
          url: 'http://example.com/ValueSet/some-codes',
          resourcePath: 'virtual:sushi-local#LOCAL:some-codes-vs'
        },
        {
          resourceType: 'CodeSystem',
          id: 'some-codes',
          name: 'SomeCodes',
          url: 'http://example.com/CodeSystem/some-codes',
          resourcePath: 'virtual:sushi-local#LOCAL:some-codes-cs'
        }
      ]);
      expect(defs.fishForPredefinedResourceMetadatas('some-codes')).toEqual(results);
      expect(
        defs.fishForPredefinedResourceMetadatas('http://example.com/ValueSet/some-codes')
      ).toEqual(results.slice(0, 1));
      expect(
        defs.fishForPredefinedResourceMetadatas('http://example.com/CodeSystem/some-codes')
      ).toEqual(results.slice(1, 2));
    });

    it('should return one match when there is a single match', () => {
      const results = defs.fishForPredefinedResourceMetadatas('MyPredefinedProfile');
      expect(results).toHaveLength(1);
      expect(results[0]).toEqual({
        resourceType: 'StructureDefinition',
        id: 'my-predefined-profile',
        name: 'MyPredefinedProfile',
        url: 'http://example.com/StructureDefinition/my-predefined-profile',
        abstract: false,
        resourcePath: 'virtual:sushi-local#LOCAL:my-predefined-profile'
      });
      expect(defs.fishForPredefinedResourceMetadatas('my-predefined-profile')).toEqual(results);
      expect(
        defs.fishForPredefinedResourceMetadatas(
          'http://example.com/StructureDefinition/my-predefined-profile'
        )
      ).toEqual(results);
    });

    it('should return empty array when there is no match', () => {
      const results = defs.fishForPredefinedResourceMetadatas('NonExistentItem');
      expect(results).toBeEmpty();
    });
  });
});
