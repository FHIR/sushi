import { FHIRDefinitions } from '../../src/fhirdefs/FHIRDefinitions';
import { ElementDefinition, ElementDefinitionType } from '../../src/fhirtypes/ElementDefinition';
import { StructureDefinition } from '../../src/fhirtypes/StructureDefinition';
import { getTestFHIRDefinitions, loggerSpy, testDefsPath, TestFisher } from '../testhelpers';
import { Type } from '../../src/utils/Fishable';
import { Invariant, FshCode, Profile } from '../../src/fshtypes';
import { cloneDeep } from 'lodash';
import {
  AssignmentRule,
  CardRule,
  CaretValueRule,
  ContainsRule,
  OnlyRule
} from '../../src/fshtypes/rules';
import { Package, StructureDefinitionExporter } from '../../src/export';
import { FSHDocument, FSHTank } from '../../src/import';
import { minimalConfig } from '../utils/minimalConfig';

describe('ElementDefinition', () => {
  let defs: FHIRDefinitions;
  let jsonObservation: any;
  let jsonValueX: any;
  let jsonValueId: any;
  let jsonModifiedObservation: any;
  let jsonModifiedStatus: any;
  let jsonModifiedSubject: any;
  let observation: StructureDefinition;
  let resprate: StructureDefinition;
  let valueX: ElementDefinition;
  let valueId: ElementDefinition;
  let modifiedObservation: StructureDefinition;
  let modifiedStatus: ElementDefinition;
  let modifiedSubject: ElementDefinition;
  let practitioner: StructureDefinition;
  let fisher: TestFisher;
  beforeAll(async () => {
    defs = await getTestFHIRDefinitions(true, testDefsPath('r4-definitions'));
    fisher = new TestFisher().withFHIR(defs);
    // resolve observation once to ensure it is present in defs
    observation = fisher.fishForStructureDefinition('Observation');
    resprate = fisher.fishForStructureDefinition('resprate');
    jsonObservation = defs.fishForFHIR('Observation', Type.Resource);
    jsonValueX = jsonObservation.snapshot.element[21];
    jsonValueId = jsonObservation.snapshot.element[1];
    jsonModifiedObservation = cloneDeep(jsonObservation);
    jsonModifiedStatus = jsonModifiedObservation.snapshot.element[12];
    jsonModifiedStatus._short = {
      id: 'short-id',
      extension: {
        url: 'http://example.org/extensions/short',
        valueString: 'bogus'
      }
    };
    jsonModifiedSubject = jsonModifiedObservation.snapshot.element[15];
    jsonModifiedSubject.type[0]._targetProfile = [
      null,
      null,
      {
        extension: [
          {
            url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-type-must-support',
            valueBoolean: true
          }
        ]
      },
      null
    ];
  });
  beforeEach(() => {
    observation = StructureDefinition.fromJSON(jsonObservation);
    resprate = fisher.fishForStructureDefinition('resprate');
    valueX = ElementDefinition.fromJSON(jsonValueX);
    valueId = ElementDefinition.fromJSON(jsonValueId);
    valueX.structDef = observation;
    valueId.structDef = observation;
    modifiedObservation = StructureDefinition.fromJSON(jsonModifiedObservation);
    modifiedStatus = ElementDefinition.fromJSON(jsonModifiedStatus);
    modifiedSubject = ElementDefinition.fromJSON(jsonModifiedSubject);
    modifiedStatus.structDef = modifiedObservation;
    modifiedSubject.structDef = modifiedObservation;
    practitioner = fisher.fishForStructureDefinition('Practitioner');
    loggerSpy.reset();
  });

  describe('#fromJSON', () => {
    it('should load an element properly', () => {
      // Don't test everything, but get a sample anyway
      expect(valueX.hasDiff()).toBeFalsy();
      expect(valueX.id).toBe('Observation.value[x]');
      expect(valueX.path).toBe('Observation.value[x]');
      expect(valueX.min).toBe(0);
      expect(valueX.max).toBe('1');
      expect(valueX.type).toEqual([
        new ElementDefinitionType('Quantity'),
        new ElementDefinitionType('CodeableConcept'),
        new ElementDefinitionType('string'),
        new ElementDefinitionType('boolean'),
        new ElementDefinitionType('integer'),
        new ElementDefinitionType('Range'),
        new ElementDefinitionType('Ratio'),
        new ElementDefinitionType('SampledData'),
        new ElementDefinitionType('time'),
        new ElementDefinitionType('dateTime'),
        new ElementDefinitionType('Period')
      ]);
    });

    it('should load an element properly without capturing original', () => {
      const valueX = ElementDefinition.fromJSON(jsonValueX, false);
      // Don't test everything, but get a sample anyway
      expect(valueX.hasDiff()).toBeTruthy();
      expect(valueX.calculateDiff()).toEqual(valueX);
      expect(valueX.id).toBe('Observation.value[x]');
      expect(valueX.path).toBe('Observation.value[x]');
      expect(valueX.min).toBe(0);
      expect(valueX.max).toBe('1');
      expect(valueX.type).toEqual([
        new ElementDefinitionType('Quantity'),
        new ElementDefinitionType('CodeableConcept'),
        new ElementDefinitionType('string'),
        new ElementDefinitionType('boolean'),
        new ElementDefinitionType('integer'),
        new ElementDefinitionType('Range'),
        new ElementDefinitionType('Ratio'),
        new ElementDefinitionType('SampledData'),
        new ElementDefinitionType('time'),
        new ElementDefinitionType('dateTime'),
        new ElementDefinitionType('Period')
      ]);
    });

    it('should load primitive property ids and extensions', () => {
      expect(modifiedStatus.hasDiff()).toBeFalsy();
      expect(modifiedStatus.id).toBe('Observation.status');
      expect(modifiedStatus.path).toBe('Observation.status');
      expect(modifiedStatus.short).toBe('registered | preliminary | final | amended +');
      // @ts-ignore
      expect(modifiedStatus._short).toEqual({
        id: 'short-id',
        extension: {
          url: 'http://example.org/extensions/short',
          valueString: 'bogus'
        }
      });
    });

    it('should load property ids and extensions on type targetProfiles', () => {
      expect(modifiedSubject.hasDiff()).toBeFalsy();
      expect(modifiedSubject.id).toBe('Observation.subject');
      expect(modifiedSubject.path).toBe('Observation.subject');
      expect(modifiedSubject.type[0].code).toBe('Reference');
      expect(modifiedSubject.type[0].targetProfile).toEqual([
        'http://hl7.org/fhir/StructureDefinition/Patient',
        'http://hl7.org/fhir/StructureDefinition/Group',
        'http://hl7.org/fhir/StructureDefinition/Device',
        'http://hl7.org/fhir/StructureDefinition/Location'
      ]);
      expect(modifiedSubject.type[0]._targetProfile).toEqual([
        null,
        null,
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-type-must-support',
              valueBoolean: true
            }
          ]
        },
        null
      ]);
    });
  });

  describe('#toJSON', () => {
    it('should round trip back to the original JSON', () => {
      const newJSON = valueX.toJSON();
      expect(newJSON).toEqual(jsonValueX);
    });

    it('should round trip back to the original JSON when there are ids and extensions on primitives', () => {
      const newJSON = modifiedStatus.toJSON();
      expect(newJSON).toEqual(jsonModifiedStatus);
    });

    it('should round trip back to the original JSON when there are ids and extensions on type targetProfiles', () => {
      const newJSON = modifiedSubject.toJSON();
      expect(newJSON).toEqual(jsonModifiedSubject);
    });
  });

  describe('#id()', () => {
    it('should reset the path when you change the id', () => {
      expect(valueX.path).toBe('Observation.value[x]');
      valueX.id = 'Observation.valueString';
      expect(valueX.path).toBe('Observation.valueString');
    });
  });

  describe('#getPathWithoutBase()', () => {
    it('should get the path without the base', () => {
      expect(valueX.getPathWithoutBase()).toBe('value[x]');
    });
  });

  describe('#newChildElement', () => {
    it('should create a child element w/ proper id, path, and structdef', () => {
      const child = valueX.newChildElement('sonny');
      expect(child.id).toBe('Observation.value[x].sonny');
      expect(child.path).toBe('Observation.value[x].sonny');
      expect(child.structDef).toBe(observation);
    });
  });

  describe('#captureOriginal()', () => {
    it('should create a new starting point for diffs', () => {
      // Note: this is not as true a unit test as it should be since it is intertwined
      // with hasDiff(), but there isn't an easy way around this since _original is private.
      valueX.min = 1;
      expect(valueX.hasDiff()).toBeTruthy();
      valueX.captureOriginal();
      expect(valueX.hasDiff()).toBeFalsy();
      valueX.min = 2;
      expect(valueX.hasDiff()).toBeTruthy();
    });
  });

  describe('#clearOriginal()', () => {
    it('should remove the starting point for diffs, making everything diff', () => {
      // Note: this is not as true a unit test as it should be since it is intertwined
      // with hasDiff(), but there isn't an easy way around this since _original is private.
      valueX.min = 1;
      valueX.captureOriginal();
      expect(valueX.hasDiff()).toBeFalsy();
      valueX.clearOriginal();
      expect(valueX.hasDiff()).toBeTruthy();
    });
  });

  describe('#getSlices', () => {
    it('should get slices of an element', () => {
      const component = observation.elements.find(e => e.path === 'Observation.component');
      component.slicing = {
        ordered: false,
        rules: 'open',
        discriminator: [{ type: 'value', path: 'code' }]
      };
      const fooSlice = component.addSlice('FooSlice');
      const slices = component.getSlices();
      const newElements = fooSlice.unfold(fisher);
      const fooSliceExtension = newElements[1];
      expect(slices).toHaveLength(1);
      expect(slices[0].id).toEqual('Observation.component:FooSlice');
      expect(fooSliceExtension.getSlices()).toEqual([]);
    });
  });

  describe('#applyConstraints', () => {
    it('should apply a constraint based on an invariant with every field', () => {
      const invariant = new Invariant('MyInvariant');
      invariant.description = 'An invariant with all metadata specified.';
      invariant.expression = 'metadata.exists()';
      invariant.xpath = 'exists(f:metadata)';
      invariant.severity = new FshCode('error');

      valueX.applyConstraint(invariant, 'http://example.org/fhir/StructureDefinition/SomeProfile');

      expect(valueX.constraint).toHaveLength(2); // Adds an additional constraint
      expect(valueX.constraint[1].key).toEqual(invariant.name);
      expect(valueX.constraint[1]).toStrictEqual({
        key: invariant.name,
        severity: invariant.severity.code,
        human: invariant.description,
        expression: invariant.expression,
        xpath: invariant.xpath,
        source: 'http://example.org/fhir/StructureDefinition/SomeProfile'
      });
    });

    it('should apply a constraint with only fields specified on the the invariant', () => {
      const invariant = new Invariant('SimpleInvariant');
      invariant.description = 'The simplest invariant';
      invariant.severity = new FshCode('error');
      valueX.applyConstraint(invariant);

      expect(valueX.constraint).toHaveLength(2); // Adds an additional constraint
      expect(valueX.constraint[1].key).toEqual(invariant.name);
      expect(valueX.constraint[1]).toStrictEqual({
        key: invariant.name,
        human: invariant.description,
        severity: invariant.severity.code
      });
    });

    it('should apply a constraint to an ElementDefinition with no constraint array', () => {
      const invariant = new Invariant('MyInvariant');
      invariant.description = 'An invariant with all metadata specified.';
      invariant.expression = 'metadata.exists()';
      invariant.xpath = 'exists(f:metadata)';
      invariant.severity = new FshCode('error');
      expect(valueId.constraint).toBeUndefined(); // constraint initially undefined

      valueId.applyConstraint(invariant, 'http://example.org/fhir/StructureDefinition/SomeProfile');

      expect(valueId.constraint).toHaveLength(1); // Adds an additional constraint
      expect(valueId.constraint[0].key).toEqual(invariant.name);
      expect(valueId.constraint[0]).toStrictEqual({
        key: invariant.name,
        severity: invariant.severity.code,
        human: invariant.description,
        expression: invariant.expression,
        xpath: invariant.xpath,
        source: 'http://example.org/fhir/StructureDefinition/SomeProfile'
      });
    });
  });

  describe('#hasDiff', () => {
    it('should always show a diff for brand new elements w/ no original captured', () => {
      const newElement = new ElementDefinition('newElement');
      expect(newElement.hasDiff()).toBeTruthy();
    });

    it('should not have a diff if nothing changes after capturing original', () => {
      valueX.min = 1;
      valueX.captureOriginal();
      valueX.min = 1;
      expect(valueX.hasDiff()).toBeFalsy();
    });

    it('should have a diff if something changes after the original is captured', () => {
      valueX.min = 1;
      valueX.captureOriginal();
      valueX.min = 2;
      expect(valueX.hasDiff()).toBeTruthy();
    });

    it('should detect diff correctly with explicit choices', () => {
      // Because we don't (yet) capture choice properties in the ElementDefinition class itself,
      // we need special logic around them.  So we should test it.
      // @ts-ignore
      valueX.fixedInteger = 1;
      valueX.captureOriginal();
      // @ts-ignore
      valueX.fixedInteger = 2;
      expect(valueX.hasDiff()).toBeTruthy();
      // @ts-ignore
      valueX.fixedInteger = 1;
      expect(valueX.hasDiff()).toBeFalsy();
    });

    it('should detect diff correctly with id and extension on a primitive', () => {
      // @ts-ignore
      modifiedStatus._short.id = 'short-id';
      modifiedStatus.captureOriginal();
      // @ts-ignore
      modifiedStatus._short.id = 'not-as-short-id';
      expect(modifiedStatus.hasDiff()).toBeTruthy();
      // @ts-ignore
      modifiedStatus._short.id = 'short-id';
      expect(modifiedStatus.hasDiff()).toBeFalsy();
    });

    it('should detect diff correctly with id and extension on a type targetProfile', () => {
      // @ts-ignore
      modifiedSubject.type[0]._targetProfile[2].extension[0].valueBoolean = true;
      modifiedSubject.captureOriginal();
      // @ts-ignore
      modifiedSubject.type[0]._targetProfile[2].extension[0].valueBoolean = false;
      expect(modifiedSubject.hasDiff()).toBeTruthy();
      // @ts-ignore
      modifiedSubject.type[0]._targetProfile[2].extension[0].valueBoolean = true;
      expect(modifiedSubject.hasDiff()).toBeFalsy();
    });

    it('should detect diffs and non-diffs correctly when elements are unfolded', () => {
      const code = observation.elements.find(e => e.id === 'Observation.code');
      code.unfold(fisher);
      const codeCoding = observation.elements.find(e => e.id === 'Observation.code.coding');
      const codeText = observation.elements.find(e => e.id === 'Observation.code.text');
      // Unfolded elements haven't been changed from their base definitions, so no diff...
      expect(code.hasDiff()).toBeFalsy();
      expect(codeCoding.hasDiff()).toBeFalsy();
      expect(codeText.hasDiff()).toBeFalsy();

      // Change just Observation.code.coding cardinality
      codeCoding.constrainCardinality(1, '*');

      // Only Observation.code.coding should have diff
      expect(code.hasDiff()).toBeFalsy();
      expect(codeCoding.hasDiff()).toBeTruthy();
      expect(codeText.hasDiff()).toBeFalsy();
    });

    it('should detect a diff on a slice element with changed children', () => {
      const vsCatCoding = resprate.elements.find(e => e.id === 'Observation.category:VSCat.coding');
      const vsCat = resprate.elements.find(e => e.id === 'Observation.category:VSCat');
      expect(vsCatCoding.hasDiff()).toBeFalsy();
      expect(vsCat.hasDiff()).toBeFalsy();
      vsCatCoding.min = 2;
      expect(vsCatCoding.hasDiff()).toBeTruthy();
      expect(vsCat.hasDiff()).toBeTruthy();
    });

    it('should detect a diff on a slice element with changed grandchildren', () => {
      const vsCatCodingId = resprate.elements.find(
        e => e.id === 'Observation.category:VSCat.coding.id'
      );
      const vsCat = resprate.elements.find(e => e.id === 'Observation.category:VSCat');
      expect(vsCatCodingId.hasDiff()).toBeFalsy();
      expect(vsCat.hasDiff()).toBeFalsy();
      vsCatCodingId.short = 'id';
      expect(vsCatCodingId.hasDiff()).toBeTruthy();
      expect(vsCat.hasDiff()).toBeTruthy();
    });

    it('should not detect a diff on a slice element with no changed descendents', () => {
      const vsCatCoding = resprate.elements.find(e => e.id === 'Observation.category:VSCat.coding');
      const vsCat = resprate.elements.find(e => e.id === 'Observation.category:VSCat');
      expect(vsCatCoding.hasDiff()).toBeFalsy();
      expect(vsCat.hasDiff()).toBeFalsy();
      vsCatCoding.min = 1;
      expect(vsCatCoding.hasDiff()).toBeFalsy();
      expect(vsCat.hasDiff()).toBeFalsy();
    });

    it('should detect a diff on a sliced element with changed children', () => {
      const catCoding = resprate.findElementByPath('category.coding', fisher);
      const cat = resprate.elements.find(e => e.id === 'Observation.category');
      expect(catCoding.hasDiff()).toBeFalsy();
      expect(cat.hasDiff()).toBeFalsy();
      catCoding.min = 2;
      expect(catCoding.hasDiff()).toBeTruthy();
      expect(cat.hasDiff()).toBeTruthy();
    });

    it('should detect a diff on a sliced element with changed grandchildren', () => {
      const catCodingId = resprate.findElementByPath('category.coding.id', fisher);
      const cat = resprate.elements.find(e => e.id === 'Observation.category');
      expect(catCodingId.hasDiff()).toBeFalsy();
      expect(cat.hasDiff()).toBeFalsy();
      catCodingId.short = 'id';
      expect(catCodingId.hasDiff()).toBeTruthy();
      expect(cat.hasDiff()).toBeTruthy();
    });

    it('should not detect a diff on a sliced element with no changed descendents', () => {
      const vsCatCoding = resprate.elements.find(e => e.id === 'Observation.category:VSCat.coding');
      const cat = resprate.elements.find(e => e.id === 'Observation.category');
      expect(vsCatCoding.hasDiff()).toBeFalsy();
      expect(cat.hasDiff()).toBeFalsy();
      vsCatCoding.min = 2;
      expect(vsCatCoding.hasDiff()).toBeTruthy();
      // Changed child of slice, not of sliced element, should have no change
      expect(cat.hasDiff()).toBeFalsy();
    });
  });

  describe('#calculateDiff', () => {
    it('should have diff containing everything when there is no captured original', () => {
      const newElement = new ElementDefinition('newElement');
      newElement.min = 0;
      newElement.max = '1';
      newElement.type = [new ElementDefinitionType('string')];
      expect(newElement.calculateDiff()).toEqual(newElement);
    });

    it('should have a diff w/ only id and path when nothing changes after capturing original', () => {
      valueX.min = 1;
      valueX.captureOriginal();
      valueX.min = 1;
      const diff = valueX.calculateDiff();
      expect(diff.id).toBe('Observation.value[x]');
      expect(diff.path).toBe('Observation.value[x]');
      expect(Object.keys(diff.toJSON())).toHaveLength(2);
    });

    it('should have a diff containing changed elements after the original is captured', () => {
      valueX.min = 1;
      valueX.max = '2';
      valueX.captureOriginal();
      valueX.min = 2;
      const diff = valueX.calculateDiff();
      expect(diff.id).toBe('Observation.value[x]');
      expect(diff.path).toBe('Observation.value[x]');
      expect(diff.min).toBe(2);
      expect(Object.keys(diff.toJSON())).toHaveLength(3);
    });

    it('should calculate diff correctly with explicit choices', () => {
      // Because we don't (yet) capture choice properties in the ElementDefinition class itself,
      // we need special logic around them.  So we should test it.
      // @ts-ignore
      valueX.fixedInteger = 1;
      valueX.captureOriginal();
      // @ts-ignore
      valueX.fixedInteger = 2;
      const diff = valueX.calculateDiff();
      expect(diff.id).toBe('Observation.value[x]');
      expect(diff.path).toBe('Observation.value[x]');
      // @ts-ignore
      expect(diff.fixedInteger).toBe(2);
      expect(Object.keys(diff.toJSON())).toHaveLength(3);
    });

    it('should calculate diff correctly with id and extension on a primitive element', () => {
      // @ts-ignore
      modifiedStatus._short.id = 'short-id';
      modifiedStatus.captureOriginal();
      // @ts-ignore
      modifiedStatus._short.id = 'not-as-short-id';
      const diff = modifiedStatus.calculateDiff();
      expect(diff.id).toBe('Observation.status');
      expect(diff.path).toBe('Observation.status');
      // NOTE: We diff property by property, but diffs are not deep. So diff contains whole _short.
      // @ts-ignore
      expect(diff._short).toEqual({
        id: 'not-as-short-id',
        extension: {
          url: 'http://example.org/extensions/short',
          valueString: 'bogus'
        }
      });
      expect(Object.keys(diff.toJSON())).toHaveLength(3);
    });

    it('should calculate diff correctly with id and extension on a type targetProfile', () => {
      // @ts-ignore
      modifiedSubject.type[0]._targetProfile[2].extension[0].valueBoolean = true;
      modifiedSubject.captureOriginal();
      // @ts-ignore
      modifiedSubject.type[0]._targetProfile[2].extension[0].valueBoolean = false;
      const diff = modifiedSubject.calculateDiff();
      expect(diff.id).toBe('Observation.subject');
      expect(diff.path).toBe('Observation.subject');
      // NOTE: We diff property by property, but diffs are not deep. So diff contains whole type.
      // @ts-ignore
      expect(diff.type[0].code).toBe('Reference');
      expect(diff.type[0].targetProfile).toEqual([
        'http://hl7.org/fhir/StructureDefinition/Patient',
        'http://hl7.org/fhir/StructureDefinition/Group',
        'http://hl7.org/fhir/StructureDefinition/Device',
        'http://hl7.org/fhir/StructureDefinition/Location'
      ]);
      expect(diff.type[0]._targetProfile).toEqual([
        null,
        null,
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-type-must-support',
              valueBoolean: false
            }
          ]
        },
        null
      ]);
      expect(Object.keys(diff.toJSON())).toHaveLength(3);
    });

    it('should include only new constraints in a diff when constraints are added', () => {
      const myInvariant = new Invariant('inv-1');
      myInvariant.severity = new FshCode('warning');
      myInvariant.description = 'This is a good idea.';
      valueX.applyConstraint(myInvariant, 'http://example.org');
      const diff = valueX.calculateDiff();
      expect(valueX.constraint.length).toBeGreaterThan(diff.constraint.length);
      expect(diff.constraint).toHaveLength(1);
      expect(diff.constraint[0]).toEqual({
        key: 'inv-1',
        source: 'http://example.org',
        severity: 'warning',
        human: 'This is a good idea.'
      });
    });

    it('should not include an empty mapping property in the diff', () => {
      valueX.setInstancePropertyByPath(
        'constraint[0].human',
        'All FHIR elements must have a @value or children',
        fisher
      );
      const diff = valueX.calculateDiff();
      expect(diff.constraint).toBeUndefined();
    });

    it('should include only new mappings in a diff when mappings are added', () => {
      valueX.applyMapping('test1', 'test1.value', 'Test value mapping', null);
      const diff = valueX.calculateDiff();
      expect(valueX.mapping.length).toBeGreaterThan(diff.mapping.length);
      expect(diff.mapping).toHaveLength(1);
      expect(diff.mapping[0]).toEqual({
        identity: 'test1',
        map: 'test1.value',
        comment: 'Test value mapping'
      });
    });

    it('should not include an empty mapping property in the diff', () => {
      valueX.setInstancePropertyByPath('mapping[0].identity', 'sct-concept', fisher);
      valueX.setInstancePropertyByPath(
        'mapping[0].map',
        '< 441742003 |Evaluation finding|',
        fisher
      );
      const diff = valueX.calculateDiff();
      expect(diff.mapping).toBeUndefined();
    });

    it('should always include type in the diff for a slice of a choice element', () => {
      // constrain value[x] to Quantity so that, when sliced, the original on the slice will have only that type
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'Quantity' }];
      valueX.constrainType(onlyRule, fisher);
      valueX.sliceIt('type', '$this');
      // use the exact ElementDefinitionType on value[x] to ensure deep equality
      const matchingType = valueX.type[0];
      const valueQuantity = valueX.addSlice('valueQuantity', matchingType);
      const diff = valueQuantity.calculateDiff();
      expect(diff.type).toBeDefined();
      expect(diff.type).toEqual([matchingType]);
    });

    it('should not include an unchanged type-must-support extension on a type in the diff', () => {
      const typeMustSupport = {
        url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-type-must-support',
        valueBoolean: true
      };
      valueX.type[0].extension = [typeMustSupport];
      valueX.captureOriginal();
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'Quantity' }];
      valueX.constrainType(onlyRule, fisher);
      const diff = valueX.calculateDiff();
      expect(diff.type).toHaveLength(1);
      expect(diff.type[0].code).toBe('Quantity');
      expect(diff.type[0].extension).toBeUndefined();
      expect(valueX.type[0].extension).toEqual([typeMustSupport]);
    });

    it('should include a type-must-support extension that was added to a type in the diff', () => {
      const typeMustSupport = {
        url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-type-must-support',
        valueBoolean: true
      };
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'Quantity' }];
      valueX.constrainType(onlyRule, fisher);
      valueX.type[0].extension = [typeMustSupport];
      const diff = valueX.calculateDiff();
      expect(diff.type[0].extension).toEqual([typeMustSupport]);
    });

    it('should include a type-must-support extension with a changed value in the diff', () => {
      const typeMustSupport = {
        url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-type-must-support',
        valueBoolean: true
      };
      const notTypeMustSupport = { ...typeMustSupport, valueBoolean: false };
      valueX.type[0].extension = [typeMustSupport];
      valueX.captureOriginal();
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'Quantity' }];
      valueX.constrainType(onlyRule, fisher);
      valueX.type[0].extension = [notTypeMustSupport];
      const diff = valueX.calculateDiff();
      expect(diff.type[0].extension).toEqual([notTypeMustSupport]);
    });

    it('should not include an unchanged type-must-support extension on a slice of a choice element', () => {
      const typeMustSupport = {
        url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-type-must-support',
        valueBoolean: true
      };
      valueX.type[0].extension = [typeMustSupport];
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'Quantity' }];
      valueX.constrainType(onlyRule, fisher);
      valueX.sliceIt('type', '$this');
      const valueQuantity = valueX.addSlice('valueQuantity', valueX.type[0]);
      const diff = valueQuantity.calculateDiff();
      expect(diff.type).toHaveLength(1);
      expect(diff.type[0].code).toBe('Quantity');
      expect(diff.type[0].extension).toBeUndefined();
    });

    it('should not include an unchanged obligation extension on a type in the diff', () => {
      const obligation = {
        url: 'http://hl7.org/fhir/StructureDefinition/obligation',
        extension: [{ url: 'code', valueCode: 'SHALL:populate-if-known' }]
      };
      valueX.type[0].extension = [obligation];
      valueX.captureOriginal();
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'Quantity' }];
      valueX.constrainType(onlyRule, fisher);
      const diff = valueX.calculateDiff();
      expect(diff.type[0].extension).toBeUndefined();
    });

    it('should only leave out the type extensions that exactly match the original', () => {
      const populateObligation = {
        url: 'http://hl7.org/fhir/StructureDefinition/obligation',
        extension: [{ url: 'code', valueCode: 'SHALL:populate-if-known' }]
      };
      const displayObligation = {
        url: 'http://hl7.org/fhir/StructureDefinition/obligation',
        extension: [{ url: 'code', valueCode: 'SHALL:display' }]
      };
      valueX.type[0].extension = [populateObligation];
      valueX.captureOriginal();
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'Quantity' }];
      valueX.constrainType(onlyRule, fisher);
      valueX.type[0].extension = [populateObligation, displayObligation];
      const diff = valueX.calculateDiff();
      expect(diff.type[0].extension).toEqual([displayObligation]);
    });
  });

  describe('#parent', () => {
    it('should find the parent element of an element in a BackboneElement', () => {
      const child = observation.elements.find(
        e => e.path === 'Observation.component.interpretation'
      );
      const parent = child.parent();
      expect(parent.id).toBe('Observation.component');
    });

    it('should find the parent element of a top-level element', () => {
      const child = observation.elements.find(e => e.path === 'Observation.component');
      const parent = child.parent();
      expect(parent.id).toBe('Observation');
    });

    it('should find return undefined for the root element', () => {
      const root = observation.elements.find(e => e.path === 'Observation');
      const parent = root.parent();
      expect(parent).toBeUndefined();
    });
  });

  describe('#children', () => {
    it('should find the children of a backbone element', () => {
      const parent = observation.elements.find(e => e.path === 'Observation.component');
      const children = parent.children();
      expect(children).toHaveLength(8);
      expect(children[0].id).toBe('Observation.component.id');
      expect(children[1].id).toBe('Observation.component.extension');
      expect(children[2].id).toBe('Observation.component.modifierExtension');
      expect(children[3].id).toBe('Observation.component.code');
      expect(children[4].id).toBe('Observation.component.value[x]');
      expect(children[5].id).toBe('Observation.component.dataAbsentReason');
      expect(children[6].id).toBe('Observation.component.interpretation');
      expect(children[7].id).toBe('Observation.component.referenceRange');
    });

    it('should find no children for an element that is a leaf node', () => {
      const parent = observation.elements.find(e => e.path === 'Observation.code');
      const children = parent.children();
      expect(children).toEqual([]);
    });
  });

  describe('#unfold', () => {
    it('should add children when an element has a single type', () => {
      const numOriginalElements = observation.elements.length;
      const codeIdx = observation.elements.findIndex(e => e.path === 'Observation.code');
      const parent = observation.elements[codeIdx];
      expect(observation.elements[codeIdx + 1].id).toBe('Observation.subject');
      const newElements = parent.unfold(fisher);
      expect(newElements).toHaveLength(4);
      expect(newElements[0].id).toBe('Observation.code.id');
      expect(newElements[1].id).toBe('Observation.code.extension');
      expect(newElements[2].id).toBe('Observation.code.coding');
      expect(newElements[3].id).toBe('Observation.code.text');
      expect(observation.elements).toHaveLength(numOriginalElements + 4);
      expect(observation.elements[codeIdx + 1].id).toBe('Observation.code.id');
      expect(observation.elements[codeIdx + 2].id).toBe('Observation.code.extension');
      expect(observation.elements[codeIdx + 3].id).toBe('Observation.code.coding');
      expect(observation.elements[codeIdx + 4].id).toBe('Observation.code.text');
      expect(observation.elements[codeIdx + 5].id).toBe('Observation.subject');
    });

    it('should add children from the Structure Definition when they exist', () => {
      const numOriginalElements = observation.elements.length;
      const component = observation.elements.find(e => e.path === 'Observation.component');
      component.slicing = {
        ordered: false,
        rules: 'open',
        discriminator: [{ type: 'value', path: 'code' }]
      };
      const componentSlice = component.addSlice('FooSlice');
      const componentSliceIdx = observation.elements.findIndex(e => e.id === componentSlice.id);
      const newElements = componentSlice.unfold(fisher);
      expect(newElements).toHaveLength(8);
      expect(newElements[0].id).toBe('Observation.component:FooSlice.id');
      expect(newElements[1].id).toBe('Observation.component:FooSlice.extension');
      expect(newElements[2].id).toBe('Observation.component:FooSlice.modifierExtension');
      expect(newElements[3].id).toBe('Observation.component:FooSlice.code');
      expect(newElements[4].id).toBe('Observation.component:FooSlice.value[x]');
      expect(newElements[5].id).toBe('Observation.component:FooSlice.dataAbsentReason');
      expect(newElements[6].id).toBe('Observation.component:FooSlice.interpretation');
      expect(newElements[7].id).toBe('Observation.component:FooSlice.referenceRange');
      expect(observation.elements).toHaveLength(numOriginalElements + 9);
      expect(observation.elements[componentSliceIdx + 1].id).toBe(
        'Observation.component:FooSlice.id'
      );
      expect(observation.elements[componentSliceIdx + 2].id).toBe(
        'Observation.component:FooSlice.extension'
      );
      expect(observation.elements[componentSliceIdx + 3].id).toBe(
        'Observation.component:FooSlice.modifierExtension'
      );
      expect(observation.elements[componentSliceIdx + 4].id).toBe(
        'Observation.component:FooSlice.code'
      );
      expect(observation.elements[componentSliceIdx + 5].id).toBe(
        'Observation.component:FooSlice.value[x]'
      );
      expect(observation.elements[componentSliceIdx + 6].id).toBe(
        'Observation.component:FooSlice.dataAbsentReason'
      );
      expect(observation.elements[componentSliceIdx + 7].id).toBe(
        'Observation.component:FooSlice.interpretation'
      );
      expect(observation.elements[componentSliceIdx + 8].id).toBe(
        'Observation.component:FooSlice.referenceRange'
      );
    });

    it('should add children in the right location when one slicename is a substring of another', () => {
      // Tests bug reported here: https://github.com/FHIR/sushi/issues/122
      const numOriginalElements = observation.elements.length;
      const component = observation.elements.find(e => e.path === 'Observation.component');
      component.slicing = {
        ordered: false,
        rules: 'open',
        discriminator: [{ type: 'value', path: 'code' }]
      };
      // Set up the slices first
      const fooSlice = component.addSlice('FooSlice');
      const fooSliceBar = component.addSlice('FooSliceBar');
      // Then unfold them
      const newFooSliceElements = fooSlice.unfold(fisher);
      expect(newFooSliceElements).toHaveLength(8);
      expect(newFooSliceElements[0].id).toBe('Observation.component:FooSlice.id');
      expect(newFooSliceElements[1].id).toBe('Observation.component:FooSlice.extension');
      expect(newFooSliceElements[2].id).toBe('Observation.component:FooSlice.modifierExtension');
      expect(newFooSliceElements[3].id).toBe('Observation.component:FooSlice.code');
      expect(newFooSliceElements[4].id).toBe('Observation.component:FooSlice.value[x]');
      expect(newFooSliceElements[5].id).toBe('Observation.component:FooSlice.dataAbsentReason');
      expect(newFooSliceElements[6].id).toBe('Observation.component:FooSlice.interpretation');
      expect(newFooSliceElements[7].id).toBe('Observation.component:FooSlice.referenceRange');
      const newFooSliceBarElements = fooSliceBar.unfold(fisher);
      expect(newFooSliceBarElements).toHaveLength(8);
      expect(newFooSliceBarElements[0].id).toBe('Observation.component:FooSliceBar.id');
      expect(newFooSliceBarElements[1].id).toBe('Observation.component:FooSliceBar.extension');
      expect(newFooSliceBarElements[2].id).toBe(
        'Observation.component:FooSliceBar.modifierExtension'
      );
      expect(newFooSliceBarElements[3].id).toBe('Observation.component:FooSliceBar.code');
      expect(newFooSliceBarElements[4].id).toBe('Observation.component:FooSliceBar.value[x]');
      expect(newFooSliceBarElements[5].id).toBe(
        'Observation.component:FooSliceBar.dataAbsentReason'
      );
      expect(newFooSliceBarElements[6].id).toBe('Observation.component:FooSliceBar.interpretation');
      expect(newFooSliceBarElements[7].id).toBe('Observation.component:FooSliceBar.referenceRange');
      expect(observation.elements).toHaveLength(numOriginalElements + 18);
      // Then check they are in right order, starting with plain old Observation.component
      const componentIdx = observation.elements.findIndex(e => e.id === 'Observation.component');
      expect(observation.elements[componentIdx + 1].id).toBe('Observation.component.id');
      expect(observation.elements[componentIdx + 2].id).toBe('Observation.component.extension');
      expect(observation.elements[componentIdx + 3].id).toBe(
        'Observation.component.modifierExtension'
      );
      expect(observation.elements[componentIdx + 4].id).toBe('Observation.component.code');
      expect(observation.elements[componentIdx + 5].id).toBe('Observation.component.value[x]');
      expect(observation.elements[componentIdx + 6].id).toBe(
        'Observation.component.dataAbsentReason'
      );
      expect(observation.elements[componentIdx + 7].id).toBe(
        'Observation.component.interpretation'
      );
      expect(observation.elements[componentIdx + 8].id).toBe(
        'Observation.component.referenceRange'
      );
      expect(observation.elements[componentIdx + 9].id).toBe('Observation.component:FooSlice');
      expect(observation.elements[componentIdx + 10].id).toBe('Observation.component:FooSlice.id');
      expect(observation.elements[componentIdx + 11].id).toBe(
        'Observation.component:FooSlice.extension'
      );
      expect(observation.elements[componentIdx + 12].id).toBe(
        'Observation.component:FooSlice.modifierExtension'
      );
      expect(observation.elements[componentIdx + 13].id).toBe(
        'Observation.component:FooSlice.code'
      );
      expect(observation.elements[componentIdx + 14].id).toBe(
        'Observation.component:FooSlice.value[x]'
      );
      expect(observation.elements[componentIdx + 15].id).toBe(
        'Observation.component:FooSlice.dataAbsentReason'
      );
      expect(observation.elements[componentIdx + 16].id).toBe(
        'Observation.component:FooSlice.interpretation'
      );
      expect(observation.elements[componentIdx + 17].id).toBe(
        'Observation.component:FooSlice.referenceRange'
      );
      expect(observation.elements[componentIdx + 18].id).toBe('Observation.component:FooSliceBar');
      expect(observation.elements[componentIdx + 19].id).toBe(
        'Observation.component:FooSliceBar.id'
      );
      expect(observation.elements[componentIdx + 20].id).toBe(
        'Observation.component:FooSliceBar.extension'
      );
      expect(observation.elements[componentIdx + 21].id).toBe(
        'Observation.component:FooSliceBar.modifierExtension'
      );
      expect(observation.elements[componentIdx + 22].id).toBe(
        'Observation.component:FooSliceBar.code'
      );
      expect(observation.elements[componentIdx + 23].id).toBe(
        'Observation.component:FooSliceBar.value[x]'
      );
      expect(observation.elements[componentIdx + 24].id).toBe(
        'Observation.component:FooSliceBar.dataAbsentReason'
      );
      expect(observation.elements[componentIdx + 25].id).toBe(
        'Observation.component:FooSliceBar.interpretation'
      );
      expect(observation.elements[componentIdx + 26].id).toBe(
        'Observation.component:FooSliceBar.referenceRange'
      );
    });

    it('should not add any children when an element has multiple types', () => {
      const numOriginalElements = observation.elements.length;
      const valueIdx = observation.elements.findIndex(e => e.path === 'Observation.value[x]');
      const parent = observation.elements[valueIdx];
      expect(observation.elements[valueIdx + 1].id).toBe('Observation.dataAbsentReason');
      const newElements = parent.unfold(fisher);
      expect(newElements).toEqual([]);
      expect(observation.elements).toHaveLength(numOriginalElements);
      expect(observation.elements[valueIdx + 1].id).toBe('Observation.dataAbsentReason');
    });

    it('should not inherit uninheritable extensions when unfolding a type', () => {
      const specialObservation = fisher.fishForStructureDefinition('ObservationWithSpecialCode');
      expect(specialObservation).toBeDefined();
      const specialCode = specialObservation.elements?.find(el => el.id === 'Observation.code');
      expect(specialCode).toBeDefined();
      let specialCodeText = specialObservation.elements?.find(
        el => el.id === 'Observation.code.text'
      );
      expect(specialCodeText).toBeUndefined();
      specialCode.unfold(fisher);
      specialCodeText = specialObservation.elements?.find(el => el.id === 'Observation.code.text');
      expect(specialCodeText).toBeDefined();
      // The following extension should be stripped out as uninherited extension:
      // { url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-standards-status', valueCode: 'draft' },
      //
      // BUT the following extensions should remain:
      expect(specialCodeText?.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-translatable',
          valueBoolean: true
        },
        {
          url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-question',
          valueString: 'What does the code mean?'
        }
      ]);
    });

    it('should add a slice from the structure definition if it exists, while preserving all constraints', () => {
      const extension = observation.elements.find(
        e => e.path === 'Observation.component.extension'
      );
      extension.slicing = {
        discriminator: [
          {
            type: 'value',
            path: 'url'
          }
        ],
        ordered: false,
        rules: 'open'
      };
      const extensionSlice = extension.addSlice('Test');
      extensionSlice.type[0].profile = [
        'http://example.org/fhir/StructureDefinition/ExampleExtension'
      ];
      const component = observation.elements.find(e => e.path === 'Observation.component');
      component.slicing = {
        ordered: false,
        rules: 'open',
        discriminator: [{ type: 'value', path: 'code' }]
      };
      const componentSlice = component.addSlice('FooSlice');
      const newElements = componentSlice.unfold(fisher);
      const fooSliceExtensionTest = newElements.find(
        e => e.id === 'Observation.component:FooSlice.extension:Test'
      );
      expect(fooSliceExtensionTest.calculateDiff().type).toEqual(extensionSlice.type);
    });

    it.each(['extension', 'modifierExtension'])(
      'should identify a copied inherited %s only when constrained, until its baseline is recaptured',
      element => {
        const extension = observation.findElement(`Observation.component.${element}`);
        extension.sliceIt('value', 'url');
        const extensionType = new ElementDefinitionType('Extension');
        extensionType.profile = ['http://example.org/fhir/StructureDefinition/ExampleExtension'];
        extension.addSlice('Test', extensionType);
        const component = observation.findElement('Observation.component');
        component.sliceIt('value', 'code');
        observation.captureOriginalElements();

        const componentSlice = component.addSlice('FooSlice');
        const copiedExtension = componentSlice
          .unfold(fisher)
          .find(e => e.id === `Observation.component:FooSlice.${element}:Test`);
        expect(copiedExtension.hasDiff()).toBeFalsy();
        expect(
          observation
            .toJSON()
            .differential.element.some((e: { id: string }) => e.id === copiedExtension.id)
        ).toBe(false);

        copiedExtension.constrainCardinality(1, '*');
        expect(copiedExtension.hasDiff()).toBeTruthy();
        expect(copiedExtension.calculateDiff().toJSON()).toEqual({
          id: `Observation.component:FooSlice.${element}:Test`,
          path: `Observation.component.${element}`,
          sliceName: 'Test',
          min: 1,
          type: [extensionType.toJSON()]
        });

        copiedExtension.captureOriginal();
        expect(copiedExtension.hasDiff()).toBeFalsy();
        copiedExtension.constrainCardinality(2, '*');
        expect(copiedExtension.calculateDiff().toJSON()).toEqual({
          id: `Observation.component:FooSlice.${element}:Test`,
          path: `Observation.component.${element}`,
          sliceName: 'Test',
          min: 2
        });
      }
    );

    it('should unfold an element with a profile that includes a version', () => {
      const referenceRange = observation.elements.find(
        e => e.id === 'Observation.referenceRange.low'
      ) as ElementDefinition; // The element will exist based on the test fixtures

      // Set type with a profile that has a version number
      referenceRange.type[0].profile = [
        'http://hl7.org/fhir/StructureDefinition/SimpleQuantity|1.0.0'
      ];

      const newElements = referenceRange.unfold(fisher);
      expect(newElements).toHaveLength(7); // It should unfold elements on referenceRange.low
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /SimpleQuantity|1\.0\.0 is based on SimpleQuantity version 1\.0\.0, but SUSHI found version 4\.0\.1/
      );
    });

    it('should fall back to the type if a profile cannot be fished while unfolding', () => {
      const referenceRange = observation.elements.find(
        e => e.id === 'Observation.referenceRange.low'
      ) as ElementDefinition; // The element will exist based on the test fixtures

      // Set type with a profile that doesn't exist in our test definitions
      referenceRange.type[0].profile = ['http://hl7.org/fhir/StructureDefinition/FakeQuantity'];

      const newElements = referenceRange.unfold(fisher);
      expect(newElements).toHaveLength(7); // It should unfold elements on referenceRange.low
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /SUSHI tried to find profile .*FakeQuantity but could not find it and instead will try to use Quantity/
      );
    });

    it('should unfold a slice using the profile on a slice when sliced element has been unfolded and has a different profile', () => {
      const telecom = practitioner.elements.find(el => el.id === 'Practitioner.telecom');
      // * telecom only parent-contact-point
      const baseElementProfile = new OnlyRule('telecom');
      baseElementProfile.types = [
        {
          type: 'parent-contact-point'
        }
      ];
      telecom.constrainType(baseElementProfile, fisher);
      // telecom contains MySlice 0..*
      telecom.sliceIt('value', 'value', false, 'open');
      const telecomSlice = telecom.addSlice('MySlice');
      // telecom[MySlice] only child-contact-point
      const sliceProfile = new OnlyRule('telecom[MySlice]');
      sliceProfile.types = [{ type: 'child-contact-point' }];
      telecomSlice.constrainType(sliceProfile, fisher);

      telecom.unfold(fisher);
      const newElements = telecomSlice.unfold(fisher);
      // the unfolded elements will include the Local slice from the parent profile,
      const localSlice = newElements.find(
        e => e.id === 'Practitioner.telecom:MySlice.extension:Local'
      );
      expect(localSlice).toBeDefined();
      // and the Area slice from the child profile.
      const areaSlice = newElements.find(
        e => e.id === 'Practitioner.telecom:MySlice.extension:Area'
      );
      expect(areaSlice).toBeDefined();
    });

    it('should unfold a slice using the profile on a slice when the sliced element has been unfolded and does not have a profile', () => {
      const telecom = practitioner.elements.find(el => el.id === 'Practitioner.telecom');
      // telecom contains MySlice 0..*
      telecom.sliceIt('value', 'value', false, 'open');
      const telecomSlice = telecom.addSlice('MySlice');
      // telecom[MySlice] only parent-contact-point
      const sliceProfile = new OnlyRule('telecom[MySlice]');
      sliceProfile.types = [{ type: 'parent-contact-point' }];
      telecomSlice.constrainType(sliceProfile, fisher);

      telecom.unfold(fisher);
      const newElements = telecomSlice.unfold(fisher);
      const localSlice = newElements.find(
        e => e.id === 'Practitioner.telecom:MySlice.extension:Local'
      );
      expect(localSlice).toBeDefined();
    });

    it('should unfold a slice using the profile on the sliced element when the slice does not have its own profile', () => {
      const telecom = practitioner.elements.find(el => el.id === 'Practitioner.telecom');
      // telecom contains MySlice 0..*
      telecom.sliceIt('value', 'value', false, 'open');
      const telecomSlice = telecom.addSlice('MySlice');
      // * telecom only parent-contact-point
      const baseElementProfile = new OnlyRule('telecom');
      baseElementProfile.types = [
        {
          type: 'parent-contact-point'
        }
      ];
      telecom.constrainType(baseElementProfile, fisher);

      const newElements = telecomSlice.unfold(fisher);
      const localSlice = newElements.find(
        e => e.id === 'Practitioner.telecom:MySlice.extension:Local'
      );
      expect(localSlice).toBeDefined();
    });

    it('should not throw an error when unfolding a slice and the sliced element is not found', () => {
      const telecom = practitioner.elements.find(e => e.path === 'Practitioner.telecom');
      telecom.slicing = {
        ordered: false,
        rules: 'open',
        discriminator: [{ type: 'value', path: 'system' }]
      };
      const telecomSlice = telecom.addSlice('FooSlice');
      const telecomIndex = practitioner.elements.findIndex(e => e.path === 'Practitioner.telecom');
      practitioner.elements.splice(telecomIndex, 1);
      const newElements = telecomSlice.unfold(fisher);
      expect(newElements).toHaveLength(7);
      expect(newElements[0].id).toBe('Practitioner.telecom:FooSlice.id');
      expect(newElements[1].id).toBe('Practitioner.telecom:FooSlice.extension');
      expect(newElements[2].id).toBe('Practitioner.telecom:FooSlice.system');
      expect(newElements[3].id).toBe('Practitioner.telecom:FooSlice.value');
      expect(newElements[4].id).toBe('Practitioner.telecom:FooSlice.use');
      expect(newElements[5].id).toBe('Practitioner.telecom:FooSlice.rank');
      expect(newElements[6].id).toBe('Practitioner.telecom:FooSlice.period');
    });
  });

  describe('#unfoldContentReferenceProfile', () => {
    const CONTENT_REFERENCE_PROFILE =
      'http://hl7.org/fhir/StructureDefinition/contentReferenceProfile';
    let questionnaireFisher: TestFisher;

    function caretRule(path: string, caretPath: string, value: any): CaretValueRule {
      const rule = new CaretValueRule(path);
      rule.caretPath = caretPath;
      rule.value = value;
      return rule;
    }

    function cardRule(path: string, min: number, max: string): CardRule {
      const rule = new CardRule(path);
      rule.min = min;
      rule.max = max;
      return rule;
    }

    function assignmentRule(path: string, value: any): AssignmentRule {
      const rule = new AssignmentRule(path);
      rule.value = value;
      return rule;
    }

    // * <path> ^slicing.discriminator[0].type = #value
    // * <path> ^slicing.discriminator[0].path = "<discriminatorPath>"
    // * <path> ^slicing.rules = #open
    // * <path> contains <sliceName> 0..* and ...
    function slicingRules(
      path: string,
      discriminatorPath: string,
      ...sliceNames: string[]
    ): (CaretValueRule | ContainsRule | CardRule)[] {
      const containsRule = new ContainsRule(path);
      sliceNames.forEach(name => containsRule.items.push({ name }));
      return [
        caretRule(path, 'slicing.discriminator[0].type', new FshCode('value')),
        caretRule(path, 'slicing.discriminator[0].path', discriminatorPath),
        caretRule(path, 'slicing.rules', new FshCode('open')),
        containsRule,
        ...sliceNames.map(name => cardRule(`${path}[${name}]`, 0, '*'))
      ];
    }

    // The canonical URL of a profile in this test's package, followed by '#' and an element id
    function elementOf(profile: string, elementId = 'Questionnaire.item'): string {
      return `${minimalConfig.canonical}/StructureDefinition/${profile}#${elementId}`;
    }

    // * <path> ^extension[0].url = "http://hl7.org/fhir/StructureDefinition/contentReferenceProfile"
    // * <path> ^extension[0].valueUri = "<reference>"
    function contentReferenceProfileRules(path: string, reference: string): CaretValueRule[] {
      return [
        caretRule(path, 'extension[0].url', CONTENT_REFERENCE_PROFILE),
        caretRule(path, 'extension[0].valueUri', reference)
      ];
    }

    function freshCopy(name: string): StructureDefinition {
      return StructureDefinition.fromJSON(questionnaireFisher.fishForFHIR(name));
    }

    function setReference(element: ElementDefinition, reference: string): void {
      element.extension.find(e => e.url === CONTENT_REFERENCE_PROFILE).valueUri = reference;
    }

    beforeAll(() => {
      const doc = new FSHDocument('fileName');

      // Profile: RecursiveQuestionnaire
      // Parent: Questionnaire
      // * item.item ^extension[0].url = "http://hl7.org/fhir/StructureDefinition/contentReferenceProfile"
      // * item.item ^extension[0].valueUri = "http://hl7.org/fhir/us/minimal/StructureDefinition/RecursiveQuestionnaire#Questionnaire.item"
      // * item.text 1..1
      // * item.readOnly 0..0
      // * item ^slicing.discriminator[0].type = #value
      // * item ^slicing.discriminator[0].path = "type"
      // * item ^slicing.rules = #open
      // * item contains group 0..* and question 0..*
      // * item[group].type = #group
      // * item[question].type = #string
      // * item[question].item 0..0
      const recursive = new Profile('RecursiveQuestionnaire');
      recursive.parent = 'Questionnaire';
      recursive.rules.push(
        ...contentReferenceProfileRules('item.item', elementOf('RecursiveQuestionnaire')),
        cardRule('item.text', 1, '1'),
        cardRule('item.readOnly', 0, '0'),
        ...slicingRules('item', 'type', 'group', 'question'),
        assignmentRule('item[group].type', new FshCode('group')),
        assignmentRule('item[question].type', new FshCode('string')),
        cardRule('item[question].item', 0, '0')
      );
      doc.profiles.set(recursive.name, recursive);

      // Profile: ItemTypes
      // Parent: Questionnaire
      // * item 1..*
      // * item.item ^extension[0].url = "http://hl7.org/fhir/StructureDefinition/contentReferenceProfile"
      // * item.item ^extension[0].valueUri = "http://hl7.org/fhir/us/minimal/StructureDefinition/ItemTypes#Questionnaire.item"
      // * item.type = #group
      // * item.text 1..1
      const itemTypes = new Profile('ItemTypes');
      itemTypes.parent = 'Questionnaire';
      itemTypes.rules.push(
        cardRule('item', 1, '*'),
        ...contentReferenceProfileRules('item.item', elementOf('ItemTypes')),
        assignmentRule('item.type', new FshCode('group')),
        cardRule('item.text', 1, '1')
      );
      doc.profiles.set(itemTypes.name, itemTypes);

      // Profile: UsesItemTypes
      // Parent: Questionnaire
      // * item ^extension[0].url = "http://hl7.org/fhir/StructureDefinition/contentReferenceProfile"
      // * item ^extension[0].valueUri = "http://hl7.org/fhir/us/minimal/StructureDefinition/ItemTypes#Questionnaire.item"
      // * item.text ^short = "Local text"
      // * item.readOnly 0..0
      // * item.item ^extension[0].url = "http://example.org/StructureDefinition/other"
      // * item.item ^extension[0].valueString = "other"
      const usesItemTypes = new Profile('UsesItemTypes');
      usesItemTypes.parent = 'Questionnaire';
      usesItemTypes.rules.push(
        ...contentReferenceProfileRules('item', elementOf('ItemTypes')),
        caretRule('item.text', 'short', 'Local text'),
        cardRule('item.readOnly', 0, '0'),
        caretRule('item.item', 'extension[0].url', 'http://example.org/StructureDefinition/other'),
        caretRule('item.item', 'extension[0].valueString', 'other')
      );
      doc.profiles.set(usesItemTypes.name, usesItemTypes);

      // Profile: SlicedLibrary
      // Parent: Questionnaire
      // * item ^slicing.discriminator[0].type = #value
      // * item ^slicing.discriminator[0].path = "type"
      // * item ^slicing.rules = #open
      // * item contains group 1..1 and plain 0..*
      // * item[group].type = #group
      // * item.text 1..1
      const slicedLibrary = new Profile('SlicedLibrary');
      slicedLibrary.parent = 'Questionnaire';
      slicedLibrary.rules.push(
        ...slicingRules('item', 'type', 'group', 'plain'),
        cardRule('item[group]', 1, '1'),
        assignmentRule('item[group].type', new FshCode('group')),
        cardRule('item.text', 1, '1')
      );
      doc.profiles.set(slicedLibrary.name, slicedLibrary);

      // Profile: ReslicingQuestionnaire
      // Parent: Questionnaire
      // * item ^slicing.discriminator[0].type = #value
      // * item ^slicing.discriminator[0].path = "linkId"
      // * item ^slicing.rules = #open
      // * item contains outer 0..*
      // * item[outer].linkId = "outer"
      // * item[outer] ^extension[0].url = "http://hl7.org/fhir/StructureDefinition/contentReferenceProfile"
      // * item[outer] ^extension[0].valueUri = "http://hl7.org/fhir/us/minimal/StructureDefinition/SlicedLibrary#Questionnaire.item"
      const reslicing = new Profile('ReslicingQuestionnaire');
      reslicing.parent = 'Questionnaire';
      reslicing.rules.push(
        ...slicingRules('item', 'linkId', 'outer'),
        assignmentRule('item[outer].linkId', 'outer'),
        ...contentReferenceProfileRules('item[outer]', elementOf('SlicedLibrary'))
      );
      doc.profiles.set(reslicing.name, reslicing);

      // Profile: InitialLibrary
      // Parent: Questionnaire
      // * item.initial 1..1
      // * item.initial.value[x] only integer
      // * item.initial.valueInteger = 42
      const initialLibrary = new Profile('InitialLibrary');
      initialLibrary.parent = 'Questionnaire';
      const onlyInteger = new OnlyRule('item.initial.value[x]');
      onlyInteger.types = [{ type: 'integer' }];
      initialLibrary.rules.push(
        cardRule('item.initial', 1, '1'),
        onlyInteger,
        assignmentRule('item.initial.valueInteger', 42)
      );
      doc.profiles.set(initialLibrary.name, initialLibrary);

      // Profile: UsesInitialLibrary
      // Parent: Questionnaire
      // * item ^extension[0].url = "http://hl7.org/fhir/StructureDefinition/contentReferenceProfile"
      // * item ^extension[0].valueUri = "http://hl7.org/fhir/us/minimal/StructureDefinition/InitialLibrary#Questionnaire.item"
      const usesInitialLibrary = new Profile('UsesInitialLibrary');
      usesInitialLibrary.parent = 'Questionnaire';
      usesInitialLibrary.rules.push(
        ...contentReferenceProfileRules('item', elementOf('InitialLibrary'))
      );
      doc.profiles.set(usesInitialLibrary.name, usesInitialLibrary);

      const tank = new FSHTank([doc], minimalConfig);
      const pkg = new Package(tank.config);
      questionnaireFisher = new TestFisher(tank, defs, pkg);
      new StructureDefinitionExporter(tank, pkg, questionnaireFisher).export();
    });

    it('should return false and change nothing when the element has no contentReferenceProfile', () => {
      const sd = freshCopy('RecursiveQuestionnaire');
      const count = sd.elements.length;
      expect(
        sd.findElement('Questionnaire.item').unfoldContentReferenceProfile(questionnaireFisher)
      ).toBe(false);
      expect(sd.elements).toHaveLength(count);
    });

    it('should apply the referenced slicing and type and import the referenced children and slices', () => {
      const sd = freshCopy('RecursiveQuestionnaire');
      const nestedItem = sd.findElement('Questionnaire.item.item');
      expect(nestedItem.contentReference).toBe('#Questionnaire.item');
      expect(nestedItem.unfoldContentReferenceProfile(questionnaireFisher)).toBe(true);
      expect(nestedItem.type[0].code).toBe('BackboneElement');
      expect(nestedItem.contentReference).toBeUndefined();
      expect(nestedItem.slicing).toEqual(sd.findElement('Questionnaire.item').slicing);
      expect(sd.findElement('Questionnaire.item.item.text').min).toBe(1);
      expect(sd.findElement('Questionnaire.item.item.readOnly').max).toBe('0');
      expect(sd.findElement('Questionnaire.item.item:group').sliceName).toBe('group');
      expect(sd.findElement('Questionnaire.item.item:group.type').patternCode).toBe('group');
      expect(sd.findElement('Questionnaire.item.item:question.type').patternCode).toBe('string');
      expect(sd.findElement('Questionnaire.item.item:question.item').max).toBe('0');
      expect(new Set(sd.elements.map(e => e.id)).size).toBe(sd.elements.length);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should import slices of the referenced element as reslices without requiring them', () => {
      const sd = freshCopy('ReslicingQuestionnaire');
      const outer = sd.findElement('Questionnaire.item:outer');
      expect(outer.unfoldContentReferenceProfile(questionnaireFisher)).toBe(true);
      const group = sd.findElement('Questionnaire.item:outer/group');
      expect(group.sliceName).toBe('outer/group');
      expect(group.path).toBe('Questionnaire.item');
      expect(group.min).toBe(0);
      expect(group.max).toBe('1');
      expect(sd.findElement('Questionnaire.item:outer/group.type').patternCode).toBe('group');
      expect(sd.findElement('Questionnaire.item:outer.text').min).toBe(1);
      expect(sd.elements.some(e => e.id.includes(':outer:'))).toBe(false);
      expect(outer.getSlices().map(e => e.id)).toEqual([
        'Questionnaire.item:outer/group',
        'Questionnaire.item:outer/plain'
      ]);
      // the reslices belong to the slicing of the sliced element
      expect(outer.slicing).toBeUndefined();
    });

    it('should import the children of a referenced slice that has none of its own', () => {
      const sd = freshCopy('RecursiveQuestionnaire');
      const nestedItem = sd.findElement('Questionnaire.item.item');
      setReference(nestedItem, elementOf('SlicedLibrary', 'Questionnaire.item:plain'));
      expect(nestedItem.unfoldContentReferenceProfile(questionnaireFisher)).toBe(true);
      expect(nestedItem.contentReference).toBeUndefined();
      expect(sd.findElement('Questionnaire.item.item.linkId')).toBeDefined();
      expect(sd.findElement('Questionnaire.item.item.text').min).toBe(1);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should keep an existing contentReference when the imported element has a type but no children', () => {
      const sd = freshCopy('UsesItemTypes');
      const itemTypesJson = questionnaireFisher.fishForFHIR('ItemTypes');
      const importedNested = itemTypesJson.snapshot.element.find(
        (e: any) => e.id === 'Questionnaire.item.item'
      );
      delete importedNested.contentReference;
      importedNested.type = [{ code: 'BackboneElement' }];
      const customFisher = {
        fishForFHIR: (item: string, ...types: any[]) =>
          item === itemTypesJson.url
            ? itemTypesJson
            : questionnaireFisher.fishForFHIR(item, ...types),
        fishForMetadata: questionnaireFisher.fishForMetadata.bind(questionnaireFisher),
        fishForMetadatas: questionnaireFisher.fishForMetadatas.bind(questionnaireFisher)
      };
      sd.findElement('Questionnaire.item').unfoldContentReferenceProfile(customFisher);
      const nested = sd.findElement('Questionnaire.item.item');
      expect(nested.contentReference).toBe('#Questionnaire.item');
      expect(nested.type).toBeUndefined();
    });

    it('should narrow the types of an existing element only when the referenced element allows any of them', () => {
      const narrowed = freshCopy('UsesInitialLibrary');
      narrowed.findElement('Questionnaire.item').unfoldContentReferenceProfile(questionnaireFisher);
      expect(narrowed.findElement('Questionnaire.item.initial').min).toBe(1);
      const narrowedValue = narrowed.findElement('Questionnaire.item.initial.value[x]');
      expect(narrowedValue.type.map(t => t.code)).toEqual(['integer']);
      expect(narrowedValue.fixedInteger ?? narrowedValue.patternInteger).toBe(42);

      const disjoint = freshCopy('UsesInitialLibrary');
      const disjointValue = disjoint.findElement('Questionnaire.item.initial.value[x]');
      disjointValue.type = disjointValue.type.filter(t => t.code === 'string');
      disjoint.findElement('Questionnaire.item').unfoldContentReferenceProfile(questionnaireFisher);
      expect(disjointValue.type.map(t => t.code)).toEqual(['string']);
    });

    it('should merge into existing elements without overwriting local values or applying target cardinality', () => {
      const sd = freshCopy('UsesItemTypes');
      const item = sd.findElement('Questionnaire.item');
      item.unfoldContentReferenceProfile(questionnaireFisher);
      expect(item.min).toBe(0);
      expect(item.max).toBe('*');
      const text = sd.findElement('Questionnaire.item.text');
      expect(text.short).toBe('Local text');
      expect(text.min).toBe(1);
      expect(sd.findElement('Questionnaire.item.type').patternCode).toBe('group');
      expect(sd.findElement('Questionnaire.item.readOnly').max).toBe('0');
      expect(sd.findElement('Questionnaire.item.item').extension).toEqual([
        { url: 'http://example.org/StructureDefinition/other', valueString: 'other' },
        { url: CONTENT_REFERENCE_PROFILE, valueUri: elementOf('ItemTypes') }
      ]);
    });

    it('should not add an assigned value to an existing element that has one', () => {
      const sd = freshCopy('UsesItemTypes');
      const type = sd.findElement('Questionnaire.item.type');
      type.fixedCode = 'display';
      sd.findElement('Questionnaire.item').unfoldContentReferenceProfile(questionnaireFisher);
      expect(type.fixedCode).toBe('display');
      expect(type.patternCode).toBeUndefined();
    });

    it('should import content only once per element', () => {
      const sd = freshCopy('RecursiveQuestionnaire');
      const nestedItem = sd.findElement('Questionnaire.item.item');
      expect(nestedItem.unfoldContentReferenceProfile(questionnaireFisher)).toBe(true);
      const count = sd.elements.length;
      expect(nestedItem.unfoldContentReferenceProfile(questionnaireFisher)).toBe(false);
      expect(sd.elements).toHaveLength(count);
    });

    it('should import content again for a clone of the element', () => {
      const sd = freshCopy('RecursiveQuestionnaire');
      const nestedItem = sd.findElement('Questionnaire.item.item');
      nestedItem.unfoldContentReferenceProfile(questionnaireFisher);
      const count = sd.elements.length;
      expect(nestedItem.clone().unfoldContentReferenceProfile(questionnaireFisher)).toBe(true);
      expect(sd.elements).toHaveLength(count);
    });

    it('should leave a reference alone that an element above already applied, unless it is asked for', () => {
      const sd = freshCopy('RecursiveQuestionnaire');
      sd.findElement('Questionnaire.item.item').unfoldContentReferenceProfile(questionnaireFisher);
      const deeperItem = sd.findElement('Questionnaire.item.item.item');
      const count = sd.elements.length;
      expect(deeperItem.unfoldContentReferenceProfile(questionnaireFisher, undefined, false)).toBe(
        false
      );
      expect(sd.elements).toHaveLength(count);
      expect(deeperItem.unfoldContentReferenceProfile(questionnaireFisher)).toBe(true);
      expect(sd.findElement('Questionnaire.item.item.item.text').min).toBe(1);
    });

    it.each([
      [
        'http://example.org/StructureDefinition/Missing#Questionnaire.item',
        /Cannot resolve contentReferenceProfile on Questionnaire\.item\.item: http:\/\/example\.org\/StructureDefinition\/Missing was not found\./
      ],
      [
        elementOf('RecursiveQuestionnaire', 'Questionnaire.missing'),
        /Cannot resolve contentReferenceProfile on Questionnaire\.item\.item: .*\/RecursiveQuestionnaire has no element Questionnaire\.missing\./
      ],
      [
        'http://example.org/StructureDefinition/Missing',
        /Invalid contentReferenceProfile on Questionnaire\.item\.item: http:\/\/example\.org\/StructureDefinition\/Missing\. The value must be the canonical URL of a profile followed by '#' and an element id\./
      ],
      [
        // as in the validator, a fragment is not resolved against the element's own profile
        '#Questionnaire.item',
        /Invalid contentReferenceProfile on Questionnaire\.item\.item: #Questionnaire\.item\. The value must be/
      ],
      [
        elementOf('RecursiveQuestionnaire', ''),
        /Invalid contentReferenceProfile on Questionnaire\.item\.item: .*\/RecursiveQuestionnaire#\. The value must be/
      ],
      [
        // the extension has another value[x], or none
        undefined,
        /Invalid contentReferenceProfile on Questionnaire\.item\.item: no valueUri\. The value must be/
      ]
    ])('should log an error once and import nothing for the reference %s', (reference, message) => {
      const sd = freshCopy('RecursiveQuestionnaire');
      const nestedItem = sd.findElement('Questionnaire.item.item');
      setReference(nestedItem, reference);
      const count = sd.elements.length;
      expect(nestedItem.unfoldContentReferenceProfile(questionnaireFisher)).toBe(false);
      expect(nestedItem.unfoldContentReferenceProfile(questionnaireFisher)).toBe(false);
      expect(sd.elements).toHaveLength(count);
      expect(nestedItem.contentReference).toBe('#Questionnaire.item');
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(message);
    });
  });

  describe('#removeUninheritedExtensions', () => {
    it('should remove uninherited extensions from an element', () => {
      const specialCodeableConcept = fisher.fishForStructureDefinition('SpecialCodeableConcept');
      const text = specialCodeableConcept.elements
        ?.find(el => el.id === 'CodeableConcept.text')
        .clone();
      expect(text?.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-translatable',
          valueBoolean: true
        },
        {
          url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-standards-status',
          valueCode: 'draft'
        },
        {
          url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-question',
          valueString: 'What does the code mean?'
        }
      ]);
      text.removeUninheritedExtensions();
      // The following extension should be stripped out as uninherited extension:
      // { url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-standards-status', valueCode: 'draft' },
      //
      // BUT the following extensions should remain:
      expect(text?.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-translatable',
          valueBoolean: true
        },
        {
          url: 'http://hl7.org/fhir/StructureDefinition/elementdefinition-question',
          valueString: 'What does the code mean?'
        }
      ]);
    });
  });

  describe('#clone', () => {
    it('should clone an element so that changes in the clone are not reflected in the original', () => {
      const clone = valueX.clone(false);
      expect(clone).toEqual(valueX); // value-based equality (not sameness)
      clone.definition = 'I am a clone';
      expect(clone).not.toEqual(valueX);
    });

    it('should keep the same structdef reference', () => {
      const clone = valueX.clone();
      expect(clone.structDef).toBe(valueX.structDef);
    });

    it('should clear original by default', () => {
      valueX.captureOriginal();
      const clone = valueX.clone();
      // Best way to check state of original is by checking hasDiff
      expect(valueX.hasDiff()).toBeFalsy();
      expect(clone.hasDiff()).toBeTruthy();
    });
  });

  describe('#ElementDefinitionType get code', () => {
    it('should return valueUrl value when extension of fhir-type (R4)', () => {
      const code = valueId.type[0].code;
      const trueCodeValue = valueId.type[0].getActualCode();
      expect(code).toEqual('string');
      expect(trueCodeValue).toEqual('http://hl7.org/fhirpath/System.String');
    });

    it('should return valueUri value when extension of fhir-type (R5)', () => {
      // Create an R5 representation of the valueId (using valueUri instead of valueUrl)
      const jsonValueIdR5 = cloneDeep(jsonValueId);
      delete jsonValueIdR5.type[0].extension[0].valueUrl;
      jsonValueIdR5.type[0].extension[0].valueUri = 'string';
      const valueIdR5 = ElementDefinition.fromJSON(jsonValueIdR5);

      const code = valueIdR5.type[0].code;
      const trueCodeValue = valueIdR5.type[0].getActualCode();
      expect(code).toEqual('string');
      expect(trueCodeValue).toEqual('http://hl7.org/fhirpath/System.String');
    });

    it('should return code value when extension is not of fhir-type', () => {
      const code = valueX.type[0].code;
      expect(code).toEqual('Quantity');
    });
  });

  describe('#validate', () => {
    it('should be valid when an element has a slicing.rules set to a valid value', () => {
      const clone = valueX.clone(false);
      clone.slicing = { rules: 'open' };
      expect(clone.validate()).toHaveLength(0);
    });

    it('should be invalid when an element has no slicing.rules', () => {
      const clone = valueX.clone(false);
      clone.slicing = { rules: null };
      const validationErrors = clone.validate();
      expect(validationErrors).toHaveLength(1);
      expect(validationErrors[0].message).toMatch(/slicing.rules: Missing required value/);
    });

    it('should be invalid when an element has slicing.rules set to an invalid value', () => {
      const clone = valueX.clone(false);
      clone.slicing = { rules: 'foo' };
      const validationErrors = clone.validate();
      expect(validationErrors).toHaveLength(1);
      expect(validationErrors[0].message).toMatch(
        /slicing.rules: Invalid value: #foo. Value must be selected from one of the following: #closed, #open, #openAtEnd/
      );
    });

    it('should be valid when an element has a valid slicing.discriminator', () => {
      const clone = valueX.clone(false);
      clone.slicing = { rules: 'open', discriminator: [{ path: 'test', type: 'value' }] };
      const validationErrors = clone.validate();
      expect(validationErrors).toHaveLength(0);
    });

    it('should be invalid when an element is missing slicing.discriminator.type', () => {
      const clone = valueX.clone(false);
      clone.slicing = { rules: 'open', discriminator: [{ path: 'test', type: undefined }] };
      const validationErrors = clone.validate();
      expect(validationErrors).toHaveLength(1);
      expect(validationErrors[0].message).toMatch(
        /slicing.discriminator\[0\].type: Missing required value/
      );
    });

    it('should be invalid when an element is missing slicing.discriminator.path', () => {
      const clone = valueX.clone(false);
      clone.slicing = { rules: 'open', discriminator: [{ path: undefined, type: 'value' }] };
      const validationErrors = clone.validate();
      expect(validationErrors).toHaveLength(1);
      expect(validationErrors[0].message).toMatch(
        /slicing.discriminator\[0\].path: Missing required value/
      );
    });

    it('should be invalid when an element has slicing.discriminator.type set to an invalid value', () => {
      const clone = valueX.clone(false);
      clone.slicing = { rules: 'open', discriminator: [{ path: 'test', type: 'foo' }] };
      const validationErrors = clone.validate();
      expect(validationErrors).toHaveLength(1);
      expect(validationErrors[0].message).toMatch(
        /slicing.discriminator\[0\].type: Invalid value: #foo. Value must be selected from one of the following: #value, #exists, #pattern, #type, #profile/
      );
    });

    it('should be invalid when an element has a position discriminator, ordered is true, and the FHIR version is older than R5', () => {
      const clone = valueX.clone(false);
      clone.slicing = {
        rules: 'open',
        ordered: true,
        discriminator: [{ path: '$this', type: 'position' }]
      };
      const validationErrors = clone.validate();
      expect(validationErrors).toHaveLength(1);
      expect(validationErrors[0].message).toMatch(
        /slicing.discriminator\[0\].type: Invalid value: #position. Value must be selected from one of the following: #value, #exists, #pattern, #type, #profile/
      );
    });
  });
});

