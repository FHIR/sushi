import { cloneDeep } from 'lodash';
import { CodeSystemExporter, Package } from '../../src/export';
import { FSHDocument, FSHTank } from '../../src/import';
import { FshCodeSystem, FshCode, RuleSet, Instance } from '../../src/fshtypes';
import { CaretValueRule, InsertRule, AssignmentRule, ConceptRule } from '../../src/fshtypes/rules';
import { FHIRDefinitions } from '../../src/fhirdefs';
import { getTestFHIRDefinitions, testDefsPath, TestFisher } from '../testhelpers';
import { loggerSpy } from '../testhelpers';
import { getUrlFromFshDefinition } from '../../src/fhirtypes/common';
import { minimalConfig } from '../utils/minimalConfig';

describe('CodeSystemExporter', () => {
  let defs: FHIRDefinitions;
  let doc: FSHDocument;
  let pkg: Package;
  let exporter: CodeSystemExporter;
  let fisher: TestFisher;

  beforeAll(async () => {
    defs = await getTestFHIRDefinitions(true, testDefsPath('r4-definitions'));
  });

  beforeEach(() => {
    doc = new FSHDocument('fileName');
    const input = new FSHTank([doc], minimalConfig);
    pkg = new Package(input.config);
    fisher = new TestFisher(input, defs, pkg);
    exporter = new CodeSystemExporter(input, pkg, fisher);
    loggerSpy.reset();
  });

  it('should export a code system within its own version scope', () => {
    const spy = jest.spyOn(fisher, 'inVersionScopeOf');
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    doc.codeSystems.set(codeSystem.name, codeSystem);
    exporter.export();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'MyCodeSystem',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/MyCodeSystem'
    });
  });

  it('should output empty results with empty input', () => {
    const exported = exporter.export().codeSystems;
    expect(exported).toEqual([]);
  });

  it('should export a single code system', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      name: 'MyCodeSystem',
      id: 'MyCodeSystem',
      status: 'draft',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/MyCodeSystem'
    });
  });

  it('should add source info for the exported code system to the package', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem')
      .withFile('Codes.fsh')
      .withLocation([2, 5, 29, 33]);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(pkg.fshMap.get('CodeSystem-MyCodeSystem.json')).toEqual({
      file: 'Codes.fsh',
      location: {
        startLine: 2,
        startColumn: 5,
        endLine: 29,
        endColumn: 33
      },
      fshName: 'MyCodeSystem',
      fshType: 'CodeSystem'
    });
  });

  it('should export a code system with additional metadata', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    codeSystem.id = 'CodeSystem1';
    codeSystem.title = 'My Fancy Code System';
    codeSystem.description = 'Lots of important details about my fancy code system';
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      name: 'MyCodeSystem',
      id: 'CodeSystem1',
      status: 'draft',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CodeSystem1',
      title: 'My Fancy Code System',
      description: 'Lots of important details about my fancy code system'
    });
  });

  it('should export a code system with status and version in FSHOnly mode', () => {
    // Create a FSHOnly config with a status and version
    const fshOnlyConfig = cloneDeep(minimalConfig);
    fshOnlyConfig.FSHOnly = true;
    fshOnlyConfig.version = '0.1.0';
    fshOnlyConfig.status = 'active';
    const input = new FSHTank([doc], fshOnlyConfig);
    pkg = new Package(input.config);
    const fisher = new TestFisher(input, defs, pkg);
    exporter = new CodeSystemExporter(input, pkg, fisher);

    const codeSystem = new FshCodeSystem('MyCodeSystem');
    codeSystem.id = 'CodeSystem1';
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      name: 'MyCodeSystem',
      id: 'CodeSystem1',
      status: 'active',
      version: '0.1.0',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CodeSystem1'
    });
  });

  it('should export each code system once, even if export is called more than once', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    const exportedAgain = exporter.export().codeSystems;
    expect(exportedAgain.length).toBe(1);
  });

  it('should export a code system with a concept with only a code', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    const myCode = new ConceptRule('myCode');
    const anotherCode = new ConceptRule('anotherCode');
    codeSystem.rules = [myCode, anotherCode];
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      name: 'MyCodeSystem',
      id: 'MyCodeSystem',
      status: 'draft',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/MyCodeSystem',
      count: 2,
      concept: [{ code: 'myCode' }, { code: 'anotherCode' }]
    });
  });

  it('should export a code system with a concept with a code, display, and definition', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    const myCode = new ConceptRule('myCode', 'My code', 'This is the formal definition of my code');
    const anotherCode = new ConceptRule(
      'anotherCode',
      'A second code',
      'More details about this code'
    );
    codeSystem.rules = [myCode, anotherCode];
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      name: 'MyCodeSystem',
      id: 'MyCodeSystem',
      status: 'draft',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/MyCodeSystem',
      count: 2,
      concept: [
        {
          code: 'myCode',
          display: 'My code',
          definition: 'This is the formal definition of my code'
        },
        {
          code: 'anotherCode',
          display: 'A second code',
          definition: 'More details about this code'
        }
      ]
    });
  });

  it('should export a code system with hierarchical codes', () => {
    // The concept hierarchy looks like this:
    // topCode
    //   middleCode
    //     bottomCode
    //   otherMiddle
    // unrelatedCode
    const codeSystem = new FshCodeSystem('HierarchicalCodeSystem');
    const topCode = new ConceptRule('topCode', 'Top Code', 'This is at the top of the hierarchy.');
    const middleCode = new ConceptRule(
      'middleCode',
      'Middle Code',
      'This is in the middle of the hierarchy.'
    );
    middleCode.hierarchy = ['topCode'];
    const bottomCode = new ConceptRule(
      'bottomCode',
      'Bottom Code',
      'This is at the bottom of the hierarchy.'
    );
    bottomCode.hierarchy = ['topCode', 'middleCode'];
    const otherMiddle = new ConceptRule(
      'otherMiddle',
      'Other Middle',
      'This is another middle code.'
    );
    otherMiddle.hierarchy = ['topCode'];
    const unrelatedCode = new ConceptRule(
      'unrelatedCode',
      'Unrelated Code',
      'This is not related to the hierarchy.'
    );
    codeSystem.rules.push(topCode, middleCode, bottomCode, otherMiddle, unrelatedCode);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      name: 'HierarchicalCodeSystem',
      id: 'HierarchicalCodeSystem',
      status: 'draft',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/HierarchicalCodeSystem',
      count: 5,
      concept: [
        {
          code: 'topCode',
          display: 'Top Code',
          definition: 'This is at the top of the hierarchy.',
          concept: [
            {
              code: 'middleCode',
              display: 'Middle Code',
              definition: 'This is in the middle of the hierarchy.',
              concept: [
                {
                  code: 'bottomCode',
                  display: 'Bottom Code',
                  definition: 'This is at the bottom of the hierarchy.'
                }
              ]
            },
            {
              code: 'otherMiddle',
              display: 'Other Middle',
              definition: 'This is another middle code.'
            }
          ]
        },
        {
          code: 'unrelatedCode',
          display: 'Unrelated Code',
          definition: 'This is not related to the hierarchy.'
        }
      ]
    });
  });

  it('should log an error when encountering a duplicate code', () => {
    // CodeSystem: Zoo
    // * #goat "A goat"
    // * #goat "Another goat?"
    const codeSystem = new FshCodeSystem('Zoo');
    const goatCode = new ConceptRule('goat', 'A goat');
    const anotherGoat = new ConceptRule('goat', 'Another goat?')
      .withFile('Zoo.fsh')
      .withLocation([3, 0, 3, 23]);
    codeSystem.rules.push(goatCode, anotherGoat);

    const exported = exporter.exportCodeSystem(codeSystem);
    expect(exported.concept[0].code).toBe('goat');
    expect(exported.concept[0].display).toBe('A goat');
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /CodeSystem Zoo already contains code goat.*File: Zoo\.fsh.*Line: 3\D*/s
    );
  });

  it('should not log an error when encountering a duplicate code if the new code has no display or definition', () => {
    // CodeSystem: Zoo
    // * #goat "A goat"
    // * #goat
    const codeSystem = new FshCodeSystem('Zoo');
    const goatCode = new ConceptRule('goat', 'A goat');
    const anotherGoat = new ConceptRule('goat');
    codeSystem.rules.push(goatCode, anotherGoat);

    const exported = exporter.exportCodeSystem(codeSystem);
    expect(exported.concept).toHaveLength(1);
    expect(exported.concept[0].code).toBe('goat');
    expect(exported.concept[0].display).toBe('A goat');
    expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
  });

  it('should log an error when encountering a code with an incorrectly defined hierarchy', () => {
    // CodeSystem: Zoo
    // * #bear "Bear" "A member of family Ursidae."
    // * #bear #sunbear #ursula "Ursula the sun bear"
    const codeSystem = new FshCodeSystem('Zoo');
    const bearCode = new ConceptRule('bear', 'Bear', 'A member of family Ursidae.');
    const ursulaCode = new ConceptRule('ursula', 'Ursula the sun bear')
      .withFile('Zoo.fsh')
      .withLocation([3, 0, 3, 46]);
    ursulaCode.hierarchy = ['bear', 'sunbear'];
    codeSystem.rules.push(bearCode, ursulaCode);

    const exported = exporter.exportCodeSystem(codeSystem);
    expect(exported.concept[0].code).toBe('bear');
    expect(exported.concept[0].display).toBe('Bear');
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /Could not find sunbear in concept hierarchy to use as ancestor of ursula.*File: Zoo\.fsh.*Line: 3\D*/s
    );
  });

  it('should warn when title and/or description is an empty string', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    codeSystem.title = '';
    codeSystem.description = '';
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);

    expect(loggerSpy.getAllMessages('warn').length).toBe(2);
    expect(loggerSpy.getFirstMessage('warn')).toMatch(
      'Code system MyCodeSystem has a title field that should not be empty.'
    );
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      'Code system MyCodeSystem has a description field that should not be empty.'
    );
  });

  it('should log a message when the code system has an invalid id', () => {
    const codeSystem = new FshCodeSystem('StrangeSystem')
      .withFile('Strange.fsh')
      .withLocation([2, 4, 6, 23]);
    codeSystem.id = 'Is this allowed?';
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].id).toBe('Is this allowed?');
    expect(loggerSpy.getLastMessage('error')).toMatch(/does not represent a valid FHIR id/s);
    expect(loggerSpy.getLastMessage('error')).toMatch(/File: Strange\.fsh.*Line: 2 - 6\D*/s);
  });

  it('should not log a message when the code system overrides an invalid id with a Caret Rule', () => {
    const codeSystem = new FshCodeSystem('StrangeSystem')
      .withFile('Strange.fsh')
      .withLocation([2, 4, 6, 23]);
    codeSystem.id = 'Is this allowed?';
    const idRule = new CaretValueRule('');
    idRule.caretPath = 'id';
    idRule.value = 'this-is-allowed';
    codeSystem.rules.push(idRule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].id).toBe('this-is-allowed');
    expect(loggerSpy.getAllLogs('warn')).toHaveLength(0);
  });

  it('should log a message when the code system overrides an invalid id with an invalid Caret Rule', () => {
    const codeSystem = new FshCodeSystem('StrangeSystem')
      .withFile('Strange.fsh')
      .withLocation([2, 4, 6, 23]);
    codeSystem.id = 'Is this allowed?';
    const idRule = new CaretValueRule('').withFile('Strange.fsh').withLocation([4, 4, 4, 4]);
    idRule.caretPath = 'id';
    idRule.value = 'No this is not allowed';
    codeSystem.rules.push(idRule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].id).toBe('No this is not allowed');
    expect(loggerSpy.getMessageAtIndex(-2, 'error')).toMatch(/does not represent a valid FHIR id/s);
    expect(loggerSpy.getMessageAtIndex(-2, 'error')).toMatch(/File: Strange\.fsh.*Line: 4\D*/s);
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /Value does not match element type: id.*File: Strange\.fsh.*Line: 4\D*/s
    );
  });

  it('should log a message when the code system overrides a valid id with an invalid Caret Rule', () => {
    const codeSystem = new FshCodeSystem('StrangeSystem')
      .withFile('Strange.fsh')
      .withLocation([2, 4, 6, 23]);
    codeSystem.id = 'this-is-allowed';
    const idRule = new CaretValueRule('').withFile('Strange.fsh').withLocation([4, 4, 4, 4]);
    idRule.caretPath = 'id';
    idRule.value = 'This is not allowed';
    codeSystem.rules.push(idRule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].id).toBe('This is not allowed');
    expect(loggerSpy.getMessageAtIndex(-2, 'error')).toMatch(/does not represent a valid FHIR id/s);
    expect(loggerSpy.getMessageAtIndex(-2, 'error')).toMatch(/File: Strange\.fsh.*Line: 4\D*/s);
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /Value does not match element type: id.*File: Strange\.fsh.*Line: 4\D*/s
    );
  });

  it('should log a message when the code system has an invalid name', () => {
    const codeSystem = new FshCodeSystem('Strange.Code.System')
      .withFile('Strange.fsh')
      .withLocation([3, 4, 8, 24]);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].name).toBe('Strange.Code.System');
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      /may not be suitable for machine processing applications such as code generation/s
    );
    expect(loggerSpy.getLastMessage('warn')).toMatch(/File: Strange\.fsh.*Line: 3 - 8\D*/s);
  });

  it('should not log a message when the code system overrides an invalid name with a Caret Rule', () => {
    const codeSystem = new FshCodeSystem('Strange.Code.System')
      .withFile('Strange.fsh')
      .withLocation([3, 4, 8, 24]);
    const nameRule = new CaretValueRule('');
    nameRule.caretPath = 'name';
    nameRule.value = 'StrangeCodeSystem';
    codeSystem.rules.push(nameRule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].name).toBe('StrangeCodeSystem');
    expect(loggerSpy.getAllLogs('warn')).toHaveLength(0);
  });

  it('should log a message when the code system overrides an invalid name with an invalid Caret Rule', () => {
    const codeSystem = new FshCodeSystem('Strange.Code.System')
      .withFile('Strange.fsh')
      .withLocation([3, 4, 8, 24]);
    const nameRule = new CaretValueRule('').withFile('Strange.fsh').withLocation([4, 4, 4, 4]);
    nameRule.caretPath = 'name';
    nameRule.value = 'Strange.Code.System';
    codeSystem.rules.push(nameRule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      /may not be suitable for machine processing applications such as code generation/s
    );
    expect(loggerSpy.getLastMessage('warn')).toMatch(/File: Strange\.fsh.*Line: 4\D*/s);
  });

  it('should log a message when the code system overrides a valid name with an invalid Caret Rule', () => {
    const codeSystem = new FshCodeSystem('StrangeCodeSystem')
      .withFile('Strange.fsh')
      .withLocation([3, 4, 8, 24]);
    const nameRule = new CaretValueRule('').withFile('Strange.fsh').withLocation([4, 4, 4, 4]);
    nameRule.caretPath = 'name';
    nameRule.value = 'Strange.Code.System';
    codeSystem.rules.push(nameRule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      /may not be suitable for machine processing applications such as code generation/s
    );
    expect(loggerSpy.getLastMessage('warn')).toMatch(/File: Strange\.fsh.*Line: 4\D*/s);
  });

  it('should sanitize the id and log a message when a valid name is used to make an invalid id', () => {
    const codeSystem = new FshCodeSystem('Not_good_id')
      .withFile('Wrong.fsh')
      .withLocation([2, 8, 5, 18]);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported[0].name).toBe('Not_good_id');
    expect(exported[0].id).toBe('Not-good-id');
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      /The string "Not_good_id" represents a valid FHIR name but not a valid FHIR id.*The id will be exported as "Not-good-id"/s
    );
    expect(loggerSpy.getLastMessage('warn')).toMatch(/File: Wrong\.fsh.*Line: 2 - 5\D*/s);
  });

  it('should sanitize the id and log a message when a long valid name is used to make an invalid id', () => {
    let longId = 'Toolong';
    while (longId.length < 65) longId += 'longer';
    const codeSystem = new FshCodeSystem(longId).withFile('Wrong.fsh').withLocation([2, 8, 5, 18]);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    const expectedId = longId.slice(0, 64);
    expect(exported[0].name).toBe(longId);
    expect(exported[0].id).toBe(expectedId);
    const warning = new RegExp(
      `The string "${longId}" represents a valid FHIR name but not a valid FHIR id.*The id will be exported as "${expectedId}"`,
      's'
    );
    expect(loggerSpy.getLastMessage('warn')).toMatch(warning);
    expect(loggerSpy.getLastMessage('warn')).toMatch(/File: Wrong\.fsh.*Line: 2 - 5\D*/s);
  });
  it('should log an error when multiple code systems have the same id', () => {
    const firstCodeSystem = new FshCodeSystem('FirstCodeSystem')
      .withFile('CodeSystems.fsh')
      .withLocation([2, 8, 6, 15]);
    firstCodeSystem.id = 'my-code-system';
    const secondCodeSystem = new FshCodeSystem('SecondCodeSystem')
      .withFile('CodeSystems.fsh')
      .withLocation([8, 8, 15, 19]);
    secondCodeSystem.id = 'my-code-system';
    doc.codeSystems.set(firstCodeSystem.name, firstCodeSystem);
    doc.codeSystems.set(secondCodeSystem.name, secondCodeSystem);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(2);
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /Multiple code systems with id my-code-system/s
    );
    expect(loggerSpy.getLastMessage('error')).toMatch(/File: CodeSystems\.fsh.*Line: 8 - 15\D*/s);
  });

  // CaretValueRules
  it('should apply a CaretValueRule', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const rule = new CaretValueRule('');
    rule.caretPath = 'publisher';
    rule.value = 'carat';
    codeSystem.rules.push(rule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      status: 'draft',
      publisher: 'carat'
    });
  });

  it('should apply a CaretValueRule on a top-level concept', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const someCaret = new CaretValueRule('');
    someCaret.pathArray = ['#someCode'];
    someCaret.caretPath = 'designation[0].value';
    someCaret.value = 'Designated value';
    codeSystem.rules.push(someCode, someCaret);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          designation: [
            {
              value: 'Designated value'
            }
          ]
        }
      ]
    });
  });

  it('should apply a CaretValueRule on a concept within a hierarchy', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const otherCode = new ConceptRule('otherCode', 'Other Code');
    otherCode.hierarchy = ['someCode'];
    const someCaret = new CaretValueRule('');
    someCaret.pathArray = ['#someCode', '#otherCode'];
    someCaret.caretPath = 'designation[0].value';
    someCaret.value = 'Other designated value';
    codeSystem.rules.push(someCode, otherCode, someCaret);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 2,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          concept: [
            {
              code: 'otherCode',
              display: 'Other Code',
              designation: [
                {
                  value: 'Other designated value'
                }
              ]
            }
          ]
        }
      ]
    });
  });

  it('should apply CaretValueRules on concepts that are not the first in their list', () => {
    // * #a
    // * #b
    // * #c
    // * #b #b1
    // * #b #b2
    // * #b #b2 #b2x
    // * #c ^designation[0].value = "on c"
    // * #b #b2 ^designation[0].value = "on b2"
    // * #b #b2 #b2x ^designation[0].value = "on b2x"
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const a = new ConceptRule('a');
    const b = new ConceptRule('b');
    const c = new ConceptRule('c');
    const b1 = new ConceptRule('b1');
    b1.hierarchy = ['b'];
    const b2 = new ConceptRule('b2');
    b2.hierarchy = ['b'];
    const b2x = new ConceptRule('b2x');
    b2x.hierarchy = ['b', 'b2'];
    const caretRules = [
      { pathArray: ['#c'], value: 'on c' },
      { pathArray: ['#b', '#b2'], value: 'on b2' },
      { pathArray: ['#b', '#b2', '#b2x'], value: 'on b2x' }
    ].map(({ pathArray, value }) => {
      const rule = new CaretValueRule('');
      rule.pathArray = pathArray;
      rule.caretPath = 'designation[0].value';
      rule.value = value;
      return rule;
    });
    codeSystem.rules.push(a, b, c, b1, b2, b2x, ...caretRules);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].concept).toEqual([
      { code: 'a' },
      {
        code: 'b',
        concept: [
          { code: 'b1' },
          {
            code: 'b2',
            designation: [{ value: 'on b2' }],
            concept: [{ code: 'b2x', designation: [{ value: 'on b2x' }] }]
          }
        ]
      },
      { code: 'c', designation: [{ value: 'on c' }] }
    ]);
    expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
  });

  it('should apply a CaretValueRule on a concept that assigns an Instance', () => {
    // CodeSystem: CaretCodeSystem
    // * #someCode "Some Code"
    // * #someCode ^property[0].code = #standard
    // * #someCode ^property[0].valueCoding = AnInlineCoding
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const propertyCode = new CaretValueRule('');
    propertyCode.pathArray = ['#someCode'];
    propertyCode.caretPath = 'property[0].code';
    propertyCode.value = new FshCode('standard');
    const propertyValue = new CaretValueRule('');
    propertyValue.pathArray = ['#someCode'];
    propertyValue.caretPath = 'property[0].valueCoding';
    propertyValue.value = 'AnInlineCoding';
    propertyValue.isInstance = true;
    codeSystem.rules.push(someCode, propertyCode, propertyValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    // Instance: AnInlineCoding
    // InstanceOf: Coding
    // Usage: #inline
    // system = "http://example.org/system"
    const assignedInstance = new Instance('AnInlineCoding');
    assignedInstance.instanceOf = 'Coding';
    assignedInstance.usage = 'Inline';
    const assignedSystem = new AssignmentRule('system');
    assignedSystem.value = 'http://example.org/system';
    assignedInstance.rules.push(assignedSystem);
    doc.instances.set(assignedInstance.name, assignedInstance);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          property: [
            {
              code: 'standard',
              valueCoding: {
                system: 'http://example.org/system'
              }
            }
          ]
        }
      ]
    });
  });

  it('should apply a CaretValueRule on a concept that assigns an Instance with a numeric id', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const propertyCode = new CaretValueRule('');
    propertyCode.pathArray = ['#someCode'];
    propertyCode.caretPath = 'property[0].code';
    propertyCode.value = new FshCode('standard');
    const propertyValue = new CaretValueRule('');
    propertyValue.pathArray = ['#someCode'];
    propertyValue.caretPath = 'property[0].valueCoding';
    propertyValue.value = 790;
    propertyValue.rawValue = '79e1';
    codeSystem.rules.push(someCode, propertyCode, propertyValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const assignedInstance = new Instance('79e1');
    assignedInstance.instanceOf = 'Coding';
    assignedInstance.usage = 'Inline';
    const assignedSystem = new AssignmentRule('system');
    assignedSystem.value = 'http://example.org/system';
    assignedInstance.rules.push(assignedSystem);
    doc.instances.set(assignedInstance.name, assignedInstance);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          property: [
            {
              code: 'standard',
              valueCoding: {
                system: 'http://example.org/system'
              }
            }
          ]
        }
      ]
    });
  });

  it('should apply a CaretValueRule on a concept that assigns an Instance with an id that resembles a boolean', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const propertyCode = new CaretValueRule('');
    propertyCode.pathArray = ['#someCode'];
    propertyCode.caretPath = 'property[0].code';
    propertyCode.value = new FshCode('standard');
    const propertyValue = new CaretValueRule('');
    propertyValue.pathArray = ['#someCode'];
    propertyValue.caretPath = 'property[0].valueCoding';
    propertyValue.value = false;
    propertyValue.rawValue = 'false';
    codeSystem.rules.push(someCode, propertyCode, propertyValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const assignedInstance = new Instance('false');
    assignedInstance.instanceOf = 'Coding';
    assignedInstance.usage = 'Inline';
    const assignedSystem = new AssignmentRule('system');
    assignedSystem.value = 'http://example.org/system';
    assignedInstance.rules.push(assignedSystem);
    doc.instances.set(assignedInstance.name, assignedInstance);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          property: [
            {
              code: 'standard',
              valueCoding: {
                system: 'http://example.org/system'
              }
            }
          ]
        }
      ]
    });
  });

  it('should apply CaretValueRules that create a contained resource', () => {
    // CodeSystem: CaretCodeSystem
    // * #someCode "Some Code"
    // * ^contained.resourceType = "Observation"
    // * ^contained.id = "my-observation"
    // * ^contained.status = #draft
    // * ^contained.code = #123
    // * ^contained.valueString = "contained observation"
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const containedResourceType = new CaretValueRule('');
    containedResourceType.caretPath = 'contained.resourceType';
    containedResourceType.value = 'Observation';
    const containedId = new CaretValueRule('');
    containedId.caretPath = 'contained.id';
    containedId.value = 'my-observation';
    const containedStatus = new CaretValueRule('');
    containedStatus.caretPath = 'contained.status';
    containedStatus.value = new FshCode('draft');
    const containedCode = new CaretValueRule('');
    containedCode.caretPath = 'contained.code';
    containedCode.value = new FshCode('123');
    const containedValue = new CaretValueRule('');
    containedValue.caretPath = 'contained.valueString';
    containedValue.value = 'contained observation';
    codeSystem.rules.push(
      someCode,
      containedResourceType,
      containedId,
      containedStatus,
      containedCode,
      containedValue
    );
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      contained: [
        {
          resourceType: 'Observation',
          id: 'my-observation',
          status: 'draft',
          code: {
            coding: [
              {
                code: '123'
              }
            ]
          },
          valueString: 'contained observation'
        }
      ],
      concept: [
        {
          code: 'someCode',
          display: 'Some Code'
        }
      ]
    });
    expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
  });

  it('should apply CaretValueRules that modify a contained resource', () => {
    // Instance: MyObservation
    // InstanceOf: Observation
    // Usage: #inline
    // * id = "my-observation"
    // * status = #draft
    // * code = #123
    const instance = new Instance('MyObservation');
    instance.instanceOf = 'Observation';
    instance.usage = 'Inline';
    const instanceId = new AssignmentRule('id');
    instanceId.value = 'my-observation';
    const instanceStatus = new AssignmentRule('status');
    instanceStatus.value = new FshCode('draft');
    const instanceCode = new AssignmentRule('code');
    instanceCode.value = new FshCode('123');
    instance.rules.push(instanceId, instanceStatus, instanceCode);
    doc.instances.set(instance.name, instance);
    // CodeSystem: CaretCodeSystem
    // * #someCode "Some Code"
    // * ^contained = my-observation
    // * ^contained.valueString = "contained observation"
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const containedInstance = new CaretValueRule('');
    containedInstance.caretPath = 'contained';
    containedInstance.value = 'my-observation';
    containedInstance.isInstance = true;
    const containedValue = new CaretValueRule('');
    containedValue.caretPath = 'contained.valueString';
    containedValue.value = 'contained observation';
    codeSystem.rules.push(someCode, containedInstance, containedValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      contained: [
        {
          resourceType: 'Observation',
          id: 'my-observation',
          status: 'draft',
          code: {
            coding: [
              {
                code: '123'
              }
            ]
          },
          valueString: 'contained observation'
        }
      ],
      concept: [
        {
          code: 'someCode',
          display: 'Some Code'
        }
      ]
    });
    expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
  });

  it('should log a warning when applying a CaretValueRule that assigns an example Instance', () => {
    // Instance: MyObservation
    // InstanceOf: Observation
    // Usage: #example
    // * id = "my-observation"
    // * status = #draft
    // * code = #123
    const instance = new Instance('MyObservation');
    instance.instanceOf = 'Observation';
    instance.usage = 'Example';
    const instanceId = new AssignmentRule('id');
    instanceId.value = 'my-observation';
    const instanceStatus = new AssignmentRule('status');
    instanceStatus.value = new FshCode('draft');
    const instanceCode = new AssignmentRule('code');
    instanceCode.value = new FshCode('123');
    instance.rules.push(instanceId, instanceStatus, instanceCode);
    doc.instances.set(instance.name, instance);
    // CodeSystem: CaretCodeSystem
    // * #someCode "Some Code"
    // * ^contained = my-observation
    // * ^contained.valueString = "contained observation"
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const containedInstance = new CaretValueRule('')
      .withFile('CodeSystem.fsh')
      .withLocation([3, 3, 3, 24]);
    containedInstance.caretPath = 'contained';
    containedInstance.value = 'my-observation';
    containedInstance.isInstance = true;
    const containedValue = new CaretValueRule('');
    containedValue.caretPath = 'contained.valueString';
    containedValue.value = 'contained observation';
    codeSystem.rules.push(someCode, containedInstance, containedValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      contained: [
        {
          resourceType: 'Observation',
          id: 'my-observation',
          status: 'draft',
          code: {
            coding: [
              {
                code: '123'
              }
            ]
          },
          valueString: 'contained observation'
        }
      ],
      concept: [
        {
          code: 'someCode',
          display: 'Some Code'
        }
      ]
    });
    expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      /Contained instance "my-observation" is an example/s
    );
    expect(loggerSpy.getLastMessage('warn')).toMatch(/File: CodeSystem\.fsh.*Line: 3\D*/s);
  });

  it('should log a warning when applying a CaretValueRule that assigns an example Instance with a numeric id', () => {
    // Instance: MyObservation
    // InstanceOf: Observation
    // Usage: #example
    // * id = "555"
    // * status = #draft
    // * code = #123
    const instance = new Instance('MyObservation');
    instance.instanceOf = 'Observation';
    instance.usage = 'Example';
    const instanceId = new AssignmentRule('id');
    instanceId.value = '555';
    const instanceStatus = new AssignmentRule('status');
    instanceStatus.value = new FshCode('draft');
    const instanceCode = new AssignmentRule('code');
    instanceCode.value = new FshCode('123');
    instance.rules.push(instanceId, instanceStatus, instanceCode);
    doc.instances.set(instance.name, instance);
    // CodeSystem: CaretCodeSystem
    // * #someCode "Some Code"
    // * ^contained = 555
    // * ^contained.valueString = "contained observation"
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const containedInstance = new CaretValueRule('')
      .withFile('CodeSystem.fsh')
      .withLocation([3, 3, 3, 24]);
    containedInstance.caretPath = 'contained';
    containedInstance.value = BigInt(555);
    containedInstance.rawValue = '555';
    const containedValue = new CaretValueRule('');
    containedValue.caretPath = 'contained.valueString';
    containedValue.value = 'contained observation';
    codeSystem.rules.push(someCode, containedInstance, containedValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      contained: [
        {
          resourceType: 'Observation',
          id: '555',
          status: 'draft',
          code: {
            coding: [
              {
                code: '123'
              }
            ]
          },
          valueString: 'contained observation'
        }
      ],
      concept: [
        {
          code: 'someCode',
          display: 'Some Code'
        }
      ]
    });
    expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
    expect(loggerSpy.getLastMessage('warn')).toMatch(/Contained instance "555" is an example/s);
    expect(loggerSpy.getLastMessage('warn')).toMatch(/File: CodeSystem\.fsh.*Line: 3\D*/s);
  });

  it('should replace references when applying a CaretValueRule', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const propertyCode = new CaretValueRule('');
    propertyCode.pathArray = ['#someCode'];
    propertyCode.caretPath = 'property[0].code';
    propertyCode.value = new FshCode('myProperty');
    const propertyValue = new CaretValueRule('');
    propertyValue.pathArray = ['#someCode'];
    propertyValue.caretPath = 'property[0].valueCoding';
    propertyValue.value = new FshCode('active', 'AllergyIntoleranceClinicalStatusCodes');
    codeSystem.rules.push(someCode, propertyCode, propertyValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          property: [
            {
              code: 'myProperty',
              valueCoding: {
                system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
                code: 'active'
              }
            }
          ]
        }
      ]
    });
  });

  it('should resolve soft indexing when applying top level Caret Value rules', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const contactRule1 = new CaretValueRule('');
    contactRule1.caretPath = 'contact[+].name';
    contactRule1.value = 'Example Name';
    codeSystem.rules.push(contactRule1);

    const contactRule2 = new CaretValueRule('');
    contactRule2.caretPath = 'contact[=].telecom[+].rank';
    contactRule2.value = 1;
    codeSystem.rules.push(contactRule2);

    const contactRule3 = new CaretValueRule('');
    contactRule3.caretPath = 'contact[=].telecom[=].value';
    contactRule3.value = 'example@email.com';
    codeSystem.rules.push(contactRule3);

    const exported = exporter.exportCodeSystem(codeSystem);
    expect(exported.contact).toEqual([
      {
        name: 'Example Name',
        telecom: [
          {
            rank: 1,
            value: 'example@email.com'
          }
        ]
      }
    ]);
  });

  it('should resolve soft indexing when applying CaretValue rules with paths', () => {
    const codeSystem = new FshCodeSystem('CodeCaretCS');
    const topCode = new ConceptRule('topCode', 'Top Code');
    const bottomCode = new ConceptRule('bottomCode', 'Bottom Code');
    bottomCode.hierarchy = ['topCode'];

    const firstTop = new CaretValueRule('');
    firstTop.pathArray = ['#topCode'];
    firstTop.caretPath = 'designation[+].value';
    firstTop.value = 'First top designation';
    const secondTop = new CaretValueRule('');
    secondTop.pathArray = ['#topCode'];
    secondTop.caretPath = 'designation[+].value';
    secondTop.value = 'Second top designation';

    const firstBottom = new CaretValueRule('');
    firstBottom.pathArray = ['#topCode', '#bottomCode'];
    firstBottom.caretPath = 'designation[+].value';
    firstBottom.value = 'First bottom designation';
    const secondBottom = new CaretValueRule('');
    secondBottom.pathArray = ['#topCode', '#bottomCode'];
    secondBottom.caretPath = 'designation[+].value';
    secondBottom.value = 'Second bottom designation';

    codeSystem.rules.push(topCode, bottomCode, firstTop, secondTop, firstBottom, secondBottom);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CodeCaretCS',
      name: 'CodeCaretCS',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CodeCaretCS',
      count: 2,
      status: 'draft',
      concept: [
        {
          code: 'topCode',
          display: 'Top Code',
          designation: [
            {
              value: 'First top designation'
            },
            {
              value: 'Second top designation'
            }
          ],
          concept: [
            {
              code: 'bottomCode',
              display: 'Bottom Code',
              designation: [
                {
                  value: 'First bottom designation'
                },
                {
                  value: 'Second bottom designation'
                }
              ]
            }
          ]
        }
      ]
    });
  });

  it('should export a code system with extensions', () => {
    const codeSystem = new FshCodeSystem('Strange.Code.System')
      .withFile('Strange.fsh')
      .withLocation([3, 4, 8, 24]);
    const extensionRule = new CaretValueRule('');
    extensionRule.caretPath = 'extension[structuredefinition-fmm].valueInteger';
    extensionRule.value = 1;
    const conceptRule = new ConceptRule('bar', 'Bar', 'Bar');
    const conceptExtensionRule = new CaretValueRule('bar');
    conceptExtensionRule.pathArray = ['#bar'];
    conceptExtensionRule.caretPath = 'extension[structuredefinition-fmm].valueInteger';
    conceptExtensionRule.value = 2;
    codeSystem.rules.push(extensionRule, conceptRule, conceptExtensionRule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].extension).toContainEqual({
      url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm',
      valueInteger: 1
    });
    expect(exported[0].concept[0].extension).toContainEqual({
      url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm',
      valueInteger: 2
    });
  });

  it('should apply several caret rules to the same extension slice and to a numerically indexed extension', () => {
    // CodeSystem: ExtensionSystem
    // * ^extension[structuredefinition-fmm].valueInteger = 1
    // * ^extension[structuredefinition-fmm].id = "fmm"
    // * ^extension[1].url = "http://example.org/StructureDefinition/plain"
    // * ^extension[1].valueString = "plain"
    // * #bar "Bar"
    // * #bar ^extension[structuredefinition-fmm].valueInteger = 2
    // * #bar ^extension[structuredefinition-fmm].id = "concept-fmm"
    // * #bar ^extension[1].url = "http://example.org/StructureDefinition/plain"
    // * #bar ^extension[1].valueString = "concept plain"
    const codeSystem = new FshCodeSystem('ExtensionSystem');
    const fmmRule = new CaretValueRule('');
    fmmRule.caretPath = 'extension[structuredefinition-fmm].valueInteger';
    fmmRule.value = 1;
    const fmmIdRule = new CaretValueRule('');
    fmmIdRule.caretPath = 'extension[structuredefinition-fmm].id';
    fmmIdRule.value = 'fmm';
    const plainUrlRule = new CaretValueRule('');
    plainUrlRule.caretPath = 'extension[1].url';
    plainUrlRule.value = 'http://example.org/StructureDefinition/plain';
    const plainValueRule = new CaretValueRule('');
    plainValueRule.caretPath = 'extension[1].valueString';
    plainValueRule.value = 'plain';
    const conceptRule = new ConceptRule('bar', 'Bar');
    const conceptFmmRule = new CaretValueRule('');
    conceptFmmRule.pathArray = ['#bar'];
    conceptFmmRule.caretPath = 'extension[structuredefinition-fmm].valueInteger';
    conceptFmmRule.value = 2;
    const conceptFmmIdRule = new CaretValueRule('');
    conceptFmmIdRule.pathArray = ['#bar'];
    conceptFmmIdRule.caretPath = 'extension[structuredefinition-fmm].id';
    conceptFmmIdRule.value = 'concept-fmm';
    const conceptPlainUrlRule = new CaretValueRule('');
    conceptPlainUrlRule.pathArray = ['#bar'];
    conceptPlainUrlRule.caretPath = 'extension[1].url';
    conceptPlainUrlRule.value = 'http://example.org/StructureDefinition/plain';
    const conceptPlainValueRule = new CaretValueRule('');
    conceptPlainValueRule.pathArray = ['#bar'];
    conceptPlainValueRule.caretPath = 'extension[1].valueString';
    conceptPlainValueRule.value = 'concept plain';
    codeSystem.rules.push(
      fmmRule,
      fmmIdRule,
      plainUrlRule,
      plainValueRule,
      conceptRule,
      conceptFmmRule,
      conceptFmmIdRule,
      conceptPlainUrlRule,
      conceptPlainValueRule
    );
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].extension).toEqual([
      {
        id: 'fmm',
        url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm',
        valueInteger: 1
      },
      {
        url: 'http://example.org/StructureDefinition/plain',
        valueString: 'plain'
      }
    ]);
    expect(exported[0].concept[0].extension).toEqual([
      {
        id: 'concept-fmm',
        url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm',
        valueInteger: 2
      },
      {
        url: 'http://example.org/StructureDefinition/plain',
        valueString: 'concept plain'
      }
    ]);
    expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
  });

  it('should output an error when a choice element has values assigned to more than one choice type', () => {
    const codeSystem = new FshCodeSystem('MultiChoiceSystem')
      .withFile('MultipleChoice.fsh')
      .withLocation([3, 4, 8, 24]);
    const extensionUrl = new CaretValueRule('');
    extensionUrl.caretPath = 'extension[0].url';
    extensionUrl.value = 'http://example.org/SomeExt';
    const extensionString = new CaretValueRule('');
    extensionString.caretPath = 'extension[0].valueString';
    extensionString.value = 'multi value';
    const extensionInteger = new CaretValueRule('');
    extensionInteger.caretPath = 'extension[0].valueInteger';
    extensionInteger.value = BigInt(24);
    const conceptRule = new ConceptRule('bar', 'Bar', 'Bar');
    codeSystem.rules.push(extensionUrl, extensionString, extensionInteger, conceptRule);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].extension[0]).toEqual({
      url: 'http://example.org/SomeExt',
      valueString: 'multi value',
      valueInteger: 24
    });
    expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /MultiChoiceSystem contains multiple choice value assignments for choice element CodeSystem\.extension\.value\[x\]\..*File: MultipleChoice\.fsh.*Line: 3 - 8\D*/s
    );
  });

  it('should not override count when ^count is provided by user', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    const rule = new CaretValueRule('');
    rule.caretPath = 'content';
    rule.value = new FshCode('fragment', 'http://hl7.org/fhir/codesystem-content-mode');
    codeSystem.rules.push(rule);
    const rule2 = new CaretValueRule('');
    rule2.caretPath = 'count';
    rule2.value = 5;
    codeSystem.rules.push(rule2);
    codeSystem.rules.push(...[new ConceptRule('myCode'), new ConceptRule('anotherCode')]);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].count).toBe(5);
    expect(loggerSpy.getAllLogs('warn').length).toBe(0);
  });

  it('should warn when ^count does not match number of concepts in #complete CodeSystem', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    // NOTE: CS defaults to #complete so we don't need to explicitly set it
    const rule = new CaretValueRule('');
    rule.caretPath = 'count';
    rule.value = 5;
    rule.sourceInfo.file = 'test.fsh';
    rule.sourceInfo.location = {
      startLine: 2,
      startColumn: 1,
      endLine: 2,
      endColumn: 12
    };
    codeSystem.rules.push(rule);
    codeSystem.rules.push(...[new ConceptRule('myCode'), new ConceptRule('anotherCode')]);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].count).toBe(5);
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      /The user-specified \^count \(5\) does not match the specified number of concepts \(2\)\..*File: test\.fsh\s*Line: 2\D*/s
    );
  });

  it('should warn when ^count is set and concepts is null in #complete CodeSystem', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    // NOTE: CS defaults to #complete so we don't need to explicitly set it
    const rule = new CaretValueRule('');
    rule.caretPath = 'count';
    rule.value = 5;
    rule.sourceInfo.file = 'test.fsh';
    rule.sourceInfo.location = {
      startLine: 2,
      startColumn: 1,
      endLine: 2,
      endColumn: 12
    };
    codeSystem.rules.push(rule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].count).toBe(5);
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      /The user-specified \^count \(5\) does not match the specified number of concepts \(0\)\..*File: test\.fsh\s*Line: 2\D*/s
    );
  });

  it('should not set count when ^content is not #complete', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    const rule = new CaretValueRule('');
    rule.caretPath = 'content';
    rule.value = new FshCode('fragment', 'http://hl7.org/fhir/codesystem-content-mode');
    codeSystem.rules.push(rule);
    codeSystem.rules.push(...[new ConceptRule('myCode'), new ConceptRule('anotherCode')]);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].count).toBeUndefined();
  });

  it('should log a message when applying an invalid ConceptRule', () => {
    const codeSystem = new FshCodeSystem('MyCodeSystem');
    const topCode = new ConceptRule('top');
    const bottomCode = new ConceptRule('bottom');
    bottomCode.hierarchy = ['top'];
    const mistakeCode = new ConceptRule('mistake')
      .withFile('InvalidHierarchy.fsh')
      .withLocation([8, 3, 8, 25]);
    mistakeCode.hierarchy = ['bottom']; // This is an incomplete hierarchy, and will generate an error.
    codeSystem.rules.push(topCode, bottomCode, mistakeCode);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].count).toBe(2); // top and bottom were added, but not mistake
    expect(loggerSpy.getLastMessage('error')).toMatch(/File: InvalidHierarchy\.fsh.*Line: 8\D*/s);
  });

  it('should log a message when applying invalid CaretValueRule', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const rule = new CaretValueRule('').withFile('InvalidValue.fsh').withLocation([6, 3, 6, 12]);
    rule.caretPath = 'publisherz';
    rule.value = true;
    codeSystem.rules.push(rule);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      status: 'draft'
    });
    expect(loggerSpy.getLastMessage('error')).toMatch(/File: InvalidValue\.fsh.*Line: 6\D*/s);
  });

  it('should log a message when applying an invalid CaretValueRule', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const otherCode = new ConceptRule('otherCode', 'Other Code');
    otherCode.hierarchy = ['someCode'];
    const someCaret = new CaretValueRule('')
      .withFile('InvalidValue.fsh')
      .withLocation([8, 5, 8, 25]);
    someCaret.pathArray = ['#someCode', '#wrongCode'];
    someCaret.caretPath = 'designation[0].value';
    someCaret.value = 'Other designated value';
    codeSystem.rules.push(someCode, otherCode, someCaret);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 2,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          concept: [
            {
              code: 'otherCode',
              display: 'Other Code'
            }
          ]
        }
      ]
    });
    expect(loggerSpy.getLastMessage('error')).toMatch(/File: InvalidValue\.fsh.*Line: 8\D*/s);
  });

  it('should log a message when a CaretValueRule is on a concept that was not added', () => {
    // * #a "A"
    // * #b "B"
    // * #b #a "Duplicate A"
    // * #zzz #o "Orphan"
    // * #a #child ^designation[0].value = "below a leaf"
    // * #b #a ^designation[0].value = "on a rejected duplicate"
    // * #o ^designation[0].value = "on a concept with a missing ancestor"
    // * #a
    // * #a ^designation[0].value = "on a"
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const a = new ConceptRule('a', 'A');
    const b = new ConceptRule('b', 'B');
    const duplicateA = new ConceptRule('a', 'Duplicate A');
    duplicateA.hierarchy = ['b'];
    const orphan = new ConceptRule('o', 'Orphan');
    orphan.hierarchy = ['zzz'];
    const contextA = new ConceptRule('a');
    const [belowLeaf, onDuplicate, onOrphan, onA] = [
      { pathArray: ['#a', '#child'], value: 'below a leaf' },
      { pathArray: ['#b', '#a'], value: 'on a rejected duplicate' },
      { pathArray: ['#o'], value: 'on a concept with a missing ancestor' },
      { pathArray: ['#a'], value: 'on a' }
    ].map(({ pathArray, value }) => {
      const rule = new CaretValueRule('');
      rule.pathArray = pathArray;
      rule.caretPath = 'designation[0].value';
      rule.value = value;
      return rule;
    });
    codeSystem.rules.push(
      a,
      b,
      duplicateA,
      orphan,
      belowLeaf,
      onDuplicate,
      onOrphan,
      contextA,
      onA
    );
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].concept).toEqual([
      { code: 'a', display: 'A', designation: [{ value: 'on a' }] },
      { code: 'b', display: 'B' }
    ]);
    const errors = loggerSpy.getAllMessages('error');
    expect(errors).toHaveLength(5);
    expect(errors[0]).toMatch(/already contains code a/);
    expect(errors[1]).toMatch(/Could not find zzz in concept hierarchy/);
    expect(errors[2]).toMatch(/does not exist: #a #child/);
    expect(errors[3]).toMatch(/does not exist: #b #a/);
    expect(errors[4]).toMatch(/does not exist: #o/);
  });

  it('should log a message when a CaretValueRule is on a concept in a CodeSystem without concepts', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCaret = new CaretValueRule('');
    someCaret.pathArray = ['#someCode'];
    someCaret.caretPath = 'designation[0].value';
    someCaret.value = 'Some designated value';
    codeSystem.rules.push(someCaret);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].concept).toBeUndefined();
    expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
    expect(loggerSpy.getLastMessage('error')).toMatch(/does not exist: #someCode/);
  });

  it('should not apply a CaretValueRule with an element path to a concept', () => {
    // a caret rule with an element path can come from a RuleSet, and its path is not a code
    // RuleSet: NameRules
    // * name ^designation[0].value = "Not for a concept"
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    // neither the element path nor the element path without its first character (where a # would be) is a code
    const someCode = new ConceptRule('ame', 'Ame');
    const otherCode = new ConceptRule('name', 'Name');
    const someCaret = new CaretValueRule('name');
    someCaret.pathArray = ['name'];
    someCaret.caretPath = 'designation[0].value';
    someCaret.value = 'Not for a concept';
    codeSystem.rules.push(someCode, otherCode, someCaret);
    doc.codeSystems.set(codeSystem.name, codeSystem);
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].concept).toEqual([
      { code: 'ame', display: 'Ame' },
      { code: 'name', display: 'Name' }
    ]);
    expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
    expect(loggerSpy.getLastMessage('error')).toMatch(/does not exist: name/);
  });

  it('should find a url set by a CaretValueRule whose path context is dropped during export', () => {
    // a caret rule inserted with a path context has a path but no codes, and export resets its path
    // RuleSet: UrlRules
    // * ^url = "http://other.example.org/CodeSystem/moved"
    // RuleSet: ContextRules
    // * name insert UrlRules
    // CodeSystem: CaretCodeSystem
    // * insert ContextRules
    // * #someCode
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const urlRule = new CaretValueRule('name');
    urlRule.caretPath = 'url';
    urlRule.value = 'http://other.example.org/CodeSystem/moved';
    codeSystem.rules.push(urlRule, new ConceptRule('someCode'));
    doc.codeSystems.set(codeSystem.name, codeSystem);
    // the rule does not set the url until its path is reset, and this lookup is cached
    expect(getUrlFromFshDefinition(codeSystem, minimalConfig.canonical)).toBe(
      'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem'
    );
    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0].url).toBe('http://other.example.org/CodeSystem/moved');
    expect(getUrlFromFshDefinition(codeSystem, minimalConfig.canonical)).toBe(
      'http://other.example.org/CodeSystem/moved'
    );
  });

  it('should log a message when a CaretValueRule assigns an Instance, but the Instance is not found', () => {
    // CodeSystem: CaretCodeSystem
    // * #someCode "Some Code"
    // * #someCode ^property[0].code = #standard
    // * #someCode ^property[0].valueCoding = AnInlineCoding
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const propertyCode = new CaretValueRule('');
    propertyCode.pathArray = ['#someCode'];
    propertyCode.caretPath = 'property[0].code';
    propertyCode.value = new FshCode('standard');
    const propertyValue = new CaretValueRule('')
      .withFile('CodeSystems.fsh')
      .withLocation([8, 5, 8, 25]);
    propertyValue.pathArray = ['#someCode'];
    propertyValue.caretPath = 'property[0].valueCoding';
    propertyValue.value = 'AnInlineCoding';
    propertyValue.isInstance = true;
    codeSystem.rules.push(someCode, propertyCode, propertyValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          property: [
            {
              code: 'standard'
            }
          ]
        }
      ]
    });
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /Cannot find definition for Instance: AnInlineCoding. Skipping rule.*File: CodeSystems\.fsh.*Line: 8\D*/s
    );
  });

  it('should log a message when a CaretValueRule assigns a value that is numeric and refers to an Instance, but both types are wrong', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const propertyCode = new CaretValueRule('');
    propertyCode.pathArray = ['#someCode'];
    propertyCode.caretPath = 'property[0].code';
    propertyCode.value = new FshCode('standard');
    const propertyValue = new CaretValueRule('')
      .withFile('CodeSystems.fsh')
      .withLocation([8, 6, 8, 29]);
    propertyValue.pathArray = ['#someCode'];
    propertyValue.caretPath = 'property[0].valueDateTime';
    propertyValue.value = 790;
    propertyValue.rawValue = '79e1';
    codeSystem.rules.push(someCode, propertyCode, propertyValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const assignedInstance = new Instance('79e1');
    assignedInstance.instanceOf = 'Coding';
    assignedInstance.usage = 'Inline';
    const assignedSystem = new AssignmentRule('system');
    assignedSystem.value = 'http://example.org/system';
    assignedInstance.rules.push(assignedSystem);
    doc.instances.set(assignedInstance.name, assignedInstance);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          property: [
            {
              code: 'standard'
            }
          ]
        }
      ]
    });
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /Cannot assign number value: 790\. Value does not match element type: dateTime.*File: CodeSystems\.fsh.*Line: 8\D*/s
    );
  });

  it('should log a message when a CaretValueRule assigns a value that is boolean and refers to an Instance, but both types are wrong', () => {
    const codeSystem = new FshCodeSystem('CaretCodeSystem');
    const someCode = new ConceptRule('someCode', 'Some Code');
    const propertyCode = new CaretValueRule('');
    propertyCode.pathArray = ['#someCode'];
    propertyCode.caretPath = 'property[0].code';
    propertyCode.value = new FshCode('standard');
    const propertyValue = new CaretValueRule('')
      .withFile('CodeSystems.fsh')
      .withLocation([8, 6, 8, 29]);
    propertyValue.pathArray = ['#someCode'];
    propertyValue.caretPath = 'property[0].valueDateTime';
    propertyValue.value = true;
    propertyValue.rawValue = 'true';
    codeSystem.rules.push(someCode, propertyCode, propertyValue);
    doc.codeSystems.set(codeSystem.name, codeSystem);

    const assignedInstance = new Instance('true');
    assignedInstance.instanceOf = 'Coding';
    assignedInstance.usage = 'Inline';
    const assignedSystem = new AssignmentRule('system');
    assignedSystem.value = 'http://example.org/system';
    assignedInstance.rules.push(assignedSystem);
    doc.instances.set(assignedInstance.name, assignedInstance);

    const exported = exporter.export().codeSystems;
    expect(exported.length).toBe(1);
    expect(exported[0]).toEqual({
      resourceType: 'CodeSystem',
      id: 'CaretCodeSystem',
      name: 'CaretCodeSystem',
      content: 'complete',
      url: 'http://hl7.org/fhir/us/minimal/CodeSystem/CaretCodeSystem',
      count: 1,
      status: 'draft',
      concept: [
        {
          code: 'someCode',
          display: 'Some Code',
          property: [
            {
              code: 'standard'
            }
          ]
        }
      ]
    });
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /Cannot assign boolean value: true\. Value does not match element type: dateTime.*File: CodeSystems\.fsh.*Line: 8\D*/s
    );
  });

  describe('#insertRules', () => {
    let cs: FshCodeSystem;
    let ruleSet: RuleSet;

    beforeEach(() => {
      cs = new FshCodeSystem('Foo');
      doc.codeSystems.set(cs.name, cs);

      ruleSet = new RuleSet('Bar');
      doc.ruleSets.set(ruleSet.name, ruleSet);
    });

    it('should apply rules from an insert rule', () => {
      // RuleSet: Bar
      // * ^title = "Wow fancy"
      //
      // CodeSystem: Foo
      // * insert Bar
      const nameRule = new CaretValueRule('');
      nameRule.caretPath = 'title';
      nameRule.value = 'Wow fancy';
      ruleSet.rules.push(nameRule);

      const insertRule = new InsertRule('');
      insertRule.ruleSet = 'Bar';
      cs.rules.push(insertRule);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.title).toBe('Wow fancy');
    });

    it('should resolve soft indexing when inserting an insert rule', () => {
      // RuleSet: Bar
      // * ^contact[+].name = Example Name
      // * ^concept[=].telecom[+].rank = 1
      // * ^concept[=].telecom[=].value = example@email.com
      //
      // CodeSystem: Foo
      // * insert Bar
      const contactRule1 = new CaretValueRule('');
      contactRule1.caretPath = 'contact[+].name';
      contactRule1.value = 'Example Name';
      ruleSet.rules.push(contactRule1);

      const contactRule2 = new CaretValueRule('');
      contactRule2.caretPath = 'contact[=].telecom[+].rank';
      contactRule2.value = 1;
      ruleSet.rules.push(contactRule2);

      const contactRule3 = new CaretValueRule('');
      contactRule3.caretPath = 'contact[=].telecom[=].value';
      contactRule3.value = 'example@email.com';
      ruleSet.rules.push(contactRule3);

      const insertRule = new InsertRule('');
      insertRule.ruleSet = 'Bar';
      cs.rules.push(insertRule);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.contact).toEqual([
        {
          name: 'Example Name',
          telecom: [
            {
              rank: 1,
              value: 'example@email.com'
            }
          ]
        }
      ]);
    });

    it('should insert a rule set at a code path', () => {
      // RuleSet: Bar
      // * ^designation[+].value = "Bar Value"
      // * #extra
      //
      // CodeSystem: Foo
      // * #bear
      // * #bear insert Bar
      const caretValueRule = new CaretValueRule('');
      caretValueRule.caretPath = 'designation[+].value';
      caretValueRule.value = 'Bar Value';
      const extraConcept = new ConceptRule('extra');
      ruleSet.rules.push(caretValueRule, extraConcept);

      const conceptRule = new ConceptRule('bear');
      const insertRule = new InsertRule('');
      insertRule.ruleSet = 'Bar';
      insertRule.pathArray = ['#bear'];
      cs.rules.push(conceptRule, insertRule);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.concept[0]).toEqual({
        code: 'bear',
        designation: [
          {
            value: 'Bar Value'
          }
        ],
        concept: [
          {
            code: 'extra'
          }
        ]
      });
    });

    it('should update count when applying concepts from an insert rule', () => {
      // RuleSet: Bar
      // * #lion
      //
      // CodeSystem: Foo
      // * insert Bar
      const concept = new ConceptRule('lion');
      ruleSet.rules.push(concept);

      const insertRule = new InsertRule('');
      insertRule.ruleSet = 'Bar';
      cs.rules.push(insertRule);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.concept[0].code).toBe('lion');
      expect(exported.count).toBe(1);
    });

    it('should log an error and not apply rules from an invalid insert rule', () => {
      // RuleSet: Bar
      // * experimental = true
      // * ^title = "Wow fancy"
      //
      // CodeSystem: Foo
      // * insert Bar
      const valueRule = new AssignmentRule('experimental')
        .withFile('Value.fsh')
        .withLocation([1, 2, 3, 4]);
      valueRule.value = true;
      const nameRule = new CaretValueRule('');
      nameRule.caretPath = 'title';
      nameRule.value = 'Wow fancy';
      ruleSet.rules.push(valueRule, nameRule);

      const insertRule = new InsertRule('').withFile('Insert.fsh').withLocation([5, 6, 7, 8]);
      insertRule.ruleSet = 'Bar';
      cs.rules.push(insertRule);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      // CaretRule is still applied
      expect(exported.title).toBe('Wow fancy');
      // experimental is not set to true
      expect(exported.experimental).toBeFalsy();
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /AssignmentRule.*FshCodeSystem.*File: Value\.fsh.*Line: 1 - 3.*Applied in File: Insert\.fsh.*Applied on Line: 5 - 7/s
      );
    });

    it('should maintain concept order when adding concepts from an insert rule', () => {
      // RuleSet: Bar
      // * #lion
      //
      // CodeSystem: Foo
      // * #bear
      // * insert Bar
      // * #alligator
      const lionRule = new ConceptRule('lion');
      ruleSet.rules.push(lionRule);

      const bearRule = new ConceptRule('bear');
      const insertRule = new InsertRule('');
      insertRule.ruleSet = 'Bar';
      const alligatorRule = new ConceptRule('alligator');
      cs.rules.push(bearRule, insertRule, alligatorRule);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.concept[0].code).toBe('bear');
      expect(exported.concept[1].code).toBe('lion');
      expect(exported.concept[2].code).toBe('alligator');
      expect(exported.count).toBe(3);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should add nested concepts from an insert rule', () => {
      // RuleSet: Bar
      // * #main "MainCode"
      //
      // RuleSet: AnotherBar
      // * #main #sub "SubCode"
      //
      // CodeSystem: Foo
      // * insert Bar
      // * insert AnotherBar
      const mainCode = new ConceptRule('main', 'MainCode');
      ruleSet.rules.push(mainCode);

      const anotherRuleSet = new RuleSet('AnotherBar');
      doc.ruleSets.set(anotherRuleSet.name, anotherRuleSet);
      const subCode = new ConceptRule('sub', 'SubCode');
      subCode.hierarchy = ['main'];
      anotherRuleSet.rules.push(subCode);

      const insertBar = new InsertRule('');
      insertBar.ruleSet = 'Bar';
      const insertAnother = new InsertRule('');
      insertAnother.ruleSet = 'AnotherBar';
      cs.rules.push(insertBar, insertAnother);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.concept[0].code).toBe('main');
      expect(exported.concept[0].concept[0].code).toBe('sub');
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should add nested concepts whose hierarchy is created by an insert rule', () => {
      // RuleSet: Bar
      // * #MyCode "MyCode" "This is my code"
      //
      // CodeSystem: Foo
      // * insert Bar
      // * #MyCode #SubCode "SubCode" "This is my sub-code"
      const myCode = new ConceptRule('MyCode', 'MyCode', 'This is my code');
      ruleSet.rules.push(myCode);

      const insertBar = new InsertRule('');
      insertBar.ruleSet = 'Bar';
      const subCode = new ConceptRule('SubCode', 'SubCode', 'This is my sub-code');
      subCode.hierarchy = ['MyCode'];
      cs.rules.push(insertBar, subCode);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.concept[0].code).toBe('MyCode');
      expect(exported.concept[0].concept[0].code).toBe('SubCode');
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should not add concepts from an insert rule that are duplicates of existing concepts', () => {
      // RuleSet: Bar
      // * #lion "Lion"
      // * #bear "Extra Bear"
      //
      // CodeSystem: Foo
      // * #bear "Regular Bear"
      // * insert Bar
      // * #alligator "Alligator"
      const lionRule = new ConceptRule('lion', 'Lion');
      const duplicateBear = new ConceptRule('bear', 'Extra Bear')
        .withFile('RuleSet.fsh')
        .withLocation([3, 0, 3, 20]);
      ruleSet.rules.push(lionRule, duplicateBear);

      const bearRule = new ConceptRule('bear', 'Regular Bear');
      const insertRule = new InsertRule('').withFile('CodeSystem.fsh').withLocation([4, 0, 4, 12]);
      insertRule.ruleSet = 'Bar';
      const alligatorRule = new ConceptRule('alligator', 'Alligator');
      cs.rules.push(bearRule, insertRule, alligatorRule);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.concept[0].code).toBe('bear');
      expect(exported.concept[0].display).toBe('Regular Bear');
      expect(exported.concept[1].code).toBe('lion');
      expect(exported.concept[2].code).toBe('alligator');
      expect(exported.count).toBe(3);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /CodeSystem Foo already contains code bear.*File: RuleSet\.fsh.*Line: 3\D.*Applied in File: CodeSystem\.fsh.*Applied on Line: 4\D*/s
      );
    });

    it('should not add concepts from an insert rule that are duplicates of concepts added by a previous insert rule', () => {
      // RuleSet: Bar
      // * #bear "Bear"
      //
      // RuleSet: AnotherBar
      // * #bear "Another Bear"
      //
      // CodeSystem: Foo
      // * insert Bar
      // * insert AnotherBar
      const bearRule = new ConceptRule('bear', 'Bear');
      ruleSet.rules.push(bearRule);

      const anotherRuleSet = new RuleSet('AnotherBar');
      doc.ruleSets.set(anotherRuleSet.name, anotherRuleSet);
      const anotherBearRule = new ConceptRule('bear', 'Another Bear')
        .withFile('RuleSet.fsh')
        .withLocation([5, 0, 5, 22]);
      anotherRuleSet.rules.push(anotherBearRule);

      const insertBarRule = new InsertRule('');
      insertBarRule.ruleSet = 'Bar';
      const insertAnotherRule = new InsertRule('')
        .withFile('CodeSystem.fsh')
        .withLocation([9, 0, 9, 19]);
      insertAnotherRule.ruleSet = 'AnotherBar';
      cs.rules.push(insertBarRule, insertAnotherRule);

      exporter.applyInsertRules();
      const exported = exporter.exportCodeSystem(cs);
      expect(exported.concept[0].code).toBe('bear');
      expect(exported.concept[0].display).toBe('Bear');
      expect(exported.count).toBe(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /CodeSystem Foo already contains code bear.*File: RuleSet\.fsh.*Line: 5\D.*Applied in File: CodeSystem\.fsh.*Applied on Line: 9\D*/s
      );
    });
  });
});