describe('ElementDefinition R5', () => {
  let defs: FHIRDefinitions;
  let jsonObservation: any;
  let jsonValueX: any;
  let observation: StructureDefinition;
  let valueX: ElementDefinition;
  let fisher: TestFisher;

  beforeAll(async () => {
    defs = await getTestFHIRDefinitions(false, testDefsPath('r5-definitions'));
    fisher = new TestFisher().withFHIR(defs);
    // resolve observation once to ensure it is present in defs
    observation = fisher.fishForStructureDefinition('Observation');
    jsonObservation = defs.fishForFHIR('Observation', Type.Resource);
    jsonValueX = jsonObservation.snapshot.element[21];
  });

  beforeEach(() => {
    observation = StructureDefinition.fromJSON(jsonObservation);
    valueX = ElementDefinition.fromJSON(jsonValueX);
    valueX.structDef = observation;
  });

  it('should be valid when an element has a position discriminator, ordered is true, and the FHIR version is R5 is newer', () => {
    const clone = valueX.clone(false);
    clone.slicing = {
      rules: 'open',
      ordered: true,
      discriminator: [{ path: '$this', type: 'position' }]
    };
    const validationErrors = clone.validate();
    expect(validationErrors).toHaveLength(0);
  });

  it('should be invalid when an element has a position discriminator, ordered is not true, and the FHIR version is R5 or newer', () => {
    const clone = valueX.clone(false);
    clone.structDef.fhirVersion = '5.0.0';
    clone.slicing = {
      rules: 'open',
      discriminator: [{ path: '$this', type: 'position' }]
    };
    const validationErrors = clone.validate();
    expect(validationErrors).toHaveLength(1);
    expect(validationErrors[0].message).toMatch(
      /slicing\.ordered: Slicing ordering must be true when a position discriminator is used/
    );
  });
});
