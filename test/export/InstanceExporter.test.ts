import { cloneDeep } from 'lodash';
import { InMemoryVirtualPackage } from 'fhir-package-loader';
import {
  CodeSystemExporter,
  InstanceExporter,
  Package,
  StructureDefinitionExporter,
  ValueSetExporter
} from '../../src/export';
import { FSHTank, FSHDocument } from '../../src/import';
import {
  Instance,
  Profile,
  FshCanonical,
  FshCode,
  FshReference,
  Extension,
  FshCodeSystem,
  RuleSet,
  FshQuantity,
  Resource,
  FshValueSet,
  Logical
} from '../../src/fshtypes';
import {
  AddElementRule,
  AssignmentRule,
  CardRule,
  CaretValueRule,
  ContainsRule,
  FlagRule,
  InsertRule,
  OnlyRule,
  PathRule
} from '../../src/fshtypes/rules';
import {
  getTestFHIRDefinitions,
  loggerSpy,
  testDefsPath,
  TestFHIRDefinitions,
  TestFisher
} from '../testhelpers';
import { InstanceDefinition, StructureDefinition } from '../../src/fhirtypes';
import { Type } from '../../src/utils';
import {
  ArtifactScopeKey,
  PREDEFINED_PACKAGE_NAME,
  PREDEFINED_PACKAGE_VERSION,
  VERSION_SCOPE_EXTENSION,
  VersionScopes
} from '../../src/ig';
import { Configuration } from '../../src/fshtypes';
import { minimalConfig } from '../utils/minimalConfig';
import { InstanceOfNotDefinedError } from '../../src/errors/InstanceOfNotDefinedError';
import { AmbiguousInstanceVersionScopeError } from '../../src/errors/AmbiguousInstanceVersionScopeError';

describe('InstanceExporter', () => {
  let defs: TestFHIRDefinitions;
  let doc: FSHDocument;
  let tank: FSHTank;
  let pkg: Package;
  let fisher: TestFisher;
  let sdExporter: StructureDefinitionExporter;
  let csExporter: CodeSystemExporter;
  let vsExporter: ValueSetExporter;
  let exporter: InstanceExporter;
  let exportInstance: (instance: Instance) => InstanceDefinition;

  beforeAll(async () => {
    defs = await getTestFHIRDefinitions(true, testDefsPath('r4-definitions'));
  });

  beforeEach(() => {
    loggerSpy.reset();
    doc = new FSHDocument('fileName');
    tank = new FSHTank([doc], minimalConfig);
    pkg = new Package(tank.config);
    fisher = new TestFisher(tank, defs, pkg);
    sdExporter = new StructureDefinitionExporter(tank, pkg, fisher);
    csExporter = new CodeSystemExporter(tank, pkg, fisher);
    vsExporter = new ValueSetExporter(tank, pkg, fisher);
    exporter = new InstanceExporter(tank, pkg, fisher);
    exportInstance = (instance: Instance) => {
      csExporter.export();
      vsExporter.export();
      sdExporter.export();
      return exporter.exportInstance(instance);
    };
  });

  it('should output empty results with empty input', () => {
    const exported = exporter.export().instances;
    expect(exported).toEqual([]);
  });

  it('should export an instance within its own version scope', () => {
    const spy = jest.spyOn(fisher, 'inVersionScopeOf');
    const instance = new Instance('MyInstance');
    instance.instanceOf = 'Patient';
    doc.instances.set(instance.name, instance);
    exporter.export();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toEqual({ id: 'MyInstance' });
  });

  it('should restore the caller version scope after a nested instance export', () => {
    const scopeEvents: string[] = [];
    const original = fisher.inVersionScopeOf.bind(fisher);
    jest
      .spyOn(fisher, 'inVersionScopeOf')
      .mockImplementation((key: ArtifactScopeKey, fn: () => any) => {
        scopeEvents.push(`enter:${key.id}`);
        try {
          return original(key, fn);
        } finally {
          scopeEvents.push(`exit:${key.id}`);
        }
      });
    // OuterInstance is exported first, so InnerInstance is exported as a nested export
    const outer = new Instance('OuterInstance');
    outer.instanceOf = 'Patient';
    const outerAssignment = new AssignmentRule('name');
    outerAssignment.value = 'InnerInstance';
    outerAssignment.isInstance = true;
    outer.rules.push(outerAssignment);
    doc.instances.set(outer.name, outer);
    const inner = new Instance('InnerInstance');
    inner.instanceOf = 'HumanName';
    const innerAssignment = new AssignmentRule('family');
    innerAssignment.value = 'Smith';
    inner.rules.push(innerAssignment);
    doc.instances.set(inner.name, inner);
    exporter.export();

    expect(scopeEvents).toEqual([
      'enter:OuterInstance',
      'enter:InnerInstance',
      'exit:InnerInstance',
      'exit:OuterInstance',
      'enter:InnerInstance',
      'exit:InnerInstance'
    ]);
  });

  describe('configured version scopes', () => {
    let scopedDefs: TestFHIRDefinitions;
    let scopedConfig: Configuration;
    let scopedDoc: FSHDocument;
    let scopedTank: FSHTank;
    let scopedPkg: Package;
    let scopedFisher: TestFisher;
    let scopedExporter: InstanceExporter;
    let scopes: VersionScopes;
    let observers: jest.SpyInstance[];
    const instanceOfTypes = [Type.Resource, Type.Profile, Type.Extension, Type.Type, Type.Logical];

    beforeEach(async () => {
      scopedDefs = await getTestFHIRDefinitions(true, testDefsPath('r4-definitions'));
      await loadDefinitions('example.search-parameter-core', [makeSearchParameterBase()]);
      scopedConfig = {
        ...cloneDeep(minimalConfig),
        canonical: 'http://example.org',
        dependencies: ['r4', 'r4b'].map(version => ({
          packageId: `example.${version}`,
          version: '1.0.0',
          extension: [
            {
              url: VERSION_SCOPE_EXTENSION,
              extension: [{ url: 'fhirVersion', valueCode: version }]
            }
          ]
        }))
      };
      scopedDoc = new FSHDocument('ScopedInstances.fsh');
      scopedTank = new FSHTank([scopedDoc], scopedConfig);
      scopedPkg = new Package(scopedConfig);
      scopedFisher = new TestFisher(scopedTank, scopedDefs, scopedPkg);
      scopedExporter = new InstanceExporter(scopedTank, scopedPkg, scopedFisher);
      observers = [];
      configure();
    });

    afterEach(() => {
      scopedDefs.setVersionScopes(undefined);
      observers.forEach(observer => observer.mockRestore());
    });

    function observe<T extends jest.SpyInstance>(observer: T): T {
      observers.push(observer);
      return observer;
    }

    function configure(inclusions: [string, string][] = [], extraTargets: string[] = []) {
      scopedConfig.parameters = [
        ...['r4b', ...extraTargets].map(value => ({ code: 'generate-version', value })),
        ...inclusions.map(([version, value]) => ({ code: `${version}-inclusion`, value }))
      ];
      scopes = new VersionScopes(scopedConfig, scopedConfig.dependencies);
      scopedDefs.setVersionScopes(scopes);
    }

    async function loadDefinitions(
      packageId: string,
      resources: any[],
      version = '1.0.0'
    ): Promise<void> {
      await scopedDefs.loadVirtualPackage(
        new InMemoryVirtualPackage(
          { name: packageId, version },
          new Map(
            resources.map((resource, index) => [
              `${resource.resourceType}-${resource.id}-${index}`,
              cloneDeep(resource)
            ])
          )
        )
      );
    }

    function makeSearchParameterBase() {
      // The core test package omits SearchParameter. Extend its DomainResource snapshot with
      // the required fields used by these scope/constraint tests.
      const json = cloneDeep(scopedDefs.fishForFHIR('DomainResource', Type.Resource));
      Object.assign(json, {
        id: 'SearchParameter',
        name: 'SearchParameter',
        type: 'SearchParameter',
        url: 'http://hl7.org/fhir/StructureDefinition/SearchParameter',
        baseDefinition: 'http://hl7.org/fhir/StructureDefinition/DomainResource',
        abstract: false
      });
      delete json.differential;
      json.snapshot.element.forEach((element: { id: string; path: string }) => {
        element.id = element.id.replace(/^DomainResource/, 'SearchParameter');
        element.path = element.path.replace(/^DomainResource/, 'SearchParameter');
      });
      const fields = [
        ['url', 'uri', '1'],
        ['name', 'string', '1'],
        ['status', 'code', '1'],
        ['description', 'markdown', '1'],
        ['code', 'code', '1'],
        ['base', 'code', '*'],
        ['type', 'code', '1']
      ];
      json.snapshot.element.push(
        ...fields.map(([name, code, max]) => ({
          id: `SearchParameter.${name}`,
          path: `SearchParameter.${name}`,
          min: 1,
          max,
          base: { path: `SearchParameter.${name}`, min: 1, max },
          type: [{ code }]
        }))
      );
      return json;
    }

    function makeProfile(
      baseType: string,
      name: string,
      constraints: Record<string, Record<string, unknown>> = {}
    ) {
      const json = cloneDeep(scopedDefs.fishForFHIR(baseType, Type.Resource, Type.Type));
      Object.assign(json, {
        id: name,
        name,
        baseDefinition: json.url,
        url: `http://example.org/StructureDefinition/${name}`,
        version: '1.0.0',
        derivation: 'constraint'
      });
      delete json.differential;
      for (const [path, constraint] of Object.entries(constraints)) {
        const element = json.snapshot.element.find(
          (candidate: { id: string }) => candidate.id === `${baseType}.${path}`
        );
        expect(element).toBeDefined();
        Object.assign(element, { min: 1 }, constraint);
      }
      return json;
    }

    function makeObservation(name: string, marker: string) {
      return makeProfile('Observation', name, {
        status: { fixedCode: 'final' },
        code: { patternCodeableConcept: { text: marker } }
      });
    }

    function makeSearchParameter(name: string, marker: string) {
      return makeProfile('SearchParameter', name, {
        name: { fixedString: 'ScopedSearchParameter' },
        status: { fixedCode: 'active' },
        description: { fixedMarkdown: marker },
        code: { fixedCode: 'my-sp' },
        base: { fixedCode: 'Patient' },
        type: { fixedCode: 'token' }
      });
    }

    function makeInstance(name: string, instanceOf: string, id = name): Instance {
      const instance = new Instance(name)
        .withFile('ScopedInstances.fsh')
        .withLocation([5, 1, 9, 20]);
      instance.id = id;
      instance.instanceOf = instanceOf;
      scopedDoc.instances.set(name, instance);
      return instance;
    }

    function assign(instance: Instance, path: string, value: AssignmentRule['value']) {
      const rule = new AssignmentRule(path);
      rule.value = value;
      instance.rules.push(rule);
      return rule;
    }

    function definitionCalls(observer: jest.SpyInstance, item: string) {
      return observer.mock.calls.filter(
        ([name, ...types]) =>
          name === item &&
          types.length === instanceOfTypes.length &&
          types.every((type: Type, index: number) => type === instanceOfTypes[index])
      );
    }

    function deserializedDefinitions(
      observer: jest.SpyInstance<
        StructureDefinition,
        Parameters<typeof StructureDefinition.fromJSON>
      >,
      url: string
    ): StructureDefinition[] {
      return observer.mock.results.flatMap(result =>
        result.type === 'return' && result.value.url === url ? [result.value] : []
      );
    }

    function catchAmbiguity(instance: Instance): AmbiguousInstanceVersionScopeError {
      let error: AmbiguousInstanceVersionScopeError;
      try {
        scopedExporter.exportInstance(instance);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(AmbiguousInstanceVersionScopeError);
      expect(error.sourceInfo).toEqual(instance.sourceInfo);
      expect(error.message).toContain(instance.name);
      expect(error.message).toContain(instance.instanceOf);
      return error;
    }

    function exportBareSearchParameter(usage: Instance['usage']): InstanceDefinition {
      const instance = makeInstance('MySearchParameter', 'SearchParameter', 'my-sp');
      instance.usage = usage;
      assign(instance, 'name', 'MySearchParameter');
      assign(instance, 'status', new FshCode('active'));
      assign(instance, 'description', 'A scoped search parameter');
      assign(instance, 'code', new FshCode('my-sp'));
      assign(instance, 'base', new FshCode('Patient'));
      assign(instance, 'type', new FshCode('token'));
      const keyObserver = observe(jest.spyOn(scopes, 'instanceScopeAlternatives'));
      const frameObserver = observe(jest.spyOn(scopedFisher, 'inVersionScope'));
      const artifactFrameObserver = observe(jest.spyOn(scopedFisher, 'inVersionScopeOf'));
      const metadataObserver = observe(jest.spyOn(scopedFisher, 'fishForMetadata'));
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
      const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));

      const [exported] = scopedExporter.export().instances;

      expect(keyObserver.mock.calls).toEqual([[{ id: 'my-sp' }]]);
      expect(frameObserver.mock.calls.map(([versions]) => versions)).toEqual([
        ['r4'],
        ['r4', 'r4b'],
        ['r4']
      ]);
      expect(artifactFrameObserver).not.toHaveBeenCalled();
      expect(definitionCalls(metadataObserver, 'SearchParameter')).toHaveLength(2);
      expect(definitionCalls(jsonObserver, 'SearchParameter')).toHaveLength(1);
      expect(
        deserializedDefinitions(
          deserializeObserver,
          'http://hl7.org/fhir/StructureDefinition/SearchParameter'
        )
      ).toHaveLength(1);
      expect(scopes.versionsForInstanceIdentity({ id: 'my-sp' }, exported.resourceType)).toEqual([
        'r4'
      ]);
      expect(exported.toJSON()).toMatchObject({
        resourceType: 'SearchParameter',
        id: 'my-sp',
        name: 'MySearchParameter',
        status: 'active',
        code: 'my-sp',
        base: ['Patient'],
        type: 'token'
      });
      expect(scopedPkg.fshMap.get('SearchParameter-my-sp.json')).toMatchObject({
        ...instance.sourceInfo,
        fshName: instance.name
      });
      expect(scopedExporter.sdCache.size).toBe(0);
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
      return exported;
    }

    it('scopes a definition instance listed by its generated canonical url', () => {
      configure([['r4', 'http://example.org/SearchParameter/my-sp']]);

      const exported = exportBareSearchParameter('Definition');

      // No url was assigned in FSH; only the resolved SearchParameter identity matches this entry.
      expect(exported.url).toBe('http://example.org/SearchParameter/my-sp');
    });

    it('scopes an exported instance listed by Type/id in an inclusion parameter', () => {
      configure([['r4', 'SearchParameter/my-sp']]);

      const exported = exportBareSearchParameter('Definition');

      expect(exported.url).toBe('http://example.org/SearchParameter/my-sp');
    });

    it.each([
      { membership: 'r4b', order: ['Patient', 'Observation'] },
      { membership: 'r4b', order: ['Observation', 'Patient'] },
      { membership: 'unlisted', order: ['Patient', 'Observation'] },
      { membership: 'unlisted', order: ['Observation', 'Patient'] },
      { membership: 'r4', order: ['Patient', 'Observation'] },
      { membership: 'r4', order: ['Observation', 'Patient'] }
    ])(
      'allows shared ids with Observation membership $membership in order $order',
      async ({ membership, order }) => {
        const inclusions: [string, string][] = [['r4', 'Patient/shared']];
        if (membership !== 'unlisted') {
          inclusions.push([membership, 'Observation/shared']);
        }
        configure(inclusions);
        await loadDefinitions('example.r4', [
          makeProfile('Patient', 'StablePatient', { active: { fixedBoolean: true } }),
          makeObservation('StableObservation', 'r4 observation')
        ]);
        await loadDefinitions('example.r4b', [
          makeProfile('Patient', 'StablePatient', { active: { fixedBoolean: false } }),
          makeObservation('StableObservation', 'r4b observation')
        ]);
        for (const type of order) {
          makeInstance(`${type}Example`, `Stable${type}`, 'shared');
        }

        const exported = scopedExporter.export().instances;

        expect(exported.map(instance => instance.resourceType)).toEqual(order);
        expect(
          exported.find(instance => instance.resourceType === 'Patient').toJSON()
        ).toMatchObject({
          resourceType: 'Patient',
          id: 'shared',
          active: true,
          meta: { profile: ['http://example.org/StructureDefinition/StablePatient'] }
        });
        expect(
          exported.find(instance => instance.resourceType === 'Observation').toJSON()
        ).toMatchObject({
          resourceType: 'Observation',
          id: 'shared',
          status: 'final',
          code: { text: membership === 'r4' ? 'r4 observation' : 'r4b observation' },
          meta: { profile: ['http://example.org/StructureDefinition/StableObservation'] }
        });
        expect(scopes.versionsForInstanceIdentity({ id: 'shared' }, 'Patient')).toEqual(['r4']);
        expect(scopes.versionsForInstanceIdentity({ id: 'shared' }, 'Observation')).toEqual(
          membership === 'unlisted' ? ['r4', 'r4b'] : [membership]
        );
        expect([...scopedPkg.fshMap.keys()]).toEqual(order.map(type => `${type}-shared.json`));
        expect(scopedExporter.sdCache.size).toBe(0);
        expect(loggerSpy.getAllMessages('error')).toEqual([]);
      }
    );

    it('keeps an authored instance unlisted when a listed predefined resource shares its id', async () => {
      configure([['r4', 'Patient/shared']]);
      await loadDefinitions('example.r4', [makeObservation('StableObservation', 'r4 observation')]);
      await loadDefinitions('example.r4b', [
        makeObservation('StableObservation', 'r4b observation')
      ]);
      await loadDefinitions(
        PREDEFINED_PACKAGE_NAME,
        [{ resourceType: 'Patient', id: 'shared', active: true }],
        PREDEFINED_PACKAGE_VERSION
      );
      const instance = makeInstance('AuthoredObservation', 'StableObservation', 'shared');

      const exported = scopedExporter.exportInstance(instance);

      expect(scopedDoc.instances.size).toBe(1);
      expect(scopedDefs.fishForPredefinedResource('shared')).toMatchObject({
        resourceType: 'Patient',
        id: 'shared'
      });
      expect(scopes.versionsForInstanceIdentity({ id: 'shared' }, 'Observation')).toEqual([
        'r4',
        'r4b'
      ]);
      expect(exported.toJSON()).toMatchObject({
        resourceType: 'Observation',
        id: 'shared',
        status: 'final',
        code: { text: 'r4b observation' }
      });
      expect(scopedPkg.instances).toEqual([exported]);
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it.each([
      {
        description: 'two listed identities',
        inclusions: [
          ['r4', 'Patient/shared'],
          ['r4b', 'Observation/shared']
        ] as [string, string][],
        evidence: ['Patient/shared', 'Observation/shared', 'r4-inclusion', 'r4b-inclusion']
      },
      {
        description: 'one listed identity and an unlisted identity',
        inclusions: [['r4', 'Patient/shared']] as [string, string][],
        evidence: ['Patient/shared', 'r4-inclusion', 'Observation', 'unlisted: all target versions']
      }
    ])(
      'rejects version-dependent InstanceOf with $description before materialization',
      async ({ inclusions, evidence }) => {
        configure(inclusions);
        await loadDefinitions('example.r4', [
          makeProfile('Patient', 'VersionDependent', { active: { fixedBoolean: true } })
        ]);
        await loadDefinitions('example.r4b', [
          makeObservation('VersionDependent', 'r4b observation')
        ]);
        const instance = makeInstance('AmbiguousExample', 'VersionDependent', 'shared')
          .withFile('Ambiguous.fsh')
          .withLocation([10, 1, 13, 30]);
        const rulesBefore = cloneDeep(instance.rules);
        const metadataObserver = observe(jest.spyOn(scopedFisher, 'fishForMetadata'));
        const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
        const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));
        const alternatives = scopes.instanceScopeAlternatives({ id: 'shared' });

        scopedFisher.inVersionScope(['r4'], () => {
          const error = catchAmbiguity(instance);
          evidence.forEach(fragment => expect(error.message).toContain(fragment));
          expect(error.message).toMatch(/inclusion|InstanceOf|distinct ids/i);
          expect(scopedFisher.fishForFHIR('VersionDependent', Type.Profile).type).toBe('Patient');
        });

        expect(definitionCalls(metadataObserver, 'VersionDependent')).toHaveLength(
          alternatives.length
        );
        expect(definitionCalls(jsonObserver, 'VersionDependent')).toHaveLength(0);
        expect(deserializeObserver).not.toHaveBeenCalled();
        expect(scopedFisher.fishForFHIR('VersionDependent', Type.Profile).type).toBe('Observation');
        expect(scopedPkg.instances).toEqual([]);
        expect(scopedPkg.fshMap.size).toBe(0);
        expect(scopedExporter.sdCache.size).toBe(0);
        expect(instance.rules).toEqual(rulesBefore);
        expect(instance.usage).toBe('Example');

        scopedExporter.export();

        expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /AmbiguousExample.*File: Ambiguous\.fsh.*Line: 10 - 13/s
        );
        expect(scopedPkg.instances).toEqual([]);
        expect(scopedPkg.fshMap.size).toBe(0);
        expect(deserializeObserver).not.toHaveBeenCalled();
      }
    );

    it.each([
      { secondType: 'Patient', order: ['r4', 'r4b'] },
      { secondType: 'Patient', order: ['r4b', 'r4'] },
      { secondType: 'Observation', order: ['r4', 'r4b'] },
      { secondType: 'Observation', order: ['r4b', 'r4'] }
    ])(
      'consumes same-canonical, same-version $secondType definitions in order $order',
      async ({ secondType, order }) => {
        configure([
          ['r4', 'r4-example'],
          ['r4b', 'r4b-example']
        ]);
        const r4 = makeProfile('Patient', 'SharedCanonical', {
          active: { fixedBoolean: true }
        });
        const r4b =
          secondType === 'Patient'
            ? makeProfile('Patient', 'SharedCanonical', { active: { fixedBoolean: false } })
            : makeObservation('SharedCanonical', 'r4b constraint');
        expect(r4.url).toBe(r4b.url);
        expect(r4.version).toBe(r4b.version);
        await loadDefinitions('example.r4', [r4]);
        await loadDefinitions('example.r4b', [r4b]);
        const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
        const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));

        const exported = order.map(version =>
          scopedExporter.exportInstance(
            makeInstance(`${version}Example`, r4.url, `${version}-example`)
          )
        );

        const firstVersion = exported[order.indexOf('r4')];
        const secondVersion = exported[order.indexOf('r4b')];
        expect(firstVersion.toJSON()).toMatchObject({
          resourceType: 'Patient',
          id: 'r4-example',
          active: true
        });
        expect(secondVersion.toJSON()).toMatchObject(
          secondType === 'Patient'
            ? { resourceType: 'Patient', id: 'r4b-example', active: false }
            : {
                resourceType: 'Observation',
                id: 'r4b-example',
                status: 'final',
                code: { text: 'r4b constraint' }
              }
        );
        expect(definitionCalls(jsonObserver, r4.url)).toHaveLength(2);
        expect(deserializedDefinitions(deserializeObserver, r4.url)).toHaveLength(2);
        expect(scopedExporter.sdCache.size).toBe(0);
        expect(scopedPkg.instances).toHaveLength(2);
        expect(loggerSpy.getAllMessages('error')).toEqual([]);
      }
    );

    it.each([{ order: ['1.0.0', '2.0.0'] }, { order: ['2.0.0', '1.0.0'] }])(
      'consumes each version-qualified definition within one scope in order $order',
      async ({ order }) => {
        configure([
          ['r4', 'first-version'],
          ['r4', 'second-version']
        ]);
        const first = makeProfile('Patient', 'PinnedPatient', { active: { fixedBoolean: true } });
        const second = makeProfile('Patient', 'PinnedPatient', { active: { fixedBoolean: false } });
        second.version = '2.0.0';
        await loadDefinitions('example.r4', [first, second]);
        const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));

        const exported = order.map(version =>
          scopedExporter.exportInstance(
            makeInstance(
              `Pinned${version}`,
              `${first.url}|${version}`,
              version === '1.0.0' ? 'first-version' : 'second-version'
            )
          )
        );

        exported.forEach((instance, index) => {
          expect(instance.resourceType).toBe('Patient');
          expect(instance.active).toBe(order[index] === '1.0.0');
          expect(instance.meta.profile).toEqual([`${first.url}|${order[index]}`]);
        });
        expect(
          deserializedDefinitions(deserializeObserver, first.url).map(
            definition => definition.version
          )
        ).toEqual(order);
        expect(scopedExporter.sdCache.size).toBe(0);
        expect(loggerSpy.getAllMessages('error')).toEqual([]);
      }
    );

    it('resolves an aliased InstanceOf inside the selected membership rather than before scoping', async () => {
      configure([['r4', 'Patient/shared']]);
      const r4 = makeProfile('Patient', 'AliasedPatient', { active: { fixedBoolean: true } });
      const r4b = makeProfile('Patient', 'AliasedPatient', { active: { fixedBoolean: false } });
      await loadDefinitions('example.r4', [r4]);
      await loadDefinitions('example.r4b', [r4b]);
      scopedDoc.aliases.set('$ScopedPatient', r4.url);
      const instance = makeInstance('AliasedExample', '$ScopedPatient', 'shared');
      const metadataObserver = observe(jest.spyOn(scopedFisher, 'fishForMetadata'));
      expect(
        scopedFisher
          .fishForFHIR('$ScopedPatient', Type.Profile)
          .snapshot.element.find((element: { id: string }) => element.id === 'Patient.active')
          .fixedBoolean
      ).toBe(false);

      const exported = scopedExporter.exportInstance(instance);

      expect(exported.toJSON()).toMatchObject({
        resourceType: 'Patient',
        id: 'shared',
        active: true,
        meta: { profile: [r4.url] }
      });
      expect(definitionCalls(metadataObserver, '$ScopedPatient')).toHaveLength(2);
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it.each([
      { provider: 'external', expectedGender: 'male' },
      { provider: 'local', expectedGender: 'female' },
      { provider: 'predefined', expectedGender: 'other' }
    ])(
      'preserves $provider definition precedence during resolution and materialization',
      async ({ provider, expectedGender }) => {
        configure([['r4', 'Patient/shared']]);
        await loadDefinitions('example.r4', [
          makeProfile('Patient', 'ProviderPatient', { gender: { fixedCode: 'male' } })
        ]);
        await loadDefinitions('example.r4b', [
          makeProfile('Patient', 'ProviderPatient', { gender: { fixedCode: 'unknown' } })
        ]);
        if (provider !== 'external') {
          const local = new Profile('ProviderPatient');
          local.parent = 'Patient';
          const requiredGender = new CardRule('gender');
          requiredGender.min = 1;
          requiredGender.max = '1';
          const gender = new AssignmentRule('gender');
          gender.value = new FshCode('female');
          local.rules.push(requiredGender, gender);
          scopedDoc.profiles.set(local.name, local);
          new StructureDefinitionExporter(scopedTank, scopedPkg, scopedFisher).export();
          expect(scopedPkg.profiles).toHaveLength(1);
        }
        if (provider === 'predefined') {
          await loadDefinitions(
            PREDEFINED_PACKAGE_NAME,
            [makeProfile('Patient', 'ProviderPatient', { gender: { fixedCode: 'other' } })],
            PREDEFINED_PACKAGE_VERSION
          );
        }
        const instance = makeInstance('ProviderExample', 'ProviderPatient', 'shared');
        const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));

        const exported = scopedExporter.exportInstance(instance);

        expect(exported.toJSON()).toMatchObject({
          resourceType: 'Patient',
          id: 'shared',
          gender: expectedGender,
          meta: { profile: ['http://example.org/StructureDefinition/ProviderPatient'] }
        });
        expect(
          deserializedDefinitions(
            deserializeObserver,
            'http://example.org/StructureDefinition/ProviderPatient'
          )
        ).toHaveLength(1);
        expect(scopedExporter.sdCache.size).toBe(0);
        expect(loggerSpy.getAllMessages('error')).toEqual([]);
      }
    );

    it('unions explicit url, bare id, and resolved typed inclusion matches', async () => {
      const url = 'http://external.example/SearchParameter/assigned';
      configure(
        [
          ['r4', 'my-sp'],
          ['r4b', 'SearchParameter/my-sp'],
          ['r5', url]
        ],
        ['r5']
      );
      await loadDefinitions('example.r4', [
        makeSearchParameter('ScopedParameter', 'r4 constraint')
      ]);
      await loadDefinitions('example.r4b', [
        makeSearchParameter('ScopedParameter', 'r4b constraint')
      ]);
      const instance = makeInstance('AssignedCanonical', 'ScopedParameter', 'my-sp');
      instance.usage = 'Definition';
      assign(instance, 'url', url);
      const keyObserver = observe(jest.spyOn(scopes, 'instanceScopeAlternatives'));
      const frameObserver = observe(jest.spyOn(scopedFisher, 'inVersionScope'));

      const exported = scopedExporter.exportInstance(instance);

      expect(keyObserver.mock.calls).toEqual([[{ id: 'my-sp', url }]]);
      expect(frameObserver.mock.calls.map(([versions]) => versions)).toEqual([
        ['r4', 'r4b', 'r5'],
        ['r4', 'r5'],
        ['r4', 'r4b', 'r5']
      ]);
      expect(exported.toJSON()).toMatchObject({
        resourceType: 'SearchParameter',
        id: 'my-sp',
        url,
        description: 'r4b constraint',
        status: 'active',
        code: 'my-sp',
        base: ['Patient'],
        type: 'token'
      });
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it('matches a URI-valued logical type by its path type without inventing an instance url', () => {
      configure([['r4', 'http://example.org/ScopedLogical/shared']]);
      const logical = new Logical('ScopedLogical');
      logical.parent = 'Element';
      const label = new AddElementRule('label');
      label.min = 1;
      label.max = '1';
      label.types = [{ type: 'string' }];
      const labelValue = new AssignmentRule('label');
      labelValue.value = 'logical payload';
      logical.rules.push(label, labelValue);
      scopedDoc.logicals.set(logical.name, logical);
      new StructureDefinitionExporter(scopedTank, scopedPkg, scopedFisher).export();
      const instance = makeInstance('LogicalExample', logical.name, 'shared');
      const keyObserver = observe(jest.spyOn(scopes, 'instanceScopeAlternatives'));
      const frameObserver = observe(jest.spyOn(scopedFisher, 'inVersionScope'));

      const exported = scopedExporter.exportInstance(instance);

      expect(keyObserver.mock.calls).toEqual([[{ id: 'shared' }]]);
      expect(frameObserver.mock.calls.map(([versions]) => versions)).toEqual([
        ['r4'],
        ['r4', 'r4b'],
        ['r4']
      ]);
      expect(exported.toJSON()).toMatchObject({
        resourceType: 'http://example.org/StructureDefinition/ScopedLogical',
        id: 'shared',
        label: 'logical payload'
      });
      expect(exported.url).toBeUndefined();
      expect(scopes.versionsForInstanceIdentity({ id: 'shared' }, exported.resourceType)).toEqual([
        'r4'
      ]);
      expect(scopedPkg.fshMap.get(exported.getFileName())).toMatchObject({
        ...instance.sourceInfo,
        fshName: instance.name
      });
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it('materializes a nested inline instance in its own scope and restores the caller scope', async () => {
      configure([
        ['r4', 'Patient/outer'],
        ['r4b', 'HumanName/inner']
      ]);
      await loadDefinitions('example.r4', [
        makeProfile('Patient', 'OuterPatient', { active: { fixedBoolean: true } }),
        makeProfile('HumanName', 'InnerName', { family: { fixedString: 'r4 family' } })
      ]);
      await loadDefinitions('example.r4b', [
        makeProfile('Patient', 'OuterPatient', { active: { fixedBoolean: false } }),
        makeProfile('HumanName', 'InnerName', { family: { fixedString: 'r4b family' } })
      ]);
      const outer = makeInstance('OuterExample', 'OuterPatient', 'outer');
      const inner = makeInstance('InnerExample', 'InnerName', 'inner');
      inner.usage = 'Inline';
      assign(outer, 'name', inner.name).isInstance = true;
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
      const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));

      const exported = scopedFisher.inVersionScope(['r4'], () => {
        const result = scopedExporter.exportInstance(outer);
        expect(
          scopedFisher
            .fishForFHIR('InnerName', Type.Type, Type.Profile)
            .snapshot.element.find((element: { id: string }) => element.id === 'HumanName.family')
            .fixedString
        ).toBe('r4 family');
        return result;
      });

      expect(exported.toJSON()).toMatchObject({
        resourceType: 'Patient',
        id: 'outer',
        active: true,
        name: [{ family: 'r4b family' }]
      });
      expect(
        scopedFisher
          .fishForFHIR('InnerName', Type.Type, Type.Profile)
          .snapshot.element.find((element: { id: string }) => element.id === 'HumanName.family')
          .fixedString
      ).toBe('r4b family');
      expect(scopedPkg.instances).toHaveLength(2);
      expect(scopedPkg.instances[0]._instanceMeta).toMatchObject({
        name: inner.name,
        sdType: 'HumanName',
        usage: 'Inline'
      });
      expect([...scopedPkg.fshMap.keys()]).toEqual(['Patient-outer.json']);
      for (const name of ['OuterPatient', 'InnerName']) {
        expect(definitionCalls(jsonObserver, name)).toHaveLength(1);
        expect(
          deserializedDefinitions(
            deserializeObserver,
            `http://example.org/StructureDefinition/${name}`
          )
        ).toHaveLength(1);
      }
      expect(scopedExporter.sdCache.size).toBe(0);
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it.each([{ entry: 'direct' }, { entry: 'nested' }])(
      'prepares inserted ids and urls before scope resolution on $entry entry',
      async ({ entry }) => {
        const url = 'http://external.example/SearchParameter/from-rules';
        configure([
          ['r4', url],
          ['r4b', 'Patient/container']
        ]);
        await loadDefinitions('example.r4', [
          makeSearchParameter('InsertedParameter', 'r4 constraint'),
          makeProfile('Patient', 'ContainerPatient', { active: { fixedBoolean: true } })
        ]);
        await loadDefinitions('example.r4b', [
          makeSearchParameter('InsertedParameter', 'r4b constraint'),
          makeProfile('Patient', 'ContainerPatient', { active: { fixedBoolean: false } })
        ]);
        const leaf = new RuleSet('ParameterIdentity');
        const idRule = new AssignmentRule('id');
        idRule.value = 'inserted-sp';
        const urlRule = new AssignmentRule('url');
        urlRule.value = url;
        leaf.rules.push(idRule, urlRule);
        scopedDoc.ruleSets.set(leaf.name, leaf);
        const wrapper = new RuleSet('ParameterRules');
        const nestedInsert = new InsertRule('');
        nestedInsert.ruleSet = leaf.name;
        wrapper.rules.push(nestedInsert);
        scopedDoc.ruleSets.set(wrapper.name, wrapper);
        const instance = makeInstance('BeforeInsertion', 'InsertedParameter');
        instance.usage = entry === 'nested' ? 'Inline' : 'Definition';
        const insert = new InsertRule('').withFile('Inserted.fsh').withLocation([8, 1, 8, 30]);
        insert.ruleSet = wrapper.name;
        instance.rules.push(insert);
        const keyObserver = observe(jest.spyOn(scopes, 'instanceScopeAlternatives'));
        const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
        const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));
        expect(instance.id).toBe('BeforeInsertion');

        let exported: InstanceDefinition;
        if (entry === 'nested') {
          const outer = makeInstance('Container', 'ContainerPatient', 'container');
          assign(outer, 'contained[0]', instance.name).isInstance = true;
          const container = scopedExporter.exportInstance(outer);
          expect(container.active).toBe(false);
          expect(container.contained).toHaveLength(1);
          exported = container.contained[0];
        } else {
          exported = scopedExporter.exportInstance(instance);
        }

        expect(keyObserver.mock.calls.map(([key]) => key)).toContainEqual({
          id: 'inserted-sp',
          url
        });
        expect(exported).toMatchObject({
          resourceType: 'SearchParameter',
          id: 'inserted-sp',
          url,
          description: 'r4 constraint',
          status: 'active',
          code: 'my-sp'
        });
        expect(instance.rules.some(rule => rule instanceof InsertRule)).toBe(false);
        expect(instance.rules.map(rule => rule.path)).toEqual(['id', 'url']);
        expect(definitionCalls(jsonObserver, 'InsertedParameter')).toHaveLength(1);
        expect(
          deserializedDefinitions(
            deserializeObserver,
            'http://example.org/StructureDefinition/InsertedParameter'
          )
        ).toHaveLength(1);
        expect([...scopedPkg.fshMap.keys()]).toEqual([
          entry === 'nested' ? 'Patient-container.json' : 'SearchParameter-inserted-sp.json'
        ]);
        expect(loggerSpy.getAllMessages('error')).toEqual([]);
      }
    );

    it('preserves prepared rules and source-bearing insert and assignment diagnostics across probes', async () => {
      configure([
        ['r4', 'Patient/shared'],
        ['r4b', 'Observation/shared']
      ]);
      await loadDefinitions('example.r4', [
        makeProfile('Patient', 'PreparedPatient', { active: { fixedBoolean: true } })
      ]);
      await loadDefinitions('example.r4b', [
        makeProfile('Patient', 'PreparedPatient', { active: { fixedBoolean: false } })
      ]);
      const rules = new RuleSet('PreparedRules');
      const invalidCaret = new CaretValueRule('')
        .withFile('RuleSets.fsh')
        .withLocation([2, 1, 2, 30]);
      invalidCaret.caretPath = 'title';
      invalidCaret.value = 'Not allowed on an instance';
      const invalidAssignment = new AssignmentRule('notARealPatientElement')
        .withFile('RuleSets.fsh')
        .withLocation([3, 1, 3, 50]);
      invalidAssignment.value = 'not assigned';
      const assignedId = new AssignmentRule('id');
      assignedId.value = 'shared';
      rules.rules.push(invalidCaret, invalidAssignment, assignedId);
      scopedDoc.ruleSets.set(rules.name, rules);
      const instance = makeInstance('PreparedExample', 'PreparedPatient');
      const insert = new InsertRule('').withFile('Prepared.fsh').withLocation([8, 1, 8, 30]);
      insert.ruleSet = rules.name;
      instance.rules.push(insert);
      scopedExporter.applyInsertRules();
      const preparedRules = cloneDeep(instance.rules);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      const metadataObserver = observe(jest.spyOn(scopedFisher, 'fishForMetadata'));
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));

      const exported = scopedExporter.exportInstance(instance);

      expect(exported.toJSON()).toMatchObject({
        resourceType: 'Patient',
        id: 'shared',
        active: true
      });
      expect(exported.notARealPatientElement).toBeUndefined();
      expect(instance.rules).toEqual(preparedRules);
      expect(definitionCalls(metadataObserver, 'PreparedPatient')).toHaveLength(3);
      expect(definitionCalls(jsonObserver, 'PreparedPatient')).toHaveLength(1);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(2);
      expect(
        loggerSpy.getAllMessages('error').filter(message => /CaretValueRule/.test(message))
      ).toEqual([
        expect.stringMatching(
          /CaretValueRule.*Instance.*File: RuleSets\.fsh.*Line: 2.*Applied in File: Prepared\.fsh.*Applied on Line: 8/s
        )
      ]);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /notARealPatientElement.*File: RuleSets\.fsh.*Line: 3.*Applied in File: Prepared\.fsh.*Applied on Line: 8/s
      );
      expect(scopedPkg.instances).toEqual([exported]);
      expect(scopedExporter.sdCache.size).toBe(0);
    });

    it('keeps normal metadata insert diagnostics visible without speculatively exporting a local profile', () => {
      configure([
        ['r4', 'Patient/shared'],
        ['r4b', 'Observation/shared']
      ]);
      const rules = new RuleSet('LocalPatientRules');
      const invalidElement = new AddElementRule('newElement')
        .withFile('MetadataRules.fsh')
        .withLocation([2, 1, 2, 40]);
      invalidElement.min = 0;
      invalidElement.max = '1';
      invalidElement.types = [{ type: 'string' }];
      const requiredActive = new CardRule('active');
      requiredActive.min = 1;
      requiredActive.max = '1';
      rules.rules.push(invalidElement, requiredActive);
      scopedDoc.ruleSets.set(rules.name, rules);
      const profile = new Profile('UnexportedPatient');
      profile.parent = 'Patient';
      const insert = new InsertRule('').withFile('LocalProfile.fsh').withLocation([6, 1, 6, 30]);
      insert.ruleSet = rules.name;
      profile.rules.push(insert);
      scopedDoc.profiles.set(profile.name, profile);
      const instance = makeInstance('UnexportedProfileExample', profile.name, 'shared');
      const metadataObserver = observe(jest.spyOn(scopedFisher, 'fishForMetadata'));
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
      const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));
      let error: InstanceOfNotDefinedError;

      try {
        scopedExporter.exportInstance(instance);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(InstanceOfNotDefinedError);
      expect(error.sourceInfo).toEqual(instance.sourceInfo);
      expect(profile.rules).toHaveLength(1);
      expect(profile.rules[0]).toBeInstanceOf(CardRule);
      expect(definitionCalls(metadataObserver, profile.name)).toHaveLength(3);
      expect(definitionCalls(jsonObserver, profile.name)).toHaveLength(1);
      expect(deserializeObserver).not.toHaveBeenCalled();
      expect(loggerSpy.getAllMessages('error')).toEqual([
        expect.stringMatching(
          /AddElementRule.*Profile.*File: MetadataRules\.fsh.*Line: 2.*Applied in File: LocalProfile\.fsh.*Applied on Line: 6/s
        )
      ]);
      expect(scopedPkg.profiles).toEqual([]);
      expect(scopedPkg.instances).toEqual([]);
      expect(scopedPkg.fshMap.size).toBe(0);
      expect(scopedExporter.sdCache.size).toBe(0);
    });

    it.each([{ field: 'type' }, { field: 'url' }, { field: 'version' }])(
      'rejects a consumed JSON $field disagreement before usage inference or deserialization',
      async ({ field }) => {
        configure([['r4', 'Patient/shared']]);
        const expected = makeProfile('Patient', 'ConsumedPatient', {
          active: { fixedBoolean: true }
        });
        await loadDefinitions('example.r4', [expected]);
        const actual =
          field === 'type'
            ? makeProfile('HumanName', 'ConsumedPatient', { family: { fixedString: 'unused' } })
            : cloneDeep(expected);
        if (field === 'url') {
          actual.url = 'http://example.org/StructureDefinition/UnexpectedPatient';
        } else if (field === 'version') {
          actual.version = '2.0.0';
        }
        const instance = makeInstance('ConsumedExample', expected.name, 'shared');
        assign(instance, 'notARealPatientElement', 'must not be applied');
        const rulesBefore = cloneDeep(instance.rules);
        const fishForFHIR = scopedFisher.fishForFHIR.bind(scopedFisher);
        const jsonObserver = observe(
          jest.spyOn(scopedFisher, 'fishForFHIR').mockImplementation((item, ...types) => {
            const result = fishForFHIR(item, ...types);
            return item === expected.name && types.length === instanceOfTypes.length
              ? cloneDeep(actual)
              : result;
          })
        );
        const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));

        const error = catchAmbiguity(instance);

        expect(error.message).toContain('consumed InstanceOf definition');
        expect(error.message).toContain(expected.url);
        expect(error.message).toContain(String(actual[field]));
        expect(error.message).toMatch(/Expected type Patient/);
        expect(error.message).toMatch(/Actual type/);
        expect(definitionCalls(jsonObserver, expected.name)).toHaveLength(1);
        expect(deserializeObserver).not.toHaveBeenCalled();
        expect(instance.usage).toBe('Example');
        expect(instance.rules).toEqual(rulesBefore);
        expect(scopedPkg.instances).toEqual([]);
        expect(scopedPkg.fshMap.size).toBe(0);
        expect(scopedExporter.sdCache.size).toBe(0);
        expect(loggerSpy.getAllMessages('warn')).toEqual([]);
        expect(loggerSpy.getAllMessages('error')).toEqual([]);
      }
    );

    it('rejects a deserialized identity disagreement before applying rules or publishing', async () => {
      configure([['r4', 'Patient/shared']]);
      const profile = makeProfile('Patient', 'DeserializedPatient', {
        active: { fixedBoolean: true }
      });
      await loadDefinitions('example.r4', [profile]);
      const instance = makeInstance('DeserializedExample', profile.name, 'shared');
      assign(instance, 'notARealPatientElement', 'must not be applied');
      const rulesBefore = cloneDeep(instance.rules);
      const fromJSON = StructureDefinition.fromJSON;
      const deserializeObserver = observe(
        jest
          .spyOn(StructureDefinition, 'fromJSON')
          .mockImplementation((json, captureOriginalElements) => {
            const definition = fromJSON(json, captureOriginalElements);
            if (definition.url === profile.url) {
              definition.type = 'Observation';
            }
            return definition;
          })
      );
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));

      const error = catchAmbiguity(instance);

      expect(error.message).toContain('consumed InstanceOf definition');
      expect(error.message).toContain('Expected type Patient');
      expect(error.message).toContain('Actual type Observation');
      expect(error.message).toContain(profile.url);
      expect(definitionCalls(jsonObserver, profile.name)).toHaveLength(1);
      expect(deserializedDefinitions(deserializeObserver, profile.url)).toHaveLength(1);
      expect(instance.rules).toEqual(rulesBefore);
      expect(scopedPkg.instances).toEqual([]);
      expect(scopedPkg.fshMap.size).toBe(0);
      expect(scopedExporter.sdCache.size).toBe(0);
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it('does not publish either instance when nested inline resolution is ambiguous', async () => {
      configure([
        ['r4', 'Patient/outer'],
        ['r4', 'HumanName/inner']
      ]);
      await loadDefinitions('example.r4', [
        makeProfile('Patient', 'OuterPatient', { active: { fixedBoolean: true } }),
        makeProfile('HumanName', 'AmbiguousInline', { family: { fixedString: 'r4 family' } })
      ]);
      await loadDefinitions('example.r4b', [
        makeProfile('Patient', 'OuterPatient', { active: { fixedBoolean: false } }),
        makeProfile('Address', 'AmbiguousInline', { city: { fixedString: 'r4b city' } })
      ]);
      const outer = makeInstance('OuterExample', 'OuterPatient', 'outer');
      const inner = makeInstance('InnerExample', 'AmbiguousInline', 'inner')
        .withFile('Inner.fsh')
        .withLocation([12, 1, 15, 25]);
      inner.usage = 'Inline';
      assign(outer, 'name', inner.name).isInstance = true;
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
      const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));
      let error: AmbiguousInstanceVersionScopeError;

      scopedFisher.inVersionScope(['r4b'], () => {
        try {
          scopedExporter.exportInstance(outer);
        } catch (caught) {
          error = caught;
        }
        expect(
          scopedFisher
            .fishForFHIR('OuterPatient', Type.Profile)
            .snapshot.element.find((element: { id: string }) => element.id === 'Patient.active')
            .fixedBoolean
        ).toBe(false);
      });

      expect(error).toBeInstanceOf(AmbiguousInstanceVersionScopeError);
      expect(error.sourceInfo).toEqual(inner.sourceInfo);
      expect(error.message).toContain('InnerExample');
      expect(error.message).toContain('HumanName/inner');
      expect(error.message).toContain('unlisted: all target versions');
      expect(definitionCalls(jsonObserver, 'OuterPatient')).toHaveLength(1);
      expect(definitionCalls(jsonObserver, 'AmbiguousInline')).toHaveLength(0);
      expect(
        deserializedDefinitions(
          deserializeObserver,
          'http://example.org/StructureDefinition/AmbiguousInline'
        )
      ).toHaveLength(0);
      expect(scopedPkg.instances).toEqual([]);
      expect(scopedPkg.fshMap.size).toBe(0);
      expect(scopedExporter.sdCache.size).toBe(0);
    });

    it('retains one parent-cycle diagnostic and the source-bearing scope failure on export', () => {
      configure([
        ['r4', 'Patient/shared'],
        ['r4b', 'Observation/shared']
      ]);
      const first = new Profile('CycleA').withFile('CycleProfiles.fsh').withLocation([2, 1, 4, 25]);
      first.parent = 'CycleB';
      const second = new Profile('CycleB')
        .withFile('CycleProfiles.fsh')
        .withLocation([6, 1, 8, 25]);
      second.parent = 'CycleA';
      scopedDoc.profiles.set(first.name, first);
      scopedDoc.profiles.set(second.name, second);
      makeInstance('CyclicExample', first.name, 'shared')
        .withFile('CycleInstance.fsh')
        .withLocation([10, 1, 12, 25]);
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
      const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));

      scopedExporter.export();

      expect(loggerSpy.getAllMessages('error')).toHaveLength(2);
      expect(
        loggerSpy
          .getAllMessages('error')
          .filter(message => /Circular dependency detected/.test(message))
      ).toEqual([
        expect.stringMatching(/CycleA < CycleB < CycleA.*File: CycleProfiles\.fsh.*Line: 2 - 4/s)
      ]);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Cannot determine a safe version scope.*CyclicExample.*File: CycleInstance\.fsh.*Line: 10 - 12/s
      );
      expect(definitionCalls(jsonObserver, first.name)).toHaveLength(0);
      expect(deserializeObserver).not.toHaveBeenCalled();
      expect(scopedPkg.instances).toEqual([]);
      expect(scopedPkg.fshMap.size).toBe(0);
    });

    it('keeps a repeated configured name a no-op before insert preparation or probing', () => {
      configure([['r4', 'Patient/shared']]);
      const instance = makeInstance('RepeatedExample', 'Patient', 'shared');
      const metadataObserver = observe(jest.spyOn(scopedFisher, 'fishForMetadata'));
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));
      const frameObserver = observe(jest.spyOn(scopedFisher, 'inVersionScope'));
      const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));
      const exported = scopedExporter.exportInstance(instance);
      const invalidInsert = new InsertRule('');
      invalidInsert.ruleSet = 'MustNotBeExpanded';
      instance.rules.push(invalidInsert);

      expect(scopedExporter.exportInstance(instance)).toBeUndefined();

      expect(definitionCalls(metadataObserver, 'Patient')).toHaveLength(2);
      expect(definitionCalls(jsonObserver, 'Patient')).toHaveLength(1);
      expect(frameObserver).toHaveBeenCalledTimes(3);
      expect(
        deserializedDefinitions(
          deserializeObserver,
          'http://hl7.org/fhir/StructureDefinition/Patient'
        )
      ).toHaveLength(1);
      expect(instance.rules).toEqual([invalidInsert]);
      expect(scopedPkg.instances).toEqual([exported]);
      expect(scopedPkg.fshMap.size).toBe(1);
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it('retains the URL-only deserialization cache when version scoping is unconfigured', async () => {
      const profile = makeProfile('Patient', 'CachedPatient', { active: { fixedBoolean: true } });
      await loadDefinitions('example.r4', [profile]);
      scopedDefs.setVersionScopes(undefined);
      const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));
      const jsonObserver = observe(jest.spyOn(scopedFisher, 'fishForFHIR'));

      const first = scopedExporter.exportInstance(makeInstance('FirstCached', profile.name));
      const second = scopedExporter.exportInstance(makeInstance('SecondCached', profile.name));

      expect(first.toJSON()).toMatchObject({ resourceType: 'Patient', active: true });
      expect(second.toJSON()).toMatchObject({ resourceType: 'Patient', active: true });
      expect(definitionCalls(jsonObserver, profile.name)).toHaveLength(2);
      expect(deserializedDefinitions(deserializeObserver, profile.url)).toHaveLength(1);
      expect(scopedExporter.sdCache.size).toBe(1);
      expect(scopedExporter.sdCache.get(profile.url).type).toBe('Patient');
      expect(scopedPkg.instances).toEqual([first, second]);
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it('bypasses a cache warmed before version scoping was configured', async () => {
      const r4 = makeProfile('Patient', 'CacheSwitch', { active: { fixedBoolean: true } });
      const r4b = makeProfile('Patient', 'CacheSwitch', { active: { fixedBoolean: false } });
      await loadDefinitions('example.r4', [r4]);
      await loadDefinitions('example.r4b', [r4b]);
      scopedDefs.setVersionScopes(undefined);
      const warm = scopedExporter.exportInstance(makeInstance('WarmExample', r4.url));
      expect(warm.active).toBe(false);
      const cacheBefore = [...scopedExporter.sdCache];
      expect(cacheBefore).toHaveLength(1);
      configure([['r4', 'Patient/scoped']]);
      const deserializeObserver = observe(jest.spyOn(StructureDefinition, 'fromJSON'));

      const scoped = scopedExporter.exportInstance(makeInstance('ScopedExample', r4.url, 'scoped'));

      expect(scoped.toJSON()).toMatchObject({
        resourceType: 'Patient',
        id: 'scoped',
        active: true
      });
      expect([...scopedExporter.sdCache]).toEqual(cacheBefore);
      expect(deserializedDefinitions(deserializeObserver, r4.url)).toHaveLength(1);
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it('still diagnoses duplicate non-inline ids of the same resolved resource type', () => {
      configure([['r4', 'Patient/shared']]);
      makeInstance('FirstPatient', 'Patient', 'shared');
      makeInstance('SecondPatient', 'Patient', 'shared')
        .withFile('Duplicate.fsh')
        .withLocation([12, 1, 15, 35]);

      const exported = scopedExporter.export().instances;

      expect(exported).toHaveLength(2);
      expect(exported.map(instance => instance.resourceType)).toEqual(['Patient', 'Patient']);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Multiple instances of type Patient with id shared.*File: Duplicate\.fsh.*Line: 12 - 15/s
      );
    });

    it('infers inline usage once for a configured datatype instance', () => {
      configure([['r4', 'HumanName/shared']]);
      const instance = makeInstance('NameExample', 'HumanName', 'shared');
      assign(instance, 'family', 'Smith');

      const exported = scopedExporter.exportInstance(instance);

      expect(exported.family).toBe('Smith');
      expect(exported.resourceType).toBeUndefined();
      expect(exported._instanceMeta).toMatchObject({ sdType: 'HumanName', usage: 'Inline' });
      expect(instance.usage).toBe('Inline');
      expect(scopedPkg.fshMap.size).toBe(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /NameExample.*should only be used inline.*File: ScopedInstances\.fsh.*Line: 5 - 9/s
      );
      expect(loggerSpy.getAllMessages('error')).toEqual([]);
    });

    it('retains the abstract-specialization guard after resolving a configured membership', () => {
      configure([['r4', 'DomainResource/shared']]);
      const instance = makeInstance('AbstractExample', 'DomainResource', 'shared');

      expect(() => scopedExporter.exportInstance(instance)).toThrow(/abstract/i);

      expect(scopedPkg.instances).toEqual([]);
      expect(scopedPkg.fshMap.size).toBe(0);
      expect(scopedExporter.sdCache.size).toBe(0);
    });
  });

  it('should export a single instance', () => {
    const instance = new Instance('MyInstance');
    instance.instanceOf = 'Patient';
    doc.instances.set(instance.name, instance);
    const exported = exporter.export().instances;
    expect(exported.length).toBe(1);
  });

  it('should add source info for the exported instance to the package', () => {
    const instance = new Instance('MyInstance')
      .withFile('Examples.fsh')
      .withLocation([25, 3, 52, 33]);
    instance.instanceOf = 'Patient';
    doc.instances.set(instance.name, instance);
    const exported = exporter.export().instances;
    expect(exported.length).toBe(1);
    expect(pkg.fshMap.get('Patient-MyInstance.json')).toEqual({
      file: 'Examples.fsh',
      location: {
        startLine: 25,
        startColumn: 3,
        endLine: 52,
        endColumn: 33
      },
      fshName: 'MyInstance',
      fshType: 'Instance'
    });
  });

  it('should export multiple instances', () => {
    const instanceFoo = new Instance('Foo');
    instanceFoo.instanceOf = 'Patient';
    const instanceBar = new Instance('Bar');
    instanceBar.instanceOf = 'Patient';
    doc.instances.set(instanceFoo.name, instanceFoo);
    doc.instances.set(instanceBar.name, instanceBar);
    const exported = exporter.export().instances;
    expect(exported.length).toBe(2);
  });

  it('should still export instance if one fails', () => {
    const instanceFoo = new Instance('Foo');
    instanceFoo.instanceOf = 'Baz';
    const instanceBar = new Instance('Bar');
    instanceBar.instanceOf = 'Patient';
    doc.instances.set(instanceFoo.name, instanceFoo);
    doc.instances.set(instanceBar.name, instanceBar);
    const exported = exporter.export().instances;
    expect(exported.length).toBe(1);
    expect(exported[0]._instanceMeta.name).toBe('Bar');
  });

  it('should log a message with source information when the parent is not found', () => {
    const instance = new Instance('Bogus').withFile('Bogus.fsh').withLocation([2, 9, 4, 23]);
    instance.instanceOf = 'BogusParent';
    doc.instances.set(instance.name, instance);
    exporter.export();
    expect(loggerSpy.getLastMessage('error')).toMatch(/File: Bogus\.fsh.*Line: 2 - 4\D*/s);
  });

  it('should log a message with source information when the instanceOf is an abstract specialization', () => {
    const instance = new Instance('MyAbstractInstance')
      .withFile('Abstract.fsh')
      .withLocation([16, 1, 20, 27]);
    instance.instanceOf = 'DomainResource';
    doc.instances.set(instance.name, instance);
    const exported = exporter.export().instances;
    expect(exported.length).toBe(0);
    expect(loggerSpy.getLastMessage('error')).toMatch(/File: Abstract\.fsh.*Line: 16 - 20\D*/s);
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /The definition for MyAbstractInstance is an instance of an abstract resource: DomainResource/s
    );
  });

  it('should log a message with source information when the instanceOf is a profile whose nearest specialization is abstract', () => {
    const firstProfile = new Profile('ProfileOfSomethingAbstract');
    firstProfile.parent = 'DomainResource';
    doc.profiles.set(firstProfile.name, firstProfile);
    const secondProfile = new Profile('SecondaryProfile');
    secondProfile.parent = 'ProfileOfSomethingAbstract';
    doc.profiles.set(secondProfile.name, secondProfile);
    sdExporter.export();

    const instance = new Instance('MyAbstractInstance')
      .withFile('Abstract.fsh')
      .withLocation([17, 1, 23, 26]);
    instance.instanceOf = 'SecondaryProfile';
    doc.instances.set(instance.name, instance);

    const exported = exporter.export().instances;
    expect(exported.length).toBe(0);
    expect(loggerSpy.getLastMessage('error')).toMatch(/File: Abstract\.fsh.*Line: 17 - 23\D*/s);
    expect(loggerSpy.getLastMessage('error')).toMatch(
      /The definition for MyAbstractInstance is an instance of an abstract resource: DomainResource/s
    );
  });

  it('should warn when title and/or description is an empty string', () => {
    const instance = new Instance('MyInstance');
    instance.instanceOf = 'Patient';
    instance.title = '';
    instance.description = '';
    doc.instances.set(instance.name, instance);
    const exported = exporter.export().instances;

    expect(exported.length).toBe(1);

    expect(loggerSpy.getAllMessages('warn').length).toBe(2);
    expect(loggerSpy.getFirstMessage('warn')).toMatch(
      'Instance MyInstance has a title field that should not be empty.'
    );
    expect(loggerSpy.getLastMessage('warn')).toMatch(
      'Instance MyInstance has a description field that should not be empty.'
    );
  });

  it('should export instances with InstanceOf FSHy profile', () => {
    const profileFoo = new Profile('Foo');
    profileFoo.parent = 'Patient';
    const instanceBar = new Instance('Bar');
    instanceBar.instanceOf = 'Foo';
    doc.profiles.set(profileFoo.name, profileFoo);
    doc.instances.set(instanceBar.name, instanceBar);
    sdExporter.export();
    const exported = exporter.export().instances;
    expect(exported.length).toBe(1); // One instance is successfully exported because profile is defined
    expect(exported[0]._instanceMeta.name).toBe('Bar');
    expect(exported[0].resourceType).toBe('Patient');
  });

  it('should assign values on an instance', () => {
    const instance = new Instance('Bar');
    instance.instanceOf = 'Patient';
    const assignedValRule = new AssignmentRule('gender');
    const assignedFshCode = new FshCode('foo', 'http://foo.com');
    assignedValRule.value = assignedFshCode;
    instance.rules.push(assignedValRule);
    doc.instances.set(instance.name, instance);
    const exported = exporter.export().instances;
    expect(exported.length).toBe(1);
    expect(exported[0].gender).toBe('foo');
  });

  describe('#exportInstance', () => {
    let questionnaire: Profile;
    let patient: Profile;
    let respRate: Profile;
    let patientProf: Profile;
    let bundle: Profile;
    let communicationProf: Profile;
    let patientInstance: Instance;
    let patientProfInstance: Instance;
    let lipidInstance: Instance;
    let valueSetInstance: Instance;
    let respRateInstance: Instance;
    let bundleInstance: Instance;
    let carePlanInstance: Instance;
    let communicationInstance: Instance;
    let provenanceInstance: Instance;
    // Issue #1559 Bug Fix
    let patientInstance100: Instance;
    let patientInstance100x: Instance;
    let patientInstanceUsc: Instance;
    let patientInstance100MetaId: Instance;
    let patientInstance100MetaProfile1: Instance;
    let patientInstance100MetaProfiles: Instance;
    let patientInstanceUsc310: Instance;
    let patientInstanceUsc400: Instance;

    beforeEach(() => {
      questionnaire = new Profile('TestQuestionnaire');
      questionnaire.parent = 'Questionnaire';
      doc.profiles.set(questionnaire.name, questionnaire);
      patient = new Profile('TestPatient');
      patient.parent = 'Patient';
      doc.profiles.set(patient.name, patient);
      patientProf = new Profile('TestPatientProf');
      patientProf.parent = 'patient-proficiency';
      doc.profiles.set(patientProf.name, patientProf);
      respRate = new Profile('TestRespRate');
      respRate.parent = 'resprate';
      doc.profiles.set(respRate.name, respRate);
      bundle = new Profile('TestBundle');
      bundle.parent = 'Bundle';
      doc.profiles.set(bundle.name, bundle);
      communicationProf = new Profile('TestCommunication');
      communicationProf.parent = 'Communication';
      doc.profiles.set(communicationProf.name, communicationProf);
      patientInstance = new Instance('Bar')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstance.instanceOf = 'TestPatient';
      doc.instances.set(patientInstance.name, patientInstance);
      patientProfInstance = new Instance('Baz');
      patientProfInstance.instanceOf = 'TestPatientProf';
      doc.instances.set(patientProfInstance.name, patientProfInstance);
      carePlanInstance = new Instance('C');
      carePlanInstance.instanceOf = 'CarePlan';
      doc.instances.set(carePlanInstance.name, carePlanInstance);
      const carePlanStatus = new AssignmentRule('status');
      carePlanStatus.value = new FshCode('draft');
      const carePlanIntent = new AssignmentRule('intent');
      carePlanIntent.value = new FshCode('plan');
      const carePlanSubject = new AssignmentRule('subject');
      carePlanSubject.value = new FshReference('Patient/fake');
      carePlanInstance.rules.push(carePlanStatus, carePlanIntent, carePlanSubject);
      lipidInstance = new Instance('Bam')
        .withFile('LipidInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      lipidInstance.instanceOf = 'lipidprofile';
      doc.instances.set(lipidInstance.name, lipidInstance);
      valueSetInstance = new Instance('Boom');
      valueSetInstance.instanceOf = 'ValueSet';
      doc.instances.set(valueSetInstance.name, valueSetInstance);
      respRateInstance = new Instance('Bang');
      respRateInstance.instanceOf = 'TestRespRate';
      doc.instances.set(respRateInstance.name, respRateInstance);
      bundleInstance = new Instance('Pow');
      bundleInstance.instanceOf = 'TestBundle';
      doc.instances.set(bundleInstance.name, bundleInstance);
      communicationInstance = new Instance('CommunicationInstance');
      communicationInstance.instanceOf = 'TestCommunication';
      doc.instances.set(communicationInstance.name, communicationInstance);
      provenanceInstance = new Instance('MyProvenance')
        .withFile('ProvenanceInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      provenanceInstance.instanceOf = 'Provenance';
      const prvRecordedRule = new AssignmentRule('recorded');
      prvRecordedRule.value = '2015-06-27T08:39:24+10:00';
      const prvWhoRule = new AssignmentRule('agent.who');
      prvWhoRule.value = new FshReference('Practitioner/Bob');
      provenanceInstance.rules = [prvRecordedRule, prvWhoRule];
      doc.instances.set(provenanceInstance.name, provenanceInstance);
      // Issue #1559 Bug Fix
      patientInstance100 = new Instance('Biz100')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstance100.instanceOf = 'TestPatient';
      doc.instances.set(patientInstance100.name, patientInstance100);
      patientInstance100x = new Instance('BizBad')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstance100x.instanceOf = 'TestPatient|unknown|version';
      doc.instances.set(patientInstance100x.name, patientInstance100x);
      patientInstanceUsc = new Instance('BizUSCore')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstanceUsc.instanceOf =
        'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|3.1.0';
      doc.instances.set(patientInstanceUsc.name, patientInstanceUsc);
      patientInstance100MetaId = new Instance('Biz100MetaId')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstance100MetaId.instanceOf = 'TestPatient';
      const assignmentMetaIdRule = new AssignmentRule('meta.id');
      assignmentMetaIdRule.value = 'ID.Biz100-0001';
      patientInstance100MetaId.rules.push(assignmentMetaIdRule);
      doc.instances.set(patientInstance100MetaId.name, patientInstance100MetaId);
      patientInstance100MetaProfile1 = new Instance('Biz100MetaProfile1')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstance100MetaProfile1.instanceOf = 'TestPatient';
      const assignmentMetaProfile1Rule = new AssignmentRule('meta.profile[+]');
      assignmentMetaProfile1Rule.value = new FshCanonical(
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatientProf'
      );
      patientInstance100MetaProfile1.rules.push(assignmentMetaProfile1Rule);
      doc.instances.set(patientInstance100MetaProfile1.name, patientInstance100MetaProfile1);
      patientInstance100MetaProfiles = new Instance('Biz100MetaProfiles')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstance100MetaProfiles.instanceOf = 'TestPatient';
      const assignmentMetaProfilesRule1 = new AssignmentRule('meta.profile[+]');
      assignmentMetaProfilesRule1.value = new FshCanonical(
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatientProf'
      );
      patientInstance100MetaProfiles.rules.push(assignmentMetaProfilesRule1);
      const assignmentMetaProfilesRule2 = new AssignmentRule('meta.profile[+]');
      assignmentMetaProfilesRule2.value = new FshCanonical(
        'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient'
      );
      assignmentMetaProfilesRule2.value.version = '3.1.0';
      patientInstance100MetaProfiles.rules.push(assignmentMetaProfilesRule2);
      doc.instances.set(patientInstance100MetaProfiles.name, patientInstance100MetaProfiles);
      patientInstanceUsc310 = new Instance('BizUSCore310')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstanceUsc310.instanceOf =
        'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|3.1.0';
      doc.instances.set(patientInstanceUsc310.name, patientInstanceUsc310);
      patientInstanceUsc400 = new Instance('BizUSCore400')
        .withFile('PatientInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      patientInstanceUsc400.instanceOf =
        'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|4.0.0';
      doc.instances.set(patientInstanceUsc400.name, patientInstanceUsc400);
    });

    // Setting resourceType

    it('should set resourceType to the base resource type we are making an instance of', () => {
      const boo = new Instance('Boo');
      boo.instanceOf = 'Patient';
      const exported = exportInstance(boo);
      expect(exported.resourceType).toBe('Patient');
    });

    it('should set resourceType to the base resource type for the profile we are making an instance of', () => {
      const exported = exportInstance(patientInstance);
      expect(exported.resourceType).toBe('Patient');
    });

    // Setting Metadata
    it('should set meta.profile to the defining profile URL we are making an instance of', () => {
      const exported = exportInstance(patientInstance);
      expect(exported.meta).toEqual({
        profile: ['http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient']
      });
    });

    describe('Issue #1559 Bug Fix', () => {
      it('should throw Error when requested version is not in scope', () => {
        const t = () => {
          exportInstance(patientInstance100x);
        };
        expect(t).toThrow(InstanceOfNotDefinedError);
        expect(t).toThrow('InstanceOf TestPatient|unknown|version not found for BizBad');
      });

      it('should set meta.profile (non-existent meta) to the defining profile canonical URL with profile name and canonical version', () => {
        // patientInstance100.instanceOf = `TestPatient`;
        const exported100 = exportInstance(patientInstance100);
        expect(exported100.meta).toEqual({
          profile: ['http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient']
        });
      });

      it('should set meta.profile (non-existent meta) to the defining profile canonical URL with version', () => {
        // patientInstanceUsc.instanceOf = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|3.1.0';
        const exported = exportInstance(patientInstanceUsc);
        expect(exported.meta).toEqual({
          profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|3.1.0']
        });
      });

      it('should set meta.profile (only meta.id) to the defining profile URL with canonical version', () => {
        // patientInstance100MetaId.instanceOf = 'TestPatient';
        const exported = exportInstance(patientInstance100MetaId);
        expect(exported.meta).toEqual({
          id: 'ID.Biz100-0001',
          profile: ['http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient']
        });
      });

      it('should set meta.profile (single meta.profile) to the defining profile URL with canonical version', () => {
        // patientInstance100MetaProfile1.instanceOf = 'TestPatient';
        const exported = exportInstance(patientInstance100MetaProfile1);
        expect(exported.meta).toEqual({
          profile: [
            'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient',
            'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatientProf'
          ]
        });
      });

      it('should set meta.profile (multiple meta.profile) to the defining profile URL with canonical version', () => {
        // patientInstance100MetaProfiles.instanceOf = 'TestPatient';
        const exported = exportInstance(patientInstance100MetaProfiles);
        expect(exported.meta).toEqual({
          profile: [
            'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient',
            'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatientProf',
            'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|3.1.0'
          ]
        });
      });

      it('should set meta.profile (non-existent meta) to the proper profile canonical URL with version for which there are two different versions of the profile in scope', () => {
        // patientInstanceUsc310.instanceOf = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|3.1.0';
        // patientInstanceUsc400.instanceOf = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|4.0.0';
        let exported = exportInstance(patientInstanceUsc310);
        expect(exported.meta).toEqual({
          profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|3.1.0']
        });

        exported = exportInstance(patientInstanceUsc400);
        expect(exported.meta).toEqual({
          profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient|4.0.0']
        });
      });
    });

    it('should not set meta.profile when we are making an instance of a base resource', () => {
      const boo = new Instance('Boo');
      boo.instanceOf = 'Patient';
      const exported = exportInstance(boo);
      expect(exported.meta).toBeUndefined();
    });

    it('should set meta.profile with the InstanceOf profile before checking for required elements', () => {
      /*
       * meta 1..1 MS
       * meta.profile 1..* MS
       */
      const metaMS = new FlagRule('meta');
      metaMS.mustSupport = true;
      const metaCard = new CardRule('meta');
      metaCard.min = 1;
      metaCard.max = '1';
      const metaProfileMS = new FlagRule('meta.profile');
      metaProfileMS.mustSupport = true;
      const metaProfileCard = new CardRule('meta.profile');
      metaProfileCard.min = 1;
      metaProfileCard.max = '*';
      patient.rules.push(metaMS, metaCard, metaProfileMS, metaProfileCard);

      const exported = exportInstance(patientInstance);
      expect(exported.meta.profile).toHaveLength(1);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should only set meta.profile with one profile when profile is set on the InstanceOf profile', () => {
      const patientAbstractProfile = new Profile('MyPatientAbstract');
      patientAbstractProfile.parent = 'Patient';
      /*
       * meta 1..1 MS
       * meta.profile 1..* MS
       * meta.profile ^slicing.discriminator.type = #pattern
       * meta.profile ^slicing.discriminator.path = "$this"
       * meta.profile contains supportedPatientProfile 1..1
       */
      const metaMS = new FlagRule('meta');
      metaMS.mustSupport = true;
      const metaCard = new CardRule('meta');
      metaCard.min = 1;
      metaCard.max = '1';
      const metaProfileMS = new FlagRule('meta.profile');
      metaProfileMS.mustSupport = true;
      const metaProfileCard = new CardRule('meta.profile');
      metaProfileCard.min = 1;
      metaProfileCard.max = '*';
      const typeCaretRule = new CaretValueRule('meta.profile');
      typeCaretRule.caretPath = 'slicing.discriminator.type';
      typeCaretRule.value = new FshCode('pattern');
      const pathCaretRule = new CaretValueRule('meta.profile');
      pathCaretRule.caretPath = 'slicing.discriminator.path';
      pathCaretRule.value = '$this';
      const containsRule = new ContainsRule('meta.profile');
      containsRule.items = [{ name: 'supportedPatientProfile' }];
      const cardRule = new CardRule('meta.profile[supportedPatientProfile]');
      cardRule.min = 1;
      cardRule.max = '1';
      patientAbstractProfile.rules.push(
        metaMS,
        metaCard,
        metaProfileMS,
        metaProfileCard,
        typeCaretRule,
        pathCaretRule,
        containsRule,
        cardRule
      );

      const patientProfile = new Profile('MyPatient');
      patientProfile.parent = 'MyPatientAbstract';
      // * meta.profile[supportedPatientProfile] = Canonical(MyPatient)
      const metaProfileAssignment = new AssignmentRule('meta.profile[supportedPatientProfile]');
      metaProfileAssignment.value = new FshCanonical('MyPatient');
      patientProfile.rules.push(metaProfileAssignment);
      doc.profiles.set(patientAbstractProfile.name, patientAbstractProfile);
      doc.profiles.set(patientProfile.name, patientProfile);

      const patientInstance = new Instance('MyPatientInstance');
      patientInstance.instanceOf = 'MyPatient';
      // * name[0].family = "LastName"
      const patientAssignmentRule = new AssignmentRule('name[0].family');
      patientAssignmentRule.value = 'LastName';
      patientInstance.rules.push(patientAssignmentRule);

      const exported = exportInstance(patientInstance);
      expect(exported.meta.profile).toHaveLength(1);
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/MyPatient'
      ]);
    });

    it('should add the InstanceOf profile as the first meta.profile if it is not added by any rules', () => {
      /*
       * meta 1..1 MS
       * meta.profile 1..* MS
       * meta.profile ^slicing.discriminator.type = #pattern
       * meta.profile ^slicing.discriminator.path = "$this"
       */
      const metaMS = new FlagRule('meta');
      metaMS.mustSupport = true;
      const metaCard = new CardRule('meta');
      metaCard.min = 1;
      metaCard.max = '1';
      const metaProfileMS = new FlagRule('meta.profile');
      metaProfileMS.mustSupport = true;
      const metaProfileCard = new CardRule('meta.profile');
      metaProfileCard.min = 1;
      metaProfileCard.max = '*';
      const typeCaretRule = new CaretValueRule('meta.profile');
      typeCaretRule.caretPath = 'slicing.discriminator.type';
      typeCaretRule.value = new FshCode('pattern');
      const pathCaretRule = new CaretValueRule('meta.profile');
      pathCaretRule.caretPath = 'slicing.discriminator.path';
      pathCaretRule.value = '$this';
      patient.rules.push(
        metaMS,
        metaCard,
        metaProfileMS,
        metaProfileCard,
        typeCaretRule,
        pathCaretRule
      );

      // * name[0].family = "LastName"
      // * meta.profile[+] = "http://example.org/fhir/StructureDefinition/OtherPatient"
      const patientAssignmentRule = new AssignmentRule('name[0].family');
      patientAssignmentRule.value = 'LastName';
      const otherProfileRule = new AssignmentRule('meta.profile[+]');
      otherProfileRule.value = 'http://example.org/fhir/StructureDefinition/OtherPatient';
      patientInstance.rules.push(patientAssignmentRule, otherProfileRule);

      const exported = exportInstance(patientInstance);
      expect(exported.meta.profile).toHaveLength(2);
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient',
        'http://example.org/fhir/StructureDefinition/OtherPatient'
      ]);
    });

    it('should set meta.profile without the unversioned InstanceOf profile if a versioned InstanceOf profile is present', () => {
      /*
       * meta 1..1 MS
       * meta.profile 1..* MS
       * meta.profile ^slicing.discriminator.type = #pattern
       * meta.profile ^slicing.discriminator.path = "$this"
       * meta.profile contains supportedProfile 1..1
       * meta.profile[supportedProfile] = Canonical(TestPatient|0.1.0)
       */
      const metaMS = new FlagRule('meta');
      metaMS.mustSupport = true;
      const metaCard = new CardRule('meta');
      metaCard.min = 1;
      metaCard.max = '1';
      const metaProfileMS = new FlagRule('meta.profile');
      metaProfileMS.mustSupport = true;
      const metaProfileCard = new CardRule('meta.profile');
      metaProfileCard.min = 1;
      metaProfileCard.max = '*';
      const typeCaretRule = new CaretValueRule('meta.profile');
      typeCaretRule.caretPath = 'slicing.discriminator.type';
      typeCaretRule.value = new FshCode('pattern');
      const pathCaretRule = new CaretValueRule('meta.profile');
      pathCaretRule.caretPath = 'slicing.discriminator.path';
      pathCaretRule.value = '$this';
      const containsRule = new ContainsRule('meta.profile');
      containsRule.items = [{ name: 'supportedProfile' }];
      const cardRule = new CardRule('meta.profile[supportedProfile]');
      cardRule.min = 1;
      cardRule.max = '1';
      const supportedProfileCanonical = new AssignmentRule('meta.profile[supportedProfile]');
      supportedProfileCanonical.value = new FshCanonical('TestPatient');
      supportedProfileCanonical.value.version = '0.1.0';
      patient.rules.push(
        metaMS,
        metaCard,
        metaProfileMS,
        metaProfileCard,
        typeCaretRule,
        pathCaretRule,
        containsRule,
        cardRule,
        supportedProfileCanonical
      );

      // * name[0].family = "LastName"
      const patientAssignmentRule = new AssignmentRule('name[0].family');
      patientAssignmentRule.value = 'LastName';
      patientInstance.rules.push(patientAssignmentRule);

      const exported = exportInstance(patientInstance);
      expect(exported.meta.profile).toHaveLength(1);
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient|0.1.0'
      ]);
    });

    it('should keep the unversioned InstanceOf in meta.profile if it is also added by a rule on the profile', () => {
      /*
       * meta 1..1 MS
       * meta.profile 2..* MS
       * meta.profile ^slicing.discriminator.type = #pattern
       * meta.profile ^slicing.discriminator.path = "$this"
       * meta.profile contains supportedProfile 1..1 and unversionedProfile 1..1
       * meta.profile[supportedProfile] = Canonical(TestPatient|0.1.0)
       * meta.profile[unversionedProfile] = Canonical(TestPatient)
       */
      const metaMS = new FlagRule('meta');
      metaMS.mustSupport = true;
      const metaCard = new CardRule('meta');
      metaCard.min = 1;
      metaCard.max = '1';
      const metaProfileMS = new FlagRule('meta.profile');
      metaProfileMS.mustSupport = true;
      const metaProfileCard = new CardRule('meta.profile');
      metaProfileCard.min = 2;
      metaProfileCard.max = '*';
      const typeCaretRule = new CaretValueRule('meta.profile');
      typeCaretRule.caretPath = 'slicing.discriminator.type';
      typeCaretRule.value = new FshCode('pattern');
      const pathCaretRule = new CaretValueRule('meta.profile');
      pathCaretRule.caretPath = 'slicing.discriminator.path';
      pathCaretRule.value = '$this';
      const containsRule = new ContainsRule('meta.profile');
      containsRule.items = [{ name: 'supportedProfile' }, { name: 'unversionedProfile' }];
      const supportedCardRule = new CardRule('meta.profile[supportedProfile]');
      supportedCardRule.min = 1;
      supportedCardRule.max = '1';
      const supportedProfileCanonical = new AssignmentRule('meta.profile[supportedProfile]');
      supportedProfileCanonical.value = new FshCanonical('TestPatient');
      supportedProfileCanonical.value.version = '0.1.0';
      const unversionedCardRule = new CardRule('meta.profile[unversionedProfile]');
      unversionedCardRule.min = 1;
      unversionedCardRule.max = '1';
      const unversionedProfileCanonical = new AssignmentRule('meta.profile[unversionedProfile]');
      unversionedProfileCanonical.value = new FshCanonical('TestPatient');
      patient.rules.push(
        metaMS,
        metaCard,
        metaProfileMS,
        metaProfileCard,
        typeCaretRule,
        pathCaretRule,
        containsRule,
        supportedCardRule,
        supportedProfileCanonical,
        unversionedCardRule,
        unversionedProfileCanonical
      );

      // * name[0].family = "LastName"
      const patientAssignmentRule = new AssignmentRule('name[0].family');
      patientAssignmentRule.value = 'LastName';
      patientInstance.rules.push(patientAssignmentRule);

      const exported = exportInstance(patientInstance);
      expect(exported.meta.profile).toHaveLength(2);
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient|0.1.0',
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient'
      ]);
    });

    it('should keep the unversioned InstanceOf in meta.profile if it is also added by a rule on the instance', () => {
      /*
       * meta 1..1 MS
       * meta.profile 1..* MS
       * meta.profile ^slicing.discriminator.type = #pattern
       * meta.profile ^slicing.discriminator.path = "$this"
       * meta.profile contains supportedProfile 1..1
       * meta.profile[supportedProfile] = Canonical(TestPatient|0.1.0)
       */
      const metaMS = new FlagRule('meta');
      metaMS.mustSupport = true;
      const metaCard = new CardRule('meta');
      metaCard.min = 1;
      metaCard.max = '1';
      const metaProfileMS = new FlagRule('meta.profile');
      metaProfileMS.mustSupport = true;
      const metaProfileCard = new CardRule('meta.profile');
      metaProfileCard.min = 1;
      metaProfileCard.max = '*';
      const typeCaretRule = new CaretValueRule('meta.profile');
      typeCaretRule.caretPath = 'slicing.discriminator.type';
      typeCaretRule.value = new FshCode('pattern');
      const pathCaretRule = new CaretValueRule('meta.profile');
      pathCaretRule.caretPath = 'slicing.discriminator.path';
      pathCaretRule.value = '$this';
      const containsRule = new ContainsRule('meta.profile');
      containsRule.items = [{ name: 'supportedProfile' }];
      const cardRule = new CardRule('meta.profile[supportedProfile]');
      cardRule.min = 1;
      cardRule.max = '1';
      const supportedProfileCanonical = new AssignmentRule('meta.profile[supportedProfile]');
      supportedProfileCanonical.value = new FshCanonical('TestPatient');
      supportedProfileCanonical.value.version = '0.1.0';
      patient.rules.push(
        metaMS,
        metaCard,
        metaProfileMS,
        metaProfileCard,
        typeCaretRule,
        pathCaretRule,
        containsRule,
        cardRule,
        supportedProfileCanonical
      );

      // * name[0].family = "LastName"
      // * meta.profile[+] = Canonical(TestPatient|0.1.0)
      // * meta.profile[+] = Canonical(TestPatient)
      const patientAssignmentRule = new AssignmentRule('name[0].family');
      patientAssignmentRule.value = 'LastName';
      const versionedProfileRule = new AssignmentRule('meta.profile[+]');
      versionedProfileRule.value = new FshCanonical('TestPatient');
      versionedProfileRule.value.version = '0.1.0';
      const unversionedProfileRule = new AssignmentRule('meta.profile[+]');
      unversionedProfileRule.value = new FshCanonical('TestPatient');

      patientInstance.rules.push(
        patientAssignmentRule,
        versionedProfileRule,
        unversionedProfileRule
      );

      const exported = exportInstance(patientInstance);
      expect(exported.meta.profile).toHaveLength(2);
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient|0.1.0',
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient'
      ]);
    });

    it('should set meta.profile on all instances when setMetaProfile is always', () => {
      tank.config.instanceOptions = { setMetaProfile: 'always' };
      const boo = new Instance('Boo');
      boo.instanceOf = patient.id;
      const spooky = new Instance('Skeleton');
      spooky.instanceOf = patient.id;
      spooky.usage = 'Inline';
      const booInstance = exportInstance(boo);
      const spookyInstance = exportInstance(spooky);
      expect(booInstance.meta).toEqual({
        profile: [`${tank.config.canonical}/StructureDefinition/${patient.id}`]
      });
      expect(booInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
      expect(spookyInstance.meta).toEqual({
        profile: [`${tank.config.canonical}/StructureDefinition/${patient.id}`]
      });
      expect(spookyInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
    });

    it('should set meta.profile on all instances when setMetaProfile is not set', () => {
      tank.config.instanceOptions = {};
      const boo = new Instance('Boo');
      boo.instanceOf = patient.id;
      const spooky = new Instance('Skeleton');
      spooky.instanceOf = patient.id;
      spooky.usage = 'Inline';
      const booInstance = exportInstance(boo);
      const spookyInstance = exportInstance(spooky);
      expect(booInstance.meta).toEqual({
        profile: [`${tank.config.canonical}/StructureDefinition/${patient.id}`]
      });
      expect(booInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
      expect(spookyInstance.meta).toEqual({
        profile: [`${tank.config.canonical}/StructureDefinition/${patient.id}`]
      });
      expect(spookyInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
    });

    it('should set meta.profile on no instances when setMetaProfile is never', () => {
      tank.config.instanceOptions = { setMetaProfile: 'never' };
      const boo = new Instance('Boo');
      boo.instanceOf = patient.id;
      const spooky = new Instance('Skeleton');
      spooky.instanceOf = patient.id;
      spooky.usage = 'Inline';
      const booInstance = exportInstance(boo);
      const spookyInstance = exportInstance(spooky);
      expect(booInstance.meta).toBeUndefined();
      expect(booInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
      expect(spookyInstance.meta).toBeUndefined();
      expect(spookyInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
    });

    it('should set meta.profile on inline instances when setMetaProfile is inline-only', () => {
      tank.config.instanceOptions = { setMetaProfile: 'inline-only' };
      const boo = new Instance('Boo');
      boo.instanceOf = patient.id;
      const spooky = new Instance('Skeleton');
      spooky.instanceOf = patient.id;
      spooky.usage = 'Inline';
      const booInstance = exportInstance(boo);
      const spookyInstance = exportInstance(spooky);
      expect(booInstance.meta).toBeUndefined();
      expect(booInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
      expect(spookyInstance.meta).toEqual({
        profile: [`${tank.config.canonical}/StructureDefinition/${patient.id}`]
      });
      expect(spookyInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
    });

    it('should set meta.profile on non-inline instances when setMetaProfile is standalone-only', () => {
      tank.config.instanceOptions = { setMetaProfile: 'standalone-only' };
      const boo = new Instance('Boo');
      boo.instanceOf = patient.id;
      const spooky = new Instance('Skeleton');
      spooky.instanceOf = patient.id;
      spooky.usage = 'Inline';
      const booInstance = exportInstance(boo);
      const spookyInstance = exportInstance(spooky);
      expect(booInstance.meta).toEqual({
        profile: [`${tank.config.canonical}/StructureDefinition/${patient.id}`]
      });
      expect(booInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
      expect(spookyInstance.meta).toBeUndefined();
      expect(spookyInstance._instanceMeta.instanceOfUrl).toBe(
        `${tank.config.canonical}/StructureDefinition/${patient.id}`
      );
    });

    it('should automatically set the URL property on definition instances', () => {
      const codeSystemInstance = new Instance('TestInstance');
      codeSystemInstance.instanceOf = 'CodeSystem';
      codeSystemInstance.usage = 'Definition';
      const exported = exportInstance(codeSystemInstance);
      expect(exported.url).toBe('http://hl7.org/fhir/us/minimal/CodeSystem/TestInstance');
    });

    it('should not automatically set the URL property on definition instances if the URL is set explicitly', () => {
      const codeSystemInstance = new Instance('TestInstance');
      codeSystemInstance.instanceOf = 'CodeSystem';
      codeSystemInstance.usage = 'Definition';

      const urlRule = new AssignmentRule('url');
      urlRule.value = 'http://someDifferentCanonical.org/testInstance';
      codeSystemInstance.rules.push(urlRule);
      const exported = exportInstance(codeSystemInstance);
      expect(exported.url).toBe('http://someDifferentCanonical.org/testInstance');
    });

    it('should not automatically set the URL property on definition instances if the profile does not support URL setting', () => {
      const patientInstance = new Instance('TestInstance');
      patientInstance.instanceOf = 'Patient';
      patientInstance.usage = 'Definition';

      const exported = exportInstance(patientInstance);
      expect(exported.url).toBeUndefined();
    });

    it('should set an extension on meta.profile when no rules set values on meta.profile', () => {
      // Extension: SimpleExt
      const simpleExt = new Extension('SimpleExt');
      doc.extensions.set(simpleExt.name, simpleExt);
      // * meta.profile.extension[SimpleExt].valueString = "simple string"
      const metaProfileExtension = new AssignmentRule(
        'meta.profile.extension[SimpleExt].valueString'
      );
      metaProfileExtension.value = 'simple string';
      patientInstance.rules.push(metaProfileExtension);
      const exported = exportInstance(patientInstance);
      // since meta.profile[0] has child elements but no value, the best guess is that
      // the user expects us to fill in that value using instanceOf, and that they want
      // those child elements to be at the same index as the instanceOf value.
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient'
      ]);
      expect(exported.meta._profile[0].extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
          valueString: 'simple string'
        }
      ]);
    });

    it('should set an extension on meta.profile when a rule sets the InstanceOf url on meta.profile', () => {
      // Extension: SimpleExt
      const simpleExt = new Extension('SimpleExt');
      doc.extensions.set(simpleExt.name, simpleExt);
      // * meta.profile = "http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient"
      // * meta.profile.extension[SimpleExt].valueString = "simple string"
      const metaProfileValue = new AssignmentRule('meta.profile');
      metaProfileValue.value = 'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient';
      const metaProfileExtension = new AssignmentRule(
        'meta.profile.extension[SimpleExt].valueString'
      );
      metaProfileExtension.value = 'simple string';
      patientInstance.rules.push(metaProfileValue, metaProfileExtension);
      const exported = exportInstance(patientInstance);
      // since meta.profile already contains a value of instanceOf, nothing changes in either array.
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient'
      ]);
      expect(exported.meta._profile[0].extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
          valueString: 'simple string'
        }
      ]);
    });

    it('should set an extension on meta.profile when a rule sets a non-InstanceOf url on meta.profile', () => {
      // Extension: SimpleExt
      const simpleExt = new Extension('SimpleExt');
      doc.extensions.set(simpleExt.name, simpleExt);
      // * meta.profile = "http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient"
      // * meta.profile.extension[SimpleExt].valueString = "simple string"
      const metaProfileValue = new AssignmentRule('meta.profile');
      metaProfileValue.value =
        'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient';
      const metaProfileExtension = new AssignmentRule(
        'meta.profile.extension[SimpleExt].valueString'
      );
      metaProfileExtension.value = 'simple string';
      patientInstance.rules.push(metaProfileValue, metaProfileExtension);
      const exported = exportInstance(patientInstance);
      // in this case, since profile[0] has both a value and a child element before receiving instanceOf,
      // keep those aligned.
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient',
        'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient'
      ]);
      expect(exported.meta._profile).toEqual([
        null,
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueString: 'simple string'
            }
          ]
        }
      ]);
    });

    it('should set a non-InstanceOf url and an extension on meta.profile at the same non-zero index', () => {
      // Extension: SimpleExt
      const simpleExt = new Extension('SimpleExt');
      doc.extensions.set(simpleExt.name, simpleExt);
      // * meta.profile[1] = "http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient"
      // * meta.profile[1].extension[SimpleExt].valueString = "simple string"
      const metaProfileValue = new AssignmentRule('meta.profile[1]');
      metaProfileValue.value =
        'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient';
      const metaProfileExtension = new AssignmentRule(
        'meta.profile[1].extension[SimpleExt].valueString'
      );
      metaProfileExtension.value = 'simple string';
      patientInstance.rules.push(metaProfileValue, metaProfileExtension);
      const exported = exportInstance(patientInstance);
      // in this case, since profile[1] has both a value and a child element before receiving instanceOf,
      // keep those aligned, and put instanceOf at profile[0]
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient',
        'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient'
      ]);
      expect(exported.meta._profile).toEqual([
        null,
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueString: 'simple string'
            }
          ]
        }
      ]);
    });

    it('should set InstanceOf and non-InstanceOf urls in meta.profile alongside extensions', () => {
      // Extension: SimpleExt
      const simpleExt = new Extension('SimpleExt');
      doc.extensions.set(simpleExt.name, simpleExt);
      // * meta.profile[0] = "http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient"
      // * meta.profile[0].extension[SimpleExt].valueString = "simple string"
      // * meta.profile[1] = "http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient"
      // * meta.profile[1].extension[SimpleExt].valueString = "less simple string"
      const metaProfileZero = new AssignmentRule('meta.profile[0]');
      metaProfileZero.value = 'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient';
      const metaExtensionZero = new AssignmentRule(
        'meta.profile[0].extension[SimpleExt].valueString'
      );
      metaExtensionZero.value = 'simple string';
      const metaProfileOne = new AssignmentRule('meta.profile[1]');
      metaProfileOne.value = 'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient';
      const metaExtensionOne = new AssignmentRule(
        'meta.profile[1].extension[SimpleExt].valueString'
      );
      metaExtensionOne.value = 'less simple string';
      patientInstance.rules.push(
        metaProfileZero,
        metaExtensionZero,
        metaProfileOne,
        metaExtensionOne
      );
      const exported = exportInstance(patientInstance);
      // since a rule sets the InstanceOf url, we don't expect anything to change after the rules are applied.
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient',
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient'
      ]);
      expect(exported.meta._profile).toEqual([
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueString: 'simple string'
            }
          ]
        },
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueString: 'less simple string'
            }
          ]
        }
      ]);
    });

    it('should keep meta.profile and child elements of meta.profile aligned when removing duplicates from meta.profile', () => {
      // Extension: SimpleExt
      const simpleExt = new Extension('SimpleExt');
      doc.extensions.set(simpleExt.name, simpleExt);
      // * meta.profile[0] = "http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient"
      // * meta.profile[0].extension[SimpleExt].valueString = "this will be first"
      // * meta.profile[1] = "http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient"
      // * meta.profile[1].extension[SimpleExt].valueString = "this will be second"
      // * meta.profile[1].id = "use-this"
      const metaProfileZero = new AssignmentRule('meta.profile[0]');
      metaProfileZero.value = 'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient';
      const metaExtensionZero = new AssignmentRule(
        'meta.profile[0].extension[SimpleExt].valueString'
      );
      metaExtensionZero.value = 'this will be first';
      const metaProfileOne = new AssignmentRule('meta.profile[1]');
      metaProfileOne.value = 'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient';
      const metaExtensionOne = new AssignmentRule(
        'meta.profile[1].extension[SimpleExt].valueString'
      );
      metaExtensionOne.value = 'this will be second';
      const metaIdOne = new AssignmentRule('meta.profile[1].id');
      metaIdOne.value = 'use-this';
      patientInstance.rules.push(
        metaProfileZero,
        metaExtensionZero,
        metaProfileOne,
        metaExtensionOne,
        metaIdOne
      );
      const exported = exportInstance(patientInstance);
      // we expect the duplicate DifferentPatient to be removed.
      // since the extensions are different, we take the union
      // see https://hl7.org/fhir/R5/resource.html#profile-tags
      expect(exported.meta.profile).toEqual([
        'http://hl7.org/fhir/us/minimal/StructureDefinition/TestPatient',
        'http://hl7.org/fhir/us/minimal/StructureDefinition/DifferentPatient'
      ]);
      expect(exported.meta._profile).toEqual([
        null,
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueString: 'this will be first'
            },
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueString: 'this will be second'
            }
          ],
          id: 'use-this'
        }
      ]);
    });

    // Setting instance id
    it('should set id to instance name by default', () => {
      const myExamplePatient = new Instance('MyExample');
      myExamplePatient.instanceOf = 'Patient';
      const exported = exportInstance(myExamplePatient);
      const expectedInstanceJSON = {
        resourceType: 'Patient',
        id: 'MyExample'
      };
      expect(exported.toJSON()).toEqual(expectedInstanceJSON);
    });

    it('should overwrite id if it is set by a rule', () => {
      const myExamplePatient = new Instance('MyExample');
      myExamplePatient.instanceOf = 'Patient';
      const assignedValRule = new AssignmentRule('id');
      assignedValRule.value = 'PatientA';
      myExamplePatient.rules.push(assignedValRule);
      const exported = exportInstance(myExamplePatient);
      const expectedInstanceJSON = {
        resourceType: 'Patient',
        id: 'PatientA'
      };
      expect(exported.toJSON()).toEqual(expectedInstanceJSON);
    });

    it('should log a message when the instance has an invalid id', () => {
      const myExamplePatient = new Instance('MyExample')
        .withFile('Some.fsh')
        .withLocation([3, 6, 6, 45]);
      myExamplePatient.instanceOf = 'Patient';
      const assignedValRule = new AssignmentRule('id')
        .withFile('Some.fsh')
        .withLocation([5, 0, 6, 45]);
      assignedValRule.value = 'Some Patient';
      myExamplePatient.rules.push(assignedValRule);
      const exported = exportInstance(myExamplePatient);
      const expectedInstanceJSON = {
        resourceType: 'Patient',
        id: 'Some Patient'
      };
      expect(exported.toJSON()).toEqual(expectedInstanceJSON);
      expect(loggerSpy.getLastMessage()).toMatch(/does not represent a valid FHIR id/s);
      expect(loggerSpy.getLastMessage()).toMatch(/File: Some\.fsh.*Line: 5 - 6\D*/s);
    });

    it('should sanitize the id and log a message when a valid name is used to make an invalid id', () => {
      const instance = new Instance('Foo').withFile('Wrong.fsh').withLocation([2, 8, 5, 18]);
      instance.instanceOf = 'Patient';
      const assignedValRule = new AssignmentRule('id')
        .withFile('Wrong.fsh')
        .withLocation([5, 0, 5, 18]);
      assignedValRule.value = 'Some_Patient';
      instance.rules.push(assignedValRule);
      const exported = exportInstance(instance);
      const expectedInstanceJSON = {
        resourceType: 'Patient',
        id: 'Some_Patient'
      };
      expect(exported.toJSON()).toEqual(expectedInstanceJSON);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The string "Some_Patient" does not represent a valid FHIR id\. FHIR ids only allow ASCII letters \(A-Z, a-z\), numbers \(0-9\), hyphens \(-\), and dots \(\.\), with a length limit of 64 characters\. Avoid this warning by changing the Instance declaration to follow the FHIR id requirements\./s
      );
      expect(loggerSpy.getLastMessage('error')).toMatch(/File: Wrong\.fsh.*Line: 5\D*/s);
    });

    it('should log a message when a long valid name is used to make an invalid id', () => {
      const instance = new Instance('Foo').withFile('Wrong.fsh').withLocation([2, 8, 5, 18]);
      instance.instanceOf = 'Patient';
      const assignedValRule = new AssignmentRule('id')
        .withFile('Wrong.fsh')
        .withLocation([4, 0, 5, 18]);
      let longId = 'Toolong';
      while (longId.length < 65) longId += 'longer';
      assignedValRule.value = longId;
      instance.rules.push(assignedValRule);
      const exported = exportInstance(instance);
      const expectedInstanceJSON = {
        resourceType: 'Patient',
        id: longId
      };
      expect(exported.toJSON()).toEqual(expectedInstanceJSON);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The string "Toolong(longer)+" does not represent a valid FHIR id\. FHIR ids only allow ASCII letters \(A-Z, a-z\), numbers \(0-9\), hyphens \(-\), and dots \(\.\), with a length limit of 64 characters\. Avoid this warning by changing the Instance declaration to follow the FHIR id requirements\./s
      );
      expect(loggerSpy.getLastMessage('error')).toMatch(/File: Wrong\.fsh.*Line: 4 - 5\D*/s);
    });

    it('should log an error when multiple instances of the same type have the same id', () => {
      const firstExample = new Instance('FirstExample')
        .withFile('Repeat.fsh')
        .withLocation([3, 8, 11, 25]);
      firstExample.instanceOf = 'Patient';
      const firstId = new AssignmentRule('id');
      firstId.value = 'repeated-id';
      firstExample.rules.push(firstId);
      doc.instances.set(firstExample.name, firstExample);

      const secondExample = new Instance('SecondExample')
        .withFile('Repeat.fsh')
        .withLocation([13, 8, 20, 22]);
      secondExample.instanceOf = 'Patient';
      const secondId = new AssignmentRule('id');
      secondId.value = 'repeated-id';
      secondExample.rules.push(secondId);
      doc.instances.set(secondExample.name, secondExample);

      exporter.exportInstance(firstExample);
      exporter.exportInstance(secondExample);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Multiple instances of type Patient with id repeated-id/s
      );
      expect(loggerSpy.getLastMessage('error')).toMatch(/File: Repeat\.fsh.*Line: 13 - 20\D*/s);
    });

    it('should not log an error when multiple instances of different types have the same id', () => {
      const firstExample = new Instance('FirstExample')
        .withFile('Repeat.fsh')
        .withLocation([3, 8, 11, 25]);
      firstExample.instanceOf = 'Patient';
      const firstId = new AssignmentRule('id');
      firstId.value = 'repeated-id';
      firstExample.rules.push(firstId);
      doc.instances.set(firstExample.name, firstExample);

      const secondExample = new Instance('SecondExample')
        .withFile('Repeat.fsh')
        .withLocation([13, 8, 20, 22]);
      secondExample.instanceOf = 'Practitioner';
      const secondId = new AssignmentRule('id');
      secondId.value = 'repeated-id';
      secondExample.rules.push(secondId);
      doc.instances.set(secondExample.name, secondExample);

      exporter.exportInstance(firstExample);
      exporter.exportInstance(secondExample);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should not log an error when multiple inline instances of the same type have the same id', () => {
      // Inline instances will typically not have an id assigned to them
      const firstQuantity = new Instance('FirstQuantity');
      firstQuantity.instanceOf = 'Quantity';
      firstQuantity.usage = 'Inline';
      doc.instances.set(firstQuantity.name, firstQuantity);

      const secondQuantity = new Instance('SecondQuantity');
      secondQuantity.instanceOf = 'Quantity';
      secondQuantity.usage = 'Inline';
      doc.instances.set(secondQuantity.name, secondQuantity);

      const firstInstance = exporter.exportInstance(firstQuantity);
      const secondInstance = exporter.exportInstance(secondQuantity);
      expect(firstInstance.id).toBe(secondInstance.id);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should not log an error when an inline instance and a non-inline instance of the same type have the same id', () => {
      const inlineQuantity = new Instance('FirstQuantity');
      inlineQuantity.instanceOf = 'Quantity';
      inlineQuantity.usage = 'Inline';
      const inlineId = new AssignmentRule('id');
      inlineId.value = 'my-quantity';
      inlineQuantity.rules.push(inlineId);
      doc.instances.set(inlineQuantity.name, inlineQuantity);

      const exampleQuantity = new Instance('SecondQuantity');
      exampleQuantity.instanceOf = 'Quantity';
      exampleQuantity.usage = 'Example';
      const exampleId = new AssignmentRule('id');
      exampleId.value = 'my-quantity';
      exampleQuantity.rules.push(exampleId);
      doc.instances.set(exampleQuantity.name, exampleQuantity);

      const inlineInstance = exporter.exportInstance(inlineQuantity);
      const exampleInstance = exporter.exportInstance(exampleQuantity);
      expect(inlineInstance.id).toBe(exampleInstance.id);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should set id on all instances when setId is always', () => {
      tank.config.instanceOptions = { setId: 'always' };
      const boo = new Instance('Boo');
      boo.instanceOf = 'Patient';
      const spooky = new Instance('Skeleton');
      spooky.instanceOf = 'Patient';
      spooky.usage = 'Inline';
      expect(exportInstance(boo).id).toBe('Boo');
      expect(exportInstance(spooky).id).toBe('Skeleton');
    });

    it('should set id on all instances when setId is not set', () => {
      tank.config.instanceOptions = {};
      const boo = new Instance('Boo');
      boo.instanceOf = 'Patient';
      const spooky = new Instance('Skeleton');
      spooky.instanceOf = 'Patient';
      spooky.usage = 'Inline';
      expect(exportInstance(boo).id).toBe('Boo');
      expect(exportInstance(spooky).id).toBe('Skeleton');
    });

    it('should set id on only non-inline instances when setId is standalone-only', () => {
      tank.config.instanceOptions = { setId: 'standalone-only' };
      const boo = new Instance('Boo');
      boo.instanceOf = 'Patient';
      const spooky = new Instance('Skeleton');
      spooky.instanceOf = 'Patient';
      spooky.usage = 'Inline';
      expect(exportInstance(boo).id).toBe('Boo');
      expect(exportInstance(spooky).id).toBeUndefined();
    });

    // Assigning top level elements
    it('should assign top level elements that are assigned by pattern[x] on the Structure Definition', () => {
      const cardRule = new CardRule('active');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const assignedValRule = new AssignmentRule('active');
      assignedValRule.value = true;
      patient.rules.push(assignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.active).toEqual(true);
    });

    it('should assign top level elements that are assigned by fixed[x] on the Structure Definition', () => {
      const cardRule = new CardRule('active');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const assignedValRule = new AssignmentRule('active');
      assignedValRule.value = true;
      assignedValRule.exactly = true;
      patient.rules.push(assignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.active).toEqual(true);
    });

    it('should assign boolean false values that are assigned on the Structure Definition', () => {
      const cardRule = new CardRule('active');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const assignedValRule = new AssignmentRule('active');
      assignedValRule.value = false;
      assignedValRule.exactly = true;
      patient.rules.push(assignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.active).toBe<boolean>(false);
    });

    it('should assign numeric 0 values that are assigned on the Structure Definition', () => {
      // Profile: ZeroGoal
      // Parent: Goal
      // * target.detailInteger 1..1
      // * target.detailInteger = 0
      const goalProfile = new Profile('ZeroGoal');
      goalProfile.parent = 'Goal';
      const cardRule = new CardRule('target.detailInteger');
      cardRule.min = 1;
      cardRule.max = '1';
      const assignmentRule = new AssignmentRule('target.detailInteger');
      assignmentRule.value = 0;
      goalProfile.rules.push(cardRule, assignmentRule);
      doc.profiles.set(goalProfile.name, goalProfile);
      // Instance: MyInstance
      // InstanceOf: ZeroGoal
      // * lifecycleStatus = #proposed
      // * description = #000
      // * subject.reference = "http://example.org/Someone"
      // * target.measure = #111
      const goalInstance = new Instance('MyInstance');
      goalInstance.instanceOf = 'ZeroGoal';
      const lifecycleStatus = new AssignmentRule('lifecycleStatus');
      lifecycleStatus.value = new FshCode('proposed');
      const description = new AssignmentRule('description');
      description.value = new FshCode('000');
      const subjectReference = new AssignmentRule('subject.reference');
      subjectReference.value = 'http://example.org/Someone';
      const targetMeasure = new AssignmentRule('target.measure');
      targetMeasure.value = new FshCode('111');
      goalInstance.rules.push(lifecycleStatus, description, subjectReference, targetMeasure);
      const exported = exportInstance(goalInstance);
      expect(exported.target[0].detailInteger).toBe<number>(0);
    });

    it('should assign top level codes that are assigned on the Structure Definition', () => {
      const cardRule = new CardRule('gender');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const assignedValRule = new AssignmentRule('gender');
      assignedValRule.value = new FshCode('F');
      patient.rules.push(assignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.gender).toBe('F');
    });

    it('should not assign optional elements that are assigned on the Structure Definition', () => {
      const assignedValRule = new AssignmentRule('active');
      assignedValRule.value = true;
      patient.rules.push(assignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.active).toBeUndefined();
    });

    it('should assign top level elements to an array even if constrained on the Structure Definition', () => {
      const condition = new Profile('TestCondition');
      condition.parent = 'Condition';
      const cardRule = new CardRule('category');
      cardRule.min = 1;
      cardRule.max = '1';
      condition.rules.push(cardRule);
      doc.profiles.set(condition.name, condition);
      const conditionInstance = new Instance('Bar');
      conditionInstance.instanceOf = 'TestCondition';
      doc.instances.set(conditionInstance.name, conditionInstance);
      const assignedValRule = new AssignmentRule('category');
      const assignedFshCode = new FshCode('foo', 'http://foo.com');
      assignedValRule.value = assignedFshCode;
      condition.rules.push(assignedValRule);
      const exported = exportInstance(conditionInstance);
      expect(exported.category).toEqual([
        {
          coding: [
            {
              code: 'foo',
              system: 'http://foo.com'
            }
          ]
        }
      ]);
    });

    it('should assign top level elements that are assigned by a pattern on the Structure Definition', () => {
      const cardRule = new CardRule('maritalStatus');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const assignedValRule = new AssignmentRule('maritalStatus');
      const assignedFshCode = new FshCode('foo', 'http://foo.com');
      assignedValRule.value = assignedFshCode;
      patient.rules.push(assignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        coding: [{ code: 'foo', system: 'http://foo.com' }]
      });
    });

    it('should assign a value onto an element that are assigned by a pattern on the Structure Definition', () => {
      const observation = new Profile('TestObservation');
      observation.parent = 'Observation';
      doc.profiles.set(observation.name, observation);
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'Quantity' }];
      observation.rules.push(onlyRule); // * value[x] only Quantity
      const assignedValRule = new AssignmentRule('valueQuantity');
      const assignedFshCode = new FshCode('foo', 'http://foo.com');
      assignedValRule.value = assignedFshCode;
      observation.rules.push(assignedValRule); // * valueQuantity = foo.com#foo
      const cardRule = new CardRule('valueQuantity');
      cardRule.min = 1;
      observation.rules.push(cardRule); // * valueQuantity 1..1
      const observationInstance = new Instance('MyObservation');
      observationInstance.instanceOf = 'TestObservation';
      const assignedQuantityValue = new AssignmentRule('valueQuantity.value');
      assignedQuantityValue.value = 100;
      observationInstance.rules.push(assignedQuantityValue); // * valueQuantity.value = 100
      doc.instances.set(observationInstance.name, observationInstance);

      const exported = exportInstance(observationInstance);
      expect(exported.valueQuantity).toEqual({
        code: 'foo',
        system: 'http://foo.com',
        value: 100
      });
    });

    it('should assign a value onto slice elements that are assigned by a pattern on the Structure Definition', () => {
      const containsRule = new ContainsRule('category');
      containsRule.items = [{ name: 'niceSlice' }];
      respRate.rules.push(containsRule); // * category contains niceSlice
      const cardRule = new CardRule('category[niceSlice]');
      cardRule.min = 1;
      cardRule.max = '*';
      respRate.rules.push(cardRule); // * category[niceSlice] 1..*
      const assignedValRule = new AssignmentRule('category[niceSlice]');
      const assignedFshCode = new FshCode('rice', 'http://spice.com');
      assignedValRule.value = assignedFshCode;
      respRate.rules.push(assignedValRule); // * category[niceSlice] = http://spice.com#rice
      const exported = exportInstance(respRateInstance);
      expect(exported.category).toContainEqual({
        coding: [
          {
            code: 'rice',
            system: 'http://spice.com'
          }
        ]
      });
    });

    it('should assign top level choice elements that are assigned on the Structure Definition', () => {
      const assignedValRule = new AssignmentRule('deceasedBoolean');
      assignedValRule.value = true;
      patient.rules.push(assignedValRule);
      const cardRule = new CardRule('deceasedBoolean');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const exported = exportInstance(patientInstance);
      expect(exported.deceasedBoolean).toBe(true);
    });

    it('should not assign fixed values from value[x] children when a specific choice has not been chosen', () => {
      // Profile: ObservationProfile
      // Parent: Observation
      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'Observation';
      // * value[x] 1..1
      const valueCardRequired = new CardRule('value[x]');
      valueCardRequired.min = 1;
      valueCardRequired.max = '1';
      observationProfile.rules.push(valueCardRequired);
      // * value[x].id 1..1
      const valueIdCardRequired = new CardRule('value[x].id');
      valueIdCardRequired.min = 1;
      valueIdCardRequired.max = '1';
      observationProfile.rules.push(valueIdCardRequired);
      // * value[x].id = "some-required-id"
      const valueIdAssignment = new AssignmentRule('value[x].id');
      valueIdAssignment.value = 'Hello World';
      observationProfile.rules.push(valueIdAssignment);
      doc.profiles.set(observationProfile.name, observationProfile);

      // Instance: TestInstance
      // InstanceOf: ObservationProfile
      const testInstance = new Instance('TestInstance');
      testInstance.instanceOf = 'ObservationProfile';
      // * status = #final
      const statusFinal = new AssignmentRule('status');
      statusFinal.value = new FshCode('final');
      testInstance.rules.push(statusFinal);
      // * code = #testcode
      const codeTestCode = new AssignmentRule('code');
      codeTestCode.value = new FshCode('testcode');
      testInstance.rules.push(codeTestCode);
      doc.instances.set(testInstance.name, testInstance);

      const exported = exportInstance(testInstance);
      expect(exported.toJSON()).toEqual({
        resourceType: 'Observation',
        id: 'TestInstance',
        meta: {
          profile: ['http://hl7.org/fhir/us/minimal/StructureDefinition/ObservationProfile']
        },
        status: 'final',
        code: { coding: [{ code: 'testcode' }] }
      });
    });

    it('should assign fixed values from value[x] children using the correct specific choice property name', () => {
      // Profile: ObservationProfile
      // Parent: Observation
      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'Observation';
      // * value[x] 1..1
      const valueCardRequired = new CardRule('value[x]');
      valueCardRequired.min = 1;
      valueCardRequired.max = '1';
      observationProfile.rules.push(valueCardRequired);
      // * value[x].id 1..1
      const valueIdCardRequired = new CardRule('value[x].id');
      valueIdCardRequired.min = 1;
      valueIdCardRequired.max = '1';
      observationProfile.rules.push(valueIdCardRequired);
      // * value[x].id = "some-required-id"
      const valueIdAssignment = new AssignmentRule('value[x].id');
      valueIdAssignment.value = 'some-id';
      observationProfile.rules.push(valueIdAssignment);
      doc.profiles.set(observationProfile.name, observationProfile);

      // Instance: TestInstance
      // InstanceOf: ObservationProfile
      const testInstance = new Instance('TestInstance');
      testInstance.instanceOf = 'ObservationProfile';
      // * status = #final
      const statusFinal = new AssignmentRule('status');
      statusFinal.value = new FshCode('final');
      testInstance.rules.push(statusFinal);
      // * code = #testcode
      const codeTestCode = new AssignmentRule('code');
      codeTestCode.value = new FshCode('testcode');
      testInstance.rules.push(codeTestCode);
      // * valueQuantity = 5 'mm'
      const valueQuantityAssignment = new AssignmentRule('valueQuantity');
      valueQuantityAssignment.value = new FshQuantity(
        5,
        new FshCode('mm', 'http://unitsofmeasure.org')
      );
      testInstance.rules.push(valueQuantityAssignment);
      doc.instances.set(testInstance.name, testInstance);

      const exported = exportInstance(testInstance);
      expect(exported.toJSON()).toEqual({
        resourceType: 'Observation',
        id: 'TestInstance',
        meta: {
          profile: ['http://hl7.org/fhir/us/minimal/StructureDefinition/ObservationProfile']
        },
        status: 'final',
        code: { coding: [{ code: 'testcode' }] },
        valueQuantity: {
          id: 'some-id',
          value: 5,
          system: 'http://unitsofmeasure.org',
          code: 'mm'
        }
      });
    });

    it('should assign fixed values from value[x] children using the correct specific choice property name (primitive edition)', () => {
      // Profile: ObservationProfile
      // Parent: Observation
      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'Observation';
      // * value[x] 1..1
      const valueCardRequired = new CardRule('value[x]');
      valueCardRequired.min = 1;
      valueCardRequired.max = '1';
      observationProfile.rules.push(valueCardRequired);
      // * value[x].id 1..1
      const valueIdCardRequired = new CardRule('value[x].id');
      valueIdCardRequired.min = 1;
      valueIdCardRequired.max = '1';
      observationProfile.rules.push(valueIdCardRequired);
      // * value[x].id = "some-required-id"
      const valueIdAssignment = new AssignmentRule('value[x].id');
      valueIdAssignment.value = 'some-id';
      observationProfile.rules.push(valueIdAssignment);
      doc.profiles.set(observationProfile.name, observationProfile);

      // Instance: TestInstance
      // InstanceOf: ObservationProfile
      const testInstance = new Instance('TestInstance');
      testInstance.instanceOf = 'ObservationProfile';
      // * status = #final
      const statusFinal = new AssignmentRule('status');
      statusFinal.value = new FshCode('final');
      testInstance.rules.push(statusFinal);
      // * code = #testcode
      const codeTestCode = new AssignmentRule('code');
      codeTestCode.value = new FshCode('testcode');
      testInstance.rules.push(codeTestCode);
      // * valueString = 'Hello World'
      const valueStringAssignment = new AssignmentRule('valueString');
      valueStringAssignment.value = 'Hello World';
      testInstance.rules.push(valueStringAssignment);
      doc.instances.set(testInstance.name, testInstance);

      const exported = exportInstance(testInstance);
      expect(exported.toJSON()).toEqual({
        resourceType: 'Observation',
        id: 'TestInstance',
        meta: {
          profile: ['http://hl7.org/fhir/us/minimal/StructureDefinition/ObservationProfile']
        },
        status: 'final',
        code: { coding: [{ code: 'testcode' }] },
        valueString: 'Hello World',
        _valueString: { id: 'some-id' }
      });
    });

    it('should assign fixed value[x] correctly and log no errors when multiple choice slices are assigned', () => {
      // Example from SUSHI 911: https://github.com/FHIR/sushi/issues/911

      // Instance: MyQuestionnaire
      // InstanceOf: Questionnaire
      const questionnaireInstance = new Instance('MyQuestionnaire');
      questionnaireInstance.instanceOf = 'Questionnaire';

      // Add required properties
      // status = #draft
      const statusDraft = new AssignmentRule('status');
      statusDraft.value = new FshCode('draft');
      questionnaireInstance.rules.push(statusDraft);
      // * item[+].linkId = "findrisc-score"
      // * item[=].type = #decimal
      const itemLinkId = new AssignmentRule('item[+].linkId');
      itemLinkId.value = 'findrisc-score';
      questionnaireInstance.rules.push(itemLinkId);
      const itemType = new AssignmentRule('item[=].type');
      itemType.value = new FshCode('decimal');
      questionnaireInstance.rules.push(itemType);

      // Add choiceSlices and ensure values are set and no warnings are logged
      // * item[=].extension[0].url = "http://example.org"
      // * item[=].extension[=].valueExpression.name = "scoreExt"
      // * item[=].extension[=].valueExpression.language = #text/fhirpath
      // * item[=].extension[=].valueExpression.expression = "'http://hl7.org/fhir/StructureDefinition/ordinalValue'"
      // * item[=].extension[+].url = "http://example.org"
      // * item[=].extension[=].valueCoding.display = "{score}"
      const firstExtensionUrl = new AssignmentRule('item[=].extension[0].url');
      firstExtensionUrl.value = 'http://example.org';
      questionnaireInstance.rules.push(firstExtensionUrl);
      const valueExpressionName = new AssignmentRule('item[=].extension[=].valueExpression.name');
      valueExpressionName.value = 'scoreExt';
      questionnaireInstance.rules.push(valueExpressionName);
      const valueExpressionLanguage = new AssignmentRule(
        'item[=].extension[=].valueExpression.language'
      );
      valueExpressionLanguage.value = new FshCode('#text/fhirpath');
      questionnaireInstance.rules.push(valueExpressionLanguage);
      const valueExpressionExpression = new AssignmentRule(
        'item[=].extension[=].valueExpression.expression'
      );
      valueExpressionExpression.value = "'http://hl7.org/fhir/StructureDefinition/ordinalValue'";
      questionnaireInstance.rules.push(valueExpressionExpression);
      const secondExtensionUrl = new AssignmentRule('item[=].extension[+].url');
      secondExtensionUrl.value = 'http://example.org';
      questionnaireInstance.rules.push(secondExtensionUrl);
      const valueCodingDisplay = new AssignmentRule('item[=].extension[=].valueCoding.display');
      valueCodingDisplay.value = '{score}';
      questionnaireInstance.rules.push(valueCodingDisplay);
      doc.instances.set(questionnaireInstance.name, questionnaireInstance);

      const exported = exportInstance(questionnaireInstance);
      // There should be no errors saying that valueExpression.language has min cardinality 1 but occurs 0 times
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(exported.toJSON()).toEqual({
        resourceType: 'Questionnaire',
        id: 'MyQuestionnaire',
        status: 'draft',
        item: [
          {
            linkId: 'findrisc-score',
            type: 'decimal',
            extension: [
              {
                url: 'http://example.org',
                valueExpression: {
                  name: 'scoreExt',
                  language: '#text/fhirpath',
                  expression: "'http://hl7.org/fhir/StructureDefinition/ordinalValue'"
                }
              },
              {
                url: 'http://example.org',
                valueCoding: {
                  display: '{score}'
                }
              }
            ]
          }
        ]
      });
    });

    it('should assign fixed value[x] correctly even in weird situations (SUSHI #760)', () => {
      // See https://github.com/FHIR/sushi/issues/760

      // Profile: EURMoney
      // Parent: Money
      const eurMoney = new Profile('EURMoney');
      eurMoney.parent = 'Money';
      // * currency 1..1
      const currencyRequired = new CardRule('currency');
      currencyRequired.min = 1;
      eurMoney.rules.push(currencyRequired);
      // * currency = #EUR (exactly)
      const currencyFixed = new AssignmentRule('currency');
      currencyFixed.value = new FshCode('EUR');
      currencyFixed.exactly = true;
      eurMoney.rules.push(currencyFixed);
      doc.profiles.set(eurMoney.name, eurMoney);

      // Extension: InsuranceCost
      const insCost = new Extension('InsuranceCost');
      // * extension contains Amount 1..1
      const containsAmount = new ContainsRule('extension');
      containsAmount.items = [{ name: 'Amount' }];
      insCost.rules.push(containsAmount);
      const amountRequired = new CardRule('extension[Amount]');
      amountRequired.min = 1;
      insCost.rules.push(amountRequired);
      const noValue = new CardRule('value[x]');
      noValue.max = '0';
      insCost.rules.push(noValue);
      // * extension[Amount].value[x] 1..1
      const amountValueRequired = new CardRule('extension[Amount].value[x]');
      amountValueRequired.min = 1;
      insCost.rules.push(amountValueRequired);
      const noExtension = new CardRule('extension[Amount].extension');
      noExtension.max = '0';
      insCost.rules.push(noExtension);
      // * extension[Amount].value[x] only EURMoney
      const amountOnlyEurMoney = new OnlyRule('extension[Amount].value[x]');
      amountOnlyEurMoney.types = [{ type: 'EURMoney' }];
      insCost.rules.push(amountOnlyEurMoney);
      // * extension[Amount].value[x].value ^short = "Cost"
      const amountMoneyValueShort = new CaretValueRule('extension[Amount].value[x].value');
      amountMoneyValueShort.caretPath = 'short';
      amountMoneyValueShort.value = 'Cost';
      insCost.rules.push(amountMoneyValueShort);
      doc.extensions.set(insCost.name, insCost);

      // Profile: ObservationProfile
      // Parent: Observation
      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'Observation';
      // * extension contains InsuranceCost named InsCost 1..1
      const containsInsCost = new ContainsRule('extension');
      containsInsCost.items = [{ name: 'InsCost', type: 'InsuranceCost' }];
      observationProfile.rules.push(containsInsCost);
      const insCostRequired = new CardRule('extension[InsCost]');
      insCostRequired.min = 1;
      observationProfile.rules.push(insCostRequired);
      doc.profiles.set(observationProfile.name, observationProfile);

      // Instance: TestInstance
      // InstanceOf: ObservationProfile
      const testInstance = new Instance('TestInstance');
      testInstance.instanceOf = 'ObservationProfile';
      // * status = #final
      const statusFinal = new AssignmentRule('status');
      statusFinal.value = new FshCode('final');
      testInstance.rules.push(statusFinal);
      // * code = #testcode
      const codeTestCode = new AssignmentRule('code');
      codeTestCode.value = new FshCode('testcode');
      testInstance.rules.push(codeTestCode);
      // * extension[InsCost].extension[Amount].valueMoney.value = 5.00
      const moneyValueFive = new AssignmentRule(
        'extension[InsCost].extension[Amount].valueMoney.value'
      );
      moneyValueFive.value = 5;
      testInstance.rules.push(moneyValueFive);
      doc.instances.set(testInstance.name, testInstance);

      const exported = exportInstance(testInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/InsuranceCost',
          extension: [
            {
              url: 'Amount',
              valueMoney: {
                currency: 'EUR',
                value: 5
              }
            }
          ]
        }
      ]);
    });

    it('should assign value[x] to the correct path when the rule on the instance refers to value[x], and value[x] is constrained to one type', () => {
      // Profile: ObservationProfile
      // Parent: Observation
      // * value[x] 1..1
      // * value[x] only string
      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'Observation';
      const valueCard = new CardRule('value[x]');
      valueCard.min = 1;
      valueCard.max = '1';
      const valueOnly = new OnlyRule('value[x]');
      valueOnly.types = [{ type: 'string' }];
      observationProfile.rules.push(valueCard, valueOnly);
      doc.profiles.set(observationProfile.name, observationProfile);
      // Instance: MyObservation
      // InstanceOf: ObservationProfile
      // * status = #final
      // * code = #testcode
      // * value[x] = "some value"
      const testInstance = new Instance('MyObservation');
      testInstance.instanceOf = 'ObservationProfile';
      const statusFinal = new AssignmentRule('status');
      statusFinal.value = new FshCode('final');
      const codeTestCode = new AssignmentRule('code');
      codeTestCode.value = new FshCode('testcode');
      const valueSomeValue = new AssignmentRule('value[x]');
      valueSomeValue.value = 'some value';
      testInstance.rules.push(statusFinal, codeTestCode, valueSomeValue);
      const exported = exportInstance(testInstance);
      expect(exported.valueString).toBe('some value');
      expect(exported['value[x]']).toBeUndefined();
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        "When assigning values on instances, use the choice element's type. Rule path changed from 'value[x]' to 'valueString'."
      );
    });

    it('should log an error and not assign to a descendant of a choice element when that choice element has more than one type', () => {
      // Profile: ObservationProfile
      // Parent: Observation
      // * value[x] only string or boolean
      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'Observation';
      const valueOnly = new OnlyRule('value[x]');
      valueOnly.types = [{ type: 'string' }, { type: 'boolean' }];
      observationProfile.rules.push(valueOnly);
      doc.profiles.set(observationProfile.name, observationProfile);
      // Instance: MyObservation
      // InstanceOf: ObservationProfile
      // * status = #final
      // * code = #testcode
      // * value[x].extension.url = "http://example.org/SomeExtension"
      const testInstance = new Instance('MyObservation');
      testInstance.instanceOf = 'ObservationProfile';
      const statusFinal = new AssignmentRule('status');
      statusFinal.value = new FshCode('final');
      const codeTestCode = new AssignmentRule('code');
      codeTestCode.value = new FshCode('testcode');
      const extensionUrl = new AssignmentRule('value[x].extension.url');
      extensionUrl.value = 'http://example.org/SomeExtension';
      testInstance.rules.push(statusFinal, codeTestCode, extensionUrl);
      const exported = exportInstance(testInstance);
      expect(exported['value[x]']).toBeUndefined();
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        'Unable to assign value at value[x].extension.url: choice elements on an instance must use a specific type'
      );
    });

    it('should assign an element to a value the same as the assigned value on the Structure Definition', () => {
      const assignedValRule = new AssignmentRule('active');
      assignedValRule.value = true;
      assignedValRule.exactly = true;
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('active');
      instanceAssignedValRule.value = true;
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.active).toEqual(true);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should assign an element to a value the same as the assigned pattern on the Structure Definition', () => {
      const assignedValRule = new AssignmentRule('maritalStatus');
      const assignedFshCode = new FshCode('foo', 'http://foo.com');
      assignedValRule.value = assignedFshCode;
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('maritalStatus');
      const instanceAssignedFshCode = new FshCode('foo', 'http://foo.com');
      instanceAssignedValRule.value = instanceAssignedFshCode;
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        coding: [{ code: 'foo', system: 'http://foo.com' }]
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should assign an element to a value that is a superset of the assigned pattern on the Structure Definition', () => {
      const assignedValRule = new AssignmentRule('maritalStatus');
      const assignedFshCode = new FshCode('foo', 'http://foo.com');
      assignedValRule.value = assignedFshCode;
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('maritalStatus');
      const instanceAssignedFshCode = new FshCode('foo', 'http://foo.com', 'Foo Foo');
      instanceAssignedValRule.value = instanceAssignedFshCode;
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        coding: [{ code: 'foo', system: 'http://foo.com', display: 'Foo Foo' }]
      });
    });

    it('should not assign an element to a value different than the assigned value on the Structure Definition', () => {
      const assignedValRule = new AssignmentRule('active');
      assignedValRule.value = true;
      patient.rules.push(assignedValRule);
      const cardRule = new CardRule('active');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const instanceAssignedValRule = new AssignmentRule('active');
      instanceAssignedValRule.value = false;
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.active).toBe(true);
      expect(loggerSpy.getLastMessage()).toMatch(
        'Cannot assign false to this element; a different boolean is already assigned: true'
      );
    });

    it('should not assign an element to a value different than the pattern value on the Structure Definition', () => {
      const assignedValRule = new AssignmentRule('maritalStatus');
      const assignedFshCode = new FshCode('foo', 'http://foo.com');
      assignedValRule.value = assignedFshCode;
      patient.rules.push(assignedValRule);
      const cardRule = new CardRule('maritalStatus');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const instanceAssignedValRule = new AssignmentRule('maritalStatus');
      const instanceAssignedFshCode = new FshCode('bar', 'http://bar.com');
      instanceAssignedValRule.value = instanceAssignedFshCode;
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus.coding[0]).toEqual({
        code: 'foo',
        system: 'http://foo.com'
      });
      expect(loggerSpy.getLastMessage()).toMatch(
        'Cannot assign http://bar.com#bar to this element; a different CodeableConcept is already assigned: {"coding":[{"code":"foo","system":"http://foo.com"}]}.'
      );
    });

    it('should assign an element to a value different than the pattern value on the Structure Definition on an array', () => {
      const assignedValRule = new AssignmentRule('maritalStatus');
      const assignedFshCode = new FshCode('foo', 'http://foo.com');
      assignedValRule.value = assignedFshCode;
      patient.rules.push(assignedValRule);
      const cardRule = new CardRule('maritalStatus');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const instanceAssignedValRule = new AssignmentRule('maritalStatus.coding[1]');
      const instanceAssignedFshCode = new FshCode('bar', 'http://bar.com');
      instanceAssignedValRule.value = instanceAssignedFshCode;
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus.coding[0]).toEqual({
        code: 'foo',
        system: 'http://foo.com'
      });
      expect(exported.maritalStatus.coding[1]).toEqual({
        code: 'bar',
        system: 'http://bar.com'
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    // Nested elements
    it('should assign a nested element that has parents defined in the instance and is assigned on the Structure Definition', () => {
      const cardRule = new CardRule('communication.preferred');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const assignedValRule = new AssignmentRule('communication.preferred');
      assignedValRule.value = true;
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('communication[0].language');
      instanceAssignedValRule.value = new FshCode('foo');
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.communication[0]).toEqual({
        preferred: true,
        language: { coding: [{ code: 'foo' }] }
      });
    });

    it('should assign a nested element that has parents and children defined in the instance and is assigned on the Structure Definition', () => {
      const cardRule = new CardRule('communication.language.text');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const assignedValRule = new AssignmentRule('communication.language.text');
      assignedValRule.value = 'foo';
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule(
        'communication[0].language.coding[0].version'
      );
      instanceAssignedValRule.value = 'bar';
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.communication[0]).toEqual({
        language: { text: 'foo', coding: [{ version: 'bar' }] }
      });
    });

    it('should not assign a nested element that does not have parents defined in the instance', () => {
      const assignedValRule = new AssignmentRule('communication.preferred');
      assignedValRule.value = true;
      patient.rules.push(assignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.communication).toBeUndefined();
    });

    it('should assign a nested element that has parents defined in the instance and assigned on the SD to an array even if constrained', () => {
      const cardRule = new CardRule('contact');
      cardRule.min = 1;
      cardRule.max = '1';
      patient.rules.push(cardRule);
      const cardRuleRelationship = new CardRule('contact.relationship');
      cardRuleRelationship.min = 1;
      cardRuleRelationship.max = '*';
      patient.rules.push(cardRuleRelationship);
      const assignedValRule = new AssignmentRule('contact.relationship');
      assignedValRule.value = new FshCode('mother');
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('contact.gender');
      instanceAssignedValRule.value = new FshCode('foo');
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.contact).toEqual([
        {
          gender: 'foo',
          relationship: [{ coding: [{ code: 'mother' }] }]
        }
      ]);
    });

    // Deeply Nested Elements
    it('should assign a deeply nested element that is assigned on the Structure Definition and has 1..1 parents', () => {
      // * telecom.period 1..1
      // * telecom.period.start 1..1
      // * telecom.period.start = "2000-07-04"
      const periodCard = new CardRule('telecom.period');
      periodCard.min = 1;
      periodCard.max = '1';
      const startCard = new CardRule('telecom.period.start');
      startCard.min = 1;
      startCard.max = '1';
      const assignedValRule = new AssignmentRule('telecom.period.start');
      assignedValRule.value = '2000-07-04';

      patient.rules.push(periodCard, startCard, assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('telecom[0].system');
      instanceAssignedValRule.value = new FshCode('email');
      patientInstance.rules.push(instanceAssignedValRule); // * telecom[0].system = #email
      const exported = exportInstance(patientInstance);
      expect(exported.telecom[0]).toEqual({
        system: 'email',
        period: {
          start: '2000-07-04'
        }
      });
    });

    it('should not get confused by matching path parts when assigning deeply nested elements', () => {
      // * maritalStatus, maritalStatus.coding, maritalStatus.coding.system 1..1
      // * maritalStatus.coding.system = "http://itscomplicated.com"
      const statCard = new CardRule('maritalStatus');
      statCard.min = 1;
      statCard.max = '1';
      const codingCard = new CardRule('maritalStatus.coding');
      codingCard.min = 1;
      codingCard.max = '1';
      const sysCard = new CardRule('maritalStatus.coding.system');
      sysCard.min = 1;
      sysCard.max = '1';
      const assignedValRule = new AssignmentRule('maritalStatus.coding.system');
      assignedValRule.value = 'http://itscomplicated.com';

      patient.rules.push(statCard, codingCard, sysCard, assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('generalPractitioner.identifier.system');
      instanceAssignedValRule.value = 'http://medicine.med';
      patientInstance.rules.push(instanceAssignedValRule); // * generalPractitioner.identifier.system = "http://medicine.med"
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({ coding: [{ system: 'http://itscomplicated.com' }] });
      expect(exported.generalPractitioner).toEqual([
        { identifier: { system: 'http://medicine.med' } }
      ]);
      const messages = loggerSpy.getAllMessages('error');
      expect(messages).toHaveLength(0);
    });

    it('should assign a deeply nested element that is assigned on the Structure Definition and has array parents with min > 1', () => {
      // * identifier 2..*
      // * identifier.type.coding 2..*
      // * identifier.type.coding.display 1..1
      // * identifier.type.coding.display = "This is my coding"
      const idCard = new CardRule('identifier');
      idCard.min = 2;
      idCard.max = '*';
      const typeCard = new CardRule('identifier.type.coding');
      typeCard.min = 2;
      typeCard.max = '*';
      const displayCard = new CardRule('identifier.type.coding.display');
      displayCard.min = 1;
      displayCard.max = '1';
      const assignedValRule = new AssignmentRule('identifier.type.coding.display');
      assignedValRule.value = 'This is my coding';

      patient.rules.push(idCard, typeCard, displayCard, assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('identifier.type.coding[2].version');
      instanceAssignedValRule.value = '1.2.3';
      patientInstance.rules.push(instanceAssignedValRule); // * identifier.type.coding[2].version = "1.2.3"
      const exported = exportInstance(patientInstance);
      expect(exported.identifier).toEqual([
        {
          type: {
            coding: [
              {
                display: 'This is my coding'
              },
              {
                display: 'This is my coding'
              },
              {
                display: 'This is my coding',
                version: '1.2.3'
              }
            ]
          }
        }
      ]);
    });

    it('should assign a deeply nested element that is assigned on the Structure Definition and has slice array parents with min > 1', () => {
      // * category contains niceSlice
      // * category[niceSlice] 1..1
      // * category[niceSlice] = http://spice.com#rice
      const containsRule = new ContainsRule('category');
      containsRule.items = [{ name: 'niceSlice' }];
      respRate.rules.push(containsRule);
      const cardRule = new CardRule('category[niceSlice]');
      cardRule.min = 1;
      cardRule.max = '1';
      respRate.rules.push(cardRule);
      const assignedValRule = new AssignmentRule('category[niceSlice]');
      const assignedFshCode = new FshCode('rice', 'http://spice.com');
      assignedValRule.value = assignedFshCode;
      respRate.rules.push(containsRule, cardRule, assignedValRule);
      const exported = exportInstance(respRateInstance);
      expect(exported.category).toEqual([
        {
          coding: [
            {
              code: 'rice',
              system: 'http://spice.com'
            }
          ]
        },
        {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/observation-category',
              code: 'vital-signs'
            }
          ]
        }
      ]);
    });

    it('should create additional elements when assigning primitive implied properties from named slices', () => {
      // Profile: ManateePatient
      // Parent: Patient
      // * contact.name.given ^slicing.discriminator.type = #pattern
      // * contact.name.given ^slicing.discriminator.path = "$this"
      // * contact.name.given ^slicing.rules = #open
      // * contact.name.given contains Manatee 1..1
      // * contact.name.given[Manatee] = "Manatee"
      const manateePatient = new Profile('ManateePatient');
      manateePatient.parent = 'Patient';
      const discriminatorType = new CaretValueRule('contact.name.given');
      discriminatorType.caretPath = 'slicing.discriminator.type';
      discriminatorType.value = new FshCode('pattern');
      const discriminatorPath = new CaretValueRule('contact.name.given');
      discriminatorPath.caretPath = 'slicing.discriminator.path';
      discriminatorPath.value = '$this';
      const slicingRules = new CaretValueRule('contact.name.given');
      slicingRules.caretPath = 'slicing.rules';
      slicingRules.value = new FshCode('open');
      const manateeContains = new ContainsRule('contact.name.given');
      manateeContains.items = [{ name: 'Manatee' }];
      const manateeCard = new CardRule('contact.name.given[Manatee]');
      manateeCard.min = 1;
      manateeCard.max = '1';
      const manateeAssignment = new AssignmentRule('contact.name.given[Manatee]');
      manateeAssignment.value = 'Manatee';
      manateePatient.rules.push(
        discriminatorType,
        discriminatorPath,
        slicingRules,
        manateeContains,
        manateeCard,
        manateeAssignment
      );
      doc.profiles.set(manateePatient.name, manateePatient);

      // Profile: SeacowPatient
      // Parent: ManateePatient
      // * contact.name 1..1
      // * contact.name = SeacowName
      const seacowPatient = new Profile('SeacowPatient');
      seacowPatient.parent = 'ManateePatient';
      const seacowCard = new CardRule('contact.name');
      seacowCard.min = 1;
      seacowCard.max = '1';
      const seacowAssignment = new AssignmentRule('contact.name');
      seacowAssignment.value = 'SeacowName';
      seacowAssignment.isInstance = true;
      seacowPatient.rules.push(seacowCard, seacowAssignment);
      doc.profiles.set(seacowPatient.name, seacowPatient);

      // Instance: SeacowName
      // InstanceOf: HumanName
      // Usage: #inline
      // * given[0] = "Seacow"
      const seacowName = new Instance('SeacowName');
      seacowName.instanceOf = 'HumanName';
      seacowName.usage = 'Inline';
      const seacowGiven = new AssignmentRule('given[0]');
      seacowGiven.value = 'Seacow';
      seacowName.rules.push(seacowGiven);
      doc.instances.set(seacowName.name, seacowName);
      exportInstance(seacowName);

      // Instance: ThisIsSeacow
      // InstanceOf: SeacowPatient
      // * contact.name = SeacowName
      const thisIsSeacow = new Instance('ThisIsSeacow');
      thisIsSeacow.instanceOf = 'SeacowPatient';
      const thisIsName = new AssignmentRule('contact.name');
      thisIsName.value = 'SeacowName';
      thisIsName.isInstance = true;
      thisIsSeacow.rules.push(thisIsName);
      const exported = exportInstance(thisIsSeacow);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(exported.contact[0].name.given).toEqual(['Manatee', 'Seacow']);
    });

    it('should not create additional elements when assigning implied properties from named slices', () => {
      // Profile: ObservationProfile
      // Parent: observation-bodyweight
      // * code = http://loinc.org#29463-7
      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'http://hl7.org/fhir/StructureDefinition/bodyweight';
      const profileCode = new AssignmentRule('code');
      profileCode.value = new FshCode('29463-7', 'http://loinc.org');
      profileCode.exactly = false;
      observationProfile.rules.push(profileCode);
      doc.profiles.set(observationProfile.name, observationProfile);

      // Instance: MyObservation
      // InstanceOf: ObservationProfile
      // * code = http://loinc.org#29463-7 "this should be the only one"
      // * status = #final
      const observationInstance = new Instance('MyObservation');
      observationInstance.instanceOf = 'ObservationProfile';
      const instanceCode = new AssignmentRule('code');
      instanceCode.value = new FshCode(
        '29463-7',
        'http://loinc.org',
        'this should be the only one'
      );
      const instanceStatus = new AssignmentRule('status');
      instanceStatus.value = new FshCode('final');
      observationInstance.rules.push(instanceCode, instanceStatus);
      const exported = exportInstance(observationInstance);

      expect(exported.code.coding).toHaveLength(1);
      expect(exported.code.coding[0]).toEqual({
        code: '29463-7',
        system: 'http://loinc.org',
        display: 'this should be the only one'
      });
    });

    it('should create additional elements when assigning implied properties if the value on the named slice and on an ancestor element are different', () => {
      // Profile: ObservationProfile
      // Parent: observation-bodyweight
      // * code = http://loinc.org#54126-8
      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'http://hl7.org/fhir/StructureDefinition/bodyweight';
      const profileCode = new AssignmentRule('code');
      profileCode.value = new FshCode('54126-8', 'http://loinc.org');
      profileCode.exactly = false;
      observationProfile.rules.push(profileCode);
      doc.profiles.set(observationProfile.name, observationProfile);

      // Instance: MyObservation
      // InstanceOf: ObservationProfile
      // * code = http://loinc.org#54126-8
      // * status = #final
      const observationInstance = new Instance('MyObservation');
      observationInstance.instanceOf = 'ObservationProfile';
      const instanceCode = new AssignmentRule('code');
      instanceCode.value = new FshCode('54126-8', 'http://loinc.org');
      const instanceStatus = new AssignmentRule('status');
      instanceStatus.value = new FshCode('final');
      observationInstance.rules.push(instanceCode, instanceStatus);
      const exported = exportInstance(observationInstance);

      expect(exported.code.coding).toHaveLength(2);
      expect(exported.code.coding[0]).toEqual({
        code: '29463-7',
        system: 'http://loinc.org'
      });
      expect(exported.code.coding[1]).toEqual({
        code: '54126-8',
        system: 'http://loinc.org'
      });
    });

    it('should not create additional elements when assigning implied properties on descdendants of named slices', () => {
      // Profile: ObservationProfile
      // Parent: Observation
      // * component ^slicing.discriminator.type = #pattern
      // * component ^slicing.discriminator.path = "code"
      // * component ^slicing.rules = #open
      // * component contains MySlice 1..1
      // * component[MySlice].code.coding 1..*
      // * component[MySlice].code = http://foo#bar
      // * component[MySlice].code.coding ^slicing.discriminator.type = #pattern
      // * component[MySlice].code.coding ^slicing.discriminator.path = "$this"
      // * component[MySlice].code.coding ^slicing.rules = #open
      // * component[MySlice].code.coding contains MySubSlice 1..1
      // * component[MySlice].code.coding[MySubSlice] = http://foo#bar "extra display"

      const observationProfile = new Profile('ObservationProfile');
      observationProfile.parent = 'Observation';
      const componentType = new CaretValueRule('component');
      componentType.caretPath = 'slicing.discriminator.type';
      componentType.value = new FshCode('pattern');
      const componentPath = new CaretValueRule('component');
      componentPath.caretPath = 'slicing.discriminator.path';
      componentPath.value = 'code';
      const componentRules = new CaretValueRule('component');
      componentRules.caretPath = 'slicing.rules';
      componentRules.value = new FshCode('open');
      const componentContains = new ContainsRule('component');
      componentContains.items.push({ name: 'MySlice' });
      const mySliceCard = new CardRule('component[MySlice]');
      mySliceCard.min = 1;
      mySliceCard.max = '1';
      const codingCard = new CardRule('component[MySlice].code.coding');
      codingCard.min = 1;
      codingCard.max = '*';
      const codeAssignment = new AssignmentRule('component[MySlice].code');
      codeAssignment.value = new FshCode('bar', 'http://foo');
      const codingType = new CaretValueRule('component[MySlice].code.coding');
      codingType.caretPath = 'slicing.discriminator.type';
      codingType.value = new FshCode('pattern');
      const codingPath = new CaretValueRule('component[MySlice].code.coding');
      codingPath.caretPath = 'slicing.discriminator.path';
      codingPath.value = '$this';
      const codingRules = new CaretValueRule('component[MySlice].code.coding');
      codingRules.caretPath = 'slicing.rules';
      codingRules.value = new FshCode('open');
      const codingContains = new ContainsRule('component[MySlice].code.coding');
      codingContains.items.push({ name: 'MySubSlice' });
      const mySubSliceCard = new CardRule('component[MySlice].code.coding[MySubSlice]');
      mySubSliceCard.min = 1;
      mySubSliceCard.max = '1';
      const subSliceAssignment = new AssignmentRule('component[MySlice].code.coding[MySubSlice]');
      subSliceAssignment.value = new FshCode('bar', 'http://foo', 'extra display');

      observationProfile.rules.push(
        componentType,
        componentPath,
        componentRules,
        componentContains,
        mySliceCard,
        codingCard,
        codeAssignment,
        codingType,
        codingPath,
        codingRules,
        codingContains,
        mySubSliceCard,
        subSliceAssignment
      );
      doc.profiles.set(observationProfile.name, observationProfile);

      // Instance: ObservationInstance
      // InstanceOf: ObservationProfile
      // * code = http://any.com#code
      // * status = #final

      const observationInstance = new Instance('ObservationInstance');
      observationInstance.instanceOf = 'ObservationProfile';
      const instanceCode = new AssignmentRule('code');
      instanceCode.value = new FshCode('code', 'http://any.com');
      const instanceStatus = new AssignmentRule('status');
      instanceStatus.value = new FshCode('final');
      observationInstance.rules.push(instanceCode, instanceStatus);

      const exported = exportInstance(observationInstance);
      expect(exported.component[0].code.coding).toHaveLength(1);
    });

    it('should not assign a deeply nested element that is assigned on the Structure Definition but does not have 1..1 parents', () => {
      // * telecom.period 0..1 // Element is optional
      // * telecom.period.start 1..1
      // * telecom.period.start = "2000-07-04"
      const periodCard = new CardRule('telecom.period');
      periodCard.min = 0;
      periodCard.max = '1';
      const startCard = new CardRule('telecom.period.start');
      startCard.min = 1;
      startCard.max = '1';
      const assignedValRule = new AssignmentRule('telecom.period.start');
      assignedValRule.value = '2000-07-04';

      patient.rules.push(periodCard, startCard, assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('telecom[0].system');
      instanceAssignedValRule.value = new FshCode('email');
      patientInstance.rules.push(instanceAssignedValRule); // * telecom[0].system = #email
      const exported = exportInstance(patientInstance);
      expect(exported.telecom[0]).toEqual({
        system: 'email'
        // period not included since it is 0..1
      });
    });

    it('should log a warning when assigning a value to an element nested within an element with multiple profiles', () => {
      // Consider two Identifier profiles with mutually incompatible assigned values
      const regularIdentifier = new Profile('RegularIdentifier');
      regularIdentifier.parent = 'Identifier';
      const regularSystem = new AssignmentRule('system');
      regularSystem.value = 'http://example.org/regular';
      regularIdentifier.rules.push(regularSystem);
      doc.profiles.set(regularIdentifier.name, regularIdentifier);
      const unusualIdentifier = new Profile('UnusualIdentifier');
      unusualIdentifier.parent = 'Identifier';
      const unusualSystem = new AssignmentRule('system');
      unusualSystem.value = 'http://example.org/unusual';
      unusualIdentifier.rules.push(unusualSystem);
      doc.profiles.set(unusualIdentifier.name, unusualIdentifier);
      // In TestPatient, give the generalPractitioner.identifier element multiple profiles
      const gpOnly = new OnlyRule('generalPractitioner.identifier');
      gpOnly.types.push({ type: 'RegularIdentifier' }, { type: 'UnusualIdentifier' });
      patient.rules.push(gpOnly);
      // Assign a value to generalPractitioner.identifier.value, which is nested within the profiled element
      const gpValue = new AssignmentRule('generalPractitioner.identifier.value');
      gpValue.value = '12345';
      // Assign a value to generalPractitioner.identifier.system. This value is invalid on both profiles, but those profiles are being ignored.
      const gpSystem = new AssignmentRule('generalPractitioner.identifier.system');
      gpSystem.value = 'http://example.org/something-else';
      patientInstance.rules.push(gpValue, gpSystem);
      const exported = exportInstance(patientInstance);
      // The assigned values should be present
      expect(exported.generalPractitioner[0].identifier.value).toBe('12345');
      expect(exported.generalPractitioner[0].identifier.system).toBe(
        'http://example.org/something-else'
      );
      // We should receive a warning that the profiles are being ignored
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        'Multiple profiles present on element Patient.generalPractitioner.identifier. Base element type will be used instead of any profiles.'
      );
    });

    // Assigning with pattern[x]
    it('should assign a nested element that is assigned by pattern[x] from a parent on the SD', () => {
      const assignedValRule = new AssignmentRule('maritalStatus.coding');
      assignedValRule.value = new FshCode('foo', 'http://foo.com');
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('maritalStatus.coding[0].version');
      instanceAssignedValRule.value = '1.2.3';
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        coding: [
          {
            code: 'foo',
            system: 'http://foo.com',
            version: '1.2.3'
          }
        ]
      });
    });

    it('should assign multiple nested elements that are assigned by pattern[x] from a parent on the SD', () => {
      const assignedValRule = new AssignmentRule('maritalStatus.coding');
      assignedValRule.value = new FshCode('foo', 'http://foo.com');
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('maritalStatus.coding[0].version');
      instanceAssignedValRule.value = '1.2.3';
      patientInstance.rules.push(instanceAssignedValRule);
      const instanceAssignedValRule2 = new AssignmentRule('maritalStatus.coding[1].version');
      instanceAssignedValRule2.value = '3.2.1';
      patientInstance.rules.push(instanceAssignedValRule2);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        coding: [
          {
            code: 'foo',
            system: 'http://foo.com',
            version: '1.2.3'
          },
          {
            code: 'foo',
            system: 'http://foo.com',
            version: '3.2.1'
          }
        ]
      });
    });

    it('should assign a nested element that is assigned by array pattern[x] from a parent on the SD', () => {
      const assignedValRule = new AssignmentRule('maritalStatus');
      assignedValRule.value = new FshCode('foo', 'http://foo.com');
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('maritalStatus.coding[0].version');
      instanceAssignedValRule.value = '1.2.3';
      patientInstance.rules.push(instanceAssignedValRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        coding: [
          {
            code: 'foo',
            system: 'http://foo.com',
            version: '1.2.3'
          }
        ]
      });
    });

    it('should assign multiple nested elements that are assigned by array pattern[x] from a parent on the SD', () => {
      const assignedValRule = new AssignmentRule('maritalStatus');
      assignedValRule.value = new FshCode('foo', 'http://foo.com');
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule1 = new AssignmentRule('maritalStatus.coding[0].version');
      instanceAssignedValRule1.value = '1.2.3';
      patientInstance.rules.push(instanceAssignedValRule1);
      const instanceAssignedValRule2 = new AssignmentRule('maritalStatus.coding[1].version');
      instanceAssignedValRule2.value = '3.2.1';
      patientInstance.rules.push(instanceAssignedValRule2);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        coding: [
          {
            code: 'foo',
            system: 'http://foo.com',
            version: '1.2.3'
          },
          {
            version: '3.2.1'
          }
        ]
      });
    });

    it('should assign elements with soft indexing used within a path', () => {
      const assignedValRule = new AssignmentRule('name[+].given');
      assignedValRule.value = 'John';
      patientInstance.rules.push(assignedValRule);
      const assignedValRule2 = new AssignmentRule('name[=].family');
      assignedValRule2.value = 'Johnson';
      patientInstance.rules.push(assignedValRule2);
      const assignedValRule3 = new AssignmentRule('name[+].given');
      assignedValRule3.value = 'Johnny';
      patientInstance.rules.push(assignedValRule3);
      const assignedValRule4 = new AssignmentRule('name[=].family');
      assignedValRule4.value = 'Jackson';
      patientInstance.rules.push(assignedValRule4);
      const exported = exportInstance(patientInstance);
      expect(exported.name).toEqual([
        {
          given: ['John'],
          family: 'Johnson'
        },
        {
          given: ['Johnny'],
          family: 'Jackson'
        }
      ]);
    });

    describe('strict slice name usage', () => {
      beforeEach(() => {
        tank.config.instanceOptions = {
          ...tank.config.instanceOptions,
          manualSliceOrdering: true
        };
      });

      afterEach(() => {
        tank.config.instanceOptions = {
          ...tank.config.instanceOptions,
          manualSliceOrdering: false
        };
      });

      it('should assign elements with soft indexing and named slices used in combination when enforcing strict slice name usage', () => {
        // * contact ^slicing.discriminator.type = #pattern
        // * contact ^slicing.discriminator.path = "relationship"
        // * contact ^slicing.rules = #open
        // * contact contains Partners 0..* and Friends 1..*
        // * contact[Partners].relationship = #partner
        // * contact[Friends].relationship = #friend
        const slicingType = new CaretValueRule('contact');
        slicingType.caretPath = 'slicing.discriminator.type';
        slicingType.value = new FshCode('pattern');
        const slicingPath = new CaretValueRule('contact');
        slicingPath.caretPath = 'slicing.discriminator.path';
        slicingPath.value = 'relationship';
        const slicingRules = new CaretValueRule('contact');
        slicingRules.caretPath = 'slicing.rules';
        slicingRules.value = new FshCode('open');
        const contactContains = new ContainsRule('contact');
        contactContains.items = [{ name: 'Partners' }, { name: 'Friends' }];
        const partnersCard = new CardRule('contact[Partners]');
        partnersCard.min = 0;
        partnersCard.max = '*';
        const friendsCard = new CardRule('contact[Friends]');
        friendsCard.min = 1;
        friendsCard.max = '*';
        const partnerRelationship = new AssignmentRule('contact[Partners].relationship');
        partnerRelationship.value = new FshCode('partner');
        const friendRelationship = new AssignmentRule('contact[Friends].relationship');
        friendRelationship.value = new FshCode('friend');
        patient.rules.push(
          slicingType,
          slicingPath,
          slicingRules,
          contactContains,
          partnersCard,
          friendsCard,
          partnerRelationship,
          friendRelationship
        );
        // * contact.name.given = "Barret"
        // * contact[Partners].name.given = "Cloud"
        // * contact[Partners][+].name.given = "Aerith"
        // * contact[Friends][+].name.given = "Biggs"
        // * contact[Friends][+].name.given = "Wedge"
        // * contact[+].name.given = "Marle"
        const barretName = new AssignmentRule('contact.name.given');
        barretName.value = 'Barret';
        const cloudName = new AssignmentRule('contact[Partners][+].name.given');
        cloudName.value = 'Cloud';
        const aerithName = new AssignmentRule('contact[Partners][+].name.given');
        aerithName.value = 'Aerith';
        const biggsName = new AssignmentRule('contact[Friends][+].name.given');
        biggsName.value = 'Biggs';
        const wedgeName = new AssignmentRule('contact[Friends][+].name.given');
        wedgeName.value = 'Wedge';
        const marleName = new AssignmentRule('contact[+].name.given');
        marleName.value = 'Marle';
        patientInstance.rules.push(
          barretName,
          cloudName,
          aerithName,
          biggsName,
          wedgeName,
          marleName
        );

        const exported = exportInstance(patientInstance);
        expect(exported.contact).toEqual([
          {
            name: {
              given: ['Barret']
            }
          },
          {
            name: {
              given: ['Cloud']
            },
            relationship: [
              {
                coding: [{ code: 'partner' }]
              }
            ]
          },
          {
            name: {
              given: ['Aerith']
            },
            relationship: [
              {
                coding: [{ code: 'partner' }]
              }
            ]
          },
          {
            name: {
              given: ['Biggs']
            },
            relationship: [
              {
                coding: [{ code: 'friend' }]
              }
            ]
          },
          {
            name: {
              given: ['Wedge']
            },
            relationship: [
              {
                coding: [{ code: 'friend' }]
              }
            ]
          },
          {
            name: {
              given: ['Marle']
            }
          }
        ]);
      });

      it('should assign elements with implied values on required slices when enforcing strict slice name usage', () => {
        // Profile: BreadObservation
        // Parent: Observation
        // * component ^slicing.discriminator.type = #pattern
        // * component ^slicing.discriminator.path = "value"
        // * component ^slicing.rules = #open
        // * component contains Bread 0..*
        // * component[Bread].code = http://loinc.org#48018-6
        // * component[Bread] ^slicing.discriminator.type = #pattern
        // * component[Bread] ^slicing.discriminator.path = "$this"
        // * component[Bread] ^slicing.rules = #open
        // * component[Bread] contains Rye 1..1 and Wheat 1..1
        // * component[Bread][Rye].valueString 1..1
        // * component[Bread][Rye].valueString = "Rye"
        // * component[Bread][Wheat].valueString 1..1
        // * component[Bread][Wheat].valueString = "Wheat"
        const breadObservation = new Profile('BreadObservation');
        breadObservation.parent = 'Observation';
        const componentSlicingType = new CaretValueRule('component');
        componentSlicingType.caretPath = 'slicing.discriminator.type';
        componentSlicingType.value = new FshCode('pattern');
        const componentSlicingPath = new CaretValueRule('component');
        componentSlicingPath.caretPath = 'slicing.discriminator.path';
        componentSlicingPath.value = 'value';
        const componentSlicingRules = new CaretValueRule('component');
        componentSlicingRules.caretPath = 'slicing.rules';
        componentSlicingRules.value = new FshCode('open');
        const componentContains = new ContainsRule('component');
        componentContains.items = [{ name: 'Bread' }];
        const breadCard = new CardRule('component[Bread]');
        breadCard.min = 0;
        breadCard.max = '*';
        const breadCode = new AssignmentRule('component[Bread].code');
        breadCode.value = new FshCode('48018-6', 'http://loinc.org');
        const breadSlicingType = new CaretValueRule('component[Bread]');
        breadSlicingType.caretPath = 'slicing.discriminator.type';
        breadSlicingType.value = new FshCode('pattern');
        const breadSlicingPath = new CaretValueRule('component[Bread]');
        breadSlicingPath.caretPath = 'slicing.discriminator.path';
        breadSlicingPath.value = '$this';
        const breadSlicingRules = new CaretValueRule('component[Bread]');
        breadSlicingRules.caretPath = 'slicing.rules';
        breadSlicingRules.value = new FshCode('open');
        const breadContains = new ContainsRule('component[Bread]');
        breadContains.items = [{ name: 'Rye' }, { name: 'Wheat' }];
        const ryeCard = new CardRule('component[Bread][Rye]');
        ryeCard.min = 1;
        ryeCard.max = '1';
        const wheatCard = new CardRule('component[Bread][Wheat]');
        wheatCard.min = 1;
        wheatCard.max = '1';
        const ryeValueCard = new CardRule('component[Bread][Rye].valueString');
        ryeValueCard.min = 1;
        ryeValueCard.max = '1';
        const ryeValueString = new AssignmentRule('component[Bread][Rye].valueString');
        ryeValueString.value = 'Rye';
        const wheatValueCard = new CardRule('component[Bread][Wheat].valueString');
        wheatValueCard.min = 1;
        wheatValueCard.max = '1';
        const wheatValueString = new AssignmentRule('component[Bread][Wheat].valueString');
        wheatValueString.value = 'Wheat';
        breadObservation.rules.push(
          componentSlicingType,
          componentSlicingPath,
          componentSlicingRules,
          componentContains,
          breadCard,
          breadCode,
          breadSlicingType,
          breadSlicingPath,
          breadSlicingRules,
          breadContains,
          ryeCard,
          wheatCard,
          ryeValueCard,
          ryeValueString,
          wheatValueCard,
          wheatValueString
        );
        doc.profiles.set(breadObservation.name, breadObservation);

        // Instance: BreadInstance
        // InstanceOf: BreadObservation
        // * status = #final
        // * code = #bread
        // * component[Bread][Wheat].interpretation = #low
        // * component[Bread].interpretation = #high
        const breadInstance = new Instance('BreadInstance');
        breadInstance.instanceOf = 'BreadObservation';
        const instanceStatus = new AssignmentRule('status');
        instanceStatus.value = new FshCode('final');
        const instanceCode = new AssignmentRule('code');
        instanceCode.value = new FshCode('bread');
        const wheatInterpretation = new AssignmentRule('component[Bread][Wheat].interpretation');
        wheatInterpretation.value = new FshCode('low');
        const breadInterpretation = new AssignmentRule('component[Bread].interpretation');
        breadInterpretation.value = new FshCode('high');
        breadInstance.rules.push(
          instanceStatus,
          instanceCode,
          wheatInterpretation,
          breadInterpretation
        );
        doc.instances.set(breadInstance.name, breadInstance);

        const result = exportInstance(breadInstance);
        expect(result.component).toHaveLength(3);
        // Bread/Wheat[0] should come first
        expect(result.component[0]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Wheat',
          interpretation: [
            {
              coding: [
                {
                  code: 'low'
                }
              ]
            }
          ]
        });
        expect(result.component[1]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          interpretation: [
            {
              coding: [
                {
                  code: 'high'
                }
              ]
            }
          ]
        });
        expect(result.component[2]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Rye'
        });
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should create the correct number of required slices when enforcing strict slice name usage', () => {
        // Profile: BreadObservation
        // Parent: Observation
        // * component ^slicing.discriminator.type = #pattern
        // * component ^slicing.discriminator.path = "value"
        // * component ^slicing.rules = #open
        // * component contains Bread 4..*
        // * component[Bread].code = http://loinc.org#48018-6
        // * component[Bread] ^slicing.discriminator.type = #pattern
        // * component[Bread] ^slicing.discriminator.path = "$this"
        // * component[Bread] ^slicing.rules = #open
        // * component[Bread] contains Rye 1..1 and Wheat 2..2
        // * component[Bread][Rye].valueString 1..1
        // * component[Bread][Rye].valueString = "Rye"
        // * component[Bread][Wheat].valueString 1..1
        // * component[Bread][Wheat].valueString = "Wheat"
        const breadObservation = new Profile('BreadObservation');
        breadObservation.parent = 'Observation';
        const componentSlicingType = new CaretValueRule('component');
        componentSlicingType.caretPath = 'slicing.discriminator.type';
        componentSlicingType.value = new FshCode('pattern');
        const componentSlicingPath = new CaretValueRule('component');
        componentSlicingPath.caretPath = 'slicing.discriminator.path';
        componentSlicingPath.value = 'value';
        const componentSlicingRules = new CaretValueRule('component');
        componentSlicingRules.caretPath = 'slicing.rules';
        componentSlicingRules.value = new FshCode('open');
        const componentContains = new ContainsRule('component');
        componentContains.items = [{ name: 'Bread' }];
        const breadCard = new CardRule('component[Bread]');
        breadCard.min = 4;
        breadCard.max = '*';
        const breadCode = new AssignmentRule('component[Bread].code');
        breadCode.value = new FshCode('48018-6', 'http://loinc.org');
        const breadSlicingType = new CaretValueRule('component[Bread]');
        breadSlicingType.caretPath = 'slicing.discriminator.type';
        breadSlicingType.value = new FshCode('pattern');
        const breadSlicingPath = new CaretValueRule('component[Bread]');
        breadSlicingPath.caretPath = 'slicing.discriminator.path';
        breadSlicingPath.value = '$this';
        const breadSlicingRules = new CaretValueRule('component[Bread]');
        breadSlicingRules.caretPath = 'slicing.rules';
        breadSlicingRules.value = new FshCode('open');
        const breadContains = new ContainsRule('component[Bread]');
        breadContains.items = [{ name: 'Rye' }, { name: 'Wheat' }];
        const ryeCard = new CardRule('component[Bread][Rye]');
        ryeCard.min = 1;
        ryeCard.max = '1';
        const wheatCard = new CardRule('component[Bread][Wheat]');
        wheatCard.min = 2;
        wheatCard.max = '2';
        const ryeValueCard = new CardRule('component[Bread][Rye].valueString');
        ryeValueCard.min = 1;
        ryeValueCard.max = '1';
        const ryeValueString = new AssignmentRule('component[Bread][Rye].valueString');
        ryeValueString.value = 'Rye';
        const wheatValueCard = new CardRule('component[Bread][Wheat].valueString');
        wheatValueCard.min = 1;
        wheatValueCard.max = '1';
        const wheatValueString = new AssignmentRule('component[Bread][Wheat].valueString');
        wheatValueString.value = 'Wheat';
        breadObservation.rules.push(
          componentSlicingType,
          componentSlicingPath,
          componentSlicingRules,
          componentContains,
          breadCard,
          breadCode,
          breadSlicingType,
          breadSlicingPath,
          breadSlicingRules,
          breadContains,
          ryeCard,
          wheatCard,
          ryeValueCard,
          ryeValueString,
          wheatValueCard,
          wheatValueString
        );
        doc.profiles.set(breadObservation.name, breadObservation);

        // Instance: BreadInstance
        // InstanceOf: BreadObservation
        // * status = #final
        // * code = #bread
        // * component[Bread][Wheat][1].interpretation = #low
        const breadInstance = new Instance('BreadInstance');
        breadInstance.instanceOf = 'BreadObservation';
        const instanceStatus = new AssignmentRule('status');
        instanceStatus.value = new FshCode('final');
        const instanceCode = new AssignmentRule('code');
        instanceCode.value = new FshCode('bread');
        const wheatInterpretation = new AssignmentRule('component[Bread][Wheat][1].interpretation');
        wheatInterpretation.value = new FshCode('low');
        breadInstance.rules.push(instanceStatus, instanceCode, wheatInterpretation);
        doc.instances.set(breadInstance.name, breadInstance);

        const result = exportInstance(breadInstance);
        expect(result.component).toHaveLength(4);
        // the first element is Bread/Wheat [0], since it must precede Bread/Wheat [1]
        expect(result.component[0]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Wheat'
        });
        // the second element is Bread/Wheat [1], since it is the first to have a rule on the instance
        expect(result.component[1]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Wheat',
          interpretation: [
            {
              coding: [
                {
                  code: 'low'
                }
              ]
            }
          ]
        });
        // the third element is Bread [0], since a slice precedes its reslices
        expect(result.component[2]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          }
        });
        // the fourth element is Bread/Rye [0]
        expect(result.component[3]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Rye'
        });
      });

      it('should create the correct number of required elements without slice names when enforcing strict slice name usage', () => {
        // Profile: BreadObservation
        // Parent: Observation
        // * component 5..*
        // * component.code = http://loinc.org#48018-6
        // * component ^slicing.discriminator.type = #pattern
        // * component ^slicing.discriminator.path = "value"
        // * component ^slicing.rules = #open
        // * component contains Bread 3..*
        // * component[Bread].referenceRange 1..*
        // * component[Bread].referenceRange.low 1..1
        // * component[Bread].referenceRange.low = 200 'g'
        // * component[Bread] ^slicing.discriminator.type = #pattern
        // * component[Bread] ^slicing.discriminator.path = "$this"
        // * component[Bread] ^slicing.rules = #open
        // * component[Bread] contains Rye 1..1 and Wheat 2..2
        // * component[Bread][Rye].valueString 1..1
        // * component[Bread][Rye].valueString = "Rye"
        // * component[Bread][Wheat].valueString 1..1
        // * component[Bread][Wheat].valueString = "Wheat"
        const breadObservation = new Profile('BreadObservation');
        breadObservation.parent = 'Observation';
        const componentCard = new CardRule('component');
        componentCard.min = 5;
        componentCard.max = '*';
        const componentCode = new AssignmentRule('component.code');
        componentCode.value = new FshCode('48018-6', 'http://loinc.org');
        const componentSlicingType = new CaretValueRule('component');
        componentSlicingType.caretPath = 'slicing.discriminator.type';
        componentSlicingType.value = new FshCode('pattern');
        const componentSlicingPath = new CaretValueRule('component');
        componentSlicingPath.caretPath = 'slicing.discriminator.path';
        componentSlicingPath.value = 'value';
        const componentSlicingRules = new CaretValueRule('component');
        componentSlicingRules.caretPath = 'slicing.rules';
        componentSlicingRules.value = new FshCode('open');
        const componentContains = new ContainsRule('component');
        componentContains.items = [{ name: 'Bread' }];
        const breadCard = new CardRule('component[Bread]');
        breadCard.min = 3;
        breadCard.max = '*';
        const referenceRangeCard = new CardRule('component[Bread].referenceRange');
        referenceRangeCard.min = 1;
        referenceRangeCard.max = '*';
        const lowCard = new CardRule('component[Bread].referenceRange.low');
        lowCard.min = 1;
        lowCard.max = '1';
        const lowQuantity = new AssignmentRule('component[Bread].referenceRange.low');
        lowQuantity.value = new FshQuantity(200, new FshCode('g', 'http://unitsofmeasure.org'));
        const breadSlicingType = new CaretValueRule('component[Bread]');
        breadSlicingType.caretPath = 'slicing.discriminator.type';
        breadSlicingType.value = new FshCode('pattern');
        const breadSlicingPath = new CaretValueRule('component[Bread]');
        breadSlicingPath.caretPath = 'slicing.discriminator.path';
        breadSlicingPath.value = '$this';
        const breadSlicingRules = new CaretValueRule('component[Bread]');
        breadSlicingRules.caretPath = 'slicing.rules';
        breadSlicingRules.value = new FshCode('open');
        const breadContains = new ContainsRule('component[Bread]');
        breadContains.items = [{ name: 'Rye' }, { name: 'Wheat' }];
        const ryeCard = new CardRule('component[Bread][Rye]');
        ryeCard.min = 1;
        ryeCard.max = '1';
        const wheatCard = new CardRule('component[Bread][Wheat]');
        wheatCard.min = 2;
        wheatCard.max = '2';
        const ryeValueCard = new CardRule('component[Bread][Rye].valueString');
        ryeValueCard.min = 1;
        ryeValueCard.max = '1';
        const ryeValueString = new AssignmentRule('component[Bread][Rye].valueString');
        ryeValueString.value = 'Rye';
        const wheatValueCard = new CardRule('component[Bread][Wheat].valueString');
        wheatValueCard.min = 1;
        wheatValueCard.max = '1';
        const wheatValueString = new AssignmentRule('component[Bread][Wheat].valueString');
        wheatValueString.value = 'Wheat';
        breadObservation.rules.push(
          componentCard,
          componentCode,
          componentSlicingType,
          componentSlicingPath,
          componentSlicingRules,
          componentContains,
          breadCard,
          referenceRangeCard,
          lowCard,
          lowQuantity,
          breadSlicingType,
          breadSlicingPath,
          breadSlicingRules,
          breadContains,
          ryeCard,
          wheatCard,
          ryeValueCard,
          ryeValueString,
          wheatValueCard,
          wheatValueString
        );
        doc.profiles.set(breadObservation.name, breadObservation);

        // Instance: BreadInstance
        // InstanceOf: BreadObservation
        // * status = #final
        // * code = #bread
        // * component[Bread].interpretation = #high
        const breadInstance = new Instance('BreadInstance');
        breadInstance.instanceOf = 'BreadObservation';
        const instanceStatus = new AssignmentRule('status');
        instanceStatus.value = new FshCode('final');
        const instanceCode = new AssignmentRule('code');
        instanceCode.value = new FshCode('bread');
        const breadInterpretation = new AssignmentRule('component[Bread].interpretation');
        breadInterpretation.value = new FshCode('high');
        breadInstance.rules.push(instanceStatus, instanceCode, breadInterpretation);

        doc.instances.set(breadInstance.name, breadInstance);

        const result = exportInstance(breadInstance);

        expect(result.component).toHaveLength(5);
        // Bread[0] comes first, since it has a rule on the Instance
        expect(result.component[0]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          interpretation: [
            {
              coding: [
                {
                  code: 'high'
                }
              ]
            }
          ],
          referenceRange: [{ low: { value: 200, code: 'g', system: 'http://unitsofmeasure.org' } }]
        });
        // then four more, so that all minimum cardinalities are fulfilled
        expect(result.component[1]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          }
        });
        // Bread/Rye[0] comes next, since Rye is defined before Wheat
        expect(result.component[2]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Rye',
          referenceRange: [{ low: { value: 200, code: 'g', system: 'http://unitsofmeasure.org' } }]
        });
        // Bread/Wheat[0] is the other required reslice
        expect(result.component[3]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Wheat',
          referenceRange: [{ low: { value: 200, code: 'g', system: 'http://unitsofmeasure.org' } }]
        });
        // Bread/Wheat[1] is also here, since it has a minimum of 2
        expect(result.component[4]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Wheat',
          referenceRange: [{ low: { value: 200, code: 'g', system: 'http://unitsofmeasure.org' } }]
        });
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should create required slices when rules use out-of-order indices when enforcing strict slice name usage', () => {
        // Profile: BreadObservation
        // Parent: Observation
        // * component ^slicing.discriminator.type = #pattern
        // * component ^slicing.discriminator.path = "value"
        // * component ^slicing.rules = #open
        // * component contains Bread 4..*
        // * component[Bread].code = http://loinc.org#48018-6
        // * component[Bread] ^slicing.discriminator.type = #pattern
        // * component[Bread] ^slicing.discriminator.path = "$this"
        // * component[Bread] ^slicing.rules = #open
        // * component[Bread] contains Rye 1..1 and Wheat 2..*
        // * component[Bread][Rye].valueString 1..1
        // * component[Bread][Rye].valueString = "Rye"
        // * component[Bread][Wheat].valueString 1..1
        // * component[Bread][Wheat].valueString = "Wheat"
        const breadObservation = new Profile('BreadObservation');
        breadObservation.parent = 'Observation';
        const componentSlicingType = new CaretValueRule('component');
        componentSlicingType.caretPath = 'slicing.discriminator.type';
        componentSlicingType.value = new FshCode('pattern');
        const componentSlicingPath = new CaretValueRule('component');
        componentSlicingPath.caretPath = 'slicing.discriminator.path';
        componentSlicingPath.value = 'value';
        const componentSlicingRules = new CaretValueRule('component');
        componentSlicingRules.caretPath = 'slicing.rules';
        componentSlicingRules.value = new FshCode('open');
        const componentContains = new ContainsRule('component');
        componentContains.items = [{ name: 'Bread' }];
        const breadCard = new CardRule('component[Bread]');
        breadCard.min = 4;
        breadCard.max = '*';
        const breadCode = new AssignmentRule('component[Bread].code');
        breadCode.value = new FshCode('48018-6', 'http://loinc.org');
        const breadSlicingType = new CaretValueRule('component[Bread]');
        breadSlicingType.caretPath = 'slicing.discriminator.type';
        breadSlicingType.value = new FshCode('pattern');
        const breadSlicingPath = new CaretValueRule('component[Bread]');
        breadSlicingPath.caretPath = 'slicing.discriminator.path';
        breadSlicingPath.value = '$this';
        const breadSlicingRules = new CaretValueRule('component[Bread]');
        breadSlicingRules.caretPath = 'slicing.rules';
        breadSlicingRules.value = new FshCode('open');
        const breadContains = new ContainsRule('component[Bread]');
        breadContains.items = [{ name: 'Rye' }, { name: 'Wheat' }];
        const ryeCard = new CardRule('component[Bread][Rye]');
        ryeCard.min = 1;
        ryeCard.max = '1';
        const wheatCard = new CardRule('component[Bread][Wheat]');
        wheatCard.min = 2;
        wheatCard.max = '*';
        const ryeValueCard = new CardRule('component[Bread][Rye].valueString');
        ryeValueCard.min = 1;
        ryeValueCard.max = '1';
        const ryeValueString = new AssignmentRule('component[Bread][Rye].valueString');
        ryeValueString.value = 'Rye';
        const wheatValueCard = new CardRule('component[Bread][Wheat].valueString');
        wheatValueCard.min = 1;
        wheatValueCard.max = '1';
        const wheatValueString = new AssignmentRule('component[Bread][Wheat].valueString');
        wheatValueString.value = 'Wheat';
        breadObservation.rules.push(
          componentSlicingType,
          componentSlicingPath,
          componentSlicingRules,
          componentContains,
          breadCard,
          breadCode,
          breadSlicingType,
          breadSlicingPath,
          breadSlicingRules,
          breadContains,
          ryeCard,
          wheatCard,
          ryeValueCard,
          ryeValueString,
          wheatValueCard,
          wheatValueString
        );
        doc.profiles.set(breadObservation.name, breadObservation);

        // Instance: BreadInstance
        // InstanceOf: BreadObservation
        // * status = #final
        // * code = #bread
        // * component[Bread][Wheat][2].interpretation = #low
        // * component[Bread][Wheat][1].interpretation = #high
        const breadInstance = new Instance('BreadInstance');
        breadInstance.instanceOf = 'BreadObservation';
        const instanceStatus = new AssignmentRule('status');
        instanceStatus.value = new FshCode('final');
        const instanceCode = new AssignmentRule('code');
        instanceCode.value = new FshCode('bread');
        const wheatLowInterpretation = new AssignmentRule(
          'component[Bread][Wheat][2].interpretation'
        );
        wheatLowInterpretation.value = new FshCode('low');
        const wheatHighInterpretation = new AssignmentRule(
          'component[Bread][Wheat][1].interpretation'
        );
        wheatHighInterpretation.value = new FshCode('high');
        breadInstance.rules.push(
          instanceStatus,
          instanceCode,
          wheatLowInterpretation,
          wheatHighInterpretation
        );
        doc.instances.set(breadInstance.name, breadInstance);

        const result = exportInstance(breadInstance);
        expect(result.component).toHaveLength(4);
        expect(result.component[0]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Wheat'
        });
        expect(result.component[1]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Wheat',
          interpretation: [
            {
              coding: [
                {
                  code: 'high'
                }
              ]
            }
          ]
        });
        expect(result.component[2]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Wheat',
          interpretation: [
            {
              coding: [
                {
                  code: 'low'
                }
              ]
            }
          ]
        });
        expect(result.component[3]).toEqual({
          code: {
            coding: [
              {
                code: '48018-6',
                system: 'http://loinc.org'
              }
            ]
          },
          valueString: 'Rye'
        });
      });

      it('should assign mixed sliced elements in an array when enforcing strict slice name usage', () => {
        const fooRule = new AssignmentRule('extension[type][0].valueCoding.system');
        fooRule.value = 'foo';
        patientProfInstance.rules.push(fooRule);
        const bazRule = new AssignmentRule('extension[level].valueCoding.system');
        bazRule.value = 'baz';
        patientProfInstance.rules.push(bazRule);
        const barRule = new AssignmentRule('extension[type][1].valueCoding.system');
        barRule.value = 'bar';
        patientProfInstance.rules.push(barRule);
        const exported = exportInstance(patientProfInstance);
        expect(exported.extension).toEqual([
          { url: 'type', valueCoding: { system: 'foo' } },
          { url: 'level', valueCoding: { system: 'baz' } },
          { url: 'type', valueCoding: { system: 'bar' } }
        ]);
      });

      it('should output no warnings when assigning a value[x] choice type on an extension element when enforcing strict slice name usage', () => {
        const valueBooleanExtension = new Extension('ExtensionWithValueBoolean');
        const onlyRule = new OnlyRule('value[x]');
        onlyRule.types = [{ type: 'boolean' }];
        valueBooleanExtension.rules.push(onlyRule);
        doc.extensions.set(valueBooleanExtension.name, valueBooleanExtension);
        const valueBoolean = new AssignmentRule(
          'extension[ExtensionWithValueBoolean].valueBoolean'
        );
        valueBoolean.value = true;
        patientInstance.rules.push(valueBoolean);
        const exported = exportInstance(patientInstance);
        expect(exported.extension).toEqual([
          {
            url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/ExtensionWithValueBoolean',
            valueBoolean: true
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      });

      it('should warn when an author creates an item loosely matching a slice without using the sliceName in the path', () => {
        // NOTE: Corresponds to https://github.com/FHIR/sushi/issues/1180

        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboratory"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category',
          'Laboratory'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          'LabInstance has an array item that matches a required slice'
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch('Path:  Observation.category');
        expect(loggerSpy.getLastMessage('warn')).toMatch('Slice: lab');
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          `Value: ${JSON.stringify({
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              }
            ]
          })}`
        );
      });

      it('should truncate long values when it warns an author about an item loosely matching a slice without using the sliceName in the path', () => {
        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboraboraboraborabora...(etc)..tory"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category',
          `La${'bora'.repeat(100)}tory`
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: `La${'bora'.repeat(100)}tory`
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        const warning = loggerSpy.getLastMessage('warn');
        expect(warning).toMatch('LabInstance has an array item that matches a required slice');
        expect(warning).toMatch('Path:  Observation.category');
        expect(warning).toMatch('Slice: lab');
        expect(warning.slice(warning.indexOf('Value:') + 7).length).toBe(300);
        expect(warning).toEndWith('boraborabo... (truncated)');
      });

      it('should warn when an author creates an item loosely matching a slice (with extra sub-array values) without using the sliceName in the path', () => {
        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboratory"
        // * category.coding[1] = http://foo.bar#labby "Labby"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category',
          'Laboratory'
        );
        const extraCategoryCoding = new AssignmentRule('category.coding[1]');
        extraCategoryCoding.value = new FshCode('labby', 'http://foo.bar', 'Labby');
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          extraCategoryCoding,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              },
              {
                code: 'labby',
                system: 'http://foo.bar',
                display: 'Labby'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          'LabInstance has an array item that matches a required slice'
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch('Path:  Observation.category');
        expect(loggerSpy.getLastMessage('warn')).toMatch('Slice: lab');
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          `Value: ${JSON.stringify({
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              },
              {
                code: 'labby',
                system: 'http://foo.bar',
                display: 'Labby'
              }
            ]
          })}`
        );
      });

      it('should warn when an author creates an item loosely matching a slice (with sub-array items in different order) without using the sliceName in the path', () => {
        // Instance: MultiCategory
        // InstanceOf: CodeableConcept
        // Usage: #inline
        // * coding[0] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        // * coding[1] = http://foo.bar#labby
        const multiCategoryInstance = new Instance('MultiCategory');
        multiCategoryInstance.instanceOf = 'CodeableConcept';
        multiCategoryInstance.usage = 'Inline';
        const coding0AssignmentRule = new AssignmentRule('coding[0]');
        coding0AssignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const coding1AssignmentRule = new AssignmentRule('coding[1]');
        coding1AssignmentRule.value = new FshCode('labby', 'http://foo.bar');
        multiCategoryInstance.rules.push(coding0AssignmentRule, coding1AssignmentRule);
        doc.instances.set(multiCategoryInstance.id, multiCategoryInstance);

        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = MultiCategory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = 'MultiCategory';
        assignmentRule.isInstance = true;
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboratory"
        // * category.coding[1] = http://foo.bar#labby "Labby"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode('labby', 'http://foo.bar', 'Labby');
        const extraCategoryCoding = new AssignmentRule('category.coding[1]');
        extraCategoryCoding.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category',
          'Laboratory'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          extraCategoryCoding,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'labby',
                system: 'http://foo.bar',
                display: 'Labby'
              },
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              },
              {
                code: 'labby',
                system: 'http://foo.bar'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          'LabInstance has an array item that matches a required slice'
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch('Path:  Observation.category');
        expect(loggerSpy.getLastMessage('warn')).toMatch('Slice: lab');
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          `Value: ${JSON.stringify({
            coding: [
              {
                code: 'labby',
                system: 'http://foo.bar',
                display: 'Labby'
              },
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              }
            ]
          })}`
        );
      });

      it('should warn when an author creates an item loosely matching a slice (on non-array properties) without using the sliceName in the path', () => {
        // Instance: BogusCategory
        // InstanceOf: CodeableConcept
        // Usage: #inline
        // * text = "Bogus"
        const bogusCategoryInstance = new Instance('BogusCategory');
        bogusCategoryInstance.instanceOf = 'CodeableConcept';
        bogusCategoryInstance.usage = 'Inline';
        const bogusTextAssignment = new AssignmentRule('text');
        bogusTextAssignment.value = 'Bogus';
        bogusCategoryInstance.rules.push(bogusTextAssignment);
        doc.instances.set(bogusCategoryInstance.id, bogusCategoryInstance);

        // Profile: BogusProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains bogus 1..1
        // * category[lab] = BogusCategory
        const profile = new Profile('BogusProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'bogus' });
        const cardRule = new CardRule('category[bogus]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[bogus]');
        assignmentRule.value = 'BogusCategory';
        assignmentRule.isInstance = true;
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: BogusInstance
        // InstanceOf: BogusProfile
        // * category.id = "BOGUS"
        // * category.text = "Bogus"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('BogusInstance');
        observationInstance.instanceOf = 'BogusProfile';
        const categoryIdAssignment = new AssignmentRule('category.id');
        categoryIdAssignment.value = 'BOGUS';
        const categoryTextAssignment = new AssignmentRule('category.text');
        categoryTextAssignment.value = 'Bogus';
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryIdAssignment,
          categoryTextAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            id: 'BOGUS',
            text: 'Bogus'
          },
          {
            text: 'Bogus'
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          'BogusInstance has an array item that matches a required slice'
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch('Path:  Observation.category');
        expect(loggerSpy.getLastMessage('warn')).toMatch('Slice: bogus');
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          `Value: ${JSON.stringify({
            id: 'BOGUS',
            text: 'Bogus'
          })}`
        );
      });

      it('should warn when an author creates an item exactly matching a slice without using the sliceName in the path', () => {
        // NOTE: Variation of https://github.com/FHIR/sushi/issues/1180

        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          'LabInstance has an array item that is exactly the same as a required slice'
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch('Path:  Observation.category');
        expect(loggerSpy.getLastMessage('warn')).toMatch('Slice: lab');
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          `Value: ${JSON.stringify({
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          })}`
        );
      });

      it('should warn when an author creates an item exactly matching a slice (on non-array properties) without using the sliceName in the path', () => {
        // Instance: BogusCategory
        // InstanceOf: CodeableConcept
        // Usage: #inline
        // * id = "BOGUS"
        // * text = "Bogus"
        const bogusCategoryInstance = new Instance('BogusCategory');
        bogusCategoryInstance.instanceOf = 'CodeableConcept';
        bogusCategoryInstance.usage = 'Inline';
        const bogusTextAssignment = new AssignmentRule('text');
        bogusTextAssignment.value = 'Bogus';
        bogusCategoryInstance.rules.push(bogusTextAssignment);
        doc.instances.set(bogusCategoryInstance.id, bogusCategoryInstance);

        // Profile: BogusProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains bogus 1..1
        // * category[lab] = BogusCategory
        const profile = new Profile('BogusProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'bogus' });
        const cardRule = new CardRule('category[bogus]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[bogus]');
        assignmentRule.value = 'BogusCategory';
        assignmentRule.isInstance = true;
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: BogusInstance
        // InstanceOf: BogusProfile
        // * category.text = "Bogus"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('BogusInstance');
        observationInstance.instanceOf = 'BogusProfile';
        const categoryTextAssignment = new AssignmentRule('category.text');
        categoryTextAssignment.value = 'Bogus';
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryTextAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            text: 'Bogus'
          },
          {
            text: 'Bogus'
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          'BogusInstance has an array item that is exactly the same as a required slice'
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch('Path:  Observation.category');
        expect(loggerSpy.getLastMessage('warn')).toMatch('Slice: bogus');
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          `Value: ${JSON.stringify({
            text: 'Bogus'
          })}`
        );
      });

      it('should warn when an author creates an item exactly matching a slice (and not matching others) without using the sliceName in the path', () => {
        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        // * category[procedure] = http://terminology.hl7.org/CodeSystem/observation-category#procedure
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' }, { name: 'procedure' });
        const labCardRule = new CardRule('category[lab]');
        labCardRule.min = 1;
        labCardRule.max = '1';
        const labAssignmentRule = new AssignmentRule('category[lab]');
        labAssignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const procCardRule = new CardRule('category[procedure]');
        procCardRule.min = 1;
        procCardRule.max = '1';
        const procAssignmentRule = new AssignmentRule('category[procedure]');
        procAssignmentRule.value = new FshCode(
          'procedure',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        profile.rules.push(
          typeRule,
          pathRule,
          rulesRule,
          containsRule,
          labCardRule,
          labAssignmentRule,
          procCardRule,
          procAssignmentRule
        );
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          },
          {
            coding: [
              {
                code: 'procedure',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          'LabInstance has an array item that is exactly the same as a required slice'
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch('Path:  Observation.category');
        expect(loggerSpy.getLastMessage('warn')).toMatch('Slice: lab');
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          `Value: ${JSON.stringify({
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          })}`
        );
      });

      it('should warn when an author creates an item exactly matching a slice and superset matching another slice without using the sliceName in the path', () => {
        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        // * category[lab2] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboratory"
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' }, { name: 'lab2' });
        const labCardRule = new CardRule('category[lab]');
        labCardRule.min = 1;
        labCardRule.max = '1';
        const labAssignmentRule = new AssignmentRule('category[lab]');
        labAssignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const lab2CardRule = new CardRule('category[lab2]');
        lab2CardRule.min = 1;
        lab2CardRule.max = '1';
        const lab2AssignmentRule = new AssignmentRule('category[lab2]');
        lab2AssignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category',
          'Laboratory'
        );
        profile.rules.push(
          typeRule,
          pathRule,
          rulesRule,
          containsRule,
          labCardRule,
          labAssignmentRule,
          lab2CardRule,
          lab2AssignmentRule
        );
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboratory"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category',
          'Laboratory'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          'LabInstance has an array item that matches a required slice'
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch('Path:  Observation.category');
        expect(loggerSpy.getLastMessage('warn')).toMatch('Slice: lab or lab2');
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          `Value: ${JSON.stringify({
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              }
            ]
          })}`
        );
      });

      it('should NOT warn when an author creates an item partially matching a slice without using the sliceName in the path', () => {
        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#survey
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode(
          'survey',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'survey',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      });

      it('should NOT warn when an author creates an item matching a slice but missing an array item without using the sliceName in the path', () => {
        // Instance: MultiCategory
        // InstanceOf: CodeableConcept
        // Usage: #inline
        // * coding[0] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        // * coding[1] = http://foo.bar#labby
        const multiCategoryInstance = new Instance('MultiCategory');
        multiCategoryInstance.instanceOf = 'CodeableConcept';
        multiCategoryInstance.usage = 'Inline';
        const coding0AssignmentRule = new AssignmentRule('coding[0]');
        coding0AssignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const coding1AssignmentRule = new AssignmentRule('coding[1]');
        coding1AssignmentRule.value = new FshCode('labby', 'http://foo.bar');
        multiCategoryInstance.rules.push(coding0AssignmentRule, coding1AssignmentRule);
        doc.instances.set(multiCategoryInstance.id, multiCategoryInstance);

        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = MultiCategory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = 'MultiCategory';
        assignmentRule.isInstance = true;
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboratory"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          },
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              },
              {
                code: 'labby',
                system: 'http://foo.bar'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      });

      it('should NOT warn when an author creates an item superset matching a slice and correctly uses the sliceName in the path', () => {
        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboratory"
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category[lab]');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category',
          'Laboratory'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                display: 'Laboratory'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      });

      it('should NOT warn when an author creates an item exactly matching a slice and correctly uses the sliceName in the path', () => {
        // Profile: LabProfile
        // Parent: Observation
        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        const profile = new Profile('LabProfile');
        profile.parent = 'Observation';
        const typeRule = new CaretValueRule('category');
        typeRule.caretPath = 'slicing.discriminator[0].type';
        typeRule.value = new FshCode('pattern');
        const pathRule = new CaretValueRule('category');
        pathRule.caretPath = 'slicing.discriminator[0].path';
        pathRule.value = '$this';
        const rulesRule = new CaretValueRule('category');
        rulesRule.caretPath = 'slicing.rules';
        rulesRule.value = new FshCode('open');
        const containsRule = new ContainsRule('category');
        containsRule.items.push({ name: 'lab' });
        const cardRule = new CardRule('category[lab]');
        cardRule.min = 1;
        cardRule.max = '*';
        const assignmentRule = new AssignmentRule('category[lab]');
        assignmentRule.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
        doc.profiles.set(profile.name, profile);

        // Instance: LabInstance
        // InstanceOf: LabProfile
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        // * status = #final
        // * code = http://foo.com#a
        // * valueBoolean = true
        const observationInstance = new Instance('LabInstance');
        observationInstance.instanceOf = 'LabProfile';
        const categoryAssignment = new AssignmentRule('category[lab]');
        categoryAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        const statusAssignment = new AssignmentRule('status');
        statusAssignment.value = new FshCode('final');
        const codeAssignment = new AssignmentRule('code');
        codeAssignment.value = new FshCode('a', 'http://foo.com');
        const valueAssignment = new AssignmentRule('valueBoolean');
        valueAssignment.value = true;
        observationInstance.rules.push(
          categoryAssignment,
          statusAssignment,
          codeAssignment,
          valueAssignment
        );
        const exported = exportInstance(observationInstance);
        expect(exported.category).toEqual([
          {
            coding: [
              {
                code: 'laboratory',
                system: 'http://terminology.hl7.org/CodeSystem/observation-category'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      });

      it('should allow path rules to be used to define a specific order of items in an array in manual slicing mode', () => {
        const labObservation = new Profile('LabObservation');
        labObservation.parent = 'Observation';

        // * category ^slicing.discriminator.type = #pattern
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains lab 1..1
        // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
        const discriminatorType = new CaretValueRule('category');
        discriminatorType.caretPath = 'slicing.discriminator.type';
        discriminatorType.value = new FshCode('pattern');
        const discriminatorPath = new CaretValueRule('category');
        discriminatorPath.caretPath = 'slicing.discriminator.path';
        discriminatorPath.value = '$this';
        const slicingRules = new CaretValueRule('category');
        slicingRules.caretPath = 'slicing.rules';
        slicingRules.value = new FshCode('open');
        const labContains = new ContainsRule('category');
        labContains.items = [{ name: 'lab' }];
        const labCard = new CardRule('category[lab]');
        labCard.min = 1;
        labCard.max = '1';
        const labAssignment = new AssignmentRule('category[lab]');
        labAssignment.value = new FshCode(
          'laboratory',
          'http://terminology.hl7.org/CodeSystem/observation-category'
        );
        labObservation.rules.push(
          discriminatorType,
          discriminatorPath,
          slicingRules,
          labContains,
          labCard,
          labAssignment
        );
        doc.profiles.set(labObservation.name, labObservation);

        const labInstance = new Instance('LabActivityObservation');
        labInstance.instanceOf = 'LabObservation';

        // * category[lab]
        // * category[+] = http://terminology.hl7.org/CodeSystem/observation-category#activity "Activity"
        // * status = #final
        // * code = #wow

        const labPathRule = new PathRule('category[lab]');
        const activityAssignmentRule = new AssignmentRule('category[+]');
        activityAssignmentRule.value = new FshCode(
          'activity',
          'http://terminology.hl7.org/CodeSystem/observation-category',
          'Activity'
        );
        const statusAssignmentRule = new AssignmentRule('status');
        statusAssignmentRule.value = new FshCode('final');
        const codeAssignmentRule = new AssignmentRule('code');
        codeAssignmentRule.value = new FshCode('wow');
        labInstance.rules.push(
          labPathRule,
          activityAssignmentRule,
          statusAssignmentRule,
          codeAssignmentRule
        );

        const exported = exportInstance(labInstance);
        // With manualSliceOrdering = true, PathRule keeps lab slice at first element
        // in array and category[+] adds activity element after
        expect(exported.category).toHaveLength(2);
        expect(exported.category[0]).toEqual({
          coding: [
            {
              code: 'laboratory',
              system: 'http://terminology.hl7.org/CodeSystem/observation-category'
            }
          ]
        });
        expect(exported.category[1]).toEqual({
          coding: [
            {
              code: 'activity',
              system: 'http://terminology.hl7.org/CodeSystem/observation-category',
              display: 'Activity'
            }
          ]
        });
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      });

      it('should not add null values with path rules', () => {
        // Instance: ExampleDS
        // InstanceOf: DiagnosticReport
        // * presentedForm
        const diagnosticReport = new Instance('ExampleDS');
        diagnosticReport.instanceOf = 'DiagnosticReport';
        const pathRule = new PathRule('presentedForm');
        diagnosticReport.rules.push(pathRule);

        const exportedInstance = exportInstance(diagnosticReport);
        expect(exportedInstance.presentedForm).toBeUndefined();
      });

      it('should add an entry for each index used in a path rule', () => {
        // Profile: ObsWithInterpretation
        // Parent: Observation
        // * interpretation.text 1..
        // * interpretation.text = "very important interpretation"
        const observation = new Profile('ObsWithInterpretation');
        observation.parent = 'Observation';
        const cardRule = new CardRule('interpretation.text');
        cardRule.min = 1;
        const assignmentRule = new AssignmentRule('interpretation.text');
        assignmentRule.value = 'Important interpretations here';
        observation.rules.push(cardRule, assignmentRule);
        doc.profiles.set(observation.name, observation);

        // Instance: MyObsWithInterpretation
        // InstanceOf: ObsWithInterpretation
        // * interpretation[0]
        // * interpretation[1]
        const instance = new Instance('MyObsWithInterpretation');
        instance.instanceOf = 'ObsWithInterpretation';
        const pathRuleIndex0 = new PathRule('interpretation[0]');
        const pathRuleIndex1 = new PathRule('interpretation[1]');
        instance.rules.push(pathRuleIndex0, pathRuleIndex1);

        const exportedInstance = exportInstance(instance);
        expect(exportedInstance.interpretation).toHaveLength(2);
        expect(exportedInstance.interpretation).toEqual([
          { text: 'Important interpretations here' },
          { text: 'Important interpretations here' }
        ]);
      });

      it('should replace an array element with null when all other properties are replaced', () => {
        // Instance: ExampleCS
        // InstanceOf: CapabilityStatement
        // * rest.resource[+].searchInclude
        // * rest.resource[+].type = #type
        const capabilityStatement = new Instance('ExampleCS');
        capabilityStatement.instanceOf = 'CapabilityStatement';
        const pathRule = new PathRule('rest.resource[+].searchInclude');
        const assignmentRule = new AssignmentRule('rest.resource[+].type');
        assignmentRule.value = new FshCode('type');
        capabilityStatement.rules.push(pathRule, assignmentRule);

        const exportedInstance = exportInstance(capabilityStatement);
        expect(exportedInstance.rest[0].resource).toHaveLength(2);
        expect(exportedInstance.rest[0].resource[0]).toBeNull();
        expect(exportedInstance.rest[0].resource[1]).toEqual({ type: 'type' });
      });

      it('should assign extensions on elements of a primitive array', () => {
        // Instance: MyAllergies
        // InstanceOf: AllergyIntolerance
        // * patient = Reference(SomePatient)
        // * category[0] = #environment
        // * category[1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
        // * category[2] = #food
        const instance = new Instance('MyAllergies');
        instance.instanceOf = 'AllergyIntolerance';
        const patientReference = new AssignmentRule('patient');
        patientReference.value = new FshReference('SomePatient');
        const categoryEnvironment = new AssignmentRule('category[0]');
        categoryEnvironment.value = new FshCode('environment');
        const categoryExtension = new AssignmentRule(
          'category[1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
        );
        categoryExtension.value = new FshCode('unknown');
        const categoryFood = new AssignmentRule('category[2]');
        categoryFood.value = new FshCode('food');
        instance.rules.push(patientReference, categoryEnvironment, categoryExtension, categoryFood);
        const exportedInstance = exportInstance(instance);
        expect(exportedInstance.category).toHaveLength(3);
        expect(exportedInstance.category[0]).toBe('environment');
        expect(exportedInstance.category[1]).toBeNull();
        expect(exportedInstance.category[2]).toBe('food');
        expect(exportedInstance._category).toHaveLength(3);
        expect(exportedInstance._category[0]).toBeNull();
        expect(exportedInstance._category[1]).toEqual({
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
              valueCode: 'unknown'
            }
          ]
        });
        expect(exportedInstance._category[2]).toBeNull();
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should assign extensions on elements of a primitive array when extensions are assigned before the values', () => {
        // Instance: MyAllergies
        // InstanceOf: AllergyIntolerance
        // * patient = Reference(SomePatient)
        // * category[0].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
        // * category[1] = #environment
        // * category[2] = #food
        const instance = new Instance('MyAllergies');
        instance.instanceOf = 'AllergyIntolerance';
        const patientReference = new AssignmentRule('patient');
        patientReference.value = new FshReference('SomePatient');
        const categoryExtension = new AssignmentRule(
          'category[0].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
        );
        categoryExtension.value = new FshCode('unknown');
        const categoryEnvironment = new AssignmentRule('category[1]');
        categoryEnvironment.value = new FshCode('environment');
        const categoryFood = new AssignmentRule('category[2]');
        categoryFood.value = new FshCode('food');
        instance.rules.push(patientReference, categoryExtension, categoryEnvironment, categoryFood);
        const exportedInstance = exportInstance(instance);
        expect(exportedInstance.category).toHaveLength(3);
        expect(exportedInstance.category[0]).toBeNull();
        expect(exportedInstance.category[1]).toBe('environment');
        expect(exportedInstance.category[2]).toBe('food');
        expect(exportedInstance._category).toHaveLength(3);
        expect(exportedInstance._category[0]).toEqual({
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
              valueCode: 'unknown'
            }
          ]
        });
        expect(exportedInstance._category[1]).toBeNull();
        expect(exportedInstance._category[2]).toBeNull();
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should assign extensions and values on out-of-order elements on a primitive array', () => {
        // Instance: MyAllergies
        // InstanceOf: AllergyIntolerance
        // * patient = Reference(SomePatient)
        // * category[2] = #food
        // * category[1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
        // * category[0] = #environment
        const instance = new Instance('MyAllergies');
        instance.instanceOf = 'AllergyIntolerance';
        const patientReference = new AssignmentRule('patient');
        patientReference.value = new FshReference('SomePatient');
        const categoryFood = new AssignmentRule('category[2]');
        categoryFood.value = new FshCode('food');
        const categoryExtension = new AssignmentRule(
          'category[1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
        );
        categoryExtension.value = new FshCode('unknown');
        const categoryEnvironment = new AssignmentRule('category[0]');
        categoryEnvironment.value = new FshCode('environment');
        instance.rules.push(patientReference, categoryFood, categoryExtension, categoryEnvironment);

        const exportedInstance = exportInstance(instance);
        expect(exportedInstance.category).toHaveLength(3);
        expect(exportedInstance.category[0]).toBe('environment');
        expect(exportedInstance.category[1]).toBeNull();
        expect(exportedInstance.category[2]).toBe('food');
        expect(exportedInstance._category).toHaveLength(3);
        expect(exportedInstance._category[0]).toBeNull();
        expect(exportedInstance._category[1]).toEqual({
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
              valueCode: 'unknown'
            }
          ]
        });
        expect(exportedInstance._category[2]).toBeNull();
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should assign extensions and values on out-of-order elements on a primitive array when extensions are assigned before values', () => {
        // Instance: MyAllergies
        // InstanceOf: AllergyIntolerance
        // * patient = Reference(SomePatient)
        // * category[2].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
        // * category[1] = #food
        // * category[0] = #environment
        const instance = new Instance('MyAllergies');
        instance.instanceOf = 'AllergyIntolerance';
        const patientReference = new AssignmentRule('patient');
        patientReference.value = new FshReference('SomePatient');
        const categoryExtension = new AssignmentRule(
          'category[2].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
        );
        categoryExtension.value = new FshCode('unknown');
        const categoryFood = new AssignmentRule('category[1]');
        categoryFood.value = new FshCode('food');
        const categoryEnvironment = new AssignmentRule('category[0]');
        categoryEnvironment.value = new FshCode('environment');
        instance.rules.push(patientReference, categoryExtension, categoryFood, categoryEnvironment);

        const exportedInstance = exportInstance(instance);
        expect(exportedInstance.category).toHaveLength(3);
        expect(exportedInstance.category[0]).toBe('environment');
        expect(exportedInstance.category[1]).toBe('food');
        expect(exportedInstance.category[2]).toBeNull();
        expect(exportedInstance._category).toHaveLength(3);
        expect(exportedInstance._category[0]).toBeNull();
        expect(exportedInstance._category[1]).toBeNull();
        expect(exportedInstance._category[2]).toEqual({
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
              valueCode: 'unknown'
            }
          ]
        });
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should assign values and extensions on elements of a primitive array at the same index', () => {
        // Instance: MyAllergies
        // InstanceOf: AllergyIntolerance
        // * patient = Reference(SomePatient)
        // * category[0].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
        // * category[0] = #environment
        // * category[1] = #food
        const instance = new Instance('MyAllergies');
        instance.instanceOf = 'AllergyIntolerance';
        const patientReference = new AssignmentRule('patient');
        patientReference.value = new FshReference('SomePatient');
        const categoryExtension = new AssignmentRule(
          'category[0].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
        );
        categoryExtension.value = new FshCode('unknown');
        const categoryEnvironment = new AssignmentRule('category[0]');
        categoryEnvironment.value = new FshCode('environment');
        const categoryFood = new AssignmentRule('category[1]');
        categoryFood.value = new FshCode('food');
        instance.rules.push(patientReference, categoryExtension, categoryEnvironment, categoryFood);

        const exportedInstance = exportInstance(instance);
        expect(exportedInstance.category).toHaveLength(2);
        expect(exportedInstance.category[0]).toBe('environment');
        expect(exportedInstance.category[1]).toBe('food');
        expect(exportedInstance._category).toHaveLength(2);
        expect(exportedInstance._category[0]).toEqual({
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
              valueCode: 'unknown'
            }
          ]
        });
        expect(exportedInstance._category[1]).toBeNull();
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should assign extensions on elements of a sliced primitive array', () => {
        // Profile: SlicedAllergyIntolerance
        // Parent: AllergyIntolerance
        // * category ^slicing.discriminator.type = #value
        // * category ^slicing.discriminator.path = "$this"
        // * category ^slicing.rules = #open
        // * category contains Primary 0..* and Secondary 0..*
        const profile = new Profile('SlicedAllergyIntolerance');
        profile.parent = 'AllergyIntolerance';
        const slicingType = new CaretValueRule('category');
        slicingType.caretPath = 'slicing.discriminator.type';
        slicingType.value = new FshCode('value');
        const slicingPath = new CaretValueRule('category');
        slicingPath.caretPath = 'slicing.discriminator.path';
        slicingPath.value = '$this';
        const slicingRules = new CaretValueRule('category');
        slicingRules.caretPath = 'slicing.rules';
        slicingRules.value = new FshCode('open');
        const categoryContains = new ContainsRule('category');
        categoryContains.items = [{ name: 'Primary' }, { name: 'Secondary' }];
        const primaryCard = new CardRule('category[Primary]');
        primaryCard.min = 0;
        primaryCard.max = '*';
        const secondaryCard = new CardRule('category[Secondary]');
        secondaryCard.min = 0;
        secondaryCard.max = '*';
        profile.rules.push(
          slicingType,
          slicingPath,
          slicingRules,
          categoryContains,
          primaryCard,
          secondaryCard
        );
        doc.profiles.set(profile.name, profile);
        // Instance: MyAllergies
        // InstanceOf: SlicedAllergyIntolerance
        // * patient = Reference(SomePatient)
        // * category[Secondary][+] = #environment
        // * category[Primary][+] = #food
        // * category[Primary][+].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
        // * category[Primary][+] = #medication
        // * category[+].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
        const instance = new Instance('MyAllergies');
        instance.instanceOf = 'SlicedAllergyIntolerance';
        const patientReference = new AssignmentRule('patient');
        patientReference.value = new FshReference('SomePatient');
        const secondaryEnvironment = new AssignmentRule('category[Secondary][+]');
        secondaryEnvironment.value = new FshCode('environment');
        const primaryFood = new AssignmentRule('category[Primary][+]');
        primaryFood.value = new FshCode('food');
        const primaryExtension = new AssignmentRule(
          'category[Primary][+].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
        );
        primaryExtension.value = new FshCode('unknown');
        const unnamedExtension = new AssignmentRule(
          'category[+].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
        );
        const primaryMedication = new AssignmentRule('category[Primary][+]');
        primaryMedication.value = new FshCode('medication');
        unnamedExtension.value = new FshCode('unknown');
        instance.rules.push(
          patientReference,
          secondaryEnvironment,
          primaryFood,
          primaryExtension,
          primaryMedication,
          unnamedExtension
        );

        const exported = exportInstance(instance);
        expect(exported.category).toHaveLength(5);
        expect(exported.category).toEqual(['environment', 'food', null, 'medication', null]);
        expect(exported._category).toHaveLength(5);
        expect(exported._category).toEqual([
          null,
          null,
          {
            extension: [
              {
                url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
                valueCode: 'unknown'
              }
            ]
          },
          null,
          {
            extension: [
              {
                url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
                valueCode: 'unknown'
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should log an error when a required primitive value element is missing on the second element of a parent array primitive, with strict slice ordering enabled', () => {
        // Profile: TestAllergyIntolerance
        // Parent: AllergyIntolerance
        // * category 1..*
        // * category.value 1..1
        // * patient = Reference(SomePatient)
        const allergyProfile = new Profile('TestAllergyIntolerance');
        allergyProfile.parent = 'AllergyIntolerance';
        const categoryCard = new CardRule('category');
        categoryCard.min = 1;
        categoryCard.max = '*';
        const valueCard = new CardRule('category.value');
        valueCard.min = 1;
        valueCard.max = '1';
        const patientValue = new AssignmentRule('patient');
        patientValue.value = new FshReference('SomePatient');
        allergyProfile.rules.push(categoryCard, valueCard, patientValue);
        doc.profiles.set(allergyProfile.name, allergyProfile);
        // Instance: MyAllergies
        // InstanceOf: TestAllergyIntolerance
        // * category[0] = #environment
        // * category[1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
        const allergyInstance = new Instance('MyAllergies')
          .withFile('AllergyInstance.fsh')
          .withLocation([14, 3, 21, 28]);
        allergyInstance.instanceOf = 'TestAllergyIntolerance';
        const environmentCategory = new AssignmentRule('category[0]');
        environmentCategory.value = new FshCode('environment');
        const unknownCategory = new AssignmentRule(
          'category[1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
        );
        unknownCategory.value = new FshCode('unknown');
        allergyInstance.rules.push(environmentCategory, unknownCategory);
        doc.instances.set(allergyInstance.name, allergyInstance);

        exportInstance(allergyInstance);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /Element AllergyIntolerance.category.value has minimum cardinality 1.*File: AllergyInstance\.fsh.*Line: 14 - 21/s
        );
      });
    });

    it('should only create optional slices that are defined even if sibling in array has more slices than other siblings', () => {
      const simpleExt = new Extension('SimpleExt');
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'boolean' }];
      simpleExt.rules.push(onlyRule);
      doc.extensions.set(simpleExt.name, simpleExt);

      // * identifier[0].extension[my-ext][0].valueBoolean = true
      // * identifier[0].extension[my-ext][1].valueBoolean = false
      // * identifier[1].extension[my-ext][0].valueBoolean = true
      const identifier0Extension0 = new AssignmentRule(
        'identifier[0].extension[SimpleExt][0].valueBoolean'
      );
      identifier0Extension0.value = true;
      const identifier0Extension1 = new AssignmentRule(
        'identifier[0].extension[SimpleExt][1].valueBoolean'
      );
      identifier0Extension1.value = false;
      const identifier1Extension0 = new AssignmentRule(
        'identifier[1].extension[SimpleExt][0].valueBoolean'
      );
      identifier1Extension0.value = true;
      patientInstance.rules.push(
        identifier0Extension0,
        identifier0Extension1,
        identifier1Extension0
      );
      const exported = exportInstance(patientInstance);
      expect(exported.identifier).toEqual([
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueBoolean: true
            },
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueBoolean: false
            }
          ]
        },
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueBoolean: true
            }
          ]
        }
      ]);
    });

    it('should do the above but with a required slice from the profile', () => {
      const simpleExt = new Extension('SimpleExt');
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'boolean' }];
      simpleExt.rules.push(onlyRule);
      doc.extensions.set(simpleExt.name, simpleExt);
      // NOTE: This 1..* requirement is what differs this test from the one above
      // (aka 'should only create optional slices that are defined even if sibling in array has more slices than other siblings')
      // Profile rules
      // identifier.extension contains SimpleExt named my-ext 1..*
      const containsExt = new ContainsRule('identifier.extension');
      containsExt.items = [{ name: 'my-ext', type: 'SimpleExt' }];
      const cardExt = new CardRule('identifier.extension[my-ext]');
      cardExt.min = 1;
      cardExt.max = '*';
      patient.rules.push(containsExt, cardExt);
      // Instance rules
      // * identifier[0].extension[my-ext][0].valueBoolean = true
      // * identifier[0].extension[my-ext][1].valueBoolean = false
      // * identifier[1].value = "Identifier One"
      const identifier0Extension0 = new AssignmentRule(
        'identifier[0].extension[my-ext][0].valueBoolean'
      );
      identifier0Extension0.value = true;
      const identifier0Extension1 = new AssignmentRule(
        'identifier[0].extension[my-ext][1].valueBoolean'
      );
      identifier0Extension1.value = false;
      const identifier1Value = new AssignmentRule('identifier[1].value');
      identifier1Value.value = 'Identifier One';
      patientInstance.rules.push(identifier0Extension0, identifier0Extension1, identifier1Value);
      const exported = exportInstance(patientInstance);
      expect(exported.identifier).toEqual([
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueBoolean: true
            },
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt',
              valueBoolean: false
            }
          ]
        },
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/SimpleExt'
            }
          ],
          value: 'Identifier One'
        }
      ]);
    });

    it('should output no warnings when assigning a value[x] choice type on an extension element', () => {
      const valueBooleanExtension = new Extension('ExtensionWithValueBoolean');
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'boolean' }];
      valueBooleanExtension.rules.push(onlyRule);
      doc.extensions.set(valueBooleanExtension.name, valueBooleanExtension);
      const valueBoolean = new AssignmentRule('extension[ExtensionWithValueBoolean].valueBoolean');
      valueBoolean.value = true;
      patientInstance.rules.push(valueBoolean);
      const exported = exportInstance(patientInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/ExtensionWithValueBoolean',
          valueBoolean: true
        }
      ]);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should output an error when a choice element has values assigned to more than one choice type', () => {
      // * multipleBirthBoolean = true
      // * multipleBirthInteger = 2
      const multipleBirthBoolean = new AssignmentRule('multipleBirthBoolean');
      multipleBirthBoolean.value = true;
      const multipleBirthInteger = new AssignmentRule('multipleBirthInteger')
        .withFile('Twins.fsh')
        .withLocation([4, 3, 4, 34]);
      multipleBirthInteger.value = BigInt(2);
      patientInstance.rules.push(multipleBirthBoolean, multipleBirthInteger);

      const exported = exportInstance(patientInstance);
      expect(exported.multipleBirthBoolean).toBe(true);
      expect(exported.multipleBirthInteger).toBe(2);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Bar contains multiple choice value assignments for choice element Patient\.multipleBirth\[x\]\..*File: PatientInstance\.fsh.*Line: 10 - 20\D*/s
      );
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should output an error when a choice element has values assigned to more than one choice type, some of which are a complex type', () => {
      // Instance: sample-observation
      // InstanceOf: Observation
      // * status = #draft
      // * code = #123
      // * valueString = "my string value"
      // * valueCodeableConcept.text = "explanation of codeable concept"
      const obsInstance = new Instance('sample-observation')
        .withFile('Observations.fsh')
        .withLocation([8, 3, 15, 44]);
      obsInstance.instanceOf = 'Observation';
      const obsStatus = new AssignmentRule('status');
      obsStatus.value = new FshCode('draft');
      const obsCode = new AssignmentRule('code');
      obsCode.value = new FshCode('123');
      const obsString = new AssignmentRule('valueString');
      obsString.value = 'my string value';
      const obsCodeableConceptText = new AssignmentRule('valueCodeableConcept.text');
      obsCodeableConceptText.value = 'explanation of codeable concept';
      obsInstance.rules.push(obsStatus, obsCode, obsString, obsCodeableConceptText);

      const exported = exportInstance(obsInstance);
      expect(exported.valueString).toBe('my string value');
      expect(exported.valueCodeableConcept.text).toBe('explanation of codeable concept');
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /sample-observation contains multiple choice value assignments for choice element Observation\.value\[x\]\..*File: Observations\.fsh.*Line: 8 - 15\D*/s
      );
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should not output an error when a multiple-cardinality choice element has different types at different indices', () => {
      // Instance: sample-observation
      // InstanceOf: Observation
      // * status = #draft
      // * code = #123
      // * component[0].code = #123string
      // * component[0].valueString = "my string value"
      // * component[1].code = #123codeableConcept
      // * component[1].valueCodeableConcept = http://example.org#paper "the paper"
      const obsInstance = new Instance('sample-observation');
      obsInstance.instanceOf = 'Observation';
      const obsStatus = new AssignmentRule('status');
      obsStatus.value = new FshCode('draft');
      const obsCode = new AssignmentRule('code');
      obsCode.value = new FshCode('123');
      const firstComponentCode = new AssignmentRule('component[0].code');
      firstComponentCode.value = new FshCode('123string');
      const firstComponentValue = new AssignmentRule('component[0].valueString');
      firstComponentValue.value = 'my string value';
      const secondComponentCode = new AssignmentRule('component[1].code');
      secondComponentCode.value = new FshCode('123codeableConcept');
      const secondComponentValue = new AssignmentRule('component[1].valueCodeableConcept');
      secondComponentValue.value = new FshCode('paper', 'http://example.org', 'the paper');

      obsInstance.rules.push(
        obsStatus,
        obsCode,
        firstComponentCode,
        firstComponentValue,
        secondComponentCode,
        secondComponentValue
      );
      const exported = exportInstance(obsInstance);
      expect(exported.component[0].valueString).toBe('my string value');
      expect(exported.component[1].valueCodeableConcept).toEqual({
        coding: [
          {
            code: 'paper',
            system: 'http://example.org',
            display: 'the paper'
          }
        ]
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should output an error when a choice element within another element has values assigned to more than one choice type', () => {
      // * extension[0].url = "https://example.org/SomeExt"
      // * extension[0].valueString = "extension value is false"
      // * extension[0].valueBoolean = false
      const extensionUrl = new AssignmentRule('extension[0].url');
      extensionUrl.value = 'https://example.org/SomeExt';
      const extensionString = new AssignmentRule('extension[0].valueString');
      extensionString.value = 'extension value is false';
      const extensionBoolean = new AssignmentRule('extension[0].valueBoolean');
      extensionBoolean.value = false;
      extensionBoolean.rawValue = 'false';
      patientInstance.rules.push(extensionUrl, extensionString, extensionBoolean);

      const exported = exportInstance(patientInstance);
      expect(exported.extension[0]).toEqual({
        url: 'https://example.org/SomeExt',
        valueString: 'extension value is false',
        valueBoolean: false
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Bar contains multiple choice value assignments for choice element Patient\.extension\.value\[x\]\..*File: PatientInstance\.fsh.*Line: 10 - 20\D*/s
      );
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should output an error when a choice element that is a descendant of a primitive has values assigned to more than one type', () => {
      // * gender.extension[0].url = "https://example.org/SomeExt"
      // * gender.extension[0].valueString = "patient's gender is unknowable"
      // * gender.extension[0].valueCode = #unknowable
      const extensionUrl = new AssignmentRule('gender.extension[0].url');
      extensionUrl.value = 'https://example.org/SomeExt';
      const extensionString = new AssignmentRule('gender.extension[0].valueString');
      extensionString.value = "patient's gender is unknowable";
      const extensionCode = new AssignmentRule('gender.extension[0].valueCode');
      extensionCode.value = new FshCode('unknowable');
      patientInstance.rules.push(extensionUrl, extensionString, extensionCode);

      const exported = exportInstance(patientInstance);
      expect(exported._gender.extension[0]).toEqual({
        url: 'https://example.org/SomeExt',
        valueString: "patient's gender is unknowable",
        valueCode: 'unknowable'
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Bar contains multiple choice value assignments for choice element Patient\.gender\.extension\.value\[x\]\..*File: PatientInstance\.fsh.*Line: 10 - 20\D*/s
      );
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should assign cardinality 1..n elements that are assigned by array pattern[x] from a parent on the SD', () => {
      const assignedValRule = new AssignmentRule('maritalStatus');
      assignedValRule.value = new FshCode('foo', 'http://foo.com');
      patient.rules.push(assignedValRule);
      const cardRule = new CardRule('maritalStatus');
      cardRule.min = 1;
      patient.rules.push(cardRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        coding: [
          {
            code: 'foo',
            system: 'http://foo.com'
          }
        ]
      });
    });

    // TODO: The assignValue functions should be updated to not assign a value when a parent element sets
    // the value to something different using a pattern
    it.skip('should not assign an element to a value different than a parent pattern value on the Structure Definition', () => {
      const assignedValRule = new AssignmentRule('maritalStatus');
      const assignedFshCode = new FshCode('foo', 'http://foo.com');
      assignedValRule.value = assignedFshCode;
      patient.rules.push(assignedValRule);
      const instanceAssignedValRule = new AssignmentRule('maritalStatus.coding[0].system');
      instanceAssignedValRule.value = 'http://bar.com';
      patientInstance.rules.push(instanceAssignedValRule);
      expect(() => exportInstance(patientInstance)).toThrow();
    });

    // Assigning children of primitives
    it('should assign children of primitive values on an instance', () => {
      const assignedValRule = new AssignmentRule('active.id');
      assignedValRule.value = 'foo';
      patientInstance.rules.push(assignedValRule);
      doc.instances.set(patientInstance.name, patientInstance);
      const exported = exportInstance(patientInstance);
      expect(exported._active.id).toBe('foo');
    });

    it('should assign primitive values and their children on an instance', () => {
      const assignedValRule1 = new AssignmentRule('active');
      assignedValRule1.value = true;
      patientInstance.rules.push(assignedValRule1);
      const assignedValRule2 = new AssignmentRule('active.id');
      assignedValRule2.value = 'foo';
      patientInstance.rules.push(assignedValRule2);
      doc.instances.set(patientInstance.name, patientInstance);
      const exported = exportInstance(patientInstance);
      expect(exported.active).toBe(true);
      expect(exported._active.id).toBe('foo');
    });

    it('should assign children of primitive value arrays on an instance', () => {
      const assignedValRule = new AssignmentRule('address[0].line[1].extension[0].url');
      assignedValRule.value = 'foo';
      patientInstance.rules.push(assignedValRule);
      doc.instances.set(patientInstance.name, patientInstance);
      const exported = exportInstance(patientInstance);
      expect(exported.address.length).toBe(1);
      expect(exported.address[0]._line.length).toBe(2);
      expect(exported.address[0]._line[0]).toBeNull();
      expect(exported.address[0]._line[1].extension.length).toBe(1);
      expect(exported.address[0]._line[1].extension[0].url).toBe('foo');
    });

    it('should assign extensions and values on out-of-order elements on a primitive array', () => {
      // Instance: MyAllergies
      // InstanceOf: AllergyIntolerance
      // * patient = Reference(SomePatient)
      // * category[1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
      // * category[0] = #environment
      const instance = new Instance('MyAllergies');
      instance.instanceOf = 'AllergyIntolerance';
      const patientReference = new AssignmentRule('patient');
      patientReference.value = new FshReference('SomePatient');
      const categoryValue = new AssignmentRule('category[0]');
      categoryValue.value = new FshCode('environment');
      const categoryExtension = new AssignmentRule(
        'category[1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
      );
      categoryExtension.value = new FshCode('unknown');
      instance.rules.push(patientReference, categoryExtension, categoryValue);

      const exportedInstance = exportInstance(instance);
      expect(exportedInstance.category).toHaveLength(2);
      expect(exportedInstance.category[0]).toBe('environment');
      expect(exportedInstance._category).toHaveLength(2);
      expect(exportedInstance._category[0]).toBeNull();
      expect(exportedInstance._category[1]).toEqual({
        extension: [
          {
            url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
            valueCode: 'unknown'
          }
        ]
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should assign children of primitive value arrays on an instance with out of order rules', () => {
      const assignedValRule1 = new AssignmentRule('address[0].line[1].extension[0].url');
      assignedValRule1.value = 'bar';
      patientInstance.rules.push(assignedValRule1);
      const assignedValRule2 = new AssignmentRule('address[0].line[0].extension[0].url');
      assignedValRule2.value = 'foo';
      patientInstance.rules.push(assignedValRule2);
      doc.instances.set(patientInstance.name, patientInstance);
      const exported = exportInstance(patientInstance);
      expect(exported.address.length).toBe(1);
      expect(exported.address[0]._line.length).toBe(2);
      expect(exported.address[0]._line[0].extension.length).toBe(1);
      expect(exported.address[0]._line[0].extension[0].url).toBe('foo');
      expect(exported.address[0]._line[1].extension.length).toBe(1);
      expect(exported.address[0]._line[1].extension[0].url).toBe('bar');
    });

    it('should assign children of sliced primitive arrays on an instance', () => {
      const caretRule = new CaretValueRule('name.prefix');
      caretRule.caretPath = 'slicing.discriminator.type';
      caretRule.value = new FshCode('value');
      const containsRule = new ContainsRule('name.prefix');
      containsRule.items = [{ name: 'Dr' }];
      const cardRule = new CardRule('name.prefix');
      cardRule.min = 0;
      cardRule.max = '*';
      // * name.prefix ^slicing.discriminator.type = #value
      // * name.prefix contains Dr 0..*
      patient.rules.push(caretRule, containsRule, cardRule);
      const assignedRule1 = new AssignmentRule('name[0].prefix[Dr][0]');
      assignedRule1.value = 'Doctor';
      const assignedRule2 = new AssignmentRule('name[0].prefix[Dr][1]');
      assignedRule2.value = 'Mister Doctor';
      const assignedRuleChild = new AssignmentRule('name[0].prefix[Dr][1].id');
      assignedRuleChild.value = 'Sir Mister Doctor to you';
      // * name[0].prefix[Dr][0] = "Doctor"
      // * name[0].prefix[Dr][1] = "Mister Doctor"
      // * name[0].prefix[Dr][1].id = "Sir Mister Doctor to you";
      patientInstance.rules.push(assignedRule1, assignedRule2, assignedRuleChild);
      const exported = exportInstance(patientInstance);
      expect(exported.name).toEqual([
        {
          prefix: ['Doctor', 'Mister Doctor'],
          _prefix: [null, { id: 'Sir Mister Doctor to you' }]
        }
      ]);
    });

    // Issue #1631: repeating primitives with only id/extension must keep a null-padded value array
    describe('Issue #1631', () => {
      const displayUrl = 'http://hl7.org/fhir/StructureDefinition/display';

      it('should keep a null-padded value array when a repeating primitive has only an extension', () => {
        // Instance: NoValues
        // InstanceOf: Patient
        // * name[0].given[0].extension[0].url = http://hl7.org/fhir/StructureDefinition/display
        // * name[0].given[0].extension[0].valueString = "ext on given[0]"
        const instance = new Instance('NoValues');
        instance.instanceOf = 'Patient';
        const urlRule = new AssignmentRule('name[0].given[0].extension[0].url');
        urlRule.value = displayUrl;
        const valueRule = new AssignmentRule('name[0].given[0].extension[0].valueString');
        valueRule.value = 'ext on given[0]';
        instance.rules.push(urlRule, valueRule);
        const exported = exportInstance(instance);
        expect(exported.name[0]).toEqual({
          given: [null],
          _given: [
            {
              extension: [
                {
                  url: displayUrl,
                  valueString: 'ext on given[0]'
                }
              ]
            }
          ]
        });
      });

      it('should keep aligned value and underscore arrays when a repeating primitive has mixed values and extensions', () => {
        // Instance: SomeValues
        // InstanceOf: Patient
        // * name[0].given[0] = "Xavier"
        // * name[0].given[1].extension[0].url = http://hl7.org/fhir/StructureDefinition/display
        // * name[0].given[1].extension[0].valueString = "ext on given[1]"
        const instance = new Instance('SomeValues');
        instance.instanceOf = 'Patient';
        const givenRule = new AssignmentRule('name[0].given[0]');
        givenRule.value = 'Xavier';
        const urlRule = new AssignmentRule('name[0].given[1].extension[0].url');
        urlRule.value = displayUrl;
        const valueRule = new AssignmentRule('name[0].given[1].extension[0].valueString');
        valueRule.value = 'ext on given[1]';
        instance.rules.push(givenRule, urlRule, valueRule);
        const exported = exportInstance(instance);
        expect(exported.name[0]).toEqual({
          given: ['Xavier', null],
          _given: [
            null,
            {
              extension: [
                {
                  url: displayUrl,
                  valueString: 'ext on given[1]'
                }
              ]
            }
          ]
        });
      });

      it('should not add a dummy null value on a non-repeating primitive that has only an extension', () => {
        // Instance: NonRepeating
        // InstanceOf: Patient
        // * name[0].family.extension[0].url = http://hl7.org/fhir/StructureDefinition/display
        // * name[0].family.extension[0].valueString = "ext on family"
        const instance = new Instance('NonRepeating');
        instance.instanceOf = 'Patient';
        const urlRule = new AssignmentRule('name[0].family.extension[0].url');
        urlRule.value = displayUrl;
        const valueRule = new AssignmentRule('name[0].family.extension[0].valueString');
        valueRule.value = 'ext on family';
        instance.rules.push(urlRule, valueRule);
        const exported = exportInstance(instance);
        expect(exported.name[0]).toEqual({
          _family: {
            extension: [
              {
                url: displayUrl,
                valueString: 'ext on family'
              }
            ]
          }
        });
      });

      it('should keep a null-padded value array when a repeating primitive has only an id', () => {
        // Instance: NoValuesId
        // InstanceOf: Patient
        // * name[0].given[0].id = "given-0"
        const instance = new Instance('NoValuesId');
        instance.instanceOf = 'Patient';
        const idRule = new AssignmentRule('name[0].given[0].id');
        idRule.value = 'given-0';
        instance.rules.push(idRule);
        const exported = exportInstance(instance);
        expect(exported.name[0]).toEqual({
          given: [null],
          _given: [{ id: 'given-0' }]
        });
      });
    });

    // Assigning References
    it('should assign a reference while resolving the Instance of a resource being referred to', () => {
      const orgInstance = new Instance('TestOrganization');
      orgInstance.instanceOf = 'Organization';
      const assignedIdRule = new AssignmentRule('id');
      assignedIdRule.value = 'org-id';
      orgInstance.rules.push(assignedIdRule);
      const assignedRefRule = new AssignmentRule('managingOrganization');
      assignedRefRule.value = new FshReference('TestOrganization');
      patientInstance.rules.push(assignedRefRule);
      doc.instances.set(patientInstance.name, patientInstance);
      doc.instances.set(orgInstance.name, orgInstance);
      const exported = exportInstance(patientInstance);
      expect(exported.managingOrganization).toEqual({
        reference: 'Organization/org-id'
      });
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should assign a reference while resolving the Instance of a profile being referred to', () => {
      const orgInstance = new Instance('TestOrganization');
      orgInstance.instanceOf = 'USCoreOrganizationProfile';
      const assignedIdRule = new AssignmentRule('id');
      assignedIdRule.value = 'usc-org-id';
      orgInstance.rules.push(assignedIdRule);
      const assignedRefRule = new AssignmentRule('managingOrganization');
      assignedRefRule.value = new FshReference('TestOrganization');
      patientInstance.rules.push(assignedRefRule);
      doc.instances.set(patientInstance.name, patientInstance);
      doc.instances.set(orgInstance.name, orgInstance);
      const exported = exportInstance(patientInstance);
      expect(exported.managingOrganization).toEqual({
        reference: 'Organization/usc-org-id'
      });
    });

    it('should assign a reference while resolving the profile being referred to', () => {
      const patientProfile = new Profile('PatientProfile');
      patientProfile.parent = 'Patient';
      patientProfile.id = 'patient-profile';
      doc.profiles.set(patientProfile.name, patientProfile);
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('PatientProfile');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'StructureDefinition/patient-profile'
        }
      ]);
    });

    it('should assign a reference while resolving the non-FSH profile being referred to', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('bodyweight');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'StructureDefinition/bodyweight'
        }
      ]);
    });

    it('should log warning when reference values do not resolve and is not an absolute or relative URL', () => {
      // * target = Reference(exampleReferenceUnableToBeResolved)
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('exampleReferenceUnableToBeResolved');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'exampleReferenceUnableToBeResolved'
        }
      ]);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        'Cannot find the entity referenced at exampleReferenceUnableToBeResolved. The provided reference value will be used, but this reference does not conform to the FHIR Reference format.'
      );
    });
    it('should not log warning when reference values do not resolve and is a UUID or OID', () => {
      // * target = Reference(urn:uuid:exampleReference)
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('urn:uuid:exampleReference');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'urn:uuid:exampleReference'
        }
      ]);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should not log warning when reference values do not resolve and is a relative URL with correct number of parts', () => {
      // * target = Reference(UnresolvableType/exampleReferenceUnableToBeResolved)
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference(
        'UnresolvableType/exampleReferenceUnableToBeResolved'
      );
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'UnresolvableType/exampleReferenceUnableToBeResolved'
        }
      ]);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should not log warning when reference values do not resolve and is a relative URL but has more than two parts', () => {
      // * target = Reference(More/Than/Two/Parts/exampleReferenceUnableToBeResolved)
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference(
        'More/Than/Two/Parts/exampleReferenceUnableToBeResolved'
      );
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'More/Than/Two/Parts/exampleReferenceUnableToBeResolved'
        }
      ]);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should not log warning when reference values are an absolute URL', () => {
      // * target = Reference(http://foo.org/fhir/Patient/abc)
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('http://foo.org/fhir/Patient/abc');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'http://foo.org/fhir/Patient/abc'
        }
      ]);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should assign a reference leaving the full profile URL when it is specified', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference(
        'http://hl7.org/fhir/StructureDefinition/bodyweight'
      );
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'http://hl7.org/fhir/StructureDefinition/bodyweight'
        }
      ]);
    });

    it('should assign a reference while resolving the Extension being referred to', () => {
      const simpleExtension = new Extension('SimpleExtension');
      simpleExtension.id = 'simple-extension';
      doc.extensions.set(simpleExtension.name, simpleExtension);
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('SimpleExtension');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'StructureDefinition/simple-extension'
        }
      ]);
    });

    it('should assign a reference while resolving the non-FSH extension being referred to', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('fmm');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'StructureDefinition/structuredefinition-fmm'
        }
      ]);
    });

    it('should assign a reference leaving the full extension URL when it is specified', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference(
        'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm'
      );
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm'
        }
      ]);
    });

    it('should assign a reference while resolving the Logical being referred to', () => {
      const surfboard = new Logical('SurfBoard');
      surfboard.id = 'surfboard';
      doc.logicals.set(surfboard.name, surfboard);
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('SurfBoard');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'StructureDefinition/surfboard'
        }
      ]);
    });

    it('should assign a reference while resolving the non-FSH logical being referred to', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('ELTSSServiceModel');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'StructureDefinition/eLTSSServiceModel'
        }
      ]);
    });

    it('should assign a reference leaving the full logical URL when it is specified', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference(
        'http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel'
      );
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel'
        }
      ]);
    });

    it('should assign a reference while resolving the FSH Resource being referred to', () => {
      const pacman = new Resource('Pacman');
      pacman.id = 'pacman';
      doc.resources.set(pacman.name, pacman);
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('Pacman');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'StructureDefinition/pacman'
        }
      ]);
    });

    it('should assign a reference while resolving the non-FSH resource being referred to', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('Patient');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'StructureDefinition/Patient'
        }
      ]);
    });

    it('should assign a reference leaving the full resource URL when it is specified', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('http://hl7.org/fhir/StructureDefinition/Patient');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'http://hl7.org/fhir/StructureDefinition/Patient'
        }
      ]);
    });

    it('should assign a reference while resolving the CodeSystem being referred to', () => {
      const codeSystem = new FshCodeSystem('SomeCodeSystem');
      codeSystem.id = 'some-code-system';
      doc.codeSystems.set(codeSystem.name, codeSystem);
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('SomeCodeSystem');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'CodeSystem/some-code-system'
        }
      ]);
    });

    it('should assign a reference while resolving the non-FSH CodeSystem being referred to', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('W3cProvenanceActivityType');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'CodeSystem/w3c-provenance-activity-type'
        }
      ]);
    });

    it('should assign a reference leaving the full CodeSystem URL when it is specified', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('http://hl7.org/fhir/w3c-provenance-activity-type');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'http://hl7.org/fhir/w3c-provenance-activity-type'
        }
      ]);
    });

    it('should assign a reference while resolving the ValueSet being referred to', () => {
      const valueSet = new FshValueSet('SomeValueSet');
      valueSet.id = 'some-value-set';
      doc.valueSets.set(valueSet.name, valueSet);
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('SomeValueSet');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'ValueSet/some-value-set'
        }
      ]);
    });

    it('should assign a reference while resolving the non-FSH ValueSet being referred to', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('ObservationCategoryCodes');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'ValueSet/observation-category'
        }
      ]);
    });

    it('should assign a reference leaving the full ValueSet URL when it is specified', () => {
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('http://hl7.org/fhir/ValueSet/observation-category');
      provenanceInstance.rules.push(assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.target).toEqual([
        {
          reference: 'http://hl7.org/fhir/ValueSet/observation-category'
        }
      ]);
    });

    it('should assign a reference to a contained instance using a fragment reference', () => {
      const orgInstance = new Instance('TestOrganization');
      orgInstance.instanceOf = 'Organization';
      const assignedIdRule = new AssignmentRule('id');
      assignedIdRule.value = 'org-id';
      orgInstance.rules.push(assignedIdRule);
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'TestOrganization';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('managingOrganization');
      assignedRefRule.value = new FshReference('TestOrganization');
      patientInstance.rules.push(containedRule, assignedRefRule);
      doc.instances.set(patientInstance.name, patientInstance);
      doc.instances.set(orgInstance.name, orgInstance);
      const exported = exportInstance(patientInstance);
      expect(exported.managingOrganization).toEqual({
        reference: '#org-id'
      });
    });

    it('should assign a reference to a contained Profile using a fragment reference', () => {
      const patientProfile = new Profile('PatientProfile');
      patientProfile.parent = 'Patient';
      patientProfile.id = 'patient-profile';
      doc.profiles.set(patientProfile.name, patientProfile);
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'PatientProfile';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('PatientProfile');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('patient-profile');
      expect(exported.target).toEqual([
        {
          reference: '#patient-profile'
        }
      ]);
    });

    it('should assign a reference to a contained non-FSH profile using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'bodyweight';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('bodyweight');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('bodyweight');
      expect(exported.target).toEqual([
        {
          reference: '#bodyweight'
        }
      ]);
    });

    it('should assign a full URL reference to a contained non-FSH profile using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'bodyweight';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference(
        'http://hl7.org/fhir/StructureDefinition/bodyweight'
      );
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('bodyweight');
      expect(exported.target).toEqual([
        {
          reference: '#bodyweight'
        }
      ]);
    });

    it('should assign a reference to a contained Extension using a fragment reference', () => {
      const simpleExtension = new Extension('SimpleExtension');
      simpleExtension.id = 'simple-extension';
      doc.extensions.set(simpleExtension.name, simpleExtension);
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'SimpleExtension';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('SimpleExtension');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('simple-extension');
      expect(exported.target).toEqual([
        {
          reference: '#simple-extension'
        }
      ]);
    });

    it('should assign a reference to a contained non-FSH extension using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'fmm';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('fmm');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('structuredefinition-fmm');
      expect(exported.target).toEqual([
        {
          reference: '#structuredefinition-fmm'
        }
      ]);
    });

    it('should assign a full URL reference to a contained non-FSH extension using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'fmm';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference(
        'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm'
      );
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('structuredefinition-fmm');
      expect(exported.target).toEqual([
        {
          reference: '#structuredefinition-fmm'
        }
      ]);
    });

    it('should assign a reference to a contained Logical using a fragment reference', () => {
      const surfboard = new Logical('SurfBoard');
      surfboard.id = 'surfboard';
      doc.logicals.set(surfboard.name, surfboard);
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'SurfBoard';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('SurfBoard');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('surfboard');
      expect(exported.target).toEqual([
        {
          reference: '#surfboard'
        }
      ]);
    });

    it('should assign a reference to a contained non-FSH logical using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'ELTSSServiceModel';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('ELTSSServiceModel');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('eLTSSServiceModel');
      expect(exported.target).toEqual([
        {
          reference: '#eLTSSServiceModel'
        }
      ]);
    });

    it('should assign a full URL reference to a contained non-FSH logical using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'ELTSSServiceModel';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference(
        'http://hl7.org/fhir/us/eltss/StructureDefinition/eLTSSServiceModel'
      );
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('eLTSSServiceModel');
      expect(exported.target).toEqual([
        {
          reference: '#eLTSSServiceModel'
        }
      ]);
    });

    it('should assign a reference to a contained Resource using a fragment reference', () => {
      const pacman = new Resource('Pacman');
      pacman.id = 'pacman';
      doc.resources.set(pacman.name, pacman);
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'Pacman';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('Pacman');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('pacman');
      expect(exported.target).toEqual([
        {
          reference: '#pacman'
        }
      ]);
    });

    it('should assign a reference to a contained non-FSH resource using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'Patient';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('Patient');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('Patient');
      expect(exported.target).toEqual([
        {
          reference: '#Patient'
        }
      ]);
    });

    it('should assign a full URL reference to a contained non-FSH resource using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'Patient';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('http://hl7.org/fhir/StructureDefinition/Patient');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('Patient');
      expect(exported.target).toEqual([
        {
          reference: '#Patient'
        }
      ]);
    });

    it('should assign a reference to a contained CodeSystem using a fragment reference', () => {
      const codeSystem = new FshCodeSystem('SomeCodeSystem');
      codeSystem.id = 'some-code-system';
      doc.codeSystems.set(codeSystem.name, codeSystem);
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'SomeCodeSystem';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('SomeCodeSystem');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('some-code-system');
      expect(exported.target).toEqual([
        {
          reference: '#some-code-system'
        }
      ]);
    });

    it('should assign a reference to a contained non-FSH CodeSystem using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'W3cProvenanceActivityType';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('W3cProvenanceActivityType');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('w3c-provenance-activity-type');
      expect(exported.target).toEqual([
        {
          reference: '#w3c-provenance-activity-type'
        }
      ]);
    });

    it('should assign a full URL reference to a contained non-FSH CodeSystem using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'W3cProvenanceActivityType';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('http://hl7.org/fhir/w3c-provenance-activity-type');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('w3c-provenance-activity-type');
      expect(exported.target).toEqual([
        {
          reference: '#w3c-provenance-activity-type'
        }
      ]);
    });

    it('should assign a reference to a contained ValueSet using a fragment reference', () => {
      const valueSet = new FshValueSet('SomeValueSet');
      valueSet.id = 'some-value-set';
      doc.valueSets.set(valueSet.name, valueSet);
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'SomeValueSet';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('SomeValueSet');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('some-value-set');
      expect(exported.target).toEqual([
        {
          reference: '#some-value-set'
        }
      ]);
    });

    it('should assign a reference to a contained non-FSH ValueSet using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'ObservationCategoryCodes';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('ObservationCategoryCodes');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('observation-category');
      expect(exported.target).toEqual([
        {
          reference: '#observation-category'
        }
      ]);
    });

    it('should assign a full URL reference to a contained non-FSH ValueSet using a fragment reference', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'ObservationCategoryCodes';
      containedRule.isInstance = true;
      const assignedRefRule = new AssignmentRule('target');
      assignedRefRule.value = new FshReference('http://hl7.org/fhir/ValueSet/observation-category');
      provenanceInstance.rules.push(containedRule, assignedRefRule);
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('observation-category');
      expect(exported.target).toEqual([
        {
          reference: '#observation-category'
        }
      ]);
    });

    it('should not convert non-reference values to contained fragment references', () => {
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'bodyweight';
      containedRule.isInstance = true;
      const assignedRefRule1 = new AssignmentRule('policy[0]');
      assignedRefRule1.value = 'bodyweight';
      const assignedRefRule2 = new AssignmentRule('policy[1]');
      assignedRefRule2.value = 'StructureDefinition/bodyweight';
      const assignedRefRule3 = new AssignmentRule('policy[2]');
      assignedRefRule3.value = 'http://hl7.org/fhir/StructureDefinition/bodyweight';
      provenanceInstance.rules.push(
        containedRule,
        assignedRefRule1,
        assignedRefRule2,
        assignedRefRule3
      );
      const exported = exportInstance(provenanceInstance);
      expect(exported.contained[0].id).toBe('bodyweight');
      expect(exported.policy).toEqual([
        'bodyweight',
        'StructureDefinition/bodyweight',
        'http://hl7.org/fhir/StructureDefinition/bodyweight'
      ]);
    });

    it('should assign a reference without replacing if the referred Instance does not exist', () => {
      const assignedRefRule = new AssignmentRule('managingOrganization');
      assignedRefRule.value = new FshReference('http://hl7.org/fhir/us/minimal');
      patientInstance.rules.push(assignedRefRule);
      doc.instances.set(patientInstance.name, patientInstance);
      const exported = exportInstance(patientInstance);
      expect(exported.managingOrganization).toEqual({
        reference: 'http://hl7.org/fhir/us/minimal'
      });
    });

    it('should assign a reference to a type based on a profile', () => {
      const basePatientInstance = new Instance('BasePatient');
      basePatientInstance.instanceOf = 'Patient';
      doc.instances.set(basePatientInstance.name, basePatientInstance);

      // us-core-observation-lab constrains subject to be a reference to a us-core-patient
      // However, any patient instance can be assigned (because it might conform to the us-core-patient profile without explicitly specifying the profile)
      const profiledInstance = new Instance('MyExampleObservation');
      profiledInstance.instanceOf =
        'http://hl7.org/fhir/us/core/StructureDefinition/us-core-observation-lab';
      const assignedRefRule = new AssignmentRule('subject');
      assignedRefRule.value = new FshReference('BasePatient');
      profiledInstance.rules.push(assignedRefRule); // * subject = Reference(BasePatient)
      doc.instances.set(profiledInstance.name, profiledInstance);

      const exported = exportInstance(profiledInstance);
      expect(exported.subject).toEqual({
        reference: 'Patient/BasePatient'
      });
    });

    it('should assign a reference when the type has no targetProfile', () => {
      const referencedPatientInstance = new Instance('ReferencedPatient');
      referencedPatientInstance.instanceOf = 'Patient';
      doc.instances.set(referencedPatientInstance.name, referencedPatientInstance);

      const assignedRefRule = new AssignmentRule('extension.valueReference');
      assignedRefRule.value = new FshReference('ReferencedPatient');
      patientInstance.rules.push(assignedRefRule); // * extension.valueReference = Reference(BasePatient)

      const exported = exportInstance(patientInstance);
      expect(exported.extension[0].valueReference).toEqual({
        reference: 'Patient/ReferencedPatient'
      });
    });

    it('should log a warning and ignore the version when assigning a reference that contains a version', () => {
      const orgInstance = new Instance('TestOrganization');
      orgInstance.instanceOf = 'Organization';
      const assignedIdRule = new AssignmentRule('id');
      assignedIdRule.value = 'org-id';
      orgInstance.rules.push(assignedIdRule);
      const assignedRefRule = new AssignmentRule('managingOrganization')
        .withFile('Reference.fsh')
        .withLocation([5, 3, 5, 33]);
      assignedRefRule.value = new FshReference('TestOrganization|2.3.4');
      patientInstance.rules.push(assignedRefRule);
      doc.instances.set(patientInstance.name, patientInstance);
      doc.instances.set(orgInstance.name, orgInstance);
      const exported = exportInstance(patientInstance);
      expect(exported.managingOrganization).toEqual({
        reference: 'Organization/org-id'
      });
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /Reference assignments should not include a version\..*File: Reference\.fsh.*Line: 5\D*/s
      );
    });

    it('should log an error when an invalid reference is assigned', () => {
      const observationInstance = new Instance('TestObservation');
      observationInstance.instanceOf = 'Observation';
      doc.instances.set(observationInstance.name, observationInstance);
      const assignedRefRule = new AssignmentRule('contact[0].organization');
      assignedRefRule.value = new FshReference('TestObservation');
      // * contact[0].organization = Reference(TestObservation)
      patientInstance.rules.push(assignedRefRule);
      doc.instances.set(patientInstance.name, patientInstance);

      const exported = exportInstance(patientInstance);
      expect(exported.contact).toEqual(undefined); // Contact is not set with invalid type
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /The type "Reference\(Observation\)" does not match any of the allowed types\D*/s
      );
    });

    it('should log an error when assigning an invalid reference to a type based on a profile', () => {
      const groupInstance = new Instance('MyGroup');
      groupInstance.instanceOf = 'Group';
      doc.instances.set(groupInstance.name, groupInstance);

      // us-core-observation-lab subject can only be a us-core-patient
      // Group, Device, and Location are allowed reference types on base Patient, but not this profile
      const profiledInstance = new Instance('MyExampleObservation');
      profiledInstance.instanceOf =
        'http://hl7.org/fhir/us/core/StructureDefinition/us-core-observation-lab';
      const assignedRefRule = new AssignmentRule('subject');
      assignedRefRule.value = new FshReference('MyGroup'); // * subject = Reference(MyGroup)
      profiledInstance.rules.push(assignedRefRule);
      doc.instances.set(profiledInstance.name, profiledInstance);

      const exported = exportInstance(profiledInstance);
      expect(exported.subject).toEqual(undefined);
      expect(loggerSpy.getMessageAtIndex(0, 'error')).toMatch(
        /The type "Reference\(Group\)" does not match any of the allowed types\D*/s
      );
    });

    it('should assign a reference to a child type of the referenced type', () => {
      const documentReferenceInstance = new Instance('MyDocReference');
      documentReferenceInstance.instanceOf = 'DocumentReference';
      doc.instances.set(documentReferenceInstance.name, documentReferenceInstance);

      // DocumentReference.context.related is a reference to Any
      const assignedRefRule = new AssignmentRule('context.related');
      assignedRefRule.value = new FshReference('Bar'); // Bar is a Patient Instance that has a TestPatient profile
      documentReferenceInstance.rules.push(assignedRefRule); // * context.related = Reference(Bar)

      const exported = exportInstance(documentReferenceInstance);
      expect(exported.context.related).toEqual([
        {
          reference: 'Patient/Bar'
        }
      ]);
    });

    it('should log an error if an instance of a parent type is assigned', () => {
      const resourceInstance = new Instance('MyGeneralResource');
      resourceInstance.instanceOf = 'Resource';
      doc.instances.set(resourceInstance.name, resourceInstance);

      // Subject can be a reference to Patient, Group, Device, or Location, which are all Resources
      // However, the reference must be to an instance of one of those types, not a generic Resource instance
      const observationInstance = new Instance('MyObservation');
      observationInstance.instanceOf = 'Observation';
      const assignedRefRule = new AssignmentRule('subject');
      assignedRefRule.value = new FshReference('MyGeneralResource'); // * subject = Reference(MyGeneralResource)
      observationInstance.rules.push(assignedRefRule);
      doc.instances.set(observationInstance.name, observationInstance);

      const exported = exportInstance(observationInstance);
      expect(exported.subject).toEqual(undefined);
      expect(loggerSpy.getMessageAtIndex(0, 'error')).toMatch(
        /The type "Reference\(Resource\)" does not match any of the allowed types\D*/s
      );
    });

    // Assigning using Canonical
    it('should apply an Assignment rule with a valid Canonical entity defined in FSH', () => {
      const observationInstance = new Instance('MyObservation');
      observationInstance.instanceOf = 'Observation';
      doc.instances.set(observationInstance.name, observationInstance);

      const assignedValueRule = new AssignmentRule('code.coding.system');
      assignedValueRule.value = new FshCanonical('VeryRealCodeSystem');
      observationInstance.rules.push(assignedValueRule);

      const realCodeSystem = new FshCodeSystem('VeryRealCodeSystem');
      doc.codeSystems.set(realCodeSystem.name, realCodeSystem);

      const exported = exportInstance(observationInstance);
      expect(exported.code).toEqual({
        coding: [{ system: 'http://hl7.org/fhir/us/minimal/CodeSystem/VeryRealCodeSystem' }]
      });
    });

    it('should apply an Assignment rule with Canonical of a FHIR entity', () => {
      const observationInstance = new Instance('MyObservation');
      observationInstance.instanceOf = 'Observation';
      doc.instances.set(observationInstance.name, observationInstance);

      const assignedValueRule = new AssignmentRule('code.coding.system');
      assignedValueRule.value = new FshCanonical('MedicationRequest');
      observationInstance.rules.push(assignedValueRule);

      const exported = exportInstance(observationInstance);
      expect(exported.code).toEqual({
        coding: [{ system: 'http://hl7.org/fhir/StructureDefinition/MedicationRequest' }]
      });
    });

    it('should apply an Assignment rule with Canonical of a Questionnaire instance', () => {
      const questionnaireInstance = new Instance('MyQuestionnaire');
      questionnaireInstance.usage = 'Definition';
      const urlRule = new AssignmentRule('url');
      urlRule.value = 'http://my.awesome.questions.org/Questionnaire/MyQuestionnaire';
      questionnaireInstance.rules.push(urlRule);
      doc.instances.set(questionnaireInstance.name, questionnaireInstance);

      const responseInstance = new Instance('MyQuestionnaireResponse');
      responseInstance.instanceOf = 'QuestionnaireResponse';
      const assignedValueRule = new AssignmentRule('questionnaire');
      assignedValueRule.value = new FshCanonical('MyQuestionnaire');
      responseInstance.rules.push(assignedValueRule);
      doc.instances.set(responseInstance.name, responseInstance);

      const exported = exportInstance(responseInstance);
      expect(exported.questionnaire).toEqual(
        'http://my.awesome.questions.org/Questionnaire/MyQuestionnaire'
      );
    });

    it('should apply an Assignment rule with Canonical of an inline instance', () => {
      const observationInstance = new Instance('MyObservation');
      observationInstance.instanceOf = 'Observation';
      doc.instances.set(observationInstance.name, observationInstance);

      const inlineInstance = new Instance('MyMedRequest');
      inlineInstance.usage = 'Inline';
      doc.instances.set(inlineInstance.name, inlineInstance);

      const assignedValueRule = new AssignmentRule('code.coding.system');
      assignedValueRule.value = new FshCanonical('MyMedRequest');
      observationInstance.rules.push(assignedValueRule);

      const exported = exportInstance(observationInstance);
      expect(exported.code).toEqual({
        coding: [{ system: '#MyMedRequest' }]
      });
    });

    it('should apply an Assignment rule with Canonical of an instance that has its url assigned by a RuleSet', () => {
      // RuleSet: LibraryMetadata
      // * url = "http://fhir/ig/Library/273"
      // * version = "0.1.0"
      const ruleSet = new RuleSet('LibraryMetadata');
      const urlRule = new AssignmentRule('url');
      urlRule.value = 'http://fhir/ig/Library/273';
      const versionRule = new AssignmentRule('version');
      versionRule.value = '0.1.0';
      ruleSet.rules.push(urlRule, versionRule);
      doc.ruleSets.set(ruleSet.name, ruleSet);
      // Instance: MyActivity
      // InstanceOf: ActivityDefinition
      // * status = #active
      // * library = Canonical(MyLibrary)
      const activityInstance = new Instance('MyActivity');
      activityInstance.instanceOf = 'ActivityDefinition';
      const activityStatus = new AssignmentRule('status');
      activityStatus.value = new FshCode('active');
      const activityLibrary = new AssignmentRule('library');
      activityLibrary.value = new FshCanonical('MyLibrary');
      activityInstance.rules.push(activityStatus, activityLibrary);
      doc.instances.set(activityInstance.name, activityInstance);
      // Instance: MyLibrary
      // InstanceOf: Library
      // * insert LibraryMetadata
      // * status = #active
      // * type = #logic-library
      const libraryInstance = new Instance('MyLibrary');
      libraryInstance.instanceOf = 'Library';
      const libraryInsert = new InsertRule('');
      libraryInsert.ruleSet = 'LibraryMetadata';
      const libraryStatus = new AssignmentRule('status');
      libraryStatus.value = new FshCode('active');
      const libraryType = new AssignmentRule('type');
      libraryType.value = new FshCode('logic-library');
      libraryInstance.rules.push(libraryInsert, libraryStatus, libraryType);
      doc.instances.set(libraryInstance.name, libraryInstance);

      exporter.applyInsertRules();
      const instances = exporter.export().instances;
      const exportedActivity = instances.find(
        instanceDefinition => instanceDefinition.id === 'MyActivity'
      );
      expect(exportedActivity.library).toEqual(['http://fhir/ig/Library/273']);
    });

    it('should not apply an Assignment rule with an invalid Canonical entity and log an error', () => {
      const observationInstance = new Instance('MyObservation');
      observationInstance.instanceOf = 'Observation';
      doc.instances.set(observationInstance.name, observationInstance);

      const assignedValueRule = new AssignmentRule('code.coding.system');
      assignedValueRule.value = new FshCanonical('FakeCodeSystem');
      observationInstance.rules.push(assignedValueRule);

      const exported = exportInstance(observationInstance);
      expect(exported.code).toEqual(undefined);
      expect(loggerSpy.getFirstMessage('error')).toMatch(
        /Cannot use canonical URL of FakeCodeSystem because it does not exist.\D*/s
      );
    });

    it('should assign a Canonical that is one of the valid types', () => {
      const assignedRefRule = new AssignmentRule('instantiatesCanonical');
      const pdInstance = new Instance('TestPD');
      pdInstance.instanceOf = 'PlanDefinition';
      const urlRule = new AssignmentRule('url');
      urlRule.value = 'http://example.org/PlanDefition/1';
      pdInstance.rules.push(urlRule);
      doc.instances.set(pdInstance.name, pdInstance);
      assignedRefRule.value = new FshCanonical('TestPD');
      // * instantiatesCanonical = Canonical(TestPD)
      carePlanInstance.rules.push(assignedRefRule);

      const exported = exportInstance(carePlanInstance);
      expect(exported.instantiatesCanonical).toEqual(['http://example.org/PlanDefition/1']); // instantiatesCanonical is set
    });

    it('should assign a Canonical that is one of the valid types (without checking the version) when the type is versioned', () => {
      // Profile: SpecialQuestionnaire
      // Parent: Questionnaire
      // derivedFrom only Canonical(TestQuestionnaire|3.1)
      const specialQuestionnaire = new Profile('SpecialQuestionnaire');
      specialQuestionnaire.parent = 'Questionnaire';
      const onlyRule = new OnlyRule('derivedFrom');
      onlyRule.types = [{ type: 'TestQuestionnaire|3.1', isCanonical: true }];
      specialQuestionnaire.rules.push(onlyRule);
      doc.profiles.set(specialQuestionnaire.name, specialQuestionnaire);
      // Instance: TQInstance
      // InstanceOf: TestQuestionnaire
      // url = "http://example.org/TQ/1"
      const tqInstance = new Instance('TQInstance');
      tqInstance.instanceOf = 'TestQuestionnaire';
      const tqUrl = new AssignmentRule('url');
      tqUrl.value = 'http://example.org/TQ/1';
      tqInstance.rules.push(tqUrl);
      doc.instances.set(tqInstance.name, tqInstance);
      // Instance: SQInstance
      // InstanceOf: SpecialQuestionnaire
      // derivedFrom = Canonical(TQInstance)
      const sqInstance = new Instance('SQInstance');
      sqInstance.instanceOf = 'SpecialQuestionnaire';
      const sqDerivedFrom = new AssignmentRule('derivedFrom');
      sqDerivedFrom.value = new FshCanonical('TQInstance');
      sqInstance.rules.push(sqDerivedFrom);

      const exported = exportInstance(sqInstance);
      expect(exported.derivedFrom).toBeDefined();
      expect(exported.derivedFrom).toEqual(['http://example.org/TQ/1']);
    });

    it('should assign a Canonical that is a child of the valid types', () => {
      const assignedRefRule = new AssignmentRule('instantiatesCanonical');
      const pdProfile = new Profile('PlanDefProfile');
      pdProfile.parent = 'PlanDefinition';
      doc.profiles.set(pdProfile.name, pdProfile);
      const pdInstance = new Instance('PlanDefInstance');
      pdInstance.instanceOf = 'PlanDefProfile';
      const urlRule = new AssignmentRule('url');
      urlRule.value = 'http://example.org/PlanDefition/1';
      pdInstance.rules.push(urlRule);
      doc.instances.set(pdInstance.name, pdInstance);
      assignedRefRule.value = new FshCanonical('PlanDefInstance');
      // * instantiatesCanonical = Canonical(PlanDefInstance)
      carePlanInstance.rules.push(assignedRefRule);

      const exported = exportInstance(carePlanInstance);
      expect(exported.instantiatesCanonical).toEqual(['http://example.org/PlanDefition/1']); // instantiatesCanonical is set
    });

    it('should assign the right matching Canonical when the Canonical lookup matches multiple types', () => {
      // Instance: MyClinicalGuidelinePD
      // InstanceOf: PlanDefinition
      // * id = "MyClinicalGuideline"
      // * status = #active
      const guidelinePD = new Instance('MyClinicalGuidelinePD');
      guidelinePD.instanceOf = 'PlanDefinition';
      const idRule = new AssignmentRule('id');
      idRule.value = 'MyClinicalGuideline';
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      guidelinePD.rules.push(idRule, statusRule);
      doc.instances.set(guidelinePD.name, guidelinePD);

      // Instance: MyClinicalGuidelineLib
      // InstanceOf: Library
      // * id = "MyClinicalGuideline"
      // * status = #active
      // * type = #logic-library
      const guidelineLib = new Instance('MyClinicalGuidelineLib');
      guidelineLib.instanceOf = 'Library';
      const typeRule = new AssignmentRule('type');
      typeRule.value = new FshCode('logic-library');
      // the id and status rules are the same as the pd one, so re-use them
      guidelineLib.rules.push(cloneDeep(idRule), cloneDeep(statusRule), typeRule);
      doc.instances.set(guidelineLib.name, guidelineLib);

      // Instance: MainPD
      // InstanceOf: PlanDefinition
      // * status = #active
      // * library = Canonical(MyClinicalGuideline)
      // * action.definitionCanonical = Canonical(MyClinicalGuideline)
      const mainPD = new Instance('MainPD');
      mainPD.instanceOf = 'PlanDefinition';
      const libraryRule = new AssignmentRule('library');
      libraryRule.value = new FshCanonical('MyClinicalGuideline'); // NOTE: same canonical ref as actionRule
      const actionRule = new AssignmentRule('action.definitionCanonical');
      actionRule.value = new FshCanonical('MyClinicalGuideline'); // NOTE: same canonical ref as libraryRule
      // the status rule is the same as the pd one so reuse it
      mainPD.rules.push(cloneDeep(statusRule), libraryRule, actionRule);
      doc.instances.set(mainPD.name, mainPD);

      const exported = exportInstance(mainPD);
      expect(loggerSpy.getAllLogs('error')).toBeEmpty();
      expect(exported.library).toEqual([
        'http://hl7.org/fhir/us/minimal/Library/MyClinicalGuideline'
      ]);
      expect(exported.action[0].definitionCanonical).toEqual(
        'http://hl7.org/fhir/us/minimal/PlanDefinition/MyClinicalGuideline'
      );
    });

    it('should assign a Canonical as a #id fragment when referring to a contained resource created as a ValueSet entity', () => {
      // ValueSet: ContainedValueSet
      // Id: contained-value-set
      const valueSet = new FshValueSet('ContainedValueSet');
      valueSet.id = 'contained-value-set';
      doc.valueSets.set(valueSet.name, valueSet);
      // ValueSet: SecondContainedValueSet
      // Id: second-contained-value-set
      const valueSet2 = new FshValueSet('SecondContainedValueSet');
      valueSet2.id = 'second-contained-value-set';
      doc.valueSets.set(valueSet2.name, valueSet2);

      // Instance: MyQuestionnaire
      // InstanceOf: Questionnaire
      const questionnaire = new Instance('MyQuestionnaire');
      questionnaire.instanceOf = 'Questionnaire';
      // * status = #active
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      // * contained = ContainedValueSet
      const containedRule = new AssignmentRule('contained');
      containedRule.value = 'ContainedValueSet';
      containedRule.isInstance = true;
      // * contained[1] = SecondContainedValueSet
      const containedRule2 = new AssignmentRule('contained[1]');
      containedRule2.value = 'SecondContainedValueSet';
      containedRule2.isInstance = true;
      // * item[0].linkId = "abc"
      const itemLinkId = new AssignmentRule('item[0].linkId');
      itemLinkId.value = 'abc';
      // * item[=].type = #choice
      const itemType = new AssignmentRule('item[=].type');
      itemType.value = new FshCode('choice');
      // * item[=].answerValueSet = Canonical(ContainedValueSet)
      const itemAnswerValueSet = new AssignmentRule('item[=].answerValueSet');
      itemAnswerValueSet.value = new FshCanonical('ContainedValueSet');
      // * item[+].linkId = "xyz"
      const itemLinkId2 = new AssignmentRule('item[+].linkId');
      itemLinkId2.value = 'xyz';
      // * item[=].type = #choice
      const itemType2 = new AssignmentRule('item[=].type');
      itemType2.value = new FshCode('choice');
      // * item[=].answerValueSet = Canonical(SecondContainedValueSet)
      const itemAnswerValueSet2 = new AssignmentRule('item[=].answerValueSet');
      itemAnswerValueSet2.value = new FshCanonical('SecondContainedValueSet');
      questionnaire.rules.push(
        statusRule,
        containedRule,
        containedRule2,
        itemLinkId,
        itemType,
        itemAnswerValueSet,
        itemLinkId2,
        itemType2,
        itemAnswerValueSet2
      );
      doc.instances.set(questionnaire.name, questionnaire);

      const exported = exportInstance(questionnaire);
      expect(exported.contained).toHaveLength(2);
      expect(exported.contained[0].id).toEqual('contained-value-set');
      expect(exported.contained[1].id).toEqual('second-contained-value-set');
      expect(exported.item).toHaveLength(2);
      expect(exported.item[0].answerValueSet).toEqual('#contained-value-set');
      expect(exported.item[1].answerValueSet).toEqual('#second-contained-value-set');
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should assign a Canonical as a #id fragment when referring to a contained resource created directly on the instance', () => {
      // Instance: MyQuestionnaire
      // InstanceOf: Questionnaire
      const questionnaire = new Instance('MyQuestionnaire');
      questionnaire.instanceOf = 'Questionnaire';
      // * status = #active
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      // * contained[+].resourceType = "ValueSet"
      const containedResourceType = new AssignmentRule('contained[+].resourceType');
      containedResourceType.value = 'ValueSet';
      // * contained[=].id = "directly-contained-value-set"
      const containedId = new AssignmentRule('contained[=].id');
      containedId.value = 'directly-contained-value-set';
      // * contained[=].name = "DirectlyContainedValueSet"
      const containedName = new AssignmentRule('contained[=].name');
      containedName.value = 'DirectlyContainedValueSet';
      // * contained[=].url = "http://hl7.org/fhir/us/minimal/ValueSet/DirectlyContainedValueSet"
      const containedUrl = new AssignmentRule('contained[=].url');
      containedUrl.value = 'http://hl7.org/fhir/us/minimal/ValueSet/DirectlyContainedValueSet';
      // * contained[+].resourceType = "ValueSet"
      const containedResourceType2 = new AssignmentRule('contained[+].resourceType');
      containedResourceType2.value = 'ValueSet';
      // * contained[=].id = "directly-contained-value-set-2"
      const containedId2 = new AssignmentRule('contained[=].id');
      containedId2.value = 'directly-contained-value-set-2';
      // * contained[=].name = "DirectlyContainedValueSet2"
      const containedName2 = new AssignmentRule('contained[=].name');
      containedName2.value = 'DirectlyContainedValueSet2';
      // * contained[=].url = "http://hl7.org/fhir/us/minimal/ValueSet/DirectlyContainedValueSet2"
      const containedUrl2 = new AssignmentRule('contained[=].url');
      containedUrl2.value = 'http://hl7.org/fhir/us/minimal/ValueSet/DirectlyContainedValueSet2';
      // * item[0].linkId = "abc"
      const itemLinkId = new AssignmentRule('item[0].linkId');
      itemLinkId.value = 'abc';
      // * item[=].type = #choice
      const itemType = new AssignmentRule('item[=].type');
      itemType.value = new FshCode('choice');
      // * item[=].answerValueSet = Canonical(DirectlyContainedValueSet2)
      const itemAnswerValueSet = new AssignmentRule('item[=].answerValueSet');
      itemAnswerValueSet.value = new FshCanonical('DirectlyContainedValueSet2');
      questionnaire.rules.push(
        statusRule,
        containedResourceType,
        containedId,
        containedName,
        containedUrl,
        containedResourceType2,
        containedId2,
        containedName2,
        containedUrl2,
        itemLinkId,
        itemType,
        itemAnswerValueSet
      );
      doc.instances.set(questionnaire.name, questionnaire);

      const exported = exportInstance(questionnaire);
      expect(exported.contained).toHaveLength(2);
      expect(exported.contained[0].id).toEqual('directly-contained-value-set');
      expect(exported.contained[1].id).toEqual('directly-contained-value-set-2');
      expect(exported.item).toHaveLength(1);
      expect(exported.item[0].answerValueSet).toEqual('#directly-contained-value-set-2');
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should assign a Canonical as a #id fragment when referring to a contained resource that was added by slice name, slice name with index, and double digit indices', () => {
      // Profile: QuestionnaireProfile
      // Parent:  Questionnaire
      // * contained ^slicing.discriminator.type = #pattern
      // * contained ^slicing.discriminator.path = "$this"
      // * contained ^slicing.rules = #open
      // * contained contains myvs 0..*
      const questionnaireProfile = new Profile('QuestionnaireProfile');
      questionnaireProfile.parent = 'Questionnaire';
      const slicingType = new CaretValueRule('contained');
      slicingType.caretPath = 'slicing.discriminator.type';
      slicingType.value = new FshCode('pattern');
      const slicingPath = new CaretValueRule('contained');
      slicingPath.caretPath = 'slicing.discriminator.path';
      slicingPath.value = 'this';
      const slicingRules = new CaretValueRule('contained');
      slicingRules.caretPath = 'slicing.rules';
      slicingRules.value = new FshCode('open');
      const containedContains = new ContainsRule('contained');
      containedContains.items.push({ name: 'myvs' });
      const myvsCard = new CardRule('contained[myvs]');
      myvsCard.min = 0;
      myvsCard.max = '*';
      questionnaireProfile.rules.push(
        slicingType,
        slicingPath,
        slicingRules,
        containedContains,
        myvsCard
      );
      doc.profiles.set(questionnaireProfile.name, questionnaireProfile);

      // ValueSet: ContainedValueSet
      // Id: contained-value-set
      const valueSet = new FshValueSet('ContainedValueSet');
      valueSet.id = 'contained-value-set';
      doc.valueSets.set(valueSet.name, valueSet);
      // ValueSet: SecondContainedValueSet
      // Id: second-contained-value-set
      const valueSet2 = new FshValueSet('SecondContainedValueSet');
      valueSet2.id = 'second-contained-value-set';
      doc.valueSets.set(valueSet2.name, valueSet2);
      // ValueSet: ThirdContainedValueSet
      // Id: third-contained-value-set
      const valueSet3 = new FshValueSet('ThirdContainedValueSet');
      valueSet3.id = 'third-contained-value-set';
      doc.valueSets.set(valueSet3.name, valueSet3);

      // Instance: MyQuestionnaire
      // InstanceOf: QuestionnaireProfile
      const questionnaire = new Instance('MyQuestionnaire');
      questionnaire.instanceOf = 'QuestionnaireProfile';
      // * status = #active
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      // * contained[myvs] = ContainedValueSet
      const containedRule = new AssignmentRule('contained[myvs]');
      containedRule.value = 'ContainedValueSet';
      containedRule.isInstance = true;
      // * contained[myvs][1] = SecondContainedValueSet
      const containedRule2 = new AssignmentRule('contained[myvs][1]');
      containedRule2.value = 'SecondContainedValueSet';
      containedRule2.isInstance = true;
      // * contained[10] = ThirdContainedValueSet
      const containedRule3 = new AssignmentRule('contained[10]');
      containedRule3.value = 'ThirdContainedValueSet';
      containedRule3.isInstance = true;
      // * item[0].linkId = "abc"
      const itemLinkId = new AssignmentRule('item[0].linkId');
      itemLinkId.value = 'abc';
      // * item[=].type = #choice
      const itemType = new AssignmentRule('item[=].type');
      itemType.value = new FshCode('choice');
      // * item[=].answerValueSet = Canonical(ContainedValueSet)
      const itemAnswerValueSet = new AssignmentRule('item[=].answerValueSet');
      itemAnswerValueSet.value = new FshCanonical('ContainedValueSet');
      // * item[+].linkId = "xyz"
      const itemLinkId2 = new AssignmentRule('item[+].linkId');
      itemLinkId2.value = 'xyz';
      // * item[=].type = #choice
      const itemType2 = new AssignmentRule('item[=].type');
      itemType2.value = new FshCode('choice');
      // * item[=].answerValueSet = Canonical(SecondContainedValueSet)
      const itemAnswerValueSet2 = new AssignmentRule('item[=].answerValueSet');
      itemAnswerValueSet2.value = new FshCanonical('SecondContainedValueSet');
      // * item[+].linkId = "mno"
      const itemLinkId3 = new AssignmentRule('item[+].linkId');
      itemLinkId3.value = 'mno';
      // * item[=].type = #choice
      const itemType3 = new AssignmentRule('item[=].type');
      itemType3.value = new FshCode('choice');
      // * item[=].answerValueSet = Canonical(ThirdContainedValueSet)
      const itemAnswerValueSet3 = new AssignmentRule('item[=].answerValueSet');
      itemAnswerValueSet3.value = new FshCanonical('ThirdContainedValueSet');
      questionnaire.rules.push(
        statusRule,
        containedRule,
        containedRule2,
        containedRule3,
        itemLinkId,
        itemType,
        itemAnswerValueSet,
        itemLinkId2,
        itemType2,
        itemAnswerValueSet2,
        itemLinkId3,
        itemType3,
        itemAnswerValueSet3
      );
      doc.instances.set(questionnaire.name, questionnaire);

      const exported = exportInstance(questionnaire);
      expect(exported.contained).toHaveLength(11);
      expect(exported.contained[0].id).toEqual('contained-value-set');
      expect(exported.contained[1].id).toEqual('second-contained-value-set');
      expect(exported.contained[2]).toBeNull(); // 2 - 9 are null
      expect(exported.contained[10].id).toEqual('third-contained-value-set');
      expect(exported.item).toHaveLength(3);
      expect(exported.item[0].answerValueSet).toEqual('#contained-value-set');
      expect(exported.item[1].answerValueSet).toEqual('#second-contained-value-set');
      expect(exported.item[2].answerValueSet).toEqual('#third-contained-value-set');
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should assign a Canonical as a full url (not #id) when referring to a resource that is not directly on the contained array', () => {
      // ValueSet: ContainedValueSet
      // Id: contained-value-set
      const valueSet = new FshValueSet('ContainedValueSet');
      valueSet.id = 'contained-value-set';
      doc.valueSets.set(valueSet.name, valueSet);

      // Instance: MyQuestionnaire
      // InstanceOf: Questionnaire
      const questionnaire = new Instance('MyQuestionnaire');
      questionnaire.instanceOf = 'Questionnaire';
      // * status = #active
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      // * contained[0].resourceType = "Bundle"
      const containedResourceTypeRule = new AssignmentRule('contained[0].resourceType');
      containedResourceTypeRule.value = 'Bundle';
      // * contained[0].entry[0].resource = ContainedValueSet
      const containedEntryResourceRule = new AssignmentRule('contained[0].entry[0].resource');
      containedEntryResourceRule.value = 'ContainedValueSet';
      containedEntryResourceRule.isInstance = true;
      // * item[0].linkId = "abc"
      const itemLinkId = new AssignmentRule('item[0].linkId');
      itemLinkId.value = 'abc';
      // * item[=].type = #choice
      const itemType = new AssignmentRule('item[=].type');
      itemType.value = new FshCode('choice');
      // * item[=].answerValueSet = Canonical(ContainedValueSet)
      const itemAnswerValueSet = new AssignmentRule('item[=].answerValueSet');
      itemAnswerValueSet.value = new FshCanonical('ContainedValueSet');
      questionnaire.rules.push(
        statusRule,
        containedResourceTypeRule,
        containedEntryResourceRule,
        itemLinkId,
        itemType,
        itemAnswerValueSet
      );
      doc.instances.set(questionnaire.name, questionnaire);

      const exported = exportInstance(questionnaire);
      expect(exported.contained).toHaveLength(1);
      expect(exported.contained[0].entry[0].resource.id).toEqual('contained-value-set');
      expect(exported.item).toHaveLength(1);
      expect(exported.item[0].answerValueSet).toEqual(
        'http://hl7.org/fhir/us/minimal/ValueSet/contained-value-set'
      );
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should log an error when an invalid canonical is assigned', () => {
      const assignedRefRule = new AssignmentRule('instantiatesCanonical');
      const vsInstance = new Instance('TestVS');
      vsInstance.instanceOf = 'ValueSet';
      doc.instances.set(vsInstance.name, vsInstance);
      assignedRefRule.value = new FshCanonical('TestVS');
      // * instantiatesCanonical = Canonical(TestVS)
      carePlanInstance.rules.push(assignedRefRule);

      const exported = exportInstance(carePlanInstance);
      expect(exported.instantiatesCanonical).toEqual(undefined); // instantiatesCanonical is not set with invalid type
      expect(loggerSpy.getFirstMessage('error')).toMatch(
        /The type "Canonical\(ValueSet\)" does not match any of the allowed types\D*/s
      );
    });

    it('should log an error when an already exported invalid canonical is assigned', () => {
      const assignedRefRule = new AssignmentRule('instantiatesCanonical');
      const vsInstance = new Instance('TestVS');
      vsInstance.instanceOf = 'ValueSet';
      doc.instances.set(vsInstance.name, vsInstance);
      // First export the VS so that it is fished from  the package instead of FSHTank
      exportInstance(vsInstance);
      assignedRefRule.value = new FshCanonical('TestVS');
      // * instantiatesCanonical = Canonical(TestVS)
      carePlanInstance.rules.push(assignedRefRule);

      const exported = exportInstance(carePlanInstance);
      expect(exported.instantiatesCanonical).toEqual(undefined); // instantiatesCanonical is not set with invalid type
      expect(loggerSpy.getMessageAtIndex(1, 'error')).toMatch(
        /The type "Canonical\(ValueSet\)" does not match any of the allowed types\D*/s
      );
    });

    // Assigning codes from local systems
    it('should assign a code to a top level element while replacing the local code system name with its url', () => {
      const brightInstance = new Instance('BrightObservation');
      brightInstance.instanceOf = 'Observation';
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('bright', 'Visible');
      brightInstance.rules.push(assignedCodeRule);
      doc.instances.set(brightInstance.name, brightInstance);

      const visibleSystem = new FshCodeSystem('Visible');
      doc.codeSystems.set(visibleSystem.name, visibleSystem);
      const exported = exportInstance(brightInstance);
      expect(exported.code.coding).toEqual([
        {
          code: 'bright',
          system: 'http://hl7.org/fhir/us/minimal/CodeSystem/Visible'
        }
      ]);
    });

    it('should assign a code with a version to a top level element while replacing the local code system name with its url and use the specified version', () => {
      const brightInstance = new Instance('BrightObservation');
      brightInstance.instanceOf = 'Observation';
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('bright', 'Visible|1.0.0|a'); // Version should include anything that comes after the first |
      brightInstance.rules.push(assignedCodeRule);
      doc.instances.set(brightInstance.name, brightInstance);

      const visibleSystem = new FshCodeSystem('Visible');
      doc.codeSystems.set(visibleSystem.name, visibleSystem);
      const exported = exportInstance(brightInstance);
      expect(exported.code.coding).toEqual([
        {
          code: 'bright',
          version: '1.0.0|a',
          system: 'http://hl7.org/fhir/us/minimal/CodeSystem/Visible'
        }
      ]);
    });

    it('should assign a code with a version to a top level element while replacing the code system name with its url when the correct version is found', () => {
      const brightInstance = new Instance('BrightObservation');
      brightInstance.instanceOf = 'Observation';
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('bright', 'Visible|1.0.0');
      brightInstance.rules.push(assignedCodeRule);
      doc.instances.set(brightInstance.name, brightInstance);

      const visibleSystem = new FshCodeSystem('Visible');
      const visibleSystemUrl = new CaretValueRule('');
      visibleSystemUrl.caretPath = 'url';
      visibleSystemUrl.value = 'http://hl7.org/fhir/us/minimal/CodeSystem/Visible';
      const visibleSystemVersion = new CaretValueRule('');
      visibleSystemVersion.caretPath = 'version';
      visibleSystemVersion.value = '1.0.0';
      visibleSystem.rules.push(visibleSystemUrl, visibleSystemVersion);
      doc.codeSystems.set(visibleSystem.name, visibleSystem);
      const exported = exportInstance(brightInstance);
      expect(exported.code.coding).toEqual([
        {
          code: 'bright',
          version: '1.0.0',
          system: 'http://hl7.org/fhir/us/minimal/CodeSystem/Visible'
        }
      ]);
    });

    it('should assign a code with a version while replacing the code system name with its url regardless of the specified version', () => {
      // the version on a CodeSystem resource is not the same as the system's actual version out in the world.
      // so, they don't need to match.
      const brightInstance = new Instance('BrightObservation');
      brightInstance.instanceOf = 'Observation';
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('bright', 'Visible|1.2.3');
      brightInstance.rules.push(assignedCodeRule);
      doc.instances.set(brightInstance.name, brightInstance);

      const visibleSystem = new FshCodeSystem('Visible');
      const visibleSystemUrl = new CaretValueRule('');
      visibleSystemUrl.caretPath = 'url';
      visibleSystemUrl.value = 'http://hl7.org/fhir/us/minimal/CodeSystem/Visible';
      const visibleSystemVersion = new CaretValueRule('');
      visibleSystemVersion.caretPath = 'version';
      visibleSystemVersion.value = '1.0.0';
      visibleSystem.rules.push(visibleSystemUrl, visibleSystemVersion);
      doc.codeSystems.set(visibleSystem.name, visibleSystem);
      const exported = exportInstance(brightInstance);
      expect(exported.code.coding).toEqual([
        {
          code: 'bright',
          version: '1.2.3',
          system: 'http://hl7.org/fhir/us/minimal/CodeSystem/Visible'
        }
      ]);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should assign a code to a top level element if the code system was defined as an instance of usage definition', () => {
      const visibleSystem = new Instance('Visible');
      visibleSystem.instanceOf = 'CodeSystem';
      visibleSystem.usage = 'Definition';
      const urlRule = new AssignmentRule('url');
      urlRule.value = 'http://hl7.org/fhir/us/minimal/Instance/Visible';
      const nameRule = new AssignmentRule('name');
      nameRule.value = 'Visible';
      visibleSystem.rules.push(urlRule, nameRule);
      doc.instances.set(visibleSystem.name, visibleSystem);
      exportInstance(visibleSystem);

      const brightInstance = new Instance('BrightObservation');
      brightInstance.instanceOf = 'Observation';
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('bright', 'Visible');
      brightInstance.rules.push(assignedCodeRule);
      doc.instances.set(brightInstance.name, brightInstance);

      const exported = exportInstance(brightInstance);
      expect(exported.code.coding).toEqual([
        {
          code: 'bright',
          system: 'http://hl7.org/fhir/us/minimal/Instance/Visible'
        }
      ]);
    });

    it('should not assign a code to a top level element if the system references an instance that is not a CodeSystem', () => {
      const invalidSystem = new Instance('NonSystem');
      invalidSystem.instanceOf = 'CapabilityStatement';
      const urlRule = new AssignmentRule('url');
      urlRule.value = 'http://hl7.org/fhir/us/minimal/Instance/NonSystem';
      invalidSystem.rules.push(urlRule);
      doc.instances.set(invalidSystem.name, invalidSystem);
      exportInstance(invalidSystem);

      const brightInstance = new Instance('BrightObservation');
      brightInstance.instanceOf = 'Observation';
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('bright', 'NonSystem');
      brightInstance.rules.push(assignedCodeRule);
      doc.instances.set(brightInstance.name, brightInstance);

      const exported = exportInstance(brightInstance);
      expect(loggerSpy.getAllMessages('error')).toContain(
        'Resolved value "NonSystem" is not a valid URI.'
      );
      expect(exported.code).not.toBeDefined();
    });

    it('should not assign a code to a top level element if the code system was defined as an instance of a non-definition usage', () => {
      const invalidSystem = new Instance('NonDefinition');
      invalidSystem.instanceOf = 'CodeSystem';
      const urlRule = new AssignmentRule('url');
      urlRule.value = 'http://hl7.org/fhir/us/minimal/Instance/NonDefinition';
      const nameRule = new AssignmentRule('name');
      nameRule.value = 'Visible';
      invalidSystem.rules.push(urlRule, nameRule);
      doc.instances.set(invalidSystem.name, invalidSystem);
      exportInstance(invalidSystem);

      const brightInstance = new Instance('BrightObservation');
      brightInstance.instanceOf = 'Observation';
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('bright', 'NonDefinition');
      brightInstance.rules.push(assignedCodeRule);
      doc.instances.set(brightInstance.name, brightInstance);

      const exported = exportInstance(brightInstance);
      expect(loggerSpy.getAllMessages('error')).toContain(
        'Resolved value "NonDefinition" is not a valid URI.'
      );
      expect(exported.code).not.toBeDefined();
    });

    it('should assign a code to a nested element while replacing the local code system name with its url', () => {
      const brightInstance = new Instance('BrightObservation');
      brightInstance.instanceOf = 'Observation';
      const assignedCodeRule = new AssignmentRule('component[0].code');
      assignedCodeRule.value = new FshCode('bright', 'Visible');
      brightInstance.rules.push(assignedCodeRule);
      doc.instances.set(brightInstance.name, brightInstance);

      const visibleSystem = new FshCodeSystem('Visible');
      doc.codeSystems.set(visibleSystem.name, visibleSystem);
      const exported = exportInstance(brightInstance);
      expect(exported.component[0].code.coding).toEqual([
        {
          code: 'bright',
          system: 'http://hl7.org/fhir/us/minimal/CodeSystem/Visible'
        }
      ]);
    });

    // Assigning codes from systems in the fisher.fhir (core fhir package or dependencies)
    it('should assign a code from a CodeSystem in the fisher by id', () => {
      // allergyintolerance-clinical is the id of a CodeSystem in the R4 definitions
      const observation = new Instance('MyObservation');
      observation.instanceOf = 'Observation';
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('test-code', 'allergyintolerance-clinical'); // id
      observation.rules.push(assignedCodeRule, statusRule);
      doc.instances.set(observation.name, observation);

      const exported = exportInstance(observation);
      expect(exported.code).toEqual({
        coding: [
          {
            code: 'test-code',
            system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical'
          }
        ]
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should assign a code from a CodeSystem in the fisher by name', () => {
      // AllergyIntoleranceClinicalStatusCodes is the name of a CodeSystem in the R4 definitions
      const observation = new Instance('MyObservation');
      observation.instanceOf = 'Observation';
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode('test-code', 'AllergyIntoleranceClinicalStatusCodes'); // name
      observation.rules.push(assignedCodeRule, statusRule);
      doc.instances.set(observation.name, observation);

      const exported = exportInstance(observation);
      expect(exported.code).toEqual({
        coding: [
          {
            code: 'test-code',
            system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical'
          }
        ]
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should assign a code from a CodeSystem in the fisher by url', () => {
      // http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical is the url of a CodeSystem in the R4 definitions
      const observation = new Instance('MyObservation');
      observation.instanceOf = 'Observation';
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      const assignedCodeRule = new AssignmentRule('code');
      assignedCodeRule.value = new FshCode(
        'test-code',
        'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical'
      ); // url
      observation.rules.push(assignedCodeRule, statusRule);
      doc.instances.set(observation.name, observation);

      const exported = exportInstance(observation);
      expect(exported.code).toEqual({
        coding: [
          {
            code: 'test-code',
            system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical'
          }
        ]
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    // Assigning Quantities with value 0 (e.g., Age)
    it('should assign a Quantity with value 0 (and not drop the 0)', () => {
      const observationInstance = new Instance('ZeroValueObservation');
      observationInstance.instanceOf = 'Observation';
      const assignedValueQuantityRule = new AssignmentRule('valueQuantity');
      assignedValueQuantityRule.value = new FshQuantity(
        0,
        new FshCode('mm', 'http://unitsofmeasure.org', 'mm')
      );
      observationInstance.rules.push(assignedValueQuantityRule);
      doc.instances.set(observationInstance.name, observationInstance);
      const exported = exportInstance(observationInstance);
      expect(exported.valueQuantity).toEqual({
        value: 0,
        code: 'mm',
        system: 'http://unitsofmeasure.org',
        unit: 'mm'
      });
    });

    // Assigning Quantities to Quantity specializations (e.g., Age)
    it('should assign a Quantity to a Quantity specialization', () => {
      const conditionInstance = new Instance('SomeCondition');
      conditionInstance.instanceOf = 'Condition';
      const assignedAgeRule = new AssignmentRule('onsetAge');
      assignedAgeRule.value = new FshQuantity(
        42.0,
        new FshCode('a', 'http://unitsofmeasure.org', 'years')
      );
      conditionInstance.rules.push(assignedAgeRule);
      doc.instances.set(conditionInstance.name, conditionInstance);
      const exported = exportInstance(conditionInstance);
      expect(exported.onsetAge).toEqual({
        value: 42.0,
        code: 'a',
        system: 'http://unitsofmeasure.org',
        unit: 'years'
      });
    });

    // Sliced elements
    it('should assign a single sliced element to a value', () => {
      const assignedValRule = new AssignmentRule('extension[level].valueCoding.system');
      assignedValRule.value = 'foo';
      patientProfInstance.rules.push(assignedValRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([{ url: 'level', valueCoding: { system: 'foo' } }]);
    });

    it('should assign a single primitive sliced element to a value', () => {
      const caretRule = new CaretValueRule('name.prefix');
      caretRule.caretPath = 'slicing.discriminator.type';
      caretRule.value = new FshCode('value');
      const containsRule = new ContainsRule('name.prefix');
      containsRule.items = [{ name: 'Dr' }];
      const cardRule = new CardRule('name.prefix');
      cardRule.min = 1;
      cardRule.max = '1';
      // * name.prefix ^slicing.discriminator.type = #value
      // * name.prefix contains Dr 1..1
      patient.rules.push(caretRule, containsRule, cardRule);
      const assignedRule = new AssignmentRule('name[0].prefix[Dr]');
      assignedRule.value = 'Doctor';
      // * name[0].prefix[Dr] = "Doctor"
      patientInstance.rules.push(assignedRule);
      const exported = exportInstance(patientInstance);
      expect(exported.name).toEqual([
        {
          prefix: ['Doctor']
        }
      ]);
    });

    it('should assign sliced elements in an array that are assigned in order', () => {
      const fooRule = new AssignmentRule('extension[type][0].valueCoding.system');
      fooRule.value = 'foo';
      patientProfInstance.rules.push(fooRule);
      const barRule = new AssignmentRule('extension[type][1].valueCoding.system');
      barRule.value = 'bar';
      patientProfInstance.rules.push(barRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        { url: 'type', valueCoding: { system: 'foo' } },
        { url: 'type', valueCoding: { system: 'bar' } }
      ]);
    });

    it('should assign a sliced primitive array', () => {
      const caretRule = new CaretValueRule('name.prefix');
      caretRule.caretPath = 'slicing.discriminator.type';
      caretRule.value = new FshCode('value');
      const containsRule = new ContainsRule('name.prefix');
      containsRule.items = [{ name: 'Dr' }];
      const cardRule = new CardRule('name.prefix');
      cardRule.min = 0;
      cardRule.max = '*';
      // * name.prefix ^slicing.discriminator.type = #value
      // * name.prefix contains Dr 0..*
      patient.rules.push(caretRule, containsRule, cardRule);
      const assignedRule1 = new AssignmentRule('name[0].prefix[Dr][0]');
      assignedRule1.value = 'Doctor';
      const assignedRule2 = new AssignmentRule('name[0].prefix[Dr][1]');
      assignedRule2.value = 'Mister Doctor';
      // * name[0].prefix[Dr][0] = "Doctor"
      // * name[0].prefix[Dr][1] = "Mister Doctor"
      patientInstance.rules.push(assignedRule1, assignedRule2);
      const exported = exportInstance(patientInstance);
      expect(exported.name).toEqual([
        {
          prefix: ['Doctor', 'Mister Doctor']
        }
      ]);
    });

    it('should assign a sliced element in an array that is assigned by multiple rules', () => {
      const fooRule = new AssignmentRule('extension[type][1].valueCoding.system');
      fooRule.value = 'foo';
      patientProfInstance.rules.push(fooRule);
      const barRule = new AssignmentRule('extension[type][1].valueCoding.version');
      barRule.value = '1.2.3';
      patientProfInstance.rules.push(barRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        { url: 'type' },
        { url: 'type', valueCoding: { system: 'foo', version: '1.2.3' } }
      ]);
    });

    it('should assign sliced elements in an array that are assigned out of order', () => {
      const fooRule = new AssignmentRule('extension[type][1].valueCoding.system');
      fooRule.value = 'foo';
      patientProfInstance.rules.push(fooRule);
      const barRule = new AssignmentRule('extension[type][0].valueCoding.system');
      barRule.value = 'bar';
      patientProfInstance.rules.push(barRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        { url: 'type', valueCoding: { system: 'bar' } },
        { url: 'type', valueCoding: { system: 'foo' } }
      ]);
    });

    it('should assign sliced elements in an array and fill empty values', () => {
      const fooRule = new AssignmentRule('extension[type][1].valueCoding.system');
      fooRule.value = 'foo';
      patientProfInstance.rules.push(fooRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        { url: 'type' },
        { url: 'type', valueCoding: { system: 'foo' } }
      ]);
    });

    it('should assign mixed sliced elements in an array out of order', () => {
      const fooRule = new AssignmentRule('extension[type][1].valueCoding.system');
      fooRule.value = 'foo';
      patientProfInstance.rules.push(fooRule);
      const bazRule = new AssignmentRule('extension[level].valueCoding.system');
      bazRule.value = 'baz';
      patientProfInstance.rules.push(bazRule);
      const barRule = new AssignmentRule('extension[type][0].valueCoding.system');
      barRule.value = 'bar';
      patientProfInstance.rules.push(barRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        { url: 'type', valueCoding: { system: 'bar' } },
        { url: 'type', valueCoding: { system: 'foo' } },
        { url: 'level', valueCoding: { system: 'baz' } }
      ]);
    });

    it('should assign mixed sliced elements in a deeper array element out of order', () => {
      const extensionContains = new ContainsRule('extension');
      extensionContains.items = [{ name: 'MoreThings' }];
      const moreThingsContains = new ContainsRule('extension[MoreThings].extension');
      moreThingsContains.items = [{ name: 'TheseThings' }, { name: 'ThoseThings' }];
      patientProf.rules.push(extensionContains, moreThingsContains);

      const socksRule = new AssignmentRule(
        'extension[MoreThings].extension[ThoseThings][1].valueString'
      );
      socksRule.value = 'Socks';
      const shoesRule = new AssignmentRule(
        'extension[MoreThings].extension[TheseThings].valueString'
      );
      shoesRule.value = 'Shoes';
      const oatsRule = new AssignmentRule(
        'extension[MoreThings].extension[ThoseThings][0].valueString'
      );
      oatsRule.value = 'Oats';
      patientProfInstance.rules.push(socksRule, shoesRule, oatsRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        {
          url: 'MoreThings',
          extension: [
            { url: 'ThoseThings', valueString: 'Oats' },
            { url: 'ThoseThings', valueString: 'Socks' },
            { url: 'TheseThings', valueString: 'Shoes' }
          ]
        }
      ]);
    });

    it('should keep slices in usage order after the first used slice, followed by all required slices, when slices have non-required parents', () => {
      // Profile: ManySliceObservation
      // Parent: Observation
      // * referenceRange.appliesTo ^slicing.discriminator.type = #value
      // * referenceRange.appliesTo ^slicing.discriminator.path = "text"
      // * referenceRange.appliesTo ^slicing.rules = #open
      // * referenceRange.appliesTo contains RequiredA 1..1
      //   and RequiredB 1..2
      //   and RequiredC 1..3
      //   and OptionalA 0..1
      //   and OptionalB 0..2
      //   and OptionalC 0..3
      // * referenceRange.appliesTo[RequiredA].text = "Text for Required A"
      // * referenceRange.appliesTo[RequiredB].text = "Text for Required B"
      // * referenceRange.appliesTo[RequiredC].text = "Text for Required C"
      // * referenceRange.appliesTo[OptionalA].text = "Text for Optional A"
      // * referenceRange.appliesTo[OptionalB].text = "Text for Optional B"
      // * referenceRange.appliesTo[OptionalC].text = "Text for Optional C"
      const observation = new Profile('ManySliceObservation');
      observation.parent = 'Observation';
      const slicingType = new CaretValueRule('referenceRange.appliesTo');
      slicingType.caretPath = 'slicing.discriminator.type';
      slicingType.value = new FshCode('value');
      const slicingPath = new CaretValueRule('referenceRange.appliesTo');
      slicingPath.caretPath = 'slicing.discriminator.path';
      slicingPath.value = 'text';
      const slicingRules = new CaretValueRule('referenceRange.appliesTo');
      slicingRules.caretPath = 'slicing.rules';
      slicingRules.value = new FshCode('open');
      const appliesToContains = new ContainsRule('referenceRange.appliesTo');
      appliesToContains.items.push(
        { name: 'RequiredA' },
        { name: 'RequiredB' },
        { name: 'RequiredC' },
        { name: 'OptionalA' },
        { name: 'OptionalB' },
        { name: 'OptionalC' }
      );
      const requiredACard = new CardRule('referenceRange.appliesTo[RequiredA]');
      requiredACard.min = 1;
      requiredACard.max = '1';
      const requiredBCard = new CardRule('referenceRange.appliesTo[RequiredB]');
      requiredBCard.min = 1;
      requiredBCard.max = '2';
      const requiredCCard = new CardRule('referenceRange.appliesTo[RequiredC]');
      requiredCCard.min = 1;
      requiredCCard.max = '3';
      const optionalACard = new CardRule('referenceRange.appliesTo[OptionalA]');
      optionalACard.min = 0;
      optionalACard.max = '1';
      const optionalBCard = new CardRule('referenceRange.appliesTo[OptionalB]');
      optionalBCard.min = 0;
      optionalBCard.max = '2';
      const optionalCCard = new CardRule('referenceRange.appliesTo[OptionalC]');
      optionalCCard.min = 0;
      optionalCCard.max = '3';
      const requiredAText = new AssignmentRule('referenceRange.appliesTo[RequiredA].text');
      requiredAText.value = 'Text for Required A';
      const requiredBText = new AssignmentRule('referenceRange.appliesTo[RequiredB].text');
      requiredBText.value = 'Text for Required B';
      const requiredCText = new AssignmentRule('referenceRange.appliesTo[RequiredC].text');
      requiredCText.value = 'Text for Required C';
      const optionalAText = new AssignmentRule('referenceRange.appliesTo[OptionalA].text');
      optionalAText.value = 'Text for Optional A';
      const optionalBText = new AssignmentRule('referenceRange.appliesTo[OptionalB].text');
      optionalBText.value = 'Text for Optional B';
      const optionalCText = new AssignmentRule('referenceRange.appliesTo[OptionalC].text');
      optionalCText.value = 'Text for Optional C';
      observation.rules.push(
        slicingType,
        slicingPath,
        slicingRules,
        appliesToContains,
        requiredACard,
        requiredBCard,
        requiredCCard,
        optionalACard,
        optionalBCard,
        optionalCCard,
        requiredAText,
        requiredBText,
        requiredCText,
        optionalAText,
        optionalBText,
        optionalCText
      );
      doc.profiles.set(observation.name, observation);
      // Instance: StrangeSliceOrder
      // InstanceOf: ManySliceObservation
      // * status = #final
      // * code = #123
      // * referenceRange.appliesTo[OptionalB].coding = #option-b-0
      // * referenceRange.appliesTo[OptionalA].coding = #option-a
      // * referenceRange.appliesTo[OptionalB][1].coding = #option-b-1
      // * referenceRange.appliesTo[RequiredC][1].coding = #required-c-1
      const observationInstance = new Instance('StrangeSliceOrder');
      observationInstance.instanceOf = 'ManySliceObservation';
      const statusAssignment = new AssignmentRule('status');
      statusAssignment.value = new FshCode('final');
      const codeAssignment = new AssignmentRule('code');
      codeAssignment.value = new FshCode('123');
      const optionalBCoding = new AssignmentRule('referenceRange.appliesTo[OptionalB].coding');
      optionalBCoding.value = new FshCode('option-b-0');
      const optionalACoding = new AssignmentRule('referenceRange.appliesTo[OptionalA].coding');
      optionalACoding.value = new FshCode('option-a');
      const optionalB1Coding = new AssignmentRule('referenceRange.appliesTo[OptionalB][1].coding');
      optionalB1Coding.value = new FshCode('option-b-1');
      const requiredC1Coding = new AssignmentRule('referenceRange.appliesTo[RequiredC][1].coding');
      requiredC1Coding.value = new FshCode('required-c-1');
      observationInstance.rules.push(
        statusAssignment,
        codeAssignment,
        optionalBCoding,
        optionalACoding,
        optionalB1Coding,
        requiredC1Coding
      );
      const exported = exportInstance(observationInstance);
      expect(exported.referenceRange[0].appliesTo).toEqual([
        {
          text: 'Text for Optional B',
          coding: [
            {
              code: 'option-b-0'
            }
          ]
        },
        {
          text: 'Text for Required A'
        },
        {
          text: 'Text for Required B'
        },
        {
          text: 'Text for Required C'
        },
        {
          text: 'Text for Optional A',
          coding: [
            {
              code: 'option-a'
            }
          ]
        },
        {
          text: 'Text for Optional B',
          coding: [
            {
              code: 'option-b-1'
            }
          ]
        },
        {
          text: 'Text for Required C',
          coding: [
            {
              code: 'required-c-1'
            }
          ]
        }
      ]);
    });

    it('should provide a different warning when an author creates an item matching a slice without using the sliceName in the path when manual slice mode is OFF', () => {
      // NOTE: Corresponds to https://github.com/FHIR/sushi/issues/1180, but w/ manual slicing off.
      // The warning is different because the indexed rule just overwrites the slice w/ manual slicing off.

      // Profile: LabProfile
      // Parent: Observation
      // * category ^slicing.discriminator.type = #pattern
      // * category ^slicing.discriminator.path = "$this"
      // * category ^slicing.rules = #open
      // * category contains lab 1..1
      // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
      const profile = new Profile('LabProfile');
      profile.parent = 'Observation';
      const typeRule = new CaretValueRule('category');
      typeRule.caretPath = 'slicing.discriminator[0].type';
      typeRule.value = new FshCode('pattern');
      const pathRule = new CaretValueRule('category');
      pathRule.caretPath = 'slicing.discriminator[0].path';
      pathRule.value = '$this';
      const rulesRule = new CaretValueRule('category');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('open');
      const containsRule = new ContainsRule('category');
      containsRule.items.push({ name: 'lab' });
      const cardRule = new CardRule('category[lab]');
      cardRule.min = 1;
      cardRule.max = '*';
      const assignmentRule = new AssignmentRule('category[lab]');
      assignmentRule.value = new FshCode(
        'laboratory',
        'http://terminology.hl7.org/CodeSystem/observation-category'
      );
      profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
      doc.profiles.set(profile.name, profile);

      // Instance: LabInstance
      // InstanceOf: LabProfile
      // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory "Laboratory"
      // * status = #final
      // * code = http://foo.com#a
      // * valueBoolean = true
      const observationInstance = new Instance('LabInstance');
      observationInstance.instanceOf = 'LabProfile';
      const categoryAssignment = new AssignmentRule('category');
      categoryAssignment.value = new FshCode(
        'laboratory',
        'http://terminology.hl7.org/CodeSystem/observation-category',
        'Laboratory'
      );
      const statusAssignment = new AssignmentRule('status');
      statusAssignment.value = new FshCode('final');
      const codeAssignment = new AssignmentRule('code');
      codeAssignment.value = new FshCode('a', 'http://foo.com');
      const valueAssignment = new AssignmentRule('valueBoolean');
      valueAssignment.value = true;
      observationInstance.rules.push(
        categoryAssignment,
        statusAssignment,
        codeAssignment,
        valueAssignment
      );
      const exported = exportInstance(observationInstance);
      expect(exported.category).toEqual([
        {
          coding: [
            {
              code: 'laboratory',
              system: 'http://terminology.hl7.org/CodeSystem/observation-category',
              display: 'Laboratory'
            }
          ]
        }
      ]);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toEqual(
        'Sliced element Observation.category is being accessed via numeric index. Use slice names in rule paths when possible.'
      );
    });

    it('should provide a different warning when an author creates an item exactly matching a slice without using the sliceName in the path when manual slice mode is OFF', () => {
      // NOTE: Corresponds to https://github.com/FHIR/sushi/issues/1180, but w/ manual slicing off.
      // The warning is different because the indexed rule just overwrites the slice w/ manual slicing off.

      // Profile: LabProfile
      // Parent: Observation
      // * category ^slicing.discriminator.type = #pattern
      // * category ^slicing.discriminator.path = "$this"
      // * category ^slicing.rules = #open
      // * category contains lab 1..1
      // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
      const profile = new Profile('LabProfile');
      profile.parent = 'Observation';
      const typeRule = new CaretValueRule('category');
      typeRule.caretPath = 'slicing.discriminator[0].type';
      typeRule.value = new FshCode('pattern');
      const pathRule = new CaretValueRule('category');
      pathRule.caretPath = 'slicing.discriminator[0].path';
      pathRule.value = '$this';
      const rulesRule = new CaretValueRule('category');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('open');
      const containsRule = new ContainsRule('category');
      containsRule.items.push({ name: 'lab' });
      const cardRule = new CardRule('category[lab]');
      cardRule.min = 1;
      cardRule.max = '*';
      const assignmentRule = new AssignmentRule('category[lab]');
      assignmentRule.value = new FshCode(
        'laboratory',
        'http://terminology.hl7.org/CodeSystem/observation-category'
      );
      profile.rules.push(typeRule, pathRule, rulesRule, containsRule, cardRule, assignmentRule);
      doc.profiles.set(profile.name, profile);

      // Instance: LabInstance
      // InstanceOf: LabProfile
      // * category = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
      // * status = #final
      // * code = http://foo.com#a
      // * valueBoolean = true
      const observationInstance = new Instance('LabInstance');
      observationInstance.instanceOf = 'LabProfile';
      const categoryAssignment = new AssignmentRule('category');
      categoryAssignment.value = new FshCode(
        'laboratory',
        'http://terminology.hl7.org/CodeSystem/observation-category'
      );
      const statusAssignment = new AssignmentRule('status');
      statusAssignment.value = new FshCode('final');
      const codeAssignment = new AssignmentRule('code');
      codeAssignment.value = new FshCode('a', 'http://foo.com');
      const valueAssignment = new AssignmentRule('valueBoolean');
      valueAssignment.value = true;
      observationInstance.rules.push(
        categoryAssignment,
        statusAssignment,
        codeAssignment,
        valueAssignment
      );
      const exported = exportInstance(observationInstance);
      expect(exported.category).toEqual([
        {
          coding: [
            {
              code: 'laboratory',
              system: 'http://terminology.hl7.org/CodeSystem/observation-category'
            }
          ]
        }
      ]);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toEqual(
        'Sliced element Observation.category is being accessed via numeric index. Use slice names in rule paths when possible.'
      );
    });

    it('should assign a sliced extension element that is referred to by name', () => {
      const fooExtension = new Extension('FooExtension');
      doc.extensions.set(fooExtension.name, fooExtension);
      const containsRule = new ContainsRule('extension');
      containsRule.items = [{ name: 'foo', type: 'FooExtension' }];
      patientProf.rules.push(containsRule);
      const barRule = new AssignmentRule('extension[foo].valueString');
      barRule.value = 'bar';
      patientProfInstance.rules.push(barRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension',
          valueString: 'bar'
        }
      ]);
    });

    it('should assign a nested sliced extension element that is referred to by name', () => {
      const fooExtension = new Extension('FooExtension');
      doc.extensions.set(fooExtension.name, fooExtension);
      const containsRule = new ContainsRule('maritalStatus.extension');
      containsRule.items = [{ name: 'foo', type: 'FooExtension' }];
      patient.rules.push(containsRule);
      const barRule = new AssignmentRule('maritalStatus.extension[foo].valueString');
      barRule.value = 'bar';
      const maritalRule = new AssignmentRule('maritalStatus');
      maritalRule.value = new FshCode('boo');
      patientInstance.rules.push(maritalRule, barRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus).toEqual({
        extension: [
          {
            url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension',
            valueString: 'bar'
          }
        ],
        coding: [
          {
            code: 'boo'
          }
        ]
      });
    });

    it('should assign a sliced extension element that is referred to by url', () => {
      const fooExtension = new Extension('FooExtension');
      doc.extensions.set(fooExtension.name, fooExtension);
      const containsRule = new ContainsRule('extension');
      containsRule.items = [{ name: 'foo', type: 'FooExtension' }];
      patientProf.rules.push(containsRule);
      const barRule = new AssignmentRule(
        'extension[http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension].valueString'
      );
      barRule.value = 'bar';
      patientProfInstance.rules.push(barRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension',
          valueString: 'bar'
        }
      ]);
    });

    it('should assign a required extension slice with a version-pinned type.profile referred to by unversioned url', () => {
      // Regression: a version-pinned slice type.profile (as produced by hl7.fhir.uv.xver-*
      // cross-version packages, e.g. '...extension-SubscriptionStatus.subscription|0.1.0') must
      // still bind to an extension assigned by its *unversioned* canonical URL, so the
      // required-element validator does not emit a false "occurs 0 time(s)" error.
      const fooExtension = new Extension('FooExtension');
      doc.extensions.set(fooExtension.name, fooExtension);
      const containsRule = new ContainsRule('extension');
      // the |1.2.3 forces the slice's type[0].profile to be '<FooExtension url>|1.2.3'
      containsRule.items = [{ name: 'foo', type: 'FooExtension|1.2.3' }];
      const cardRule = new CardRule('extension[foo]');
      cardRule.min = 1;
      cardRule.max = '1';
      patientProf.rules.push(containsRule, cardRule);
      const barRule = new AssignmentRule(
        'extension[http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension].valueString'
      );
      barRule.value = 'bar';
      patientProfInstance.rules.push(barRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension',
          valueString: 'bar'
        }
      ]);
      // Scope the assertion to the specific false-positive error only. Do NOT assert zero
      // warnings: the |1.2.3 request logs an expected version-fallback warning from
      // handleExtensionContainsRule's fishForFHIRBestVersion, unrelated to this bug.
      expect(
        loggerSpy
          .getAllMessages('error')
          .some(m => /minimum cardinality 1 but occurs 0 time\(s\)/.test(m))
      ).toBe(false);

      // Exercise the shared/cached StructureDefinition path: a second instance of the same
      // profile must also bind the slice. Pre-fix, the no-match fallback mutated the shared,
      // cached InstanceOf SD, so order-dependent regressions could slip past a single instance.
      const patientProfInstance2 = new Instance('Baz2');
      patientProfInstance2.instanceOf = 'TestPatientProf';
      doc.instances.set(patientProfInstance2.name, patientProfInstance2);
      const barRule2 = new AssignmentRule(
        'extension[http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension].valueString'
      );
      barRule2.value = 'bar';
      patientProfInstance2.rules.push(barRule2);
      const exported2 = exportInstance(patientProfInstance2);
      expect(exported2.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension',
          valueString: 'bar'
        }
      ]);
      expect(
        loggerSpy
          .getAllMessages('error')
          .some(m => /minimum cardinality 1 but occurs 0 time\(s\)/.test(m))
      ).toBe(false);
    });

    it('should not log a false modifier error when a modifierExtension slice name collides with an unrelated extension name', () => {
      // Regression: the slice's extension must be resolved via its type.profile, not by fishing the
      // bare slice name. A modifierExtension slice literally named "type" collides with R4 core
      // familymemberhistory-type (whose name is "type", a non-modifier). Pre-fix, fishing "type"
      // resolved that decoy and emitted a false "Non-modifier extension type used on
      // modifierExtension element" error even though the bound extension IS a modifier extension.
      const statusExtension = new Extension('StatusExtension');
      const modifierRule = new FlagRule('.');
      modifierRule.modifier = true;
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'code' }];
      statusExtension.rules.push(modifierRule, onlyRule);
      doc.extensions.set(statusExtension.name, statusExtension);
      const containsRule = new ContainsRule('modifierExtension');
      containsRule.items = [{ name: 'type', type: 'StatusExtension' }];
      patient.rules.push(containsRule);
      const valueRule = new AssignmentRule('modifierExtension[type].valueCode')
        .withFile('Collide.fsh')
        .withLocation([5, 3, 5, 40]);
      valueRule.value = new FshCode('final');
      patientInstance.rules.push(valueRule);
      const exported = exportInstance(patientInstance);
      expect(exported.modifierExtension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/StatusExtension',
          valueCode: 'final'
        }
      ]);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(
        loggerSpy
          .getAllMessages('error')
          .some(m => /Non-modifier extension .* used on modifierExtension element/.test(m))
      ).toBe(false);
    });

    it('should not log a false modifier error when an extension slice name collides with an unrelated modifier extension', () => {
      // Regression (mirror direction): an extension slice named after a modifier extension must not
      // emit a false "Modifier extension … used on extension element" error. The slice binds a
      // genuine non-modifier extension via its type.profile; only the removed bare-name fish would
      // hit the modifier decoy (whose id equals the slice name).
      const decoyModifier = new Extension('DecoyModifier');
      decoyModifier.id = 'decoymod';
      const decoyModifierRule = new FlagRule('.');
      decoyModifierRule.modifier = true;
      decoyModifier.rules.push(decoyModifierRule);
      doc.extensions.set(decoyModifier.name, decoyModifier);
      const plainExtension = new Extension('PlainExtension');
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'code' }];
      plainExtension.rules.push(onlyRule);
      doc.extensions.set(plainExtension.name, plainExtension);
      const containsRule = new ContainsRule('extension');
      containsRule.items = [{ name: 'decoymod', type: 'PlainExtension' }];
      patient.rules.push(containsRule);
      const valueRule = new AssignmentRule('extension[decoymod].valueCode')
        .withFile('Collide.fsh')
        .withLocation([6, 3, 6, 40]);
      valueRule.value = new FshCode('ok');
      patientInstance.rules.push(valueRule);
      const exported = exportInstance(patientInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/PlainExtension',
          valueCode: 'ok'
        }
      ]);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(
        loggerSpy
          .getAllMessages('error')
          .some(m => /Modifier extension .* used on extension element/.test(m))
      ).toBe(false);
    });

    it('should assign a sliced extension element that is referred to by aliased url', () => {
      const fooExtension = new Extension('FooExtension');
      doc.aliases.set(
        'FooAlias',
        'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension'
      );
      doc.extensions.set(fooExtension.name, fooExtension);
      const containsRule = new ContainsRule('extension');
      containsRule.items = [{ name: 'foo', type: 'FooExtension' }];
      patientProf.rules.push(containsRule);
      const barRule = new AssignmentRule('extension[FooAlias].valueString');
      barRule.value = 'bar';
      patientProfInstance.rules.push(barRule);
      const exported = exportInstance(patientProfInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension',
          valueString: 'bar'
        }
      ]);
    });

    it('should assign an extension that is defined but not present on the SD', () => {
      const fooExtension = new Extension('FooExtension');
      doc.aliases.set(
        'FooAlias',
        'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension'
      );
      doc.extensions.set(fooExtension.name, fooExtension);
      const barRule = new AssignmentRule('extension[FooAlias].valueString');
      barRule.value = 'bar';
      patientInstance.rules.push(barRule);
      const exported = exportInstance(patientInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/FooExtension',
          valueString: 'bar'
        }
      ]);
    });

    it('should not assign an extension that is not defined and not present on the SD', () => {
      const barRule = new AssignmentRule('extension[FooAlias].valueString');
      barRule.value = 'bar';
      patientInstance.rules.push(barRule);
      const exported = exportInstance(patientInstance);
      expect(exported.extension).toBeUndefined();
    });

    it('should log an error when a modifier extension is assigned to an extension path', () => {
      // Extension: StrangeExtension
      // * . ?!
      const strangeExtension = new Extension('StrangeExtension');
      const modifierRule = new FlagRule('.');
      modifierRule.modifier = true;
      strangeExtension.rules.push(modifierRule);
      doc.extensions.set(strangeExtension.name, strangeExtension);
      // Instance: StrangeInstance
      // InstanceOf: StrangeExtension
      // Usage: #inline
      const strangeInstance = new Instance('StrangeInstance');
      strangeInstance.instanceOf = 'StrangeExtension';
      strangeInstance.usage = 'Inline';
      doc.instances.set(strangeInstance.name, strangeInstance);
      // Instance: Bar
      // InstanceOf: TestPatient
      // extension[0] = StrangeInstance
      const strangeRule = new AssignmentRule('extension[0]')
        .withFile('Strange.fsh')
        .withLocation([5, 3, 5, 28]);
      strangeRule.value = 'StrangeInstance';
      strangeRule.isInstance = true;
      patientInstance.rules.push(strangeRule);
      const exported = exportInstance(patientInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/StrangeExtension'
        }
      ]);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Instance of modifier extension StrangeExtension assigned to extension path\. Modifier extensions should only be assigned to modifierExtension paths\..*File: Strange\.fsh.*Line: 5\D*/s
      );
    });

    it('should log an error when a non-modifier extension is assigned to a modifierExtension path', () => {
      // Extension: StrangeExtension
      const strangeExtension = new Extension('StrangeExtension');
      doc.extensions.set(strangeExtension.name, strangeExtension);
      // Instance: StrangeInstance
      // InstanceOf: StrangeExtension
      // Usage: #inline
      const strangeInstance = new Instance('StrangeInstance');
      strangeInstance.instanceOf = 'StrangeExtension';
      strangeInstance.usage = 'Inline';
      doc.instances.set(strangeInstance.name, strangeInstance);
      // Instance: Bar
      // InstanceOf: TestPatient
      // modifierExtension[0] = StrangeInstance
      const strangeRule = new AssignmentRule('modifierExtension[0]')
        .withFile('Strange.fsh')
        .withLocation([5, 3, 5, 28]);
      strangeRule.value = 'StrangeInstance';
      strangeRule.isInstance = true;
      patientInstance.rules.push(strangeRule);
      const exported = exportInstance(patientInstance);
      expect(exported.modifierExtension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/StrangeExtension'
        }
      ]);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Instance of non-modifier extension StrangeExtension assigned to modifierExtension path\. Non-modifier extensions should only be assigned to extension paths\..*File: Strange\.fsh.*Line: 5\D*/s
      );
    });

    it('should log an error when a modifier extension is used on an extension element as part of a longer path', () => {
      // Extension: StrangeExtension
      // * value[x] only string
      // * . ?!
      const strangeExtension = new Extension('StrangeExtension');
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'string' }];
      const modifierRule = new FlagRule('.');
      modifierRule.modifier = true;
      strangeExtension.rules.push(onlyRule, modifierRule);
      doc.extensions.set(strangeExtension.name, strangeExtension);
      // Instance: Bar
      // InstanceOf: TestPatient
      // extension[StrangeExtension].valueString = "This is strange"
      const strangeRule = new AssignmentRule('extension[StrangeExtension].valueString')
        .withFile('Strange.fsh')
        .withLocation([7, 7, 7, 19]);
      strangeRule.value = 'This is strange';
      patientInstance.rules.push(strangeRule);
      const exported = exportInstance(patientInstance);
      expect(exported.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/StrangeExtension',
          valueString: 'This is strange'
        }
      ]);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Modifier extension StrangeExtension used on extension element\. Modifier extensions should only be used with modifierExtension elements\..*File: Strange\.fsh.*Line: 7\D*/s
      );
    });

    it('should log an error when a modifier extension is used on an extension element in the middle of a path', () => {
      // Extension: StrangeExtension
      // * value[x] only string
      // * . ?!
      const strangeExtension = new Extension('StrangeExtension');
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'string' }];
      const modifierRule = new FlagRule('.');
      modifierRule.modifier = true;
      strangeExtension.rules.push(onlyRule, modifierRule);
      doc.extensions.set(strangeExtension.name, strangeExtension);
      // Instance: Bar
      // InstanceOf: TestPatient
      // maritalStatus.extension[StrangeExtension].valueString = "This is strange"
      const strangeRule = new AssignmentRule(
        'maritalStatus.extension[StrangeExtension].valueString'
      )
        .withFile('Strange.fsh')
        .withLocation([9, 5, 9, 23]);
      strangeRule.value = 'This is strange';
      patientInstance.rules.push(strangeRule);
      const exported = exportInstance(patientInstance);
      expect(exported.maritalStatus.extension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/StrangeExtension',
          valueString: 'This is strange'
        }
      ]);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Modifier extension StrangeExtension used on extension element\. Modifier extensions should only be used with modifierExtension elements\..*File: Strange\.fsh.*Line: 9\D*/s
      );
    });

    it('should log an error when a non-modifier extension is used on a modifierExtension element as part of a longer path', () => {
      // Extension: StrangeExtension
      // * value[x] only string
      const strangeExtension = new Extension('StrangeExtension');
      const onlyRule = new OnlyRule('value[x]');
      onlyRule.types = [{ type: 'string' }];
      strangeExtension.rules.push(onlyRule);
      doc.extensions.set(strangeExtension.name, strangeExtension);
      // Instance: Bar
      // InstanceOf: TestPatient
      // * modifierExtension[StrangeExtension].valueString = "This is normal"
      const strangeRule = new AssignmentRule('modifierExtension[StrangeExtension].valueString')
        .withFile('Strange.fsh')
        .withLocation([6, 7, 6, 19]);
      strangeRule.value = 'This is normal';
      patientInstance.rules.push(strangeRule);
      const exported = exportInstance(patientInstance);
      expect(exported.modifierExtension).toEqual([
        {
          url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/StrangeExtension',
          valueString: 'This is normal'
        }
      ]);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Non-modifier extension StrangeExtension used on modifierExtension element\. Non-modifier extensions should only be used with extension elements\..*File: Strange\.fsh.*Line: 6\D*/s
      );
    });

    it.skip('should throw when ordered is set in the discriminator but slices arrive out of order', () => {
      const assignedValRule = new AssignmentRule('result[Triglyceride].display');
      assignedValRule.value = 'foo';
      lipidInstance.rules.push(assignedValRule);
      // Feel free to change this error message when actually implementing
      expect(() => exportInstance(lipidInstance)).toThrow(
        'Slice Triglyceride of result assigned out of order'
      );
    });

    it.skip('should throw if incorrect elements are added when the slicing is closed', () => {
      const assignedValRule = new AssignmentRule('result[0].display');
      assignedValRule.value = 'foo';
      lipidInstance.rules.push(assignedValRule);
      expect(() => exportInstance(lipidInstance)).toThrow(
        'Slicing on result is closed, only named slices may be added'
      );
    });

    // Content Reference
    it('should assign a child of a contentReference element', () => {
      const barRule = new AssignmentRule('compose.exclude.version');
      barRule.value = 'bar';
      valueSetInstance.rules.push(barRule);
      const exported = exportInstance(valueSetInstance);
      expect(exported.compose).toEqual({
        exclude: [
          {
            version: 'bar'
          }
        ]
      });
    });

    it('should assign a child of a contentReference element in a logical model', () => {
      // Modeled after: https://gist.github.com/bkaney/49485fb5316db4868af4fab9eddd56f6
      const viewDefinitionInstance = new Instance('PatientAddresses');
      viewDefinitionInstance.instanceOf = 'ViewDefinition';
      viewDefinitionInstance.usage = 'Example';
      doc.instances.set(viewDefinitionInstance.name, viewDefinitionInstance);
      const selectNameRule = new AssignmentRule('select.name');
      selectNameRule.value = 'patient_id';
      const selectExpressionRule = new AssignmentRule('select.expression');
      selectExpressionRule.value = 'id';
      const selectForEachExpressionRule = new AssignmentRule('select.forEach.expression');
      selectForEachExpressionRule.value = 'address';
      // NOTE: the next two assignments dive into nested properties of the contentReference
      const selectForEachSelectNameRule = new AssignmentRule('select.forEach.select.name');
      selectForEachSelectNameRule.value = 'city';
      const selectForEachSelectExpressionRule = new AssignmentRule(
        'select.forEach.select.expression'
      );
      selectForEachSelectExpressionRule.value = 'city';
      viewDefinitionInstance.rules.push(
        selectNameRule,
        selectExpressionRule,
        selectForEachExpressionRule,
        selectForEachSelectNameRule,
        selectForEachSelectExpressionRule
      );
      const exported = exportInstance(viewDefinitionInstance);
      expect(exported.select).toEqual([
        {
          name: 'patient_id',
          expression: 'id',
          forEach: {
            expression: 'address',
            select: [
              {
                name: 'city',
                expression: 'city'
              }
            ]
          }
        }
      ]);
    });

    // contentReferenceProfile: https://hl7.org/fhir/6.0.0-snapshot1/profiling.html#recurse
    describe('with contentReferenceProfile', () => {
      const contentReferenceProfileUrl =
        'http://hl7.org/fhir/StructureDefinition/contentReferenceProfile';
      const caretRule = (path: string, caretPath: string, value: any) => {
        const rule = new CaretValueRule(path);
        rule.caretPath = caretPath;
        rule.value = value;
        return rule;
      };
      const cardRule = (path: string, min: number, max: string) => {
        const rule = new CardRule(path);
        rule.min = min;
        rule.max = max;
        return rule;
      };
      const assignmentRule = (path: string, value: any) => {
        const rule = new AssignmentRule(path);
        rule.value = value;
        return rule;
      };
      // * <path> ^slicing.discriminator[0].type = #value
      // * <path> ^slicing.discriminator[0].path = "<discriminatorPath>"
      // * <path> ^slicing.rules = #open
      // * <path> contains <sliceName> 0..* and ...
      const slicingRules = (path: string, discriminatorPath: string, ...sliceNames: string[]) => {
        const containsRule = new ContainsRule(path);
        sliceNames.forEach(name => containsRule.items.push({ name }));
        return [
          caretRule(path, 'slicing.discriminator[0].type', new FshCode('value')),
          caretRule(path, 'slicing.discriminator[0].path', discriminatorPath),
          caretRule(path, 'slicing.rules', new FshCode('open')),
          containsRule,
          ...sliceNames.map(name => cardRule(`${path}[${name}]`, 0, '*'))
        ];
      };
      // The canonical URL of a profile in this test's package, followed by '#' and an element id
      const elementOf = (profile: string, elementId = 'Questionnaire.item') =>
        `${minimalConfig.canonical}/StructureDefinition/${profile}#${elementId}`;
      // * <path> ^extension[0].url = "http://hl7.org/fhir/StructureDefinition/contentReferenceProfile"
      // * <path> ^extension[0].valueUri = "<reference>"
      const contentReferenceProfileRules = (path: string, reference: string) => [
        caretRule(path, 'extension[0].url', contentReferenceProfileUrl),
        caretRule(path, 'extension[0].valueUri', reference)
      ];
      const newInstance = (name: string, instanceOf: string) => {
        const instance = new Instance(name);
        instance.instanceOf = instanceOf;
        instance.usage = 'Example';
        instance.rules.push(assignmentRule('status', new FshCode('active')));
        doc.instances.set(instance.name, instance);
        return instance;
      };
      let recursiveInstance: Instance;

      beforeEach(() => {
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
        recursiveInstance = newInstance('RecursiveInstance', 'RecursiveQuestionnaire');
      });

      it('should apply a reference that was declared after the slices were unfolded', () => {
        // Profile: LateReferenceQuestionnaire
        // Parent: Questionnaire
        // * item ^slicing.discriminator[0].type = #value
        // * item ^slicing.discriminator[0].path = "type"
        // * item ^slicing.rules = #open
        // * item contains group 0..* and question 0..*
        // * item[group].type = #group
        // * item[question].type = #string
        // * item[question].item 0..0
        // * item.item ^extension[0].url = "http://hl7.org/fhir/StructureDefinition/contentReferenceProfile"
        // * item.item ^extension[0].valueUri = "http://hl7.org/fhir/us/minimal/StructureDefinition/LateReferenceQuestionnaire#Questionnaire.item"
        const lateReference = new Profile('LateReferenceQuestionnaire');
        lateReference.parent = 'Questionnaire';
        lateReference.rules.push(
          ...slicingRules('item', 'type', 'group', 'question'),
          assignmentRule('item[group].type', new FshCode('group')),
          assignmentRule('item[question].type', new FshCode('string')),
          cardRule('item[question].item', 0, '0'),
          ...contentReferenceProfileRules('item.item', elementOf('LateReferenceQuestionnaire'))
        );
        doc.profiles.set(lateReference.name, lateReference);
        const instance = newInstance('LateReferenceInstance', 'LateReferenceQuestionnaire');
        instance.rules.push(
          assignmentRule('item[group].linkId', 'group-0'),
          assignmentRule('item[group].text', 'Group 0'),
          assignmentRule('item[group].item[group].linkId', 'group-1'),
          assignmentRule('item[group].item[group].text', 'Group 1'),
          assignmentRule('item[group].item[group].item[question].linkId', 'question'),
          assignmentRule('item[group].item[group].item[question].text', 'Question')
        );
        const exported = exportInstance(instance);
        expect(exported.item[0].type).toBe('group');
        expect(exported.item[0].item[0].type).toBe('group');
        expect(exported.item[0].item[0].item[0].type).toBe('string');
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should assign named slices and implied values through nested groups', () => {
        const depth = 6;
        let path = '';
        for (let i = 0; i < depth; i++) {
          path += `${path ? '.' : ''}item[group]`;
          recursiveInstance.rules.push(
            assignmentRule(`${path}.linkId`, `group-${i}`),
            assignmentRule(`${path}.text`, `Group ${i}`)
          );
        }
        path += '.item[question]';
        recursiveInstance.rules.push(
          assignmentRule(`${path}.linkId`, 'question'),
          assignmentRule(`${path}.text`, 'Question')
        );
        const exported = exportInstance(recursiveInstance);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        let expected: any = { linkId: 'question', text: 'Question', type: 'string' };
        for (let i = depth - 1; i >= 0; i--) {
          expected = {
            linkId: `group-${i}`,
            text: `Group ${i}`,
            type: 'group',
            item: [expected]
          };
        }
        expect(exported.item).toEqual([expected]);
      });

      it('should apply prohibitions from the referenced profile and its slices at a nested level', () => {
        recursiveInstance.rules.push(
          assignmentRule('item[group].linkId', 'outer'),
          assignmentRule('item[group].text', 'Outer'),
          assignmentRule('item[group].item[group].linkId', 'inner'),
          assignmentRule('item[group].item[group].text', 'Inner'),
          assignmentRule('item[group].item[group].readOnly', true),
          assignmentRule('item[group].item[question].linkId', 'question'),
          assignmentRule('item[group].item[question].text', 'Question'),
          assignmentRule('item[group].item[question].item[0].linkId', 'invalid')
        );
        const exported = exportInstance(recursiveInstance);
        expect(exported.item[0].item[0].readOnly).toBeUndefined();
        expect(exported.item[0].item[1].item).toBeUndefined();
        const errors = loggerSpy.getAllMessages('error');
        expect(errors).toHaveLength(2);
        expect(errors[0]).toMatch(
          /The element or path you referenced does not exist: item\[group\]\.item\[group\]\.readOnly/
        );
        expect(errors[1]).toMatch(
          /The element or path you referenced does not exist: item\[group\]\.item\[question\]\.item\.linkId/
        );
      });

      it('should apply a referenced element from another profile and merge it into a derived profile', () => {
        // Profile: ItemTypes (Questionnaire) -> UsesItemTypes -> DerivedQuestionnaire
        const itemTypes = new Profile('ItemTypes');
        itemTypes.parent = 'Questionnaire';
        itemTypes.rules.push(
          cardRule('item', 1, '*'),
          ...contentReferenceProfileRules('item.item', elementOf('ItemTypes')),
          assignmentRule('item.type', new FshCode('group')),
          cardRule('item.text', 1, '1')
        );
        doc.profiles.set(itemTypes.name, itemTypes);

        const usesItemTypes = new Profile('UsesItemTypes');
        usesItemTypes.parent = 'Questionnaire';
        usesItemTypes.rules.push(
          ...contentReferenceProfileRules('item', elementOf('ItemTypes')),
          cardRule('item.readOnly', 0, '0')
        );
        doc.profiles.set(usesItemTypes.name, usesItemTypes);

        const derived = new Profile('DerivedQuestionnaire');
        derived.parent = 'UsesItemTypes';
        derived.rules.push(cardRule('item.item.definition', 0, '0'));
        doc.profiles.set(derived.name, derived);

        const instance = newInstance('DerivedInstance', 'DerivedQuestionnaire');
        instance.rules.push(
          assignmentRule('item[0].linkId', 'root'),
          assignmentRule('item[0].text', 'Root'),
          assignmentRule('item[0].readOnly', true),
          assignmentRule('item[0].item[0].linkId', 'child'),
          assignmentRule('item[0].item[0].text', 'Child'),
          assignmentRule('item[0].item[0].definition', 'http://example.org/definition'),
          assignmentRule('item[0].item[0].item[0].linkId', 'grandchild'),
          assignmentRule('item[0].item[0].item[0].text', 'Grandchild')
        );
        const exported = exportInstance(instance);
        expect(exported.item).toEqual([
          {
            linkId: 'root',
            text: 'Root',
            type: 'group',
            item: [
              {
                linkId: 'child',
                text: 'Child',
                type: 'group',
                item: [{ linkId: 'grandchild', text: 'Grandchild', type: 'group' }]
              }
            ]
          }
        ]);
        const errors = loggerSpy.getAllMessages('error');
        expect(errors).toHaveLength(2);
        expect(errors[0]).toMatch(
          /The element or path you referenced does not exist: item\.readOnly/
        );
        expect(errors[1]).toMatch(
          /The element or path you referenced does not exist: item\.item\.definition/
        );
      });

      it('should import slices that are defined on a child of the referenced element', () => {
        const section = new Profile('SectionQuestionnaire');
        section.parent = 'Questionnaire';
        section.rules.push(
          cardRule('item.text', 1, '1'),
          ...slicingRules('item.item', 'type', 'group', 'question'),
          assignmentRule('item.item[group].type', new FshCode('group')),
          ...contentReferenceProfileRules('item.item[group]', elementOf('SectionQuestionnaire')),
          assignmentRule('item.item[question].type', new FshCode('string')),
          cardRule('item.item[question].item', 0, '0')
        );
        doc.profiles.set(section.name, section);

        const instance = newInstance('SectionInstance', 'SectionQuestionnaire');
        instance.rules.push(
          assignmentRule('item[0].linkId', 'root'),
          assignmentRule('item[0].text', 'Root'),
          assignmentRule('item[0].type', new FshCode('group')),
          assignmentRule('item[0].item[group].linkId', 'outer'),
          assignmentRule('item[0].item[group].text', 'Outer'),
          assignmentRule('item[0].item[group].item[group].linkId', 'inner'),
          assignmentRule('item[0].item[group].item[group].text', 'Inner'),
          assignmentRule('item[0].item[group].item[group].item[question].linkId', 'question'),
          assignmentRule('item[0].item[group].item[group].item[question].text', 'Question'),
          assignmentRule('item[0].item[group].item[question].linkId', 'other'),
          assignmentRule('item[0].item[group].item[question].text', 'Other'),
          assignmentRule('item[0].item[group].item[question].item[0].linkId', 'invalid')
        );
        const exported = exportInstance(instance);
        expect(exported.item).toEqual([
          {
            linkId: 'root',
            text: 'Root',
            type: 'group',
            item: [
              {
                linkId: 'outer',
                text: 'Outer',
                type: 'group',
                item: [
                  {
                    linkId: 'inner',
                    text: 'Inner',
                    type: 'group',
                    item: [{ linkId: 'question', text: 'Question', type: 'string' }]
                  },
                  { linkId: 'other', text: 'Other', type: 'string' }
                ]
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /The element or path you referenced does not exist: item\.item\[group\]\.item\[question\]\.item\.linkId/
        );
      });

      it('should apply referenced values to a required element regardless of the instances exported before it', () => {
        const fixedItem = new Profile('FixedItem');
        fixedItem.parent = 'Questionnaire';
        fixedItem.rules.push(
          assignmentRule('item.linkId', 'fixed'),
          assignmentRule('item.type', new FshCode('display')),
          cardRule('item.text', 1, '1'),
          assignmentRule('item.text', 'Fixed')
        );
        doc.profiles.set(fixedItem.name, fixedItem);

        const requiredFixedItem = new Profile('RequiredFixedItem');
        requiredFixedItem.parent = 'Questionnaire';
        requiredFixedItem.rules.push(
          cardRule('item', 1, '1'),
          ...contentReferenceProfileRules('item', elementOf('FixedItem'))
        );
        doc.profiles.set(requiredFixedItem.name, requiredFixedItem);

        const alone = newInstance('AloneInstance', 'RequiredFixedItem');
        const exportedAlone = exportInstance(alone);
        expect(exportedAlone.item).toEqual([{ linkId: 'fixed', type: 'display', text: 'Fixed' }]);
        const walking = newInstance('WalkingInstance', 'RequiredFixedItem');
        walking.rules.push(assignmentRule('item[0].linkId', 'fixed'));
        exportInstance(walking);
        const after = newInstance('AfterInstance', 'RequiredFixedItem');
        const exportedAfter = exportInstance(after);
        expect(exportedAfter.item).toEqual(exportedAlone.item);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should assign a reslice when the slice that it extends comes from a referenced element', () => {
        const slicedLibrary = new Profile('SlicedLibrary');
        slicedLibrary.parent = 'Questionnaire';
        slicedLibrary.rules.push(
          ...slicingRules('item', 'type', 'group'),
          assignmentRule('item[group].type', new FshCode('group')),
          cardRule('item.text', 1, '1')
        );
        doc.profiles.set(slicedLibrary.name, slicedLibrary);

        const reslicing = new Profile('ReslicingQuestionnaire');
        reslicing.parent = 'Questionnaire';
        reslicing.rules.push(
          ...slicingRules('item', 'linkId', 'outer'),
          assignmentRule('item[outer].linkId', 'outer'),
          ...contentReferenceProfileRules('item[outer]', elementOf('SlicedLibrary'))
        );
        doc.profiles.set(reslicing.name, reslicing);

        const usesReslicing = new Profile('UsesReslicingQuestionnaire');
        usesReslicing.parent = 'Questionnaire';
        usesReslicing.rules.push(
          ...contentReferenceProfileRules('item', elementOf('ReslicingQuestionnaire'))
        );
        doc.profiles.set(usesReslicing.name, usesReslicing);

        const instance = newInstance('UsesReslicingInstance', 'UsesReslicingQuestionnaire');
        instance.rules.push(
          assignmentRule('item[outer][group].linkId', 'outer'),
          assignmentRule('item[outer][group].text', 'Outer group')
        );
        const exported = exportInstance(instance);
        expect(exported.item).toEqual([{ linkId: 'outer', type: 'group', text: 'Outer group' }]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should not require a slice at a nested level because the referenced element requires it', () => {
        const header = new Profile('HeaderQuestionnaire');
        header.parent = 'Questionnaire';
        header.rules.push(
          ...slicingRules('item', 'type', 'header', 'group'),
          cardRule('item[header]', 1, '1'),
          assignmentRule('item[header].type', new FshCode('display')),
          assignmentRule('item[group].type', new FshCode('group')),
          ...contentReferenceProfileRules('item.item', elementOf('HeaderQuestionnaire'))
        );
        doc.profiles.set(header.name, header);
        const flatRules = () => [
          assignmentRule('item[header].linkId', 'header'),
          assignmentRule('item[group].linkId', 'group')
        ];
        const flat = [
          { type: 'display', linkId: 'header' },
          { type: 'group', linkId: 'group' }
        ];
        const before = newInstance('FlatBeforeInstance', 'HeaderQuestionnaire');
        before.rules.push(...flatRules());
        expect(exportInstance(before).item).toEqual(flat);
        const nested = newInstance('NestedInstance', 'HeaderQuestionnaire');
        nested.rules.push(
          ...flatRules(),
          assignmentRule('item[group].item[group].linkId', 'inner')
        );
        expect(exportInstance(nested).item).toEqual([
          flat[0],
          { ...flat[1], item: [{ type: 'group', linkId: 'inner' }] }
        ]);
        // the profile copy that the exporter keeps now has the imported slices
        const after = newInstance('FlatAfterInstance', 'HeaderQuestionnaire');
        after.rules.push(...flatRules());
        expect(exportInstance(after).item).toEqual(flat);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should stop at a required element that refers back to the element that contains it', () => {
        const endless = new Profile('EndlessQuestionnaire');
        endless.parent = 'Questionnaire';
        endless.rules.push(
          assignmentRule('item.type', new FshCode('group')),
          cardRule('item.item', 1, '*'),
          ...contentReferenceProfileRules('item.item', elementOf('EndlessQuestionnaire'))
        );
        doc.profiles.set(endless.name, endless);
        const instance = newInstance('EndlessInstance', 'EndlessQuestionnaire');
        instance.rules.push(assignmentRule('item[0].linkId', 'root'));
        const exported = exportInstance(instance);
        // the implied type is set as far as the reference is followed: one level below the rule paths
        expect(exported.item).toEqual([
          { linkId: 'root', type: 'group', item: [{ type: 'group' }] }
        ]);
        expect(loggerSpy.getAllMessages('error').join('\n')).toMatch(
          /Element Questionnaire\.item\.item\.item has minimum cardinality 1 but occurs 0 time\(s\)\./
        );
      });

      it('should imply a value on a choice element that the referenced element restricts', () => {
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

        const usesInitialLibrary = new Profile('UsesInitialLibrary');
        usesInitialLibrary.parent = 'Questionnaire';
        usesInitialLibrary.rules.push(
          ...contentReferenceProfileRules('item', elementOf('InitialLibrary'))
        );
        doc.profiles.set(usesInitialLibrary.name, usesInitialLibrary);

        const instance = newInstance('InitialInstance', 'UsesInitialLibrary');
        instance.rules.push(
          assignmentRule('item[0].linkId', 'root'),
          assignmentRule('item[0].type', new FshCode('integer'))
        );
        const exported = exportInstance(instance);
        expect(exported.item).toEqual([
          { linkId: 'root', type: 'integer', initial: [{ valueInteger: 42 }] }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      // https://github.com/FHIR/sushi/issues/699
      it('should assign an extension that the referenced element declares on nested items', () => {
        const itemHint = new Extension('ItemHint');
        doc.extensions.set(itemHint.name, itemHint);

        const hinted = new Profile('HintedQuestionnaire');
        hinted.parent = 'Questionnaire';
        const hintContains = new ContainsRule('item.extension');
        hintContains.items.push({ name: 'hint', type: 'ItemHint' });
        hinted.rules.push(
          hintContains,
          cardRule('item.extension[hint]', 0, '1'),
          ...contentReferenceProfileRules('item.item', elementOf('HintedQuestionnaire'))
        );
        doc.profiles.set(hinted.name, hinted);

        const instance = newInstance('HintedInstance', 'HintedQuestionnaire');
        instance.rules.push(
          assignmentRule('item[0].linkId', '1'),
          assignmentRule('item[0].type', new FshCode('group')),
          assignmentRule('item[0].extension[hint].valueString', 'root hint'),
          assignmentRule('item[0].item[0].linkId', '1.1'),
          assignmentRule('item[0].item[0].type', new FshCode('group')),
          assignmentRule('item[0].item[0].extension[hint].valueString', 'nested hint'),
          assignmentRule('item[0].item[0].item[0].linkId', '1.1.1'),
          assignmentRule('item[0].item[0].item[0].type', new FshCode('display')),
          assignmentRule('item[0].item[0].item[0].extension[hint].valueString', 'deep hint')
        );
        const exported = exportInstance(instance);
        const hint = (valueString: string) => [
          { url: 'http://hl7.org/fhir/us/minimal/StructureDefinition/ItemHint', valueString }
        ];
        expect(exported.item).toEqual([
          {
            linkId: '1',
            type: 'group',
            extension: hint('root hint'),
            item: [
              {
                linkId: '1.1',
                type: 'group',
                extension: hint('nested hint'),
                item: [{ linkId: '1.1.1', type: 'display', extension: hint('deep hint') }]
              }
            ]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      });

      it('should not change the exported profiles', () => {
        sdExporter.export();
        const exportedProfiles = cloneDeep(pkg.profiles.map(profile => profile.toJSON()));
        recursiveInstance.rules.push(
          assignmentRule('item[group].linkId', 'outer'),
          assignmentRule('item[group].text', 'Outer'),
          assignmentRule('item[group].item[group].linkId', 'inner'),
          assignmentRule('item[group].item[group].text', 'Inner'),
          assignmentRule('item[group].item[group].item[question].linkId', 'question'),
          assignmentRule('item[group].item[group].item[question].text', 'Question')
        );
        exporter.exportInstance(recursiveInstance);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(pkg.profiles.map(profile => profile.toJSON())).toEqual(exportedProfiles);
      });

      it('should log an error once when a contentReferenceProfile cannot be resolved', () => {
        const broken = new Profile('BrokenQuestionnaire');
        broken.parent = 'Questionnaire';
        broken.rules.push(
          ...contentReferenceProfileRules(
            'item.item',
            'http://example.org/StructureDefinition/Missing#Questionnaire.item'
          )
        );
        doc.profiles.set(broken.name, broken);
        const instance = newInstance('BrokenInstance', 'BrokenQuestionnaire');
        instance.rules.push(
          assignmentRule('item[0].linkId', 'root'),
          assignmentRule('item[0].type', new FshCode('group')),
          assignmentRule('item[0].item[0].linkId', 'child'),
          assignmentRule('item[0].item[0].text', 'Child'),
          assignmentRule('item[0].item[0].type', new FshCode('display'))
        );
        const exported = exportInstance(instance);
        expect(exported.item).toEqual([
          {
            linkId: 'root',
            type: 'group',
            item: [{ linkId: 'child', text: 'Child', type: 'display' }]
          }
        ]);
        expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /Cannot resolve contentReferenceProfile on Questionnaire\.item\.item: http:\/\/example\.org\/StructureDefinition\/Missing was not found\./
        );
      });
    });

    // Validating required elements
    it('should log an error when a required element is not present', () => {
      const cardRule = new CardRule('active');
      cardRule.min = 1;
      cardRule.max = '1';
      patient.rules.push(cardRule);
      exportInstance(patientInstance);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Patient.active.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log multiple errors when multiple required elements are not present', () => {
      const cardRule1 = new CardRule('active');
      cardRule1.min = 1;
      cardRule1.max = '1';
      patient.rules.push(cardRule1);
      const cardRule2 = new CardRule('gender');
      cardRule2.min = 1;
      cardRule2.max = '1';
      patient.rules.push(cardRule2);
      exportInstance(patientInstance);
      const messages = loggerSpy.getAllMessages('error');
      expect(messages[messages.length - 2]).toMatch(
        /Patient.active.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
      expect(messages[messages.length - 1]).toMatch(
        /Patient.gender.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log an error when an element required by an incomplete assigned parent is not present', () => {
      const cardRule = new CardRule('maritalStatus.text');
      cardRule.min = 1;
      cardRule.max = '1';
      patient.rules.push(cardRule);
      const assignedValueRule = new AssignmentRule('maritalStatus');
      assignedValueRule.value = new FshCode('foo');
      patientInstance.rules.push(assignedValueRule);
      exportInstance(patientInstance);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Patient.maritalStatus.text.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log an error for a parent only when a required parent is not present', () => {
      const cardRule1 = new CardRule('maritalStatus.text');
      cardRule1.min = 1;
      cardRule1.max = '1';
      patient.rules.push(cardRule1);
      const cardRule2 = new CardRule('maritalStatus');
      cardRule2.min = 1;
      cardRule2.max = '1';
      patient.rules.push(cardRule2);
      exportInstance(patientInstance);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Patient.maritalStatus.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log an error when an array does not have all required elements', () => {
      const cardRule = new CardRule('contact');
      cardRule.min = 2;
      cardRule.max = '*';
      patient.rules.push(cardRule);
      const assignedValueRule = new AssignmentRule('contact[0].gender');
      assignedValueRule.value = new FshCode('F');
      patientInstance.rules.push(assignedValueRule);
      exportInstance(patientInstance);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Patient.contact.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log an error multiple times for an element missing required elements in an array', () => {
      const cardRule = new CardRule('contact.gender');
      cardRule.min = 1;
      cardRule.max = '1';
      patient.rules.push(cardRule);
      const assignedValueRule1 = new AssignmentRule('contact[0].relationship');
      assignedValueRule1.value = new FshCode('Looking for love');
      patientInstance.rules.push(assignedValueRule1);
      const assignedValueRule2 = new AssignmentRule('contact[1].relationship');
      assignedValueRule2.value = new FshCode('Complicated');
      patientInstance.rules.push(assignedValueRule2);
      exportInstance(patientInstance);
      const messages = loggerSpy.getAllMessages('error');
      expect(messages[messages.length - 2]).toMatch(
        /Patient.contact.gender.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
      expect(messages[messages.length - 1]).toMatch(
        /Patient.contact.gender.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log an error when an [x] element is not present', () => {
      const cardRule = new CardRule('deceased[x]');
      cardRule.min = 1;
      cardRule.max = '1';
      patient.rules.push(cardRule);
      exportInstance(patientInstance);
      const messages = loggerSpy.getAllMessages('error');
      expect(messages[messages.length - 1]).toMatch(
        /Patient.deceased\[x\].*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should not log an error when an [x] element is present', () => {
      const originalLength = loggerSpy.getAllMessages('error').length;
      const cardRule = new CardRule('deceased[x]');
      cardRule.min = 1;
      cardRule.max = '1';
      patient.rules.push(cardRule);
      const assignedValueRule = new AssignmentRule('deceasedBoolean');
      assignedValueRule.value = true;
      patientInstance.rules.push(assignedValueRule);
      exportInstance(patientInstance);
      expect(loggerSpy.getAllMessages('error').length).toBe(originalLength);
    });

    it('should log an error when a required sliced element is not present', () => {
      const assignedValueRule = new AssignmentRule('result[Cholesterol]');
      assignedValueRule.value = new FshReference('Fsh are friends');
      lipidInstance.rules.push(assignedValueRule);
      exportInstance(lipidInstance);
      const messages = loggerSpy.getAllMessages('error');
      expect(messages[messages.length - 4]).toMatch(
        /DiagnosticReport.status.*File: LipidInstance\.fsh.*Line: 10 - 20/s
      );
      expect(messages[messages.length - 3]).toMatch(
        /DiagnosticReport.result.*File: LipidInstance\.fsh.*Line: 10 - 20/s
      );
      expect(messages[messages.length - 2]).toMatch(
        /DiagnosticReport.result:Triglyceride.*File: LipidInstance\.fsh.*Line: 10 - 20/s
      );
      expect(messages[messages.length - 1]).toMatch(
        /DiagnosticReport.result:HDLCholesterol.*File: LipidInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should not log an error when a required sliced element could be satisfied by elements without a sliceName', () => {
      const assignedValueRule = new AssignmentRule('result[0]');
      assignedValueRule.value = new FshReference('Fsh are friends');
      lipidInstance.rules.push(assignedValueRule);
      exportInstance(lipidInstance);
      const messages = loggerSpy.getAllMessages('error');
      // No errors relating to specific slices are logged, since result[0] could be referring to any of them
      expect(messages[messages.length - 2]).toMatch(
        /DiagnosticReport.status.*File: LipidInstance\.fsh.*Line: 10 - 20/s
      );
      expect(messages[messages.length - 1]).toMatch(
        /DiagnosticReport.result.*File: LipidInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log an error when a required element inherited from a resource is not present', () => {
      const observationInstance = new Instance('Pow')
        .withFile('ObservationInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      observationInstance.instanceOf = 'Observation';
      doc.instances.set(observationInstance.name, observationInstance);
      exportInstance(observationInstance);
      const messages = loggerSpy.getAllMessages('error');
      expect(messages[messages.length - 1]).toMatch(
        /Observation.code.*File: ObservationInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log an error when a required element inherited on a profile is not present', () => {
      const observationProfile = new Profile('TestObservation');
      observationProfile.parent = 'Observation';
      doc.profiles.set(observationProfile.name, observationProfile);
      const observationInstance = new Instance('Pow')
        .withFile('ObservationInstance.fsh')
        .withLocation([10, 1, 20, 30]);
      observationInstance.instanceOf = 'TestObservation';
      doc.instances.set(observationInstance.name, observationInstance);
      exportInstance(observationInstance);
      const messages = loggerSpy.getAllMessages('error');
      expect(messages[messages.length - 1]).toMatch(
        /Observation.code.*File: ObservationInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should not log an error when a required choice element has an extension on a complex type choice', () => {
      // Profile: TestObservation
      // Parent: Observation
      // * effective[x] 1..1
      const observationProfile = new Profile('TestObservation');
      observationProfile.parent = 'Observation';
      const cardRule = new CardRule('effective[x]');
      cardRule.min = 1;
      cardRule.max = '1';
      observationProfile.rules.push(cardRule);
      doc.profiles.set(observationProfile.name, observationProfile);
      // Instance: HasExtension
      // InstanceOf: TestObservation
      // * status = #final
      // * code = #1234
      // * effectiveQuantity.extension.url = "http://example.org/SomeExtension"
      // * effectiveQuantity.extension.valueInteger = 7
      const observationInstance = new Instance('HasExtension');
      observationInstance.instanceOf = 'TestObservation';
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('final');
      const codeRule = new AssignmentRule('code');
      codeRule.value = new FshCode('1234');
      const extensionUrlRule = new AssignmentRule('effectivePeriod.extension.url');
      extensionUrlRule.value = 'http://example.org/SomeExtension';
      const extensionValueRule = new AssignmentRule('effectivePeriod.extension.valueInteger');
      extensionValueRule.value = 7;
      observationInstance.rules.push(statusRule, codeRule, extensionUrlRule, extensionValueRule);
      doc.instances.set(observationInstance.name, observationInstance);
      exportInstance(observationInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should not log an error when a required choice element has an extension on a primitive type choice', () => {
      const cardRule = new CardRule('deceased[x]');
      cardRule.min = 1;
      cardRule.max = '1';
      patient.rules.push(cardRule);
      const extensionUrl = new AssignmentRule('deceasedBoolean.extension.url');
      extensionUrl.value = 'http://example.org/StrutureDefinition/SomeExtension';
      const extensionValue = new AssignmentRule('deceasedBoolean.extension.valueCode');
      extensionValue.value = new FshCode('complicated');
      patientInstance.rules.push(extensionUrl, extensionValue);
      exportInstance(patientInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should log an error when a required primitive child element is not present', () => {
      const cardRule1 = new CardRule('active.id');
      cardRule1.min = 1;
      cardRule1.max = '1';
      const cardRule2 = new CardRule('active');
      cardRule2.min = 1;
      cardRule2.max = '1';
      // * active.id 1..1
      // * active 1..1
      patient.rules.push(cardRule1, cardRule2);
      const activeRule = new AssignmentRule('active');
      activeRule.value = true;
      // * active = true
      patientInstance.rules.push(activeRule);
      exportInstance(patientInstance);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Patient.active.id has minimum cardinality 1 but occurs 0 time\(s\).*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should not log an error when a required primitive child element is present', () => {
      const cardRule1 = new CardRule('active.id');
      cardRule1.min = 1;
      cardRule1.max = '1';
      const cardRule2 = new CardRule('active');
      cardRule2.min = 1;
      cardRule2.max = '1';
      // * active.id 1..1
      // * active 1..1
      patient.rules.push(cardRule1, cardRule2);
      const idRule = new AssignmentRule('active.id');
      idRule.value = 'foo';
      // * active.id = "foo"
      patientInstance.rules.push(idRule);
      exportInstance(patientInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should log an error when a required primitive child array is not large enough', () => {
      const cardRule1 = new CardRule('active.extension');
      cardRule1.min = 2;
      cardRule1.max = '*';
      const cardRule2 = new CardRule('active');
      cardRule2.min = 1;
      cardRule2.max = '1';
      // * active.extension 2..*
      // * active 1..1
      patient.rules.push(cardRule1, cardRule2);
      const activeRule = new AssignmentRule('active');
      activeRule.value = true;
      const extensionRule = new AssignmentRule('active.extension.url');
      extensionRule.value = 'http://example.com';
      // * active = true
      // * active.extension.url = "http://example.com"
      patientInstance.rules.push(activeRule, extensionRule);
      exportInstance(patientInstance);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Patient.active.extension has minimum cardinality 2 but occurs 1 time\(s\).*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should not log an error when a required primitive child array is large enough', () => {
      const cardRule1 = new CardRule('active.extension');
      cardRule1.min = 1;
      cardRule1.max = '*';
      const cardRule2 = new CardRule('active');
      cardRule2.min = 1;
      cardRule2.max = '1';
      // * active.extension 1..*
      // * active 1..1
      patient.rules.push(cardRule1, cardRule2);
      const idRule = new AssignmentRule('active.extension.url');
      idRule.value = 'http://example.com';
      // * active.extension.url = "http://example.com"
      patientInstance.rules.push(idRule);
      exportInstance(patientInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should not log an error when a required primitive value element is present on the parent primitive', () => {
      // * active 1..1
      // * active.value 1..1
      const activeCard = new CardRule('active');
      activeCard.min = 1;
      activeCard.max = '1';
      const valueCard = new CardRule('active.value');
      valueCard.min = 1;
      valueCard.max = '1';
      patient.rules.push(activeCard, valueCard);
      // * active = true
      const assignedValue = new AssignmentRule('active');
      assignedValue.value = true;
      patientInstance.rules.push(assignedValue);
      exportInstance(patientInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should not log an error when a required primitive value element is present on the parent array primitive', () => {
      // Profile: TestAllergyIntolerance
      // Parent: AllergyIntolerance
      // * category 1..*
      // * category.value 1..1
      // * patient = Reference(SomePatient)
      const allergyProfile = new Profile('TestAllergyIntolerance');
      allergyProfile.parent = 'AllergyIntolerance';
      const categoryCard = new CardRule('category');
      categoryCard.min = 1;
      categoryCard.max = '*';
      const valueCard = new CardRule('category.value');
      valueCard.min = 1;
      valueCard.max = '1';
      const patientValue = new AssignmentRule('patient');
      patientValue.value = new FshReference('SomePatient');
      allergyProfile.rules.push(categoryCard, valueCard, patientValue);
      doc.profiles.set(allergyProfile.name, allergyProfile);
      // Instance: MyAllergies
      // InstanceOf: TestAllergyIntolerance
      // * category[0] = #food
      // * category[1] = #environment
      const allergyInstance = new Instance('MyAllergies');
      allergyInstance.instanceOf = 'TestAllergyIntolerance';
      const foodCategory = new AssignmentRule('category[0]');
      foodCategory.value = new FshCode('food');
      const environmentCategory = new AssignmentRule('category[1]');
      environmentCategory.value = new FshCode('environment');
      allergyInstance.rules.push(foodCategory, environmentCategory);
      doc.instances.set(allergyInstance.name, allergyInstance);

      exportInstance(allergyInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should log an error when a required primitive value element is not present on the parent primitive', () => {
      // * active 1..1
      // * active.value 1..1
      const activeCard = new CardRule('active');
      activeCard.min = 1;
      activeCard.max = '1';
      const valueCard = new CardRule('active.value');
      valueCard.min = 1;
      valueCard.max = '1';
      patient.rules.push(activeCard, valueCard);
      // * active.extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
      const assignedExtension = new AssignmentRule(
        'active.extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
      );
      assignedExtension.value = new FshCode('unknown');
      patientInstance.rules.push(assignedExtension);
      exportInstance(patientInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Element Patient.active.value has minimum cardinality 1.*File: PatientInstance\.fsh.*Line: 10 - 20/s
      );
    });

    it('should log an error when a required primitive value element is missing on the first element of a parent array primitive', () => {
      // Profile: TestAllergyIntolerance
      // Parent: AllergyIntolerance
      // * category 1..*
      // * category.value 1..1
      // * patient = Reference(SomePatient)
      const allergyProfile = new Profile('TestAllergyIntolerance');
      allergyProfile.parent = 'AllergyIntolerance';
      const categoryCard = new CardRule('category');
      categoryCard.min = 1;
      categoryCard.max = '*';
      const valueCard = new CardRule('category.value');
      valueCard.min = 1;
      valueCard.max = '1';
      const patientValue = new AssignmentRule('patient');
      patientValue.value = new FshReference('SomePatient');
      allergyProfile.rules.push(categoryCard, valueCard, patientValue);
      doc.profiles.set(allergyProfile.name, allergyProfile);
      // Instance: MyAllergies
      // InstanceOf: TestAllergyIntolerance
      // * category[0].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
      // * category[1] = #environment
      const allergyInstance = new Instance('MyAllergies')
        .withFile('AllergyInstance.fsh')
        .withLocation([14, 3, 21, 28]);
      allergyInstance.instanceOf = 'TestAllergyIntolerance';
      const unknownCategory = new AssignmentRule(
        'category[0].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
      );
      unknownCategory.value = new FshCode('unknown');
      const environmentCategory = new AssignmentRule('category[1]');
      environmentCategory.value = new FshCode('environment');
      allergyInstance.rules.push(unknownCategory, environmentCategory);
      doc.instances.set(allergyInstance.name, allergyInstance);

      exportInstance(allergyInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Element AllergyIntolerance.category.value has minimum cardinality 1.*File: AllergyInstance\.fsh.*Line: 14 - 21/s
      );
    });

    it('should log an error when a required primitive value element is missing on the parent sliced array primitive', () => {
      // Profile: SlicedAllergyIntolerance
      // Parent: AllergyIntolerance
      // * category 1..*
      // * category ^slicing.discriminator.type = #value
      // * category ^slicing.discriminator.path = "$this"
      // * category ^slicing.rules = #open
      // * category contains Strict 0..* and Flexible 0..*
      // * category[Strict].value 1..1
      // * patient = Reference(SomePatient)
      const allergyProfile = new Profile('SlicedAllergyIntolerance');
      allergyProfile.parent = 'AllergyIntolerance';
      const categoryCard = new CardRule('category');
      categoryCard.min = 1;
      categoryCard.max = '*';
      const slicingType = new CaretValueRule('category');
      slicingType.caretPath = 'slicing.discriminator.type';
      slicingType.value = new FshCode('value');
      const slicingPath = new CaretValueRule('category');
      slicingPath.caretPath = 'slicing.discriminator.path';
      slicingPath.value = '$this';
      const slicingRules = new CaretValueRule('category');
      slicingRules.caretPath = 'slicing.rules';
      slicingRules.value = new FshCode('open');
      const categoryContains = new ContainsRule('category');
      categoryContains.items = [{ name: 'Strict' }, { name: 'Flexible' }];
      const strictCard = new CardRule('category[Strict]');
      strictCard.min = 0;
      strictCard.max = '*';
      const flexibleCard = new CardRule('category[Flexible]');
      flexibleCard.min = 0;
      flexibleCard.max = '*';
      const strictValueCard = new CardRule('category[Strict].value');
      strictValueCard.min = 1;
      strictValueCard.max = '1';
      const patientValue = new AssignmentRule('patient');
      patientValue.value = new FshReference('SomePatient');
      allergyProfile.rules.push(
        categoryCard,
        slicingType,
        slicingPath,
        slicingRules,
        categoryContains,
        strictCard,
        flexibleCard,
        strictValueCard,
        patientValue
      );
      doc.profiles.set(allergyProfile.name, allergyProfile);
      // Instance: MyAllergies
      // InstanceOf: SlicedAllergyIntolerance
      // * category[Flexible][0].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
      // * category[Flexible][1] = #environment
      // * category[Strict][0] = #food
      // * category[Strict][1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode = #unknown
      const allergyInstance = new Instance('MyAllergies')
        .withFile('AllergyInstance.fsh')
        .withLocation([15, 3, 22, 28]);
      allergyInstance.instanceOf = 'SlicedAllergyIntolerance';
      const flexibleZero = new AssignmentRule(
        'category[Flexible][0].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
      );
      flexibleZero.value = new FshCode('unknown');
      const flexibleOne = new AssignmentRule('category[Flexible][1]');
      flexibleOne.value = new FshCode('environment');
      const strictZero = new AssignmentRule('category[Strict][0]');
      strictZero.value = new FshCode('food');
      const strictOne = new AssignmentRule(
        'category[Strict][1].extension[http://hl7.org/fhir/StructureDefinition/data-absent-reason].valueCode'
      );
      strictOne.value = new FshCode('unknown');
      allergyInstance.rules.push(flexibleZero, flexibleOne, strictZero, strictOne);
      doc.instances.set(allergyInstance.name, allergyInstance);

      const exported = exportInstance(allergyInstance);
      // because manual slice ordering is off, the slice order in category is:
      // Flexible[0], Strict[0], Strict[1], Flexible[1]
      expect(exported.category).toHaveLength(4);
      expect(exported.category).toEqual([null, 'food', null, 'environment']);
      expect(exported._category).toHaveLength(4);
      expect(exported._category).toEqual([
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
              valueCode: 'unknown'
            }
          ]
        },
        null,
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
              valueCode: 'unknown'
            }
          ]
        },
        null
      ]);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /Element AllergyIntolerance.category:Strict\.value has minimum cardinality 1.*File: AllergyInstance\.fsh.*Line: 15 - 22/s
      );
    });

    it('should not log an error when a connected element fulfills the cardinality constraint', () => {
      const caretRule = new CaretValueRule('item');
      caretRule.caretPath = 'slicing.discriminator.path';
      caretRule.value = 'type';
      const dTypeRule = new CaretValueRule('item');
      dTypeRule.caretPath = 'slicing.discriminator.type';
      dTypeRule.value = new FshCode('value');
      const rulesRule = new CaretValueRule('item');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('open');
      const containsRule = new ContainsRule('item');
      containsRule.items.push({ name: 'boo' });
      const cardRule = new CardRule('item[boo]');
      cardRule.min = 0;
      cardRule.max = '1';
      // * item ^slicing.discriminator[0].path = "type"
      // * item ^slicing.discriminator[0].type = #value
      // * item ^slicing.rules = #open
      // * item contains boo 0..1
      questionnaire.rules.push(caretRule, dTypeRule, rulesRule, containsRule, cardRule);
      const answerRule = new AssignmentRule('item[boo].answerOption[0].valueString');
      answerRule.value = 'foo';
      const linkIdRule = new AssignmentRule('item[boo].linkId');
      linkIdRule.value = 'bar';
      const typeRule = new AssignmentRule('item[boo].type');
      typeRule.value = new FshCode('group');
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      // * item[boo].answerOption[0].valueString = "foo"
      // * item[boo].linkId = "bar"
      // * item[boo].type = #group
      // * status = #active
      const questionnaireInstance = new Instance('Test');
      questionnaireInstance.instanceOf = 'TestQuestionnaire';
      questionnaireInstance.rules.push(answerRule, linkIdRule, typeRule, statusRule);
      exportInstance(questionnaireInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should properly validate slices with child elements of differing cardinalities', () => {
      const caretRule = new CaretValueRule('payload');
      caretRule.caretPath = 'slicing.discriminator.path';
      caretRule.value = 'content.url';
      const dTypeRule = new CaretValueRule('payload');
      dTypeRule.caretPath = 'slicing.discriminator.type';
      dTypeRule.value = new FshCode('exists');
      const rulesRule = new CaretValueRule('payload');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('closed');
      const containsRule = new ContainsRule('payload');
      containsRule.items.push({ name: 'inline' }, { name: 'link' }, { name: 'extra' });
      const onlyRule1 = new OnlyRule('payload[inline].content[x]');
      onlyRule1.types = [{ type: 'Attachment' }];
      const onlyRule2 = new OnlyRule('payload[link].content[x]');
      onlyRule2.types = [{ type: 'Attachment' }];
      const onlyRule3 = new OnlyRule('payload[extra].content[x]');
      onlyRule3.types = [{ type: 'string' }];
      const inlineCardRule1 = new CardRule('payload[inline].contentAttachment.url');
      inlineCardRule1.max = '0';
      const inlineCardRule2 = new CardRule('payload[inline].contentAttachment.data');
      inlineCardRule2.min = 1;
      const inlineCardRule3 = new CardRule('payload[inline].contentAttachment.contentType');
      inlineCardRule3.min = 1;
      const inlineAssignmentRule = new AssignmentRule(
        'payload[inline].contentAttachment.contentType'
      );
      inlineAssignmentRule.value = new FshCode('text/plain');
      const linkCardRule1 = new CardRule('payload[link].contentAttachment.url');
      linkCardRule1.min = 1;
      linkCardRule1.max = '1';
      const linkCardRule2 = new CardRule('payload[link].contentAttachment.data');
      linkCardRule2.max = '0';
      const linkCardRule3 = new CardRule('payload[link].contentAttachment.contentType');
      linkCardRule3.min = 1;
      const linkAssignmentRule = new AssignmentRule('payload[link].contentAttachment.contentType');
      linkAssignmentRule.value = new FshCode('image/png');
      // * payload contains
      //     inline 1..1 and
      //     link 0..* and
      //     extra 0..*
      // * payload[inline].content[x] only Attachment
      // * payload[inline].contentAttachment.url ..0
      // * payload[inline].contentAttachment.data 1..
      // * payload[inline].contentAttachment.contentType 1..
      // * payload[inline].contentAttachment.contentType = #text/plain
      // * payload[link].content[x] only Attachment
      // * payload[link].contentAttachment.url 1..1
      // * payload[link].contentAttachment.data ..0
      // * payload[link].contentAttachment.contentType 1..
      // * payload[link].contentAttachment.contentType = #image/png
      // * payload[extra].content[x] only string
      communicationProf.rules.push(
        caretRule,
        dTypeRule,
        rulesRule,
        containsRule,
        onlyRule1,
        inlineCardRule1,
        inlineCardRule2,
        inlineCardRule3,
        onlyRule2,
        linkCardRule1,
        linkCardRule2,
        linkCardRule3,
        onlyRule3,
        inlineAssignmentRule,
        linkAssignmentRule
      );
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      const inlineCTAssignmentRule = new AssignmentRule(
        'payload[inline].contentAttachment.contentType'
      );
      inlineCTAssignmentRule.value = new FshCode('text/plain');
      const inlineDataAssignmentRule = new AssignmentRule('payload[inline].contentAttachment.data');
      inlineDataAssignmentRule.value = 'OR3sMFkRaXsOtHff85+zrL+DXU3s5nkfIenVwcokMUx1qh8=';
      const linkCTAssignmentRule = new AssignmentRule(
        'payload[link].contentAttachment.contentType'
      );
      linkCTAssignmentRule.value = new FshCode('image/png');
      const linkUrlAssignmentRule = new AssignmentRule('payload[link].contentAttachment.url');
      linkUrlAssignmentRule.value = 'Binary/1234';
      const stringAssignmentRule = new AssignmentRule('payload[extra].contentString');
      stringAssignmentRule.value = 'Extra Content';
      // * status = #completed
      // * payload[inline].contentAttachment.contentType = #text/plain
      // * payload[inline].contentAttachment.data = "OR3sMFkRaXsOtHff85+zrL+DXU3s5nkfIenVwcokMUx1qh8="
      // * payload[link].contentAttachment.contentType = #image/png
      // * payload[link].contentAttachment.url = "Binary/1234"
      // * payload[extra].contentString = "Extra content"
      communicationInstance.rules.push(
        statusRule,
        inlineCTAssignmentRule,
        inlineDataAssignmentRule,
        linkCTAssignmentRule,
        linkUrlAssignmentRule,
        stringAssignmentRule
      );
      exportInstance(communicationInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should log a warning when a pre-loaded element in a sliced array is accessed with a numeric index', () => {
      const caretRule = new CaretValueRule('code');
      caretRule.caretPath = 'slicing.discriminator.path';
      caretRule.value = 'type';
      const dTypeRule = new CaretValueRule('code');
      dTypeRule.caretPath = 'slicing.discriminator.type';
      dTypeRule.value = new FshCode('value');
      const rulesRule = new CaretValueRule('code');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('open');
      const containsRule = new ContainsRule('code');
      containsRule.items.push({ name: 'boo' });
      const cardRule = new CardRule('code[boo]');
      cardRule.min = 1;
      cardRule.max = '1';
      const codeRule = new AssignmentRule('code[boo]');
      codeRule.value = new FshCode('1-8', 'http://loinc.org/', 'Acyclovir [Susceptibility]');
      // * code ^slicing.discriminator[0].path = "type"
      // * code ^slicing.discriminator[0].type = #value
      // * code ^slicing.rules = #open
      // * code contains boo 1..1
      // * code[boo] = http://loinc.org#1-8 "Acyclovir [Susceptibility]"
      questionnaire.rules.push(caretRule, dTypeRule, rulesRule, containsRule, cardRule, codeRule);
      const linkIdRule = new AssignmentRule('item[0].linkId');
      linkIdRule.value = 'bar';
      const typeRule = new AssignmentRule('item[0].type');
      typeRule.value = new FshCode('group');
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      const codeAssignmentRule = new AssignmentRule('code[0]');
      codeAssignmentRule.value = new FshCode('otherCode', 'http://loinc.org/', 'OtherDisplay');
      // * item[0].linkId = "bar"
      // * item[0].type = #group
      // * status = #active
      // * code[0] = http://loinc.org#otherCode "OtherDisplay"
      const questionnaireInstance = new Instance('Test');
      questionnaireInstance.instanceOf = 'TestQuestionnaire';
      questionnaireInstance.rules.push(statusRule, linkIdRule, typeRule, codeAssignmentRule);
      exportInstance(questionnaireInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toBe(
        'Sliced element Questionnaire.code is being accessed via numeric index. Use slice names in rule paths when possible.'
      );
    });

    it('should log a warning when the child of a pre-loaded element in a sliced array is accessed with a numeric index', () => {
      const caretRule = new CaretValueRule('item');
      caretRule.caretPath = 'slicing.discriminator.path';
      caretRule.value = 'type';
      const dTypeRule = new CaretValueRule('item');
      dTypeRule.caretPath = 'slicing.discriminator.type';
      dTypeRule.value = new FshCode('value');
      const rulesRule = new CaretValueRule('item');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('open');
      const containsRule = new ContainsRule('item');
      containsRule.items.push({ name: 'boo' });
      const cardRule = new CardRule('item[boo]');
      cardRule.min = 1;
      cardRule.max = '1';
      const textCardRule = new CardRule('item[boo].text');
      textCardRule.min = 1;
      textCardRule.max = '1';
      const textAssignmentRule = new AssignmentRule('item[boo].text');
      textAssignmentRule.value = 'boo!';
      // * item ^slicing.discriminator[0].path = "type"
      // * item ^slicing.discriminator[0].type = #value
      // * item ^slicing.rules = #open
      // * item contains boo 1..1
      // * item[boo].text 1..1
      // * item[boo].text = "boo!"
      questionnaire.rules.push(
        caretRule,
        dTypeRule,
        rulesRule,
        containsRule,
        cardRule,
        textCardRule,
        textAssignmentRule
      );
      const linkIdRule = new AssignmentRule('item[0].linkId');
      linkIdRule.value = 'bar';
      const typeRule = new AssignmentRule('item[0].type');
      typeRule.value = new FshCode('group');
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      // * item[0].linkId = "bar"
      // * item[0].type = #group
      // * status = #active
      const questionnaireInstance = new Instance('Test');
      questionnaireInstance.instanceOf = 'TestQuestionnaire';
      questionnaireInstance.rules.push(statusRule, linkIdRule, typeRule);
      exportInstance(questionnaireInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(2);
      expect(loggerSpy.getLastMessage('warn')).toBe(
        'Sliced element Questionnaire.item is being accessed via numeric index. Use slice names in rule paths when possible.'
      );
    });

    it('should log a warning when any element in a closed sliced array is accessed with a numeric index', () => {
      const caretRule = new CaretValueRule('item');
      caretRule.caretPath = 'slicing.discriminator.path';
      caretRule.value = 'type';
      const dTypeRule = new CaretValueRule('item');
      dTypeRule.caretPath = 'slicing.discriminator.type';
      dTypeRule.value = new FshCode('value');
      const rulesRule = new CaretValueRule('item');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('closed');
      const containsRule = new ContainsRule('item');
      containsRule.items.push({ name: 'boo' });
      const cardRule = new CardRule('item[boo]');
      cardRule.min = 0;
      cardRule.max = '1';
      // * item ^slicing.discriminator[0].path = "type"
      // * item ^slicing.discriminator[0].type = #value
      // * item ^slicing.rules = #closed
      // * item contains boo 0..1
      questionnaire.rules.push(caretRule, dTypeRule, rulesRule, containsRule, cardRule);
      const textAssignmentRule = new AssignmentRule('item[boo].text');
      textAssignmentRule.value = 'boo!';
      const linkIdRule = new AssignmentRule('item[0].linkId');
      linkIdRule.value = 'bar';
      const typeRule = new AssignmentRule('item[0].type');
      typeRule.value = new FshCode('group');
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      // * item[0].linkId = "bar"
      // * item[0].type = #group
      // * status = #active
      const questionnaireInstance = new Instance('Test');
      questionnaireInstance.instanceOf = 'TestQuestionnaire';
      questionnaireInstance.rules.push(textAssignmentRule, statusRule, typeRule, linkIdRule);
      exportInstance(questionnaireInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(2);
      expect(loggerSpy.getLastMessage('warn')).toBe(
        'Sliced element Questionnaire.item is being accessed via numeric index. Use slice names in rule paths when possible.'
      );
    });

    it('should log a warning when a choice element has its cardinality satisfied, but an ancestor of the choice element is a named slice that is referenced numerically', () => {
      // Making an assignment rule on a required element inside the named slice forces the slice to be created when setting implied properties
      // see https://github.com/FHIR/sushi/issues/1028
      const caretRule = new CaretValueRule('item');
      caretRule.caretPath = 'slicing.discriminator.path';
      caretRule.value = 'type';
      const dTypeRule = new CaretValueRule('item');
      dTypeRule.caretPath = 'slicing.discriminator.type';
      dTypeRule.value = new FshCode('value');
      const rulesRule = new CaretValueRule('item');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('open');
      const containsRule = new ContainsRule('item');
      containsRule.items.push({ name: 'boo' });
      const cardRule = new CardRule('item[boo]');
      cardRule.min = 1;
      cardRule.max = '1';
      const textCardRule = new CardRule('item[boo].text');
      textCardRule.min = 1;
      textCardRule.max = '1';
      const textAssignmentRule = new AssignmentRule('item[boo].text');
      textAssignmentRule.value = 'boo!';
      // * item ^slicing.discriminator[0].path = "type"
      // * item ^slicing.discriminator[0].type = #value
      // * item ^slicing.rules = #open
      // * item contains boo 1..1
      // * item[boo].text 1..1
      // * item[boo].text = "boo!"
      questionnaire.rules.push(
        caretRule,
        dTypeRule,
        rulesRule,
        containsRule,
        cardRule,
        textCardRule,
        textAssignmentRule
      );
      const answerRule = new AssignmentRule('item[0].answerOption[0].valueString');
      answerRule.value = 'foo';
      const linkIdRule = new AssignmentRule('item[0].linkId');
      linkIdRule.value = 'bar';
      const typeRule = new AssignmentRule('item[0].type');
      typeRule.value = new FshCode('group');
      const statusRule = new AssignmentRule('status');
      statusRule.value = new FshCode('active');
      // * item[0].answerOption[0].valueString = "foo"
      // * item[0].linkId = "bar"
      // * item[0].type = #group
      // * status = #active
      const questionnaireInstance = new Instance('Test');
      questionnaireInstance.instanceOf = 'TestQuestionnaire';
      questionnaireInstance.rules.push(answerRule, linkIdRule, typeRule, statusRule);
      exportInstance(questionnaireInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(4);
      expect(loggerSpy.getLastMessage('warn')).toBe(
        'Element Questionnaire.item:boo.answerOption.value[x] has its cardinality satisfied by a rule that does not include the slice name. Use slice names in rule paths when possible.'
      );
    });

    it('should not log a warning when a choice element with one type has its cardinality satisfied by a rule that includes the name of an ancestor slice', () => {
      // Profile: TestQuestionnaire
      // Parent: Questionnaire
      // * item ^slicing.discriminator[0].path = "type"
      // * item ^slicing.discriminator[0].type = #value
      // * item ^slicing.rules = #open
      // * item contains boo 0..1
      // * item[boo].answerOption.value[x] only string
      const slicingPath = new CaretValueRule('item');
      slicingPath.caretPath = 'slicing.discriminator.path';
      slicingPath.value = 'type';
      const slicingType = new CaretValueRule('item');
      slicingType.caretPath = 'slicing.discriminator.type';
      slicingType.value = new FshCode('value');
      const slicingRules = new CaretValueRule('item');
      slicingRules.caretPath = 'slicing.rules';
      slicingRules.value = new FshCode('open');
      const itemContains = new ContainsRule('item');
      itemContains.items.push({ name: 'boo' });
      const booCard = new CardRule('item[boo]');
      booCard.min = 0;
      booCard.max = '1';
      const booOnly = new OnlyRule('item[boo].answerOption.value[x]');
      booOnly.types = [{ type: 'string' }];
      questionnaire.rules.push(
        slicingPath,
        slicingType,
        slicingRules,
        itemContains,
        booCard,
        booOnly
      );
      // Instance: SurpriseQuestionnaire
      // InstanceOf: TestQuestionnaire
      // * status = #active
      // * item[0].answerOption[0].valueString = "regular"
      // * item[0].linkId = "regularLink"
      // * item[0].type = #group
      // * item[boo].answerOption[0].valueString = "boo!"
      // * item[boo].linkId = "booLink"
      // * item[boo].type = #group
      const questionnaireInstance = new Instance('SurpriseQuestionnaire');
      questionnaireInstance.instanceOf = 'TestQuestionnaire';
      const status = new AssignmentRule('status');
      status.value = new FshCode('active');
      const regularValue = new AssignmentRule('item[0].answerOption[0].valueString');
      regularValue.value = 'regular';
      const regularLink = new AssignmentRule('item[0].linkId');
      regularLink.value = 'regularLink';
      const regularType = new AssignmentRule('item[0].type');
      regularType.value = new FshCode('group');
      const surpriseValue = new AssignmentRule('item[boo].answerOption[0].valueString');
      surpriseValue.value = 'boo!';
      const surpriseLink = new AssignmentRule('item[boo].linkId');
      surpriseLink.value = 'booLink';
      const surpriseType = new AssignmentRule('item[boo].type');
      surpriseType.value = new FshCode('group');
      questionnaireInstance.rules.push(
        status,
        regularValue,
        regularLink,
        regularType,
        surpriseValue,
        surpriseLink,
        surpriseType
      );
      exportInstance(questionnaireInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
    });

    it('should not log an error when a reslice element fulfills a cardinality constraint', () => {
      // Profile: TestPatient
      // Parent: Patient
      // * identifier ^slicing.discriminator.type = #value
      // * identifier ^slicing.discriminator.path = "value"
      // * identifier ^slicing.rules = #open
      // * identifier contains ParentSlice 1..1
      // * identifier[ParentSlice] ^slicing.discriminator.type = #value
      // * identifier[ParentSlice] ^slicing.discriminator.path = "value"
      // * identifier[ParentSlice] ^slicing.rules = #open
      // * identifier[ParentSlice] contains ChildSlice 1..1
      const identifierSlicing = new CaretValueRule('identifier');
      identifierSlicing.caretPath = 'slicing.discriminator.path';
      identifierSlicing.value = 'value';
      const slicingType = new CaretValueRule('identifier');
      slicingType.caretPath = 'slicing.discriminator.type';
      slicingType.value = new FshCode('value');
      const slicingRules = new CaretValueRule('identifier');
      slicingRules.caretPath = 'slicing.rules';
      slicingRules.value = new FshCode('open');
      const identifierContains = new ContainsRule('identifier');
      identifierContains.items.push({ name: 'ParentSlice' });
      const parentCard = new CardRule('identifier[ParentSlice]');
      parentCard.min = 1;
      parentCard.max = '1';
      const parentSlicing = new CaretValueRule('identifier[ParentSlice]');
      parentSlicing.caretPath = 'slicing.discriminator.path';
      parentSlicing.value = 'value';
      const parentSlicingType = new CaretValueRule('identifier[ParentSlice]');
      parentSlicingType.caretPath = 'slicing.discriminator.type';
      parentSlicingType.value = new FshCode('value');
      const parentSlicingRules = new CaretValueRule('identifier[ParentSlice]');
      parentSlicingRules.caretPath = 'slicing.rules';
      parentSlicingRules.value = new FshCode('open');
      const parentContains = new ContainsRule('identifier[ParentSlice]');
      parentContains.items.push({ name: 'ChildSlice' });
      const childCard = new CardRule('identifier[ParentSlice][ChildSlice]');
      childCard.min = 1;
      childCard.max = '1';
      patient.rules.push(
        identifierSlicing,
        slicingRules,
        slicingType,
        identifierContains,
        parentCard,
        parentSlicing,
        parentSlicingType,
        parentSlicingRules,
        parentContains,
        childCard
      );
      // Instance: PatientInstance
      // InstanceOf: TestPatient
      // * identifier[ParentSlice][ChildSlice] = SomeIdentifier
      const identifierAssignment = new AssignmentRule('identifier[ParentSlice][ChildSlice]');
      identifierAssignment.isInstance = true;
      identifierAssignment.value = 'SomeIdentifier';
      patientInstance.rules.push(identifierAssignment);
      // Instance: SomeIdentifier
      // InstanceOf: Identifier
      // * value = "Something"
      const someIdentifier = new Instance('SomeIdentifier');
      someIdentifier.instanceOf = 'Identifier';
      const valueAssignment = new AssignmentRule('value');
      valueAssignment.value = 'Something';
      someIdentifier.rules.push(valueAssignment);
      doc.instances.set(someIdentifier.name, someIdentifier);

      exportInstance(patientInstance);
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should create the correct number of required elements on a resliced element', () => {
      // Profile: BreadObservation
      // Parent: Observation
      // * component ^slicing.discriminator.type = #pattern
      // * component ^slicing.discriminator.path = "value"
      // * component ^slicing.rules = #open
      // * component contains Bread 0..*
      // * component[Bread].code = http://loinc.org#48018-6
      // * component[Bread] ^slicing.discriminator.type = #pattern
      // * component[Bread] ^slicing.discriminator.path = "$this"
      // * component[Bread] ^slicing.rules = #open
      // * component[Bread] contains Rye 1..1 and Wheat 1..1
      // * component[Bread][Rye].valueString 1..1
      // * component[Bread][Rye].valueString = "Rye"
      // * component[Bread][Wheat].valueString 1..1
      // * component[Bread][Wheat].valueString = "Wheat"
      const breadObservation = new Profile('BreadObservation');
      breadObservation.parent = 'Observation';
      const componentSlicingType = new CaretValueRule('component');
      componentSlicingType.caretPath = 'slicing.discriminator.type';
      componentSlicingType.value = new FshCode('pattern');
      const componentSlicingPath = new CaretValueRule('component');
      componentSlicingPath.caretPath = 'slicing.discriminator.path';
      componentSlicingPath.value = 'value';
      const componentSlicingRules = new CaretValueRule('component');
      componentSlicingRules.caretPath = 'slicing.rules';
      componentSlicingRules.value = new FshCode('open');
      const componentContains = new ContainsRule('component');
      componentContains.items = [{ name: 'Bread' }];
      const breadCard = new CardRule('component[Bread]');
      breadCard.min = 0;
      breadCard.max = '*';
      const breadCode = new AssignmentRule('component[Bread].code');
      breadCode.value = new FshCode('48018-6', 'http://loinc.org');
      const breadSlicingType = new CaretValueRule('component[Bread]');
      breadSlicingType.caretPath = 'slicing.discriminator.type';
      breadSlicingType.value = new FshCode('pattern');
      const breadSlicingPath = new CaretValueRule('component[Bread]');
      breadSlicingPath.caretPath = 'slicing.discriminator.path';
      breadSlicingPath.value = '$this';
      const breadSlicingRules = new CaretValueRule('component[Bread]');
      breadSlicingRules.caretPath = 'slicing.rules';
      breadSlicingRules.value = new FshCode('open');
      const breadContains = new ContainsRule('component[Bread]');
      breadContains.items = [{ name: 'Rye' }, { name: 'Wheat' }];
      const ryeCard = new CardRule('component[Bread][Rye]');
      ryeCard.min = 1;
      ryeCard.max = '1';
      const wheatCard = new CardRule('component[Bread][Wheat]');
      wheatCard.min = 1;
      wheatCard.max = '1';
      const ryeValueCard = new CardRule('component[Bread][Rye].valueString');
      ryeValueCard.min = 1;
      ryeValueCard.max = '1';
      const ryeValueString = new AssignmentRule('component[Bread][Rye].valueString');
      ryeValueString.value = 'Rye';
      const wheatValueCard = new CardRule('component[Bread][Wheat].valueString');
      wheatValueCard.min = 1;
      wheatValueCard.max = '1';
      const wheatValueString = new AssignmentRule('component[Bread][Wheat].valueString');
      wheatValueString.value = 'Wheat';
      breadObservation.rules.push(
        componentSlicingType,
        componentSlicingPath,
        componentSlicingRules,
        componentContains,
        breadCard,
        breadCode,
        breadSlicingType,
        breadSlicingPath,
        breadSlicingRules,
        breadContains,
        ryeCard,
        wheatCard,
        ryeValueCard,
        ryeValueString,
        wheatValueCard,
        wheatValueString
      );
      doc.profiles.set(breadObservation.name, breadObservation);

      // Instance: BreadInstance
      // InstanceOf: BreadObservation
      // * status = #final
      // * code = #bread
      const breadInstance = new Instance('BreadInstance');
      breadInstance.instanceOf = 'BreadObservation';
      const instanceStatus = new AssignmentRule('status');
      instanceStatus.value = new FshCode('final');
      const instanceCode = new AssignmentRule('code');
      instanceCode.value = new FshCode('bread');
      breadInstance.rules.push(instanceStatus, instanceCode);
      doc.instances.set(breadInstance.name, breadInstance);

      const result = exportInstance(breadInstance);
      expect(result.component).toHaveLength(2);
      expect(result.component[0]).toEqual({
        code: {
          coding: [
            {
              code: '48018-6',
              system: 'http://loinc.org'
            }
          ]
        },
        valueString: 'Rye'
      });
      expect(result.component[1]).toEqual({
        code: {
          coding: [
            {
              code: '48018-6',
              system: 'http://loinc.org'
            }
          ]
        },
        valueString: 'Wheat'
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should create the correct number of required elements on a resliced element when required slices are greater than required reslices', () => {
      // Profile: BreadObservation
      // Parent: Observation
      // * component ^slicing.discriminator.type = #pattern
      // * component ^slicing.discriminator.path = "value"
      // * component ^slicing.rules = #open
      // * component contains Bread 5..*
      // * component[Bread].code = http://loinc.org#48018-6
      // * component[Bread] ^slicing.discriminator.type = #pattern
      // * component[Bread] ^slicing.discriminator.path = "$this"
      // * component[Bread] ^slicing.rules = #open
      // * component[Bread] contains Rye 1..1 and Wheat 1..1
      // * component[Bread][Rye].valueString 1..1
      // * component[Bread][Rye].valueString = "Rye"
      // * component[Bread][Wheat].valueString 1..1
      // * component[Bread][Wheat].valueString = "Wheat"
      const breadObservation = new Profile('BreadObservation');
      breadObservation.parent = 'Observation';
      const componentSlicingType = new CaretValueRule('component');
      componentSlicingType.caretPath = 'slicing.discriminator.type';
      componentSlicingType.value = new FshCode('pattern');
      const componentSlicingPath = new CaretValueRule('component');
      componentSlicingPath.caretPath = 'slicing.discriminator.path';
      componentSlicingPath.value = 'value';
      const componentSlicingRules = new CaretValueRule('component');
      componentSlicingRules.caretPath = 'slicing.rules';
      componentSlicingRules.value = new FshCode('open');
      const componentContains = new ContainsRule('component');
      componentContains.items = [{ name: 'Bread' }];
      const breadCard = new CardRule('component[Bread]');
      breadCard.min = 5; // min is greater than the total min of required reslices
      breadCard.max = '*';
      const breadCode = new AssignmentRule('component[Bread].code');
      breadCode.value = new FshCode('48018-6', 'http://loinc.org');
      const breadSlicingType = new CaretValueRule('component[Bread]');
      breadSlicingType.caretPath = 'slicing.discriminator.type';
      breadSlicingType.value = new FshCode('pattern');
      const breadSlicingPath = new CaretValueRule('component[Bread]');
      breadSlicingPath.caretPath = 'slicing.discriminator.path';
      breadSlicingPath.value = '$this';
      const breadSlicingRules = new CaretValueRule('component[Bread]');
      breadSlicingRules.caretPath = 'slicing.rules';
      breadSlicingRules.value = new FshCode('open');
      const breadContains = new ContainsRule('component[Bread]');
      breadContains.items = [{ name: 'Rye' }, { name: 'Wheat' }];
      const ryeCard = new CardRule('component[Bread][Rye]');
      ryeCard.min = 1;
      ryeCard.max = '1';
      const wheatCard = new CardRule('component[Bread][Wheat]');
      wheatCard.min = 1;
      wheatCard.max = '1';
      const ryeValueCard = new CardRule('component[Bread][Rye].valueString');
      ryeValueCard.min = 1;
      ryeValueCard.max = '1';
      const ryeValueString = new AssignmentRule('component[Bread][Rye].valueString');
      ryeValueString.value = 'Rye';
      const wheatValueCard = new CardRule('component[Bread][Wheat].valueString');
      wheatValueCard.min = 1;
      wheatValueCard.max = '1';
      const wheatValueString = new AssignmentRule('component[Bread][Wheat].valueString');
      wheatValueString.value = 'Wheat';
      breadObservation.rules.push(
        componentSlicingType,
        componentSlicingPath,
        componentSlicingRules,
        componentContains,
        breadCard,
        breadCode,
        breadSlicingType,
        breadSlicingPath,
        breadSlicingRules,
        breadContains,
        ryeCard,
        wheatCard,
        ryeValueCard,
        ryeValueString,
        wheatValueCard,
        wheatValueString
      );
      doc.profiles.set(breadObservation.name, breadObservation);

      // Instance: BreadInstance
      // InstanceOf: BreadObservation
      // * status = #final
      // * code = #bread
      const breadInstance = new Instance('BreadInstance');
      breadInstance.instanceOf = 'BreadObservation';
      const instanceStatus = new AssignmentRule('status');
      instanceStatus.value = new FshCode('final');
      const instanceCode = new AssignmentRule('code');
      instanceCode.value = new FshCode('bread');
      breadInstance.rules.push(instanceStatus, instanceCode);
      doc.instances.set(breadInstance.name, breadInstance);

      const result = exportInstance(breadInstance);
      expect(result.component).toHaveLength(5);
      const expectedBreadSlice = {
        code: {
          coding: [
            {
              code: '48018-6',
              system: 'http://loinc.org'
            }
          ]
        }
      };
      expect(result.component[0]).toEqual(expectedBreadSlice);
      expect(result.component[1]).toEqual(expectedBreadSlice);
      expect(result.component[2]).toEqual(expectedBreadSlice);
      expect(result.component[3]).toEqual({
        code: {
          coding: [
            {
              code: '48018-6',
              system: 'http://loinc.org'
            }
          ]
        },
        valueString: 'Rye'
      });
      expect(result.component[4]).toEqual({
        code: {
          coding: [
            {
              code: '48018-6',
              system: 'http://loinc.org'
            }
          ]
        },
        valueString: 'Wheat'
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should create the correct number of required elements on a resliced element when required elements are greater than required slices and reslices', () => {
      // Profile: BreadObservation
      // Parent: Observation
      // * component 4..*
      // * component ^slicing.discriminator.type = #pattern
      // * component ^slicing.discriminator.path = "value"
      // * component ^slicing.rules = #open
      // * component contains Bread 3..*
      // * component[Bread].code = http://loinc.org#48018-6
      // * component[Bread] ^slicing.discriminator.type = #pattern
      // * component[Bread] ^slicing.discriminator.path = "$this"
      // * component[Bread] ^slicing.rules = #open
      // * component[Bread] contains Rye 1..1 and Wheat 1..1
      // * component[Bread][Rye].valueString 1..1
      // * component[Bread][Rye].valueString = "Rye"
      // * component[Bread][Wheat].valueString 1..1
      // * component[Bread][Wheat].valueString = "Wheat"
      const breadObservation = new Profile('BreadObservation');
      breadObservation.parent = 'Observation';
      const componentCardRule = new CardRule('component');
      componentCardRule.min = 4;
      componentCardRule.max = '*';
      const componentSlicingType = new CaretValueRule('component');
      componentSlicingType.caretPath = 'slicing.discriminator.type';
      componentSlicingType.value = new FshCode('pattern');
      const componentSlicingPath = new CaretValueRule('component');
      componentSlicingPath.caretPath = 'slicing.discriminator.path';
      componentSlicingPath.value = 'value';
      const componentSlicingRules = new CaretValueRule('component');
      componentSlicingRules.caretPath = 'slicing.rules';
      componentSlicingRules.value = new FshCode('open');
      const componentContains = new ContainsRule('component');
      componentContains.items = [{ name: 'Bread' }];
      const breadCard = new CardRule('component[Bread]');
      breadCard.min = 3; // Bread slice min is less than component min and greater than number of required reslices
      breadCard.max = '*';
      const breadCode = new AssignmentRule('component[Bread].code');
      breadCode.value = new FshCode('48018-6', 'http://loinc.org');
      const breadSlicingType = new CaretValueRule('component[Bread]');
      breadSlicingType.caretPath = 'slicing.discriminator.type';
      breadSlicingType.value = new FshCode('pattern');
      const breadSlicingPath = new CaretValueRule('component[Bread]');
      breadSlicingPath.caretPath = 'slicing.discriminator.path';
      breadSlicingPath.value = '$this';
      const breadSlicingRules = new CaretValueRule('component[Bread]');
      breadSlicingRules.caretPath = 'slicing.rules';
      breadSlicingRules.value = new FshCode('open');
      const breadContains = new ContainsRule('component[Bread]');
      breadContains.items = [{ name: 'Rye' }, { name: 'Wheat' }];
      const ryeCard = new CardRule('component[Bread][Rye]');
      ryeCard.min = 1;
      ryeCard.max = '1';
      const wheatCard = new CardRule('component[Bread][Wheat]');
      wheatCard.min = 1;
      wheatCard.max = '1';
      const ryeValueCard = new CardRule('component[Bread][Rye].valueString');
      ryeValueCard.min = 1;
      ryeValueCard.max = '1';
      const ryeValueString = new AssignmentRule('component[Bread][Rye].valueString');
      ryeValueString.value = 'Rye';
      const wheatValueCard = new CardRule('component[Bread][Wheat].valueString');
      wheatValueCard.min = 1;
      wheatValueCard.max = '1';
      const wheatValueString = new AssignmentRule('component[Bread][Wheat].valueString');
      wheatValueString.value = 'Wheat';
      breadObservation.rules.push(
        componentCardRule,
        componentSlicingType,
        componentSlicingPath,
        componentSlicingRules,
        componentContains,
        breadCard,
        breadCode,
        breadSlicingType,
        breadSlicingPath,
        breadSlicingRules,
        breadContains,
        ryeCard,
        wheatCard,
        ryeValueCard,
        ryeValueString,
        wheatValueCard,
        wheatValueString
      );
      doc.profiles.set(breadObservation.name, breadObservation);

      // Instance: BreadInstance
      // InstanceOf: BreadObservation
      // * status = #final
      // * code = #bread
      // * component[3].code = #apple
      const breadInstance = new Instance('BreadInstance');
      breadInstance.instanceOf = 'BreadObservation';
      const instanceStatus = new AssignmentRule('status');
      instanceStatus.value = new FshCode('final');
      const instanceCode = new AssignmentRule('code');
      instanceCode.value = new FshCode('bread');
      const instanceComponent = new AssignmentRule('component[3].code');
      instanceComponent.value = new FshCode('apple');
      breadInstance.rules.push(instanceStatus, instanceCode, instanceComponent);
      doc.instances.set(breadInstance.name, breadInstance);

      const result = exportInstance(breadInstance);
      expect(result.component).toHaveLength(4);
      // Bread slice
      expect(result.component[0]).toEqual({
        code: {
          coding: [
            {
              code: '48018-6',
              system: 'http://loinc.org'
            }
          ]
        }
      });
      // Bread/Rye reslice
      expect(result.component[1]).toEqual({
        code: {
          coding: [
            {
              code: '48018-6',
              system: 'http://loinc.org'
            }
          ]
        },
        valueString: 'Rye'
      });
      // Bread/Wheat reslice
      expect(result.component[2]).toEqual({
        code: {
          coding: [
            {
              code: '48018-6',
              system: 'http://loinc.org'
            }
          ]
        },
        valueString: 'Wheat'
      });
      // New fixed value that is not a bread slice or reslice
      expect(result.component[3]).toEqual({
        code: {
          coding: [
            {
              code: 'apple'
            }
          ]
        }
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
    });

    it('should not assign a value which violates a closed child slicing', () => {
      // Profile: MyProfile
      // Parent: Observation
      // * category.coding ^slicing.discriminator.type = #value
      // * category.coding ^slicing.discriminator.path = "coding"
      // * category.coding ^slicing.rules = #closed
      // * category.coding contains slice1 0..1
      // * category.coding[slice1] = http://example.com#foo
      const profile = new Profile('MyProfile');
      profile.parent = 'Observation';
      const typeRule = new CaretValueRule('category.coding');
      typeRule.caretPath = 'slicing.discriminator[0].type';
      typeRule.value = new FshCode('pattern');
      const pathRule = new CaretValueRule('category.coding');
      pathRule.caretPath = 'slicing.discriminator[0].path';
      pathRule.value = 'code';
      const rulesRule = new CaretValueRule('category.coding');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('closed');
      const containsRule = new ContainsRule('category.coding');
      containsRule.items.push({ name: 'slice1' });
      const assignmentRule = new AssignmentRule('category.coding[slice1]');
      assignmentRule.value = new FshCode('foo', 'http://example.com');
      profile.rules.push(typeRule, pathRule, rulesRule, containsRule, assignmentRule);
      doc.profiles.set(profile.name, profile);

      // Instance: MyInstance
      // InstanceOf: MyProfile
      // * category[0] = http://not-example.org#bar
      const instance = new Instance('MyInstance');
      instance.instanceOf = 'MyProfile';
      const categoryRule = new AssignmentRule('category[0]');
      categoryRule.value = new FshCode('bar', 'http://not-example.com');
      instance.rules.push(categoryRule);
      doc.instances.set(instance.name, instance);

      sdExporter.export();
      const exported = exporter.export().instances;
      const exportedInstance = exported.find(i => i._instanceMeta.name === 'MyInstance');
      expect(exportedInstance.category).toBeUndefined();
      expect(loggerSpy.getAllMessages('error')).toContainEqual(
        'Cannot assign {"coding":[{"code":"bar","system":"http://not-example.com"}]} to this element since it conflicts with all values of the closed slicing.'
      );
    });

    it('should assign a value which does not violate all elements of a closed child slicing', () => {
      // Profile: MyProfile
      // Parent: Observation
      // * category.coding ^slicing.discriminator.type = #value
      // * category.coding ^slicing.discriminator.path = "coding"
      // * category.coding ^slicing.rules = #closed
      // * category.coding contains slice1 0..1 and slice2 0..1
      // * category.coding[slice1] = http://example.com#foo
      // * category.coding[slice2] = http://example.com#bar
      const profile = new Profile('MyProfile');
      profile.parent = 'Observation';
      const typeRule = new CaretValueRule('category.coding');
      typeRule.caretPath = 'slicing.discriminator[0].type';
      typeRule.value = new FshCode('pattern');
      const pathRule = new CaretValueRule('category.coding');
      pathRule.caretPath = 'slicing.discriminator[0].path';
      pathRule.value = 'code';
      const rulesRule = new CaretValueRule('category.coding');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('closed');
      const containsRule = new ContainsRule('category.coding');
      containsRule.items.push({ name: 'slice1' });
      containsRule.items.push({ name: 'slice2' });
      const assignmentRule = new AssignmentRule('category.coding[slice1]');
      assignmentRule.value = new FshCode('foo', 'http://example.com');
      const assignmentRule2 = new AssignmentRule('category.coding[slice2]');
      assignmentRule2.value = new FshCode('bar', 'http://example.com');
      profile.rules.push(
        typeRule,
        pathRule,
        rulesRule,
        containsRule,
        assignmentRule,
        assignmentRule2
      );
      doc.profiles.set(profile.name, profile);

      // Instance: MyInstance
      // InstanceOf: MyProfile
      // * category[0] = http://example#bar
      const instance = new Instance('MyInstance');
      instance.instanceOf = 'MyProfile';
      const categoryRule = new AssignmentRule('category[0]');
      categoryRule.value = new FshCode('bar', 'http://example.com');
      instance.rules.push(categoryRule);
      doc.instances.set(instance.name, instance);

      sdExporter.export();
      const exported = exporter.export().instances;
      const exportedInstance = exported.find(i => i._instanceMeta.name === 'MyInstance');
      expect(exportedInstance.category).toEqual([
        { coding: [{ code: 'bar', system: 'http://example.com' }] }
      ]);
      expect(loggerSpy.getAllMessages('error')).not.toContainEqual(
        'Cannot assign {"coding":[{"code":"bar","system":"http://not-example.com"}]} to this element since it conflicts with all values of the closed slicing.'
      );
    });

    it('should assign a value which violates an open child slicing', () => {
      // Profile: MyProfile
      // Parent: Observation
      // * category.coding ^slicing.discriminator.type = #value
      // * category.coding ^slicing.discriminator.path = "coding"
      // * category.coding ^slicing.rules = #open
      // * category.coding contains slice1 0..1
      // * category.coding[slice1] = http://example.com#foo
      const profile = new Profile('MyProfile');
      profile.parent = 'Observation';
      const typeRule = new CaretValueRule('category.coding');
      typeRule.caretPath = 'slicing.discriminator[0].type';
      typeRule.value = new FshCode('pattern');
      const pathRule = new CaretValueRule('category.coding');
      pathRule.caretPath = 'slicing.discriminator[0].path';
      pathRule.value = 'code';
      const rulesRule = new CaretValueRule('category.coding');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('open');
      const containsRule = new ContainsRule('category.coding');
      containsRule.items.push({ name: 'slice1' });
      const assignmentRule = new AssignmentRule('category.coding[slice1]');
      assignmentRule.value = new FshCode('foo', 'http://example.com');
      profile.rules.push(typeRule, pathRule, rulesRule, containsRule, assignmentRule);
      doc.profiles.set(profile.name, profile);

      // Instance: MyInstance
      // InstanceOf: MyProfile
      // * category[0] = http://not-example.org#bar
      const instance = new Instance('MyInstance');
      instance.instanceOf = 'MyProfile';
      const categoryRule = new AssignmentRule('category[0]');
      categoryRule.value = new FshCode('bar', 'http://not-example.com');
      instance.rules.push(categoryRule);
      doc.instances.set(instance.name, instance);

      sdExporter.export();
      const exported = exporter.export().instances;
      const exportedInstance = exported.find(i => i._instanceMeta.name === 'MyInstance');
      expect(exportedInstance.category).toEqual([
        { coding: [{ code: 'bar', system: 'http://not-example.com' }] }
      ]);
      expect(loggerSpy.getAllMessages('error')).not.toContainEqual(
        'Cannot assign {"coding":[{"code":"bar","system":"http://not-example.com"}]} to this element since it conflicts with all values of the closed slicing.'
      );
    });

    it('should overwrite optional slice values when a numeric index refers to a slice before the end of a path', () => {
      // Profile: MyTestPatient
      // Parent: Patient
      // * identifier ^slicing.discriminator.type = #pattern
      // * identifier ^slicing.discriminator.path = "system"
      // * identifier ^slicing.rules = #open
      // * identifier contains myid 0..1
      // * identifier[myid].system = "http://myexample.org/identifier/myid"
      const profile = new Profile('MyTestPatient');
      profile.parent = 'Patient';
      const typeRule = new CaretValueRule('identifier');
      typeRule.caretPath = 'slicing.discriminator[0].type';
      typeRule.value = new FshCode('pattern');
      const pathRule = new CaretValueRule('identifier');
      pathRule.caretPath = 'slicing.discriminator[0].path';
      pathRule.value = 'system';
      const rulesRule = new CaretValueRule('identifier');
      rulesRule.caretPath = 'slicing.rules';
      rulesRule.value = new FshCode('open');
      const containsRule = new ContainsRule('identifier');
      containsRule.items.push({ name: 'myid' });
      const assignmentRule = new AssignmentRule('identifier[myid].system');
      assignmentRule.value = 'http://myexample.org/identifier/myid';
      profile.rules.push(typeRule, pathRule, rulesRule, containsRule, assignmentRule);
      doc.profiles.set(profile.name, profile);

      // Instance: MyTestPatientExample
      // InstanceOf: MyTestPatient
      // Usage: #example
      // * identifier[myid].value = "123456"
      // * identifier[0].system = "http://example.org/mrn"
      // * identifier[0].value = "abc"
      // * identifier[1].system = "http://anotherexample.org/mrn"
      // * identifier[1].value = "123"
      const instance = new Instance('MyTestPatientExample');
      instance.instanceOf = 'MyTestPatient';
      instance.usage = 'Example';
      const myidValue = new AssignmentRule('identifier[myid].value');
      myidValue.value = '123456';
      const firstSystem = new AssignmentRule('identifier[0].system');
      firstSystem.value = 'http://example.org/mrn';
      const firstValue = new AssignmentRule('identifier[0].value');
      firstValue.value = 'abc';
      const secondSystem = new AssignmentRule('identifier[1].system');
      secondSystem.value = 'http://anotherexample.org/mrn';
      const secondValue = new AssignmentRule('identifier[1].value');
      secondValue.value = '123';
      instance.rules.push(myidValue, firstSystem, firstValue, secondSystem, secondValue);
      doc.instances.set(instance.name, instance);

      sdExporter.export();
      const exported = exporter.export().instances;
      const exportedInstance = exported.find(i => i._instanceMeta.name === 'MyTestPatientExample');
      expect(exportedInstance.identifier).toEqual([
        { system: 'http://example.org/mrn', value: 'abc' },
        { system: 'http://anotherexample.org/mrn', value: '123' }
      ]);
    });

    it('should only export an instance once', () => {
      const bundleInstance = new Instance('MyBundle');
      bundleInstance.instanceOf = 'Bundle';
      const inlineRule = new AssignmentRule('entry[0].resource');
      inlineRule.value = 'MyBundledPatient';
      inlineRule.isInstance = true;
      bundleInstance.rules.push(inlineRule); // * entry[0].resource = MyBundledPatient
      doc.instances.set(bundleInstance.name, bundleInstance);

      const inlineInstance = new Instance('MyBundledPatient');
      inlineInstance.instanceOf = 'Patient';
      const assignedValRule = new AssignmentRule('active');
      assignedValRule.value = true;
      inlineInstance.rules.push(assignedValRule); // * active = true
      doc.instances.set(inlineInstance.name, inlineInstance);

      const exported = exporter.export().instances;
      const exportedBundle = exported.filter(i => i._instanceMeta.name === 'MyBundle');
      const exportedBundledPatient = exported.filter(
        i => i._instanceMeta.name === 'MyBundledPatient'
      );
      expect(exportedBundle).toHaveLength(1);
      expect(exportedBundledPatient).toHaveLength(1);
    });

    it('should only add optional children of list elements and the implied elements of those children to entries in the list that assign values on those children', () => {
      // * generalPractitioner only Reference(Practitioner | Organization)
      const onlyRule = new OnlyRule('generalPractitioner');
      onlyRule.types.push(
        {
          type: 'Practitioner',
          isReference: true
        },
        {
          type: 'Organization',
          isReference: true
        }
      );
      // * generalPractitioner.extension contains
      //   http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName named mothers-maiden-name 0..1
      const containsRule = new ContainsRule('generalPractitioner.extension');
      containsRule.items.push({
        name: 'mothers-maiden-name',
        type: 'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName'
      });
      const extensionCard = new CardRule('generalPractitioner.extension[mothers-maiden-name]');
      extensionCard.min = 0;
      extensionCard.max = '1';
      patient.rules.push(containsRule, extensionCard);

      // * generalPractitioner[0] = Reference(my-doctor)
      const gp = new AssignmentRule('generalPractitioner[0]');
      gp.value = new FshReference('my-doctor');
      // * generalPractitioner[1] = Reference(gp-org1)
      const gpOrg = new AssignmentRule('generalPractitioner[1]');
      gpOrg.value = new FshReference('gp-org1');
      // * generalPractitioner[1].extension[mothers-maiden-name].valueString = "Belnades"
      const directValue = new AssignmentRule(
        'generalPractitioner[1].extension[mothers-maiden-name].valueString'
      );
      directValue.value = 'Belnades';
      patientInstance.rules.push(gp, gpOrg, directValue);

      sdExporter.export();
      const result = exportInstance(patientInstance);
      expect(result.generalPractitioner.length).toBe(2);
      expect(result.generalPractitioner[0]).toEqual({
        reference: 'my-doctor'
      });
      expect(result.generalPractitioner[0].extension).toBeUndefined();
      expect(result.generalPractitioner[1]).toEqual({
        reference: 'gp-org1',
        extension: [
          {
            url: 'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName',
            valueString: 'Belnades'
          }
        ]
      });
    });

    it('should set optional extensions on array elements with 1..* card as assigned without implying additional optional extensions', () => {
      // * generalPractitioner only Reference(Practitioner | Organization)
      const onlyRule = new OnlyRule('generalPractitioner');
      onlyRule.types.push(
        {
          type: 'Practitioner',
          isReference: true
        },
        {
          type: 'Organization',
          isReference: true
        }
      );
      // * generalPractitioner 1..*
      const generalPractitionerCard = new CardRule(
        'generalPractitioner.extension[mothers-maiden-name]'
      );
      generalPractitionerCard.min = 0;
      generalPractitionerCard.max = '1';
      // * generalPractitioner.extension contains
      //   http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName named mothers-maiden-name 0..1
      const containsRule = new ContainsRule('generalPractitioner.extension');
      containsRule.items.push(
        {
          name: 'mothers-maiden-name',
          type: 'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName'
        },
        {
          name: 'fmm',
          type: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm'
        }
      );
      const extensionCard = new CardRule('generalPractitioner.extension[mothers-maiden-name]');
      extensionCard.min = 0;
      extensionCard.max = '1';
      const fmmCard = new CardRule('generalPractitioner.extension[fmm]');
      fmmCard.min = 0;
      fmmCard.max = '1';
      patient.rules.push(generalPractitionerCard, containsRule, extensionCard, fmmCard);

      // * generalPractitioner[0] = Reference(my-doctor)
      const gp = new AssignmentRule('generalPractitioner[0]');
      gp.value = new FshReference('my-doctor');
      // * generalPractitioner[0].extension[fmm].valueInteger = 10
      const fmm0value = new AssignmentRule('generalPractitioner[0].extension[fmm].valueInteger');
      fmm0value.value = 10;
      // * generalPractitioner[1] = Reference(gp-org1)
      const gpOrg = new AssignmentRule('generalPractitioner[1]');
      gpOrg.value = new FshReference('gp-org1');
      // * generalPractitioner[1].extension[mothers-maiden-name].valueString = "Belnades"
      const directValue = new AssignmentRule(
        'generalPractitioner[1].extension[mothers-maiden-name].valueString'
      );
      directValue.value = 'Belnades';
      // * generalPractitioner[1].extension[fmm].valueInteger = 99
      const fmm1value = new AssignmentRule('generalPractitioner[1].extension[fmm].valueInteger');
      fmm1value.value = 99;
      patientInstance.rules.push(gp, fmm0value, gpOrg, directValue, fmm1value);

      sdExporter.export();
      const result = exportInstance(patientInstance);
      expect(result.generalPractitioner.length).toBe(2);
      expect(result.generalPractitioner[0]).toEqual({
        reference: 'my-doctor',
        extension: [
          {
            url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm',
            valueInteger: 10
          }
        ]
      });
      // expect(result.generalPractitioner[0].extension).toBeUndefined();
      expect(result.generalPractitioner[1]).toEqual({
        reference: 'gp-org1',
        extension: [
          {
            url: 'http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName',
            valueString: 'Belnades'
          },
          {
            url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-fmm',
            valueInteger: 99
          }
        ]
      });
    });

    it('should handle extensions on non-zero element of primitive arrays', () => {
      // * address.line.extension contains
      //     http://hl7.org/fhir/StructureDefinition/iso21090-ADXP-additionalLocator named locator 0..1
      const containsRule = new ContainsRule('address.line.extension');
      containsRule.items.push({
        name: 'locator',
        type: 'http://hl7.org/fhir/StructureDefinition/iso21090-ADXP-additionalLocator'
      });
      const extensionCard = new CardRule('address.line.extension[locator]');
      extensionCard.min = 0;
      extensionCard.max = '1';
      patient.rules.push(containsRule, extensionCard);

      // * address.line[1].extension[locator] = "3rd floor"
      const loc = new AssignmentRule('address.line[1].extension[locator].valueString');
      loc.value = '3rd Floor';
      patientInstance.rules.push(loc);

      // In-memory result should be correct
      const result = exportInstance(patientInstance);
      expect(result.address).toHaveLength(1);
      expect(result.address[0].line).toEqual([null, null]);
      expect(result.address[0]._line).toHaveLength(2);
      expect(result.address[0]._line[0]).toBeNull();
      expect(result.address[0]._line[1].extension).toEqual([
        {
          url: 'http://hl7.org/fhir/StructureDefinition/iso21090-ADXP-additionalLocator',
          valueString: '3rd Floor'
        }
      ]);

      // JSON representation should be correct
      const json = result.toJSON();
      expect(json.address).toHaveLength(1);
      expect(json.address[0].line).toEqual([null, null]);
      expect(json.address[0]._line).toHaveLength(2);
      expect(json.address[0]._line[0]).toBeNull();
      expect(json.address[0]._line[1].extension).toEqual([
        {
          url: 'http://hl7.org/fhir/StructureDefinition/iso21090-ADXP-additionalLocator',
          valueString: '3rd Floor'
        }
      ]);
    });

    it('should keep additional values assigned directly on a sibling path before assigning a value with Reference()', () => {
      const observationInstance = new Instance('MyObs');
      observationInstance.instanceOf = 'Observation';
      const identifierValueRule = new AssignmentRule('subject.identifier.value');
      identifierValueRule.value = 'foo';
      observationInstance.rules.push(identifierValueRule); // * subject.identifier.value = "foo"
      const referenceRule = new AssignmentRule('subject');
      referenceRule.value = new FshReference('Bar'); // Patient
      observationInstance.rules.push(referenceRule); // * subject = Reference(Bar)
      doc.instances.set(observationInstance.name, observationInstance);

      const result = exportInstance(observationInstance);
      expect(result.subject.reference).toEqual('Patient/Bar');
      expect(result.subject.identifier).toEqual({ value: 'foo' });
    });

    it('should keep additional values assigned directly on a sibling but prefer later values when assigning a value with Reference()', () => {
      const observationInstance = new Instance('MyObs');
      observationInstance.instanceOf = 'Observation';
      const firstReferenceRule = new AssignmentRule('subject.reference');
      firstReferenceRule.value = 'Patient/TooEarly';
      observationInstance.rules.push(firstReferenceRule); // * subject.identifier.value = "foo"
      const secondReferenceRule = new AssignmentRule('subject');
      secondReferenceRule.value = new FshReference('Bar'); // Patient
      observationInstance.rules.push(secondReferenceRule); // * subject = Reference(Bar)
      doc.instances.set(observationInstance.name, observationInstance);

      const result = exportInstance(observationInstance);
      expect(result.subject).toEqual({ reference: 'Patient/Bar' }); // The reference that is set later in the FSH is kept
    });

    it('should not allow path rules to be used to define a specific order of items in an array in classic slicing mode', () => {
      const labObservation = new Profile('LabObservation');
      labObservation.parent = 'Observation';

      // * category ^slicing.discriminator.type = #pattern
      // * category ^slicing.discriminator.path = "$this"
      // * category ^slicing.rules = #open
      // * category contains lab 1..1
      // * category[lab] = http://terminology.hl7.org/CodeSystem/observation-category#laboratory
      const discriminatorType = new CaretValueRule('category');
      discriminatorType.caretPath = 'slicing.discriminator.type';
      discriminatorType.value = new FshCode('pattern');
      const discriminatorPath = new CaretValueRule('category');
      discriminatorPath.caretPath = 'slicing.discriminator.path';
      discriminatorPath.value = '$this';
      const slicingRules = new CaretValueRule('category');
      slicingRules.caretPath = 'slicing.rules';
      slicingRules.value = new FshCode('open');
      const labContains = new ContainsRule('category');
      labContains.items = [{ name: 'lab' }];
      const labCard = new CardRule('category[lab]');
      labCard.min = 1;
      labCard.max = '1';
      const labAssignment = new AssignmentRule('category[lab]');
      labAssignment.value = new FshCode(
        'laboratory',
        'http://terminology.hl7.org/CodeSystem/observation-category'
      );
      labObservation.rules.push(
        discriminatorType,
        discriminatorPath,
        slicingRules,
        labContains,
        labCard,
        labAssignment
      );
      doc.profiles.set(labObservation.name, labObservation);

      const labInstance = new Instance('LabActivityObservation');
      labInstance.instanceOf = 'LabObservation';

      // * category[lab]
      // * category[+] = http://terminology.hl7.org/CodeSystem/observation-category#activity "Activity"
      // * status = #final
      // * code = #wow

      const labPathRule = new PathRule('category[lab]');
      const activityAssignmentRule = new AssignmentRule('category[+]');
      activityAssignmentRule.value = new FshCode(
        'activity',
        'http://terminology.hl7.org/CodeSystem/observation-category',
        'Activity'
      );
      const statusAssignmentRule = new AssignmentRule('status');
      statusAssignmentRule.value = new FshCode('final');
      const codeAssignmentRule = new AssignmentRule('code');
      codeAssignmentRule.value = new FshCode('wow');
      labInstance.rules.push(
        labPathRule,
        activityAssignmentRule,
        statusAssignmentRule,
        codeAssignmentRule
      );

      const exported = exportInstance(labInstance);
      // In classic slicing mode, soft index [+] activity slice overwrites the laboratory slice
      expect(exported.category).toHaveLength(1);
      expect(exported.category[0]).toEqual({
        coding: [
          {
            code: 'activity',
            system: 'http://terminology.hl7.org/CodeSystem/observation-category',
            display: 'Activity'
          }
        ]
      });
      expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
      expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /sliced element Observation.category is being accessed via numeric index/i
      );
    });

    it('should add assigned values of optional elements when a path rule is used', () => {
      // Profile: OptionalProfile
      // Parent: Observation
      // * dataAbsentReason = #unknown
      const optionalProfile = new Profile('OptionalProfile');
      optionalProfile.parent = 'Observation';
      const dataAbsentReasonAssignmentRule = new AssignmentRule('dataAbsentReason');
      dataAbsentReasonAssignmentRule.value = new FshCode('unknown');
      optionalProfile.rules.push(dataAbsentReasonAssignmentRule);
      doc.profiles.set(optionalProfile.name, optionalProfile);

      // Instance: NoPathRule
      // InstanceOf: OptionalProfile
      // * code = #test-code
      // * status = #final
      const noPathRuleInstance = new Instance('NoPathRule');
      noPathRuleInstance.instanceOf = 'OptionalProfile';
      const codeAssignmentRule = new AssignmentRule('code');
      codeAssignmentRule.value = new FshCode('test-code');
      const statusAssignmentRule = new AssignmentRule('status');
      statusAssignmentRule.value = new FshCode('final');
      noPathRuleInstance.rules.push(codeAssignmentRule, statusAssignmentRule);

      // Instance: WithPathRule
      // InstanceOf: OptionalProfile
      // * code = #test-code
      // * status = #final
      // * dataAbsentReason
      const withPathRuleInstance = new Instance('WithPathRule');
      withPathRuleInstance.instanceOf = 'OptionalProfile';
      const dataAbsentReasonPathRule = new PathRule('dataAbsentReason');
      withPathRuleInstance.rules.push(
        codeAssignmentRule,
        statusAssignmentRule,
        dataAbsentReasonPathRule
      );

      const exportedNoPathRule = exportInstance(noPathRuleInstance);
      const exportedPathRule = exportInstance(withPathRuleInstance);

      expect(exportedNoPathRule.dataAbsentReason).toBeUndefined();
      expect(exportedPathRule.dataAbsentReason).toEqual({ coding: [{ code: 'unknown' }] });
    });

    it('should add assigned values of required children of optional element when a path rule is used', () => {
      // Profile: OptionalProfile
      // Parent: Observation
      // * identifier.use 1..1
      // * identifier.use = #official
      // * identifier.system 1..1
      // * identifier.system = "http://example.org/my-real-identifiers"
      // NOTE - identifier is 0..*
      const optionalProfile = new Profile('OptionalProfile');
      optionalProfile.parent = 'Observation';
      const identifierUseCardRule = new CardRule('identifier.use');
      identifierUseCardRule.min = 1;
      identifierUseCardRule.max = '1';
      const identifierUseAssignmentRule = new AssignmentRule('identifier.use');
      identifierUseAssignmentRule.value = new FshCode('official');
      const identifierSystemCardRule = new CardRule('identifier.system');
      identifierSystemCardRule.min = 1;
      identifierSystemCardRule.max = '1';
      const identifierSystemAssignmentRule = new AssignmentRule('identifier.system');
      identifierSystemAssignmentRule.value = 'http://example.org/my-real-identifiers';
      optionalProfile.rules.push(
        identifierUseCardRule,
        identifierUseAssignmentRule,
        identifierSystemCardRule,
        identifierSystemAssignmentRule
      );
      doc.profiles.set(optionalProfile.name, optionalProfile);

      // Instance: NoPathRule
      // InstanceOf: OptionalProfile
      // * code = #test-code
      // * status = #final
      const noPathRuleInstance = new Instance('NoPathRule');
      noPathRuleInstance.instanceOf = 'OptionalProfile';
      const codeAssignmentRule = new AssignmentRule('code');
      codeAssignmentRule.value = new FshCode('test-code');
      const statusAssignmentRule = new AssignmentRule('status');
      statusAssignmentRule.value = new FshCode('final');
      noPathRuleInstance.rules.push(codeAssignmentRule, statusAssignmentRule);

      // Instance: WithPathRule
      // InstanceOf: OptionalProfile
      // * code = #test-code
      // * status = #final
      // * identifier
      const withPathRuleInstance = new Instance('WithPathRule');
      withPathRuleInstance.instanceOf = 'OptionalProfile';
      const identifierPathRule = new PathRule('identifier');
      withPathRuleInstance.rules.push(codeAssignmentRule, statusAssignmentRule, identifierPathRule);

      const exportedNoPathRule = exportInstance(noPathRuleInstance);
      const exportedPathRule = exportInstance(withPathRuleInstance);

      expect(exportedNoPathRule.identifier).toBeUndefined();
      expect(exportedPathRule.identifier).toEqual([
        { use: 'official', system: 'http://example.org/my-real-identifiers' }
      ]);
    });

    it('should not overwrite fixed values when a path rule is used later', () => {
      // Instance: ExampleObs
      // InstanceOf: Observation
      // * valueCodeableConcept = http://foo.com#bar "Foo System Bar Code"
      // * valueCodeableConcept
      //   * text = "Important concept about Bar"
      const observation = new Instance('ExampleObs');
      observation.instanceOf = 'Observation';
      const assignmentRule = new AssignmentRule('valueCodeableConcept');
      assignmentRule.value = new FshCode('bar', 'http://foo.com', 'Foo System Bar Code');
      const pathRule = new PathRule('valueCodeableConcept');
      const assignmentAfterPathRule = new AssignmentRule('valueCodeableConcept.text');
      assignmentAfterPathRule.value = 'Important concept about Bar';
      observation.rules.push(assignmentRule, pathRule, assignmentAfterPathRule);

      const exportedInstance = exportInstance(observation);
      expect(exportedInstance.valueCodeableConcept).toEqual({
        text: 'Important concept about Bar',
        coding: [
          {
            code: 'bar',
            system: 'http://foo.com',
            display: 'Foo System Bar Code'
          }
        ]
      });
    });

    describe('#TimeTravelingResources', () => {
      it('should export a R5 ActorDefinition in a R4 IG', () => {
        // Instance: AD1
        // InstanceOf: ActorDefinition
        // Usage: #definition
        // * status = #active
        // * type = #server
        const ad1 = new Instance('AD1');
        ad1.instanceOf = 'ActorDefinition';
        ad1.usage = 'Definition';
        const statusRule = new AssignmentRule('status');
        statusRule.value = new FshCode('active');
        const typeRule = new AssignmentRule('type');
        typeRule.value = new FshCode('server');
        ad1.rules.push(statusRule, typeRule);

        const exportedInstance = exportInstance(ad1);
        expect(exportedInstance).toEqual({
          _instanceMeta: {
            instanceOfUrl: 'http://hl7.org/fhir/StructureDefinition/ActorDefinition',
            name: 'AD1',
            sdKind: 'resource',
            sdType: 'ActorDefinition',
            usage: 'Definition'
          },
          id: 'AD1',
          resourceType: 'ActorDefinition',
          url: 'http://hl7.org/fhir/us/minimal/ActorDefinition/AD1',
          status: 'active',
          type: 'server'
        });
        expect(loggerSpy.getAllLogs('warn')).toBeEmpty();
        expect(loggerSpy.getAllLogs('error')).toBeEmpty();
      });

      it('should export a R5 Requirements in a R4 IG', () => {
        // Instance: RQ1
        // InstanceOf: Requirements
        // Usage: #definition
        // * status = #active
        const rq1 = new Instance('RQ1');
        rq1.instanceOf = 'Requirements';
        rq1.usage = 'Definition';
        const statusRule = new AssignmentRule('status');
        statusRule.value = new FshCode('active');
        rq1.rules.push(statusRule);

        const exportedInstance = exportInstance(rq1);
        expect(exportedInstance).toEqual({
          _instanceMeta: {
            instanceOfUrl: 'http://hl7.org/fhir/StructureDefinition/Requirements',
            name: 'RQ1',
            sdKind: 'resource',
            sdType: 'Requirements',
            usage: 'Definition'
          },
          id: 'RQ1',
          resourceType: 'Requirements',
          url: 'http://hl7.org/fhir/us/minimal/Requirements/RQ1',
          status: 'active'
        });
        expect(loggerSpy.getAllLogs('warn')).toBeEmpty();
        expect(loggerSpy.getAllLogs('error')).toBeEmpty();
      });

      it('should export a R5 SubscriptionTopic in a R4 IG', () => {
        // Instance: ST1
        // InstanceOf: SubscriptionTopic
        // Usage: #definition
        // * status = #active
        const rq1 = new Instance('ST1');
        rq1.instanceOf = 'SubscriptionTopic';
        rq1.usage = 'Definition';
        const statusRule = new AssignmentRule('status');
        statusRule.value = new FshCode('active');
        rq1.rules.push(statusRule);

        const exportedInstance = exportInstance(rq1);
        expect(exportedInstance).toEqual({
          _instanceMeta: {
            instanceOfUrl: 'http://hl7.org/fhir/StructureDefinition/SubscriptionTopic',
            name: 'ST1',
            sdKind: 'resource',
            sdType: 'SubscriptionTopic',
            usage: 'Definition'
          },
          id: 'ST1',
          resourceType: 'SubscriptionTopic',
          url: 'http://hl7.org/fhir/us/minimal/SubscriptionTopic/ST1',
          status: 'active'
        });
        expect(loggerSpy.getAllLogs('warn')).toBeEmpty();
        expect(loggerSpy.getAllLogs('error')).toBeEmpty();
      });

      it('should export a R5 TestPlan w/ a CodeableReference in a R4 IG', () => {
        // Instance: TP1
        // InstanceOf: TestPlan
        // Usage: #definition
        // * status = #active
        // * testCase.assertion.object.concept = http://example.org/cs#devreq
        // * testCase.assertion.object.reference = Reference(MyDeviceRequest)
        const tp1 = new Instance('TP1');
        tp1.instanceOf = 'TestPlan';
        tp1.usage = 'Definition';
        const statusRule = new AssignmentRule('status');
        statusRule.value = new FshCode('active');
        const assertionConceptRule = new AssignmentRule('testCase.assertion.object.concept');
        assertionConceptRule.value = new FshCode('devreq', 'http://example.org/cs');
        const assertionRefRule = new AssignmentRule('testCase.assertion.object.reference');
        assertionRefRule.value = new FshReference('DeviceRequest/123');
        tp1.rules.push(statusRule, assertionConceptRule, assertionRefRule);

        const exportedInstance = exportInstance(tp1);
        expect(exportedInstance).toEqual({
          _instanceMeta: {
            instanceOfUrl: 'http://hl7.org/fhir/StructureDefinition/TestPlan',
            name: 'TP1',
            sdKind: 'resource',
            sdType: 'TestPlan',
            usage: 'Definition'
          },
          id: 'TP1',
          resourceType: 'TestPlan',
          url: 'http://hl7.org/fhir/us/minimal/TestPlan/TP1',
          status: 'active',
          testCase: [
            {
              assertion: [
                {
                  object: [
                    {
                      concept: {
                        coding: [
                          {
                            system: 'http://example.org/cs',
                            code: 'devreq'
                          }
                        ]
                      },
                      reference: {
                        reference: 'DeviceRequest/123'
                      }
                    }
                  ]
                }
              ]
            }
          ]
        });
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
        expect(loggerSpy.getAllLogs('error')).toBeEmpty();
      });

      it('should NOT export a R5 NutritionProduct in a R4 IG', () => {
        // Instance: NP1
        // InstanceOf: NutritionProduct
        // Usage: #definition
        // * status = #active
        const np1 = new Instance('NP1');
        np1.instanceOf = 'NutritionProduct';
        np1.usage = 'Definition';
        const statusRule = new AssignmentRule('status');
        statusRule.value = new FshCode('active');
        np1.rules.push(statusRule);

        expect(() => exportInstance(np1)).toThrow('InstanceOf NutritionProduct not found for NP1');
      });
    });

    describe('#Logical Models', () => {
      let carLogical: Logical;
      let carProfile: Profile;
      let carInstance: Instance;
      let carProfileInstance: Instance;

      beforeEach(() => {
        loggerSpy.reset();
        carLogical = new Logical('Car');
        doc.logicals.set(carLogical.name, carLogical);
        carProfile = new Profile('CarProfile');
        carProfile.parent = 'Car';
        doc.profiles.set(carProfile.name, carProfile);
        carInstance = new Instance('CarInstance');
        carInstance.instanceOf = 'Car';
        doc.instances.set(carInstance.name, carInstance);
        carProfileInstance = new Instance('CarProfileInstance');
        carProfileInstance.instanceOf = 'CarProfile';
        doc.instances.set(carProfileInstance.name, carProfileInstance);
      });

      afterEach(() => {
        // None of the test expect warnings or errors. All should be clean.
        expect(loggerSpy.getAllLogs('warn')).toHaveLength(0);
        expect(loggerSpy.getAllLogs('error')).toHaveLength(0);
      });

      // Setting resourceType

      it('should set resourceType to the logical type we are making an instance of', () => {
        const exported = exportInstance(carInstance);
        expect(exported.resourceType).toBe(
          'http://hl7.org/fhir/us/minimal/StructureDefinition/Car'
        );
      });

      it('should set resourceType to the logical type for the profile of a logical we are making an instance of', () => {
        const exported = exportInstance(carProfileInstance);
        expect(exported.resourceType).toBe(
          'http://hl7.org/fhir/us/minimal/StructureDefinition/Car'
        );
      });

      // Setting meta.profile

      it('should not set meta.profile when we are making an instance of a logical', () => {
        const exported = exportInstance(carInstance);
        expect(exported.meta).toBeUndefined();
      });

      it('should not set meta.profile when we are making an instance of a logical even when it has meta', () => {
        const metaRule = new AddElementRule('meta');
        metaRule.min = 0;
        metaRule.max = '1';
        metaRule.types = [{ type: 'Meta' }];
        carLogical.rules.push(metaRule);
        const exported = exportInstance(carInstance);
        expect(exported.meta).toBeUndefined();
      });

      it('should not set meta.profile when we are making an instance of a profile of logical that has no meta', () => {
        const exported = exportInstance(carProfileInstance);
        expect(exported.meta).toBeUndefined();
      });

      it('should set meta.profile to the defining profile URL we are making an instance of logical (for profile of logical that has meta)', () => {
        const metaRule = new AddElementRule('meta');
        metaRule.min = 0;
        metaRule.max = '1';
        metaRule.types = [{ type: 'Meta' }];
        carLogical.rules.push(metaRule);
        const exported = exportInstance(carProfileInstance);
        expect(exported.meta).toEqual({
          profile: ['http://hl7.org/fhir/us/minimal/StructureDefinition/CarProfile']
        });
      });

      it('should not set meta.profile when we are making an instance of a profile of a logical with >1 meta', () => {
        const metaRule = new AddElementRule('meta');
        metaRule.min = 0;
        metaRule.max = '*';
        metaRule.types = [{ type: 'Meta' }];
        carLogical.rules.push(metaRule);
        const exported = exportInstance(carProfileInstance);
        expect(exported.meta).toBeUndefined();
      });

      it('should not set meta.profile when we are making an instance of a profile that constrains >1 meta to 1 meta', () => {
        const metaRule = new AddElementRule('meta');
        metaRule.min = 0;
        metaRule.max = '*';
        metaRule.types = [{ type: 'Meta' }];
        carLogical.rules.push(metaRule);
        const cardRule = new CardRule('meta');
        cardRule.max = '1';
        carProfile.rules.push(cardRule);
        const exported = exportInstance(carProfileInstance);
        expect(exported.meta).toBeUndefined();
      });

      // Setting id

      it('should not set id for logicals without id element', () => {
        const exported = exportInstance(carInstance);
        expect(exported.id).toBeUndefined();
      });

      it('should set id to instance name for logicals with inherited id element', () => {
        // Change carLogical parent to Element, which has an id
        carLogical.parent = 'Element';
        const exported = exportInstance(carInstance);
        expect(exported.id).toBe('CarInstance');
      });

      it('should set id to instance name for logicals with new id element', () => {
        const idRule = new AddElementRule('id');
        idRule.min = 0;
        idRule.max = '1';
        idRule.types = [{ type: 'id' }];
        carLogical.rules.push(idRule);
        const exported = exportInstance(carInstance);
        expect(exported.id).toBe('CarInstance');
      });

      it('should not set id for logical with >1 id element', () => {
        const idRule = new AddElementRule('id');
        idRule.min = 0;
        idRule.max = '*';
        idRule.types = [{ type: 'id' }];
        carLogical.rules.push(idRule);
        const exported = exportInstance(carInstance);
        expect(exported.id).toBeUndefined();
      });

      it('should not set id for logical with profile constraining >1 id to 1 id', () => {
        const idRule = new AddElementRule('id');
        idRule.min = 0;
        idRule.max = '*';
        idRule.types = [{ type: 'id' }];
        carLogical.rules.push(idRule);
        const cardRule = new CardRule('id');
        cardRule.max = '1';
        carProfile.rules.push(cardRule);
        const exported = exportInstance(carProfileInstance);
        expect(exported.id).toBeUndefined();
      });

      // Assignment rules

      it('should export simple assignment rules for a logical model', () => {
        // Add make and model to Car
        const makeRule = new AddElementRule('make');
        makeRule.min = 1;
        makeRule.max = '1';
        makeRule.types = [{ type: 'code' }];
        const modelRule = new AddElementRule('model');
        modelRule.min = 0;
        modelRule.max = '1';
        modelRule.types = [{ type: 'string' }];
        carLogical.rules.push(makeRule, modelRule);

        // Set the make and model on the instance
        const makeValueRule = new AssignmentRule('make');
        makeValueRule.value = new FshCode('Subaru');
        const modelValueRule = new AssignmentRule('model');
        modelValueRule.value = 'Legacy';
        carInstance.rules.push(makeValueRule, modelValueRule);

        const exported = exportInstance(carInstance);
        expect(exported.toJSON()).toEqual({
          resourceType: 'http://hl7.org/fhir/us/minimal/StructureDefinition/Car',
          make: 'Subaru',
          model: 'Legacy'
        });
      });

      it('should export fixed values and assignment rules for a profile of a logical model', () => {
        // Add make and model to Car
        const makeRule = new AddElementRule('make');
        makeRule.min = 1;
        makeRule.max = '1';
        makeRule.types = [{ type: 'code' }];
        const modelRule = new AddElementRule('model');
        modelRule.min = 0;
        modelRule.max = '1';
        modelRule.types = [{ type: 'string' }];
        carLogical.rules.push(makeRule, modelRule);

        // Add fixed value to CarProfile
        const jeepRule = new AssignmentRule('make');
        jeepRule.value = new FshCode('Jeep');
        carProfile.rules.push(jeepRule);

        // Set the model on the instance of the profile
        const modelValueRule = new AssignmentRule('model');
        modelValueRule.value = 'Wrangler';
        carProfileInstance.rules.push(modelValueRule);

        const exported = exportInstance(carProfileInstance);
        expect(exported.toJSON()).toEqual({
          resourceType: 'http://hl7.org/fhir/us/minimal/StructureDefinition/Car',
          make: 'Jeep',
          model: 'Wrangler'
        });
      });
    });

    describe('#Additional Resources', () => {
      // Resource: AdditionalRecord
      // * ^extension[0].url = "http://hl7.org/fhir/tools/StructureDefinition/additional-resource"
      // * ^extension[0].valueBoolean = true
      // * title 0..1 string "Title"
      let additionalRecord: Resource;
      let additionalMarker: CaretValueRule;
      let recordInstance: Instance;

      beforeEach(() => {
        additionalRecord = new Resource('AdditionalRecord');
        const markerUrl = new CaretValueRule('');
        markerUrl.caretPath = 'extension[0].url';
        markerUrl.value = 'http://hl7.org/fhir/tools/StructureDefinition/additional-resource';
        additionalMarker = new CaretValueRule('');
        additionalMarker.caretPath = 'extension[0].valueBoolean';
        additionalMarker.value = true;
        const titleElement = new AddElementRule('title');
        titleElement.min = 0;
        titleElement.max = '1';
        titleElement.types = [{ type: 'string' }];
        titleElement.short = 'Title';
        additionalRecord.rules.push(markerUrl, additionalMarker, titleElement);
        doc.resources.set(additionalRecord.name, additionalRecord);

        // Instance: RecordInstance
        // InstanceOf: AdditionalRecord
        // * title = "A record"
        recordInstance = new Instance('RecordInstance');
        recordInstance.instanceOf = 'AdditionalRecord';
        const titleRule = new AssignmentRule('title');
        titleRule.value = 'A record';
        recordInstance.rules.push(titleRule);
        doc.instances.set(recordInstance.name, recordInstance);
      });

      it('should set resourceDefinition to the versioned url of an additional resource', () => {
        const exported = exportInstance(recordInstance);
        expect(exported.toJSON()).toEqual({
          resourceType: 'AdditionalRecord',
          resourceDefinition:
            'http://hl7.org/fhir/us/minimal/StructureDefinition/AdditionalRecord|1.0.0',
          id: 'RecordInstance',
          title: 'A record'
        });
        // resourceDefinition directly follows resourceType, as in the FHIR JSON format
        expect(Object.keys(exported.toJSON())).toEqual([
          'resourceType',
          'resourceDefinition',
          'id',
          'title'
        ]);
        expect(loggerSpy.getAllLogs('error')).toHaveLength(0);
      });

      it('should set resourceDefinition to the additional resource for an instance of its profile', () => {
        // Profile: RecordProfile
        // Parent: AdditionalRecord
        // * ^version = "2.0.0"
        // * title 1..1
        const recordProfile = new Profile('RecordProfile');
        recordProfile.parent = 'AdditionalRecord';
        const profileVersion = new CaretValueRule('');
        profileVersion.caretPath = 'version';
        profileVersion.value = '2.0.0';
        const titleCard = new CardRule('title');
        titleCard.min = 1;
        titleCard.max = '1';
        recordProfile.rules.push(profileVersion, titleCard);
        doc.profiles.set(recordProfile.name, recordProfile);
        recordInstance.instanceOf = 'RecordProfile';

        const exported = exportInstance(recordInstance);
        expect(exported.resourceType).toBe('AdditionalRecord');
        expect(exported.resourceDefinition).toBe(
          'http://hl7.org/fhir/us/minimal/StructureDefinition/AdditionalRecord|1.0.0'
        );
        expect(exported.meta.profile).toEqual([
          'http://hl7.org/fhir/us/minimal/StructureDefinition/RecordProfile'
        ]);
        expect(loggerSpy.getAllLogs('error')).toHaveLength(0);
      });

      it('should set resourceDefinition to the version that the additional resource declares', () => {
        // * ^version = "0.9.0"
        const recordVersion = new CaretValueRule('');
        recordVersion.caretPath = 'version';
        recordVersion.value = '0.9.0';
        additionalRecord.rules.push(recordVersion);

        const exported = exportInstance(recordInstance);
        expect(exported.resourceDefinition).toBe(
          'http://hl7.org/fhir/us/minimal/StructureDefinition/AdditionalRecord|0.9.0'
        );
      });

      it('should set resourceDefinition to the url alone when no version is known', () => {
        const unversionedConfig = cloneDeep(minimalConfig);
        delete unversionedConfig.version;
        tank = new FSHTank([doc], unversionedConfig);
        pkg = new Package(tank.config);
        fisher = new TestFisher(tank, defs, pkg);
        sdExporter = new StructureDefinitionExporter(tank, pkg, fisher);
        exporter = new InstanceExporter(tank, pkg, fisher);
        sdExporter.export();

        const exported = exporter.exportInstance(recordInstance);
        expect(exported.resourceDefinition).toBe(
          'http://hl7.org/fhir/us/minimal/StructureDefinition/AdditionalRecord'
        );
      });

      it('should set resourceDefinition on an inline instance of an additional resource', () => {
        // Instance: InlineRecord
        // InstanceOf: AdditionalRecord
        // Usage: #inline
        recordInstance.usage = 'Inline';
        // Instance: RecordBundle
        // InstanceOf: Bundle
        // * type = #collection
        // * entry[0].resource = RecordInstance
        const bundle = new Instance('RecordBundle');
        bundle.instanceOf = 'Bundle';
        const typeRule = new AssignmentRule('type');
        typeRule.value = new FshCode('collection');
        const entryRule = new AssignmentRule('entry[0].resource');
        entryRule.value = 'RecordInstance';
        entryRule.isInstance = true;
        bundle.rules.push(typeRule, entryRule);
        doc.instances.set(bundle.name, bundle);

        const exported = exportInstance(bundle);
        const entryResource = JSON.parse(JSON.stringify(exported.toJSON())).entry[0].resource;
        // whether the inline instance gets an id depends on instanceOptions.setId, which this test does not set
        expect(entryResource).toMatchObject({
          resourceType: 'AdditionalRecord',
          resourceDefinition:
            'http://hl7.org/fhir/us/minimal/StructureDefinition/AdditionalRecord|1.0.0',
          title: 'A record'
        });
        expect(Object.keys(entryResource).slice(0, 2)).toEqual([
          'resourceType',
          'resourceDefinition'
        ]);
        expect(loggerSpy.getAllLogs('error')).toHaveLength(0);
      });

      it('should not set resourceDefinition when the additional-resource extension is false', () => {
        additionalMarker.value = false;
        const exported = exportInstance(recordInstance);
        expect(exported.resourceType).toBe('AdditionalRecord');
        expect(exported.resourceDefinition).toBeUndefined();
      });

      it('should not set resourceDefinition for a resource defined in the core specification', () => {
        const patient = new Instance('PlainPatient');
        patient.instanceOf = 'Patient';
        doc.instances.set(patient.name, patient);
        const exported = exportInstance(patient);
        expect(exported.resourceType).toBe('Patient');
        expect(exported.resourceDefinition).toBeUndefined();
        expect(Object.keys(exported.toJSON())).toEqual(['resourceType', 'id']);
      });
    });

    describe('#Inline Instances', () => {
      beforeEach(() => {
        const inlinePatient = new Instance('MyInlinePatient');
        inlinePatient.instanceOf = 'Patient';
        inlinePatient.usage = 'Inline';
        const patientId = new AssignmentRule('id');
        patientId.value = 'MyInlinePatient';
        const assignedValRule = new AssignmentRule('active');
        assignedValRule.value = true;
        inlinePatient.rules.push(patientId, assignedValRule);
        // * active = true
        doc.instances.set(inlinePatient.name, inlinePatient);

        const inlineObservation = new Instance('MyInlineObservation');
        inlineObservation.instanceOf = 'Observation';
        inlineObservation.usage = 'Inline';
        const observationId = new AssignmentRule('id');
        observationId.value = 'MyInlineObservation';
        const observationValueRule = new AssignmentRule('valueString');
        observationValueRule.value = 'Some Observation';
        inlineObservation.rules.push(observationId, observationValueRule);
        // * valueString = "Some Observation"
        doc.instances.set(inlineObservation.name, inlineObservation);

        const inlineOrganization = new Instance('MyInlineOrganization');
        inlineOrganization.instanceOf = 'Organization';
        inlineOrganization.usage = 'Inline';
        const organizationId = new AssignmentRule('id');
        organizationId.value = 'MyInlineOrganization';
        const organizationName = new AssignmentRule('name');
        organizationName.value = 'Everyone';
        inlineOrganization.rules.push(organizationId, organizationName);
        // * name = "Everyone"
        doc.instances.set(inlineOrganization.name, inlineOrganization);

        const slicingType = new CaretValueRule('entry');
        slicingType.caretPath = 'slicing.discriminator.type';
        slicingType.value = new FshCode('value');
        const slicingPath = new CaretValueRule('entry');
        slicingPath.caretPath = 'slicing.discriminator.path';
        slicingPath.value = 'code';
        const slicingRules = new CaretValueRule('entry');
        slicingRules.caretPath = 'slicing.rules';
        slicingRules.value = new FshCode('open');
        const containsRule = new ContainsRule('entry');
        containsRule.items = [{ name: 'PatientsOnly' }];
        const cardRule = new CardRule('entry[PatientsOnly]');
        cardRule.min = 0;
        cardRule.max = '1';
        const typeRule = new OnlyRule('entry[PatientsOnly].resource');
        typeRule.types = [{ type: 'Patient' }];

        const choiceContainsRule = new ContainsRule('entry');
        choiceContainsRule.items = [{ name: 'PatientOrOrganization' }];
        const choiceCardRule = new CardRule('entry[PatientOrOrganization]');
        choiceCardRule.min = 0;
        choiceCardRule.max = '1';
        const choiceTypeRule = new OnlyRule('entry[PatientOrOrganization].resource');
        choiceTypeRule.types = [{ type: 'Patient' }, { type: 'Organization' }];
        // * entry ^slicing.discriminator.type = #value
        // * entry ^slicing.discriminator.path = "code"
        // * entry ^slicing.rules = #open
        // * entry contains Patient 0..1
        // * entry[PatientsOnly].resource only Patient
        // * entry contains PatientOrOrganization 0..1
        // * entry[PatientOrOrganization] only Patient or Organization
        bundle.rules.push(
          slicingType,
          slicingPath,
          slicingRules,
          containsRule,
          cardRule,
          typeRule,
          choiceContainsRule,
          choiceCardRule,
          choiceTypeRule
        );
      });

      it('should assign an inline resource to an instance', () => {
        const inlineRule = new AssignmentRule('contained[0]');
        inlineRule.value = 'MyInlinePatient';
        inlineRule.isInstance = true;
        patientInstance.rules.push(inlineRule); // * contained[0] = MyInlinePatient

        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([
          { resourceType: 'Patient', id: 'MyInlinePatient', active: true }
        ]);
      });

      it('should assign multiple inline resources to an instance', () => {
        const inlineRule = new AssignmentRule('contained[0]');
        inlineRule.value = 'MyInlinePatient';
        inlineRule.isInstance = true;
        patientInstance.rules.push(inlineRule); // * contained[0] = MyInlinePatient

        const inlineRule2 = new AssignmentRule('contained[1]');
        inlineRule2.value = 'MyInlineObservation';
        inlineRule2.isInstance = true;
        patientInstance.rules.push(inlineRule2); // * contained[1] = MyInlineObservation

        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([
          { resourceType: 'Patient', id: 'MyInlinePatient', active: true },
          {
            resourceType: 'Observation',
            id: 'MyInlineObservation',
            valueString: 'Some Observation'
          }
        ]);
      });

      it('should assign other resources to an instance', () => {
        const containedRule1 = new AssignmentRule('contained[0]');
        containedRule1.value = 'allergyintolerance-clinical';
        containedRule1.isInstance = true;
        patientInstance.rules.push(containedRule1); // * contained[0] = allergyintolerance-clinical

        const containedRule2 = new AssignmentRule('contained[1]');
        containedRule2.value = 'w3c-provenance-activity-type';
        containedRule2.isInstance = true;
        patientInstance.rules.push(containedRule2); // * contained[1] = w3c-provenance-activity-type

        const exported = exportInstance(patientInstance);
        expect(exported.contained[0].id).toBe('allergyintolerance-clinical');
        expect(exported.contained[0].resourceType).toBe('ValueSet');
        expect(exported.contained[1].id).toBe('w3c-provenance-activity-type');
        expect(exported.contained[1].resourceType).toBe('CodeSystem');
      });

      it('should assign an inline resource to an instance element with a specific type', () => {
        const bundleValRule = new AssignmentRule('entry[PatientsOnly].resource');
        bundleValRule.value = 'MyInlinePatient';
        bundleValRule.isInstance = true;
        // * entry[PatientsOnly].resource = MyInlinePatient
        bundleInstance.rules.push(bundleValRule);

        const exported = exportInstance(bundleInstance);
        expect(exported.entry[0]).toEqual({
          resource: { resourceType: 'Patient', id: 'MyInlinePatient', active: true }
        });
      });

      it('should assign an inline resource to an instance element with a choice type', () => {
        const bundleValRule = new AssignmentRule('entry[PatientOrOrganization].resource');
        bundleValRule.value = 'MyInlinePatient';
        bundleValRule.isInstance = true;
        // * entry[PatientOrOrganization].resource = MyInlinePatient
        bundleInstance.rules.push(bundleValRule);

        const exported = exportInstance(bundleInstance);
        expect(exported.entry[0].resource).toEqual({
          resourceType: 'Patient',
          id: 'MyInlinePatient',
          active: true
        });
      });

      it('should assign an inline resource that is not the first type to an instance element with a choice type', () => {
        const bundleValRule = new AssignmentRule('entry[PatientOrOrganization].resource');
        bundleValRule.value = 'MyInlineOrganization';
        bundleValRule.isInstance = true;
        // * entry[PatientOrOrganization].resource = MyInlineOrganization
        bundleInstance.rules.push(bundleValRule);

        const exported = exportInstance(bundleInstance);
        expect(exported.entry[0].resource).toEqual({
          resourceType: 'Organization',
          id: 'MyInlineOrganization',
          name: 'Everyone'
        });
      });

      it('should assign an inline resource to an instance when the resource is not a profile and uses meta', () => {
        // This test reflects a real-world bug reported on Zulip:
        // https://chat.fhir.org/#narrow/stream/215610-shorthand/topic/example.20FSH.20Bundle.20transaction.20with.20Create.20entries
        const inlineInstance = new Instance('ExampleInlinePatient');
        inlineInstance.instanceOf = 'Patient';
        // * meta.security = http://terminology.hl7.org/CodeSystem/v3-ActReason#HTEST
        const assignedValRule = new AssignmentRule('meta.security');
        assignedValRule.value = new FshCode(
          'HTEST',
          'http://terminology.hl7.org/CodeSystem/v3-ActReason'
        );
        inlineInstance.rules.push(assignedValRule);
        doc.instances.set(inlineInstance.name, inlineInstance);

        // * contained[0] = ExampleInlinePatient
        const inlineRule = new AssignmentRule('contained[0]');
        inlineRule.value = 'ExampleInlinePatient';
        inlineRule.isInstance = true;
        patientInstance.rules.push(inlineRule);

        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([
          {
            resourceType: 'Patient',
            id: 'ExampleInlinePatient',
            meta: {
              security: [
                {
                  code: 'HTEST',
                  system: 'http://terminology.hl7.org/CodeSystem/v3-ActReason'
                }
              ]
            }
          }
        ]);
      });

      it('should log an error when assigning an inline resource to an invalid choice', () => {
        const bundleValRule = new AssignmentRule('entry[PatientOrOrganization].resource')
          .withFile('BadChoice.fsh')
          .withLocation([1, 2, 3, 4]);
        bundleValRule.value = 'MyInlineObservation';
        bundleValRule.isInstance = true;
        // * entry[PatientOrOrganization].resource = MyInlineObservation
        bundleInstance.rules.push(bundleValRule);

        const exported = exportInstance(bundleInstance);
        expect(exported.entry).toBeUndefined();
        expect(
          loggerSpy
            .getAllMessages('error')
            .some(e =>
              e.match(
                /Cannot assign Observation value: MyInlineObservation. Value does not match element type: Patient, Organization/
              )
            )
        ).toBeTruthy();
      });

      it('should log an error when assigning an inline resource that does not exist to an instance', () => {
        const inlineRule = new AssignmentRule('contained[0]')
          .withFile('FakeInstance.fsh')
          .withLocation([1, 2, 3, 4]);
        inlineRule.value = 'MyFakePatient';
        inlineRule.isInstance = true;
        patientInstance.rules.push(inlineRule); // * contained[0] = MyFakePatient

        const exported = exportInstance(patientInstance);
        expect(exported.contained).toBeUndefined();
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /Cannot find definition for Instance: MyFakePatient. Skipping rule.*File: FakeInstance.fsh.*Line: 1 - 3\D*/s
        );
      });

      it('should override an assigned inline resource on an instance', () => {
        const inlineRule = new AssignmentRule('contained[0]');
        inlineRule.value = 'MyInlinePatient';
        inlineRule.isInstance = true;
        const overrideRule = new AssignmentRule('contained[0].birthDate');
        overrideRule.value = '2000-02-24';
        // * contained[0] = MyInlinePatient
        // * contained[0].birthDate = 2000-02-24
        patientInstance.rules.push(inlineRule, overrideRule);
        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([
          { resourceType: 'Patient', id: 'MyInlinePatient', active: true, birthDate: '2000-02-24' }
        ]);
      });

      it('should override an assigned via resourceType inline resource on an instance', () => {
        const inlineRule = new AssignmentRule('contained[0].resourceType');
        inlineRule.value = 'Patient';
        const overrideRule = new AssignmentRule('contained[0].birthDate');
        overrideRule.value = '2000-02-24';
        // * contained[0].resourceType = "Patient"
        // * contained[0].birthDate = 2000-02-24
        patientInstance.rules.push(inlineRule, overrideRule);
        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([{ resourceType: 'Patient', birthDate: '2000-02-24' }]);
      });

      it('should override an assigned inline resource on an instance with paths that mix usage of [0] indexing', () => {
        const inlineRule = new AssignmentRule('contained[00]'); // [00] index used
        inlineRule.value = 'MyInlinePatient';
        inlineRule.isInstance = true;
        const overrideRule = new AssignmentRule('contained.birthDate'); // no [0] index used
        overrideRule.value = '2000-02-24';
        // * contained[0] = MyInlinePatient
        // * contained.birthDate = 2000-02-24
        patientInstance.rules.push(inlineRule, overrideRule);
        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([
          { resourceType: 'Patient', id: 'MyInlinePatient', active: true, birthDate: '2000-02-24' }
        ]);
      });

      it('should override an assigned via resourceType inline resource on an instance with paths that mix usage of [0] indexing', () => {
        const inlineRule = new AssignmentRule('contained[0].resourceType'); // [0] index used
        inlineRule.value = 'Patient';
        const overrideRule = new AssignmentRule('contained.birthDate'); // no [0] index used
        overrideRule.value = '2000-02-24';
        // * contained.birthDate = 2000-02-24
        // * contained[0].resourceType = "Patient"
        patientInstance.rules.push(overrideRule, inlineRule);
        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([{ resourceType: 'Patient', birthDate: '2000-02-24' }]);
      });

      it('should override a nested assigned inline resource on an instance', () => {
        const bundleRule = new AssignmentRule('contained[0].resourceType');
        bundleRule.value = 'Bundle';
        const patientRule = new AssignmentRule('contained[0].entry[0].resource');
        patientRule.value = 'MyInlinePatient';
        patientRule.isInstance = true;
        const birthDateRule = new AssignmentRule('contained[0].entry[0].resource.birthDate');
        birthDateRule.value = '2000-02-24';
        // * contained[0].resourceType = "Bundle"
        // * contained[0].entry[0].resource = MyInlinePatient
        // * contained[0].entry[0].resource.birthDate = "2000-02-24"
        patientInstance.rules.push(bundleRule, patientRule, birthDateRule);
        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([
          {
            resourceType: 'Bundle',
            entry: [
              {
                resource: {
                  resourceType: 'Patient',
                  id: 'MyInlinePatient',
                  active: true,
                  birthDate: '2000-02-24'
                }
              }
            ]
          }
        ]);
      });

      it('should override an inline profile on an instance', () => {
        const inlineBundle = new Instance('MyBundle');
        inlineBundle.instanceOf = 'TestBundle';
        doc.instances.set(inlineBundle.name, inlineBundle);

        const bundleRule = new AssignmentRule('contained[0]');
        bundleRule.value = 'MyBundle';
        bundleRule.isInstance = true;
        const birthDateRule = new AssignmentRule(
          'contained[0].entry[PatientsOnly].resource.birthDate'
        );
        birthDateRule.value = '2000-02-24';
        // contained[0] = MyBundle
        // contained[0].entry[PatientsOnly].resource.birthDate = "2000-02-24"
        patientInstance.rules.push(bundleRule, birthDateRule);
        const exported = exportInstance(patientInstance);
        expect(exported.contained).toEqual([
          {
            id: 'MyBundle',
            meta: { profile: ['http://hl7.org/fhir/us/minimal/StructureDefinition/TestBundle'] },
            resourceType: 'Bundle',
            entry: [
              {
                resource: {
                  birthDate: '2000-02-24'
                }
              }
            ]
          }
        ]);
      });

      it('should assign an inline instance of a type to an instance', () => {
        const inlineCodeable = new Instance('MyCodeable');
        inlineCodeable.instanceOf = 'CodeableConcept';
        inlineCodeable.usage = 'Inline';
        doc.instances.set(inlineCodeable.name, inlineCodeable);
        const codingRule = new AssignmentRule('coding');
        codingRule.value = new FshCode('foo', 'http://bar.com');
        // * coding = http://bar.com#foo
        inlineCodeable.rules.push(codingRule);

        const inlineRule = new AssignmentRule('maritalStatus');
        inlineRule.value = 'MyCodeable';
        inlineRule.isInstance = true;
        // * maritalStatus = MyCodeable
        patientInstance.rules.push(inlineRule);
        const exported = exportInstance(patientInstance);
        expect(exported.maritalStatus).toEqual({
          coding: [
            {
              system: 'http://bar.com',
              code: 'foo'
            }
          ]
        });
      });

      it('should assign an inline instance of a specialization of a type to an instance', () => {
        const inlineAge = new Instance('MyAge');
        inlineAge.instanceOf = 'Age';
        inlineAge.usage = 'Inline';
        doc.instances.set(inlineAge.name, inlineAge);
        const ageRule = new AssignmentRule('value');
        ageRule.value = 42;
        // * value = 42
        inlineAge.rules.push(ageRule);

        const inlineRule = new AssignmentRule('valueQuantity');
        inlineRule.value = 'MyAge';
        inlineRule.isInstance = true;
        // * valueQuantity = MyAge
        respRateInstance.rules.push(inlineRule);
        const exported = exportInstance(respRateInstance);
        expect(exported.valueQuantity.value).toBe(42);
      });

      it('should not overwrite the value property when assigning a Quantity object', () => {
        const exObservation = new Profile('ExObservation');
        exObservation.parent = 'Observation';
        doc.profiles.set(exObservation.name, exObservation);

        const onlyRule = new OnlyRule('value[x]');
        onlyRule.types = [{ type: 'Quantity' }];
        exObservation.rules.push(onlyRule);

        // * valueQuantity.value = 17
        const valueSettingRule = new AssignmentRule('valueQuantity.value');
        valueSettingRule.value = 17;
        valueSettingRule.isInstance = false;
        valueSettingRule.exactly = false;

        // * valueQuantity = UCUM#/min
        const codeSettingRule = new AssignmentRule('valueQuantity');
        codeSettingRule.value = new FshCode('mg', 'http://unitsofmeasure.org', 'mg');
        codeSettingRule.isInstance = false;
        codeSettingRule.exactly = false;

        const exInstance = new Instance('ExInstance');
        exInstance.instanceOf = 'ExObservation';
        exInstance.rules.push(valueSettingRule);
        exInstance.rules.push(codeSettingRule);

        const exported = exportInstance(exInstance);
        expect(exported.valueQuantity).toEqual({
          value: 17,
          code: 'mg',
          system: 'http://unitsofmeasure.org',
          unit: 'mg'
        });
      });

      it('should assign an inline instance of a profile of a type to an instance', () => {
        const inlineSimple = new Instance('MySimple');
        inlineSimple.instanceOf = 'SimpleQuantity';
        inlineSimple.usage = 'Inline';
        doc.instances.set(inlineSimple.name, inlineSimple);
        const quantRule = new AssignmentRule('value');
        quantRule.value = 7;
        // * value = 7
        inlineSimple.rules.push(quantRule);

        const inlineRule = new AssignmentRule('valueQuantity');
        inlineRule.value = 'MySimple';
        inlineRule.isInstance = true;
        // * valueQuantity = MySimple
        respRateInstance.rules.push(inlineRule);
        const exported = exportInstance(respRateInstance);
        expect(exported.valueQuantity.value).toBe(7);
      });

      it('should assign an inline instance of a FSH defined profile of a type to an instance', () => {
        const profile = new Profile('Foo');
        profile.parent = 'Quantity';
        doc.profiles.set(profile.name, profile);

        const inlineSimple = new Instance('MyQuantity');
        inlineSimple.instanceOf = 'Foo';
        inlineSimple.usage = 'Inline';
        doc.instances.set(inlineSimple.name, inlineSimple);
        const quantRule = new AssignmentRule('value');
        quantRule.value = 7;
        // * value = 7
        inlineSimple.rules.push(quantRule);

        const inlineRule = new AssignmentRule('valueQuantity');
        inlineRule.value = 'MyQuantity';
        inlineRule.isInstance = true;
        // * valueQuantity = MyQuantity
        respRateInstance.rules.push(inlineRule);
        const exported = exportInstance(respRateInstance);
        expect(exported.valueQuantity.value).toBe(7);
      });

      it('should assign an inline instance of an extension to an instance', () => {
        patientProfInstance.usage = 'Inline';
        const codingRule = new AssignmentRule('extension[level].valueCoding');
        codingRule.value = new FshCode('foo', 'http://bar.com');
        // * extension[level].valueCoding = http://bar.com#foo
        patientProfInstance.rules.push(codingRule);
        const inlineRule = new AssignmentRule('extension');
        inlineRule.value = 'Baz'; // InstanceOf patientProf defined in beforeEach
        inlineRule.isInstance = true;
        patientInstance.rules.push(inlineRule);
        const exported = exportInstance(patientInstance);
        expect(exported.extension).toEqual([
          {
            extension: [{ url: 'level', valueCoding: { system: 'http://bar.com', code: 'foo' } }],
            url: 'http://hl7.org/fhir/StructureDefinition/patient-proficiency'
          }
        ]);
      });

      it('should assign an inline instance with a numeric id', () => {
        // Instance: 99e1
        // InstanceOf: ContactPoint
        // Usage: #inline
        // * value = "Nine Nine E One"
        const nineNineEOne = new Instance('99e1');
        nineNineEOne.instanceOf = 'ContactPoint';
        nineNineEOne.usage = 'Inline';
        const nineNineValue = new AssignmentRule('value');
        nineNineValue.value = 'Nine Nine E One';
        nineNineEOne.rules.push(nineNineValue);
        doc.instances.set(nineNineEOne.name, nineNineEOne);

        const telecomRule = new AssignmentRule('telecom');
        telecomRule.value = BigInt(990);
        telecomRule.rawValue = '99e1';
        patientInstance.rules.push(telecomRule);

        const exported = exportInstance(patientInstance);
        expect(exported.telecom).toEqual([{ value: 'Nine Nine E One' }]);
      });

      it('should log a warning and assign an example instance within a definition instance', () => {
        // Instance: my-observation
        // InstanceOf: Observation
        // Usage: #example
        // * status = #draft
        // * code = #123
        const numericObservation = new Instance('my-observation');
        numericObservation.instanceOf = 'Observation';
        numericObservation.usage = 'Example';
        const instanceStatus = new AssignmentRule('status');
        instanceStatus.value = new FshCode('draft');
        const instanceCode = new AssignmentRule('code');
        instanceCode.value = new FshCode('123');
        numericObservation.rules.push(instanceStatus, instanceCode);
        doc.instances.set(numericObservation.name, numericObservation);

        const contained = new AssignmentRule('contained')
          .withFile('Patient.fsh')
          .withLocation([6, 3, 6, 18]);
        contained.value = 'my-observation';
        contained.isInstance = true;
        patientInstance.rules.push(contained);
        patientInstance.usage = 'Definition';

        const exported = exportInstance(patientInstance);
        expect(exported.contained[0]).toEqual({
          resourceType: 'Observation',
          id: 'my-observation',
          status: 'draft',
          code: {
            coding: [
              {
                code: '123'
              }
            ]
          }
        });
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          /Contained instance "my-observation" is an example/s
        );
        expect(loggerSpy.getLastMessage('warn')).toMatch(/File: Patient\.fsh.*Line: 6\D*/s);
      });

      it('should log a warning and assign an example instance with a numeric id within a definition instance', () => {
        // Instance: 765
        // InstanceOf: Observation
        // Usage: #example
        // * status = #draft
        // * code = #123
        const numericObservation = new Instance('765');
        numericObservation.instanceOf = 'Observation';
        numericObservation.usage = 'Example';
        const instanceStatus = new AssignmentRule('status');
        instanceStatus.value = new FshCode('draft');
        const instanceCode = new AssignmentRule('code');
        instanceCode.value = new FshCode('123');
        numericObservation.rules.push(instanceStatus, instanceCode);
        doc.instances.set(numericObservation.name, numericObservation);

        const contained = new AssignmentRule('contained')
          .withFile('Patient.fsh')
          .withLocation([5, 3, 5, 18]);
        contained.value = BigInt(765);
        contained.rawValue = '765';
        patientInstance.rules.push(contained);
        patientInstance.usage = 'Definition';

        const exported = exportInstance(patientInstance);
        expect(exported.contained[0]).toEqual({
          resourceType: 'Observation',
          id: '765',
          status: 'draft',
          code: {
            coding: [
              {
                code: '123'
              }
            ]
          }
        });
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(/Contained instance "765" is an example/s);
        expect(loggerSpy.getLastMessage('warn')).toMatch(/File: Patient\.fsh.*Line: 5\D*/s);
      });

      it('should assign an inline instance with an id that resembles a boolean', () => {
        // Instance: false
        // InstanceOf: ContactPoint
        // Usage: #inline
        // * value = "False Contact"
        const falseContact = new Instance('false');
        falseContact.instanceOf = 'ContactPoint';
        falseContact.usage = 'Inline';
        const falseValue = new AssignmentRule('value');
        falseValue.value = 'False Contact';
        falseContact.rules.push(falseValue);
        doc.instances.set(falseContact.name, falseContact);

        const telecomRule = new AssignmentRule('telecom');
        telecomRule.value = false;
        telecomRule.rawValue = 'false';
        patientInstance.rules.push(telecomRule);

        const exported = exportInstance(patientInstance);
        expect(exported.telecom).toEqual([{ value: 'False Contact' }]);
      });

      it('should log a message when trying to assign a value that is numeric and refers to an Instance, but both types are wrong', () => {
        // Instance: 99e1
        // InstanceOf: ContactPoint
        // Usage: #inline
        // * value = "Nine Nine E One"
        const nineNineEOne = new Instance('99e1');
        nineNineEOne.instanceOf = 'ContactPoint';
        nineNineEOne.usage = 'Inline';
        const nineNineValue = new AssignmentRule('value');
        nineNineValue.value = 'Nine Nine E One';
        nineNineEOne.rules.push(nineNineValue);
        doc.instances.set(nineNineEOne.name, nineNineEOne);

        const nameRule = new AssignmentRule('name')
          .withFile('Instances.fsh')
          .withLocation([5, 3, 5, 29]);
        nameRule.value = BigInt(990);
        nameRule.rawValue = '99e1';
        patientInstance.rules.push(nameRule);

        exportInstance(patientInstance);
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /Cannot assign number value: 990\. Value does not match element type: HumanName.*File: Instances\.fsh.*Line: 5\D*/s
        );
      });

      it('should log a message when trying to assign a value that is boolean and refers to an Instance, but both types are wrong', () => {
        // Instance: false
        // InstanceOf: ContactPoint
        // Usage: #inline
        // * value = "False Contact"
        const falseContact = new Instance('false');
        falseContact.instanceOf = 'ContactPoint';
        falseContact.usage = 'Inline';
        const falseValue = new AssignmentRule('value');
        falseValue.value = 'False Contact';
        falseContact.rules.push(falseValue);
        doc.instances.set(falseContact.name, falseContact);

        const nameRule = new AssignmentRule('name')
          .withFile('Instances.fsh')
          .withLocation([6, 3, 6, 29]);
        nameRule.value = false;
        nameRule.rawValue = 'false';
        patientInstance.rules.push(nameRule);

        exportInstance(patientInstance);
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /Cannot assign boolean value: false\. Value does not match element type: HumanName.*File: Instances\.fsh.*Line: 6\D*/s
        );
      });

      it('should assign an instance that matches existing values', () => {
        // Profile: TestPatient
        // Parent: Patient
        // * name 1..1
        // * name.family = "Goodweather"
        // * name.family 1..1
        // * name.text = "Regular text"
        const nameCard = new CardRule('name');
        nameCard.min = 1;
        nameCard.max = '1';
        const familyAssignment = new AssignmentRule('name.family');
        familyAssignment.value = 'Goodweather';
        const familyCard = new CardRule('name.family');
        familyCard.min = 1;
        familyCard.max = '1';
        const textAssignment = new AssignmentRule('name.text');
        textAssignment.value = 'Regular text';
        patient.rules.push(nameCard, familyAssignment, familyCard, textAssignment);
        // Instance: SameName
        // InstanceOf: HumanName
        // Usage: #inline
        // * text = "Regular text"
        // * use = #official
        const sameName = new Instance('SameName');
        sameName.instanceOf = 'HumanName';
        sameName.usage = 'Inline';
        const sameText = new AssignmentRule('text');
        sameText.value = 'Regular text';
        const sameUse = new AssignmentRule('use');
        sameUse.value = new FshCode('official');
        sameName.rules.push(sameText, sameUse);
        doc.instances.set(sameName.name, sameName);
        // Instance: Bar
        // InstanceOf: TestPatient
        // * name = SameName
        const nameAssignment = new AssignmentRule('name')
          .withFile('Bar.fsh')
          .withLocation([3, 3, 3, 25]);
        nameAssignment.value = 'SameName';
        nameAssignment.isInstance = true;
        patientInstance.rules.push(nameAssignment);
        const exported = exportInstance(patientInstance);
        expect(exported.name[0].family).toBe('Goodweather');
        expect(exported.name[0].text).toBe('Regular text');
        expect(exported.name[0].use).toBe('official');
      });

      it('should log an error when assigning an instance that would overwrite an existing value', () => {
        // Profile: TestPatient
        // Parent: Patient
        // * name 1..1
        // * name.family = "Goodweather"
        // * name.family 1..1
        // * name.text = "Regular text"
        const nameCard = new CardRule('name');
        nameCard.min = 1;
        nameCard.max = '1';
        const familyAssignment = new AssignmentRule('name.family');
        familyAssignment.value = 'Goodweather';
        const familyCard = new CardRule('name.family');
        familyCard.min = 1;
        familyCard.max = '1';
        const textAssignment = new AssignmentRule('name.text');
        textAssignment.value = 'Regular text';
        patient.rules.push(nameCard, familyAssignment, familyCard, textAssignment);
        // Instance: DifferentName
        // InstanceOf: HumanName
        // Usage: #inline
        // * text = "Different text"
        // * use = #official
        const differentName = new Instance('DifferentName');
        differentName.instanceOf = 'HumanName';
        differentName.usage = 'Inline';
        const differentText = new AssignmentRule('text');
        differentText.value = 'Different text';
        const differentUse = new AssignmentRule('use');
        differentUse.value = new FshCode('official');
        differentName.rules.push(differentText, differentUse);
        doc.instances.set(differentName.name, differentName);
        // Instance: Bar
        // InstanceOf: TestPatient
        // * name = DifferentName
        const nameAssignment = new AssignmentRule('name')
          .withFile('Bar.fsh')
          .withLocation([3, 3, 3, 25]);
        nameAssignment.value = 'DifferentName';
        nameAssignment.isInstance = true;
        patientInstance.rules.push(nameAssignment);
        const exported = exportInstance(patientInstance);
        // name.family has a minimum cardinality of 1, so it is set as an implied property
        expect(exported.name[0].family).toBe('Goodweather');
        // text is not required, but the assigned Instance's text would violate the Profile, so it is not assigned
        expect(exported.name[0].text).toBeUndefined();
        // since the Instance is not assigned, the use is also undefined
        expect(exported.name[0].use).toBeUndefined();
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /Cannot assign Different text to this element.*File: Bar\.fsh.*Line: 3\D*/s
        );
      });

      it('should log an error when assigning an instance with a numeric id that would overwrite an existing value', () => {
        // Profile: TestPatient
        // Parent: Patient
        // * name 1..1
        // * name.family = "Goodweather"
        // * name.family 1..1
        // * name.text = "Regular text"
        const nameCard = new CardRule('name');
        nameCard.min = 1;
        nameCard.max = '1';
        const familyAssignment = new AssignmentRule('name.family');
        familyAssignment.value = 'Goodweather';
        const familyCard = new CardRule('name.family');
        familyCard.min = 1;
        familyCard.max = '1';
        const textAssignment = new AssignmentRule('name.text');
        textAssignment.value = 'Regular text';
        patient.rules.push(nameCard, familyAssignment, familyCard, textAssignment);
        // Instance: 555
        // InstanceOf: HumanName
        // Usage: #inline
        // * text = "Different text"
        // * use = #official
        const differentName = new Instance('555');
        differentName.instanceOf = 'HumanName';
        differentName.usage = 'Inline';
        const differentText = new AssignmentRule('text');
        differentText.value = 'Different text';
        const differentUse = new AssignmentRule('use');
        differentUse.value = new FshCode('official');
        differentName.rules.push(differentText, differentUse);
        doc.instances.set(differentName.name, differentName);
        // Instance: Bar
        // InstanceOf: TestPatient
        // * name = 555
        const nameAssignment = new AssignmentRule('name')
          .withFile('Bar.fsh')
          .withLocation([3, 3, 3, 25]);
        nameAssignment.value = 555;
        nameAssignment.rawValue = '555';
        patientInstance.rules.push(nameAssignment);
        const exported = exportInstance(patientInstance);
        // name.family has a minimum cardinality of 1, so it is set as an implied property
        expect(exported.name[0].family).toBe('Goodweather');
        // text is not required, but the assigned Instance's text would violate the Profile, so it is not assigned
        expect(exported.name[0].text).toBeUndefined();
        // since the Instance is not assigned, the use is also undefined
        expect(exported.name[0].use).toBeUndefined();
        expect(loggerSpy.getLastMessage('error')).toMatch(
          /Cannot assign Different text to this element.*File: Bar\.fsh.*Line: 3\D*/s
        );
      });

      it('should assign an instance of a type to an instance and log a warning when the type is not inline', () => {
        const inlineCodeable = new Instance('MyCodeable')
          .withFile('Code.fsh')
          .withLocation([1, 2, 3, 4]);
        inlineCodeable.instanceOf = 'CodeableConcept';
        doc.instances.set(inlineCodeable.name, inlineCodeable);
        const codingRule = new AssignmentRule('coding');
        codingRule.value = new FshCode('foo', 'http://bar.com');
        // * coding = http://bar.com#foo
        inlineCodeable.rules.push(codingRule);

        const inlineRule = new AssignmentRule('maritalStatus');
        inlineRule.value = 'MyCodeable';
        inlineRule.isInstance = true;
        // * maritalStatus = MyCodeable
        patientInstance.rules.push(inlineRule);
        const exported = exportInstance(patientInstance);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(1);
        expect(loggerSpy.getLastMessage('warn')).toMatch(
          /Instance MyCodeable is not an instance of a resource.*File: Code\.fsh.*Line: 1 - 3\D*/s
        );
        expect(exported.maritalStatus).toEqual({
          coding: [
            {
              system: 'http://bar.com',
              code: 'foo'
            }
          ]
        });
      });

      it('should assign an inline instance of a primitive to a primitive element', () => {
        const primitiveInstannce = new Instance('MyFancyId')
          .withFile('Primitive.fsh')
          .withLocation([1, 2, 3, 4]);
        primitiveInstannce.instanceOf = 'id';
        primitiveInstannce.usage = 'Inline';
        doc.instances.set(primitiveInstannce.name, primitiveInstannce);
        // * value = "fancy-id"
        const valueRule = new AssignmentRule('value');
        valueRule.value = 'fancy-id';
        primitiveInstannce.rules.push(valueRule);

        // * id = MyFancyId
        const inlineRule = new AssignmentRule('id');
        inlineRule.value = 'MyFancyId';
        inlineRule.isInstance = true;
        patientInstance.rules.push(inlineRule);

        const exported = exportInstance(patientInstance);
        expect(exported.id).toEqual('fancy-id');
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      });

      it('should assign an inline instance of a primitive with additional properties to a primitive element', () => {
        const primitiveInstance = new Instance('MyFancyString')
          .withFile('Primitive.fsh')
          .withLocation([1, 2, 3, 4]);
        primitiveInstance.instanceOf = 'string';
        primitiveInstance.usage = 'Inline';
        doc.instances.set(primitiveInstance.name, primitiveInstance);
        // * value = "fancy title string"
        const valueRule = new AssignmentRule('value');
        valueRule.value = 'fancy title string';
        // * extension.url = "http://example.org/fake"
        const extensionUrl = new AssignmentRule('extension.url');
        extensionUrl.value = 'http://example.org/fake';
        // * extension.valueBoolean = true
        const extensionValue = new AssignmentRule('extension.valueBoolean');
        extensionValue.value = true;
        primitiveInstance.rules.push(valueRule, extensionUrl, extensionValue);

        // * title = MyFancyString
        const inlineRule = new AssignmentRule('title');
        inlineRule.value = 'MyFancyString';
        inlineRule.isInstance = true;
        carePlanInstance.rules.push(inlineRule);

        const exported = exportInstance(carePlanInstance);
        expect(exported.title).toEqual('fancy title string');
        expect(exported._title).toEqual({
          extension: [{ url: 'http://example.org/fake', valueBoolean: true }]
        });
        expect(loggerSpy.getAllMessages('error')).toHaveLength(0);
        expect(loggerSpy.getAllMessages('warn')).toHaveLength(0);
      });
    });
  });

  describe('#export', () => {
    it('should still apply valid rules if one fails', () => {
      const instance = new Instance('UnmeasurableAttribute');
      instance.instanceOf = 'Patient';
      const impossibleRule = new AssignmentRule('impossible');
      impossibleRule.value = 'unmeasurable';
      instance.rules.push(impossibleRule);
      const possibleRule = new AssignmentRule('identifier.value');
      possibleRule.value = 'Pascal';
      instance.rules.push(possibleRule);
      doc.instances.set(instance.name, instance);

      const exported = exporter.export().instances;
      expect(exported.length).toBe(1);
      expect(exported[0].identifier[0].value).toBe('Pascal');
    });

    it('should log a message when the path for a assigned value is not found', () => {
      const instance = new Instance('UnmeasurableAttribute');
      instance.instanceOf = 'Patient';
      const impossibleRule = new AssignmentRule('impossible')
        .withFile('Unmeasurable.fsh')
        .withLocation([3, 8, 3, 28]);
      impossibleRule.value = 'unmeasurable';
      instance.rules.push(impossibleRule);
      doc.instances.set(instance.name, instance);

      const exported = exporter.export().instances;
      expect(exported.length).toBe(1);
      expect(loggerSpy.getLastMessage('error')).toMatch(/File: Unmeasurable\.fsh.*Line: 3\D*/s);
    });

    it('should log a warning when exporting an instance of a custom resource', () => {
      const resource = new Resource('Foo');
      doc.resources.set(resource.name, resource);
      const instance = new Instance('FooInstance');
      instance.instanceOf = 'Foo';
      doc.instances.set(instance.name, instance);
      sdExporter.export();
      const exported = exporter.export().instances;
      expect(exported.length).toBe(1);
      expect(loggerSpy.getAllMessages('warn').length).toBe(2);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /following instance\(s\) of custom resources:.*- FooInstance/s
      );
    });

    it('should log a warning when exporting multiple instances of custom resources', () => {
      const resource1 = new Resource('Foo');
      const resource2 = new Resource('Bar');
      doc.resources.set(resource1.name, resource1);
      doc.resources.set(resource2.name, resource2);
      const instance1 = new Instance('FooInstance');
      instance1.instanceOf = 'Foo';
      doc.instances.set(instance1.name, instance1);
      const instance2 = new Instance('BarInstance');
      instance2.instanceOf = 'Bar';
      doc.instances.set(instance2.name, instance2);
      sdExporter.export();
      const exported = exporter.export().instances;
      expect(exported.length).toBe(2);
      expect(loggerSpy.getAllMessages('warn').length).toBe(2);
      expect(loggerSpy.getLastMessage('warn')).toMatch(
        /following instance\(s\) of custom resources:.*- FooInstance.*- BarInstance/s
      );
    });

    it('should NOT log a warning when exporting an instance of a logical model', () => {
      const logical = new Logical('FooLogical');
      doc.logicals.set(logical.name, logical);
      const instance = new Instance('FooInstance');
      instance.instanceOf = 'FooLogical';
      doc.instances.set(instance.name, instance);
      sdExporter.export();
      const exported = exporter.export().instances;
      expect(exported.length).toBe(1);
      expect(loggerSpy.getAllMessages('warn').length).toBe(0);
      expect(loggerSpy.getAllMessages('error').length).toBe(0);
    });
  });

  describe('#insertRules', () => {
    let instance: Instance;
    let patientInstance: Instance;
    let ruleSet: RuleSet;

    beforeEach(() => {
      instance = new Instance('Foo');
      instance.instanceOf = 'Organization';
      doc.instances.set(instance.name, instance);

      patientInstance = new Instance('TestPatient');
      patientInstance.instanceOf = 'Patient';
      doc.instances.set(patientInstance.name, patientInstance);

      ruleSet = new RuleSet('Bar');
      doc.ruleSets.set(ruleSet.name, ruleSet);
    });

    it('should apply rules from an insert rule', () => {
      // RuleSet: Bar
      // * id = "my-id"
      //
      // Instance: Foo
      // InstanceOf: Resource
      // * insert Bar
      const valueRule = new AssignmentRule('id');
      valueRule.value = 'my-id';
      ruleSet.rules.push(valueRule);

      const insertRule = new InsertRule('');
      insertRule.ruleSet = 'Bar';
      instance.rules.push(insertRule);

      exporter.applyInsertRules();
      const exported = exporter.exportInstance(instance);
      expect(exported.id).toBe('my-id');
    });

    it('should assign elements from a rule set with soft indexing used within a path', () => {
      const assignedValRule = new AssignmentRule('name[+].given');
      assignedValRule.value = 'John';
      ruleSet.rules.push(assignedValRule);
      const assignedValRule2 = new AssignmentRule('name[=].family');
      assignedValRule2.value = 'Johnson';
      ruleSet.rules.push(assignedValRule2);
      const assignedValRule3 = new AssignmentRule('name[+].given');
      assignedValRule3.value = 'Johnny';
      ruleSet.rules.push(assignedValRule3);
      const assignedValRule4 = new AssignmentRule('name[=].family');
      assignedValRule4.value = 'Jackson';
      ruleSet.rules.push(assignedValRule4);

      const insertRule = new InsertRule('');
      insertRule.ruleSet = 'Bar';
      patientInstance.rules.push(insertRule);
      exporter.applyInsertRules();
      const exported = exporter.exportInstance(patientInstance);
      expect(exported.name).toEqual([
        {
          given: ['John'],
          family: 'Johnson'
        },
        {
          given: ['Johnny'],
          family: 'Jackson'
        }
      ]);
    });

    it('should log an error and not apply rules from an invalid insert rule', () => {
      // RuleSet: Bar
      // * ^title = "Wow fancy"
      // * id = "my-id"
      //
      // Instance: Foo
      // InstanceOf: Resource
      // * insert Bar
      const caretRule = new CaretValueRule('').withFile('Caret.fsh').withLocation([1, 2, 3, 4]);
      caretRule.caretPath = 'title';
      caretRule.value = 'Wow fancy';
      const valueRule = new AssignmentRule('id');
      valueRule.value = 'my-id';
      ruleSet.rules.push(caretRule, valueRule);

      const insertRule = new InsertRule('').withFile('Insert.fsh').withLocation([5, 6, 7, 8]);
      insertRule.ruleSet = 'Bar';
      instance.rules.push(insertRule);

      exporter.applyInsertRules();
      const exported = exporter.exportInstance(instance);
      // valueRule is still applied
      expect(exported.id).toBe('my-id');
      expect(loggerSpy.getLastMessage('error')).toMatch(
        /CaretValueRule.*Instance.*File: Caret\.fsh.*Line: 1 - 3.*Applied in File: Insert\.fsh.*Applied on Line: 5 - 7/s
      );
    });

    it('should populate title and description when specified for instances with #definition', () => {
      // Instance: DemoQuestionnaire
      // InstanceOf: Questionnaire
      // Usage: #definition
      // Title: "My Demo Questionnaire"
      // Description: "My Demo Questionnaire's description"
      //* name = "DemoQuestionnaire"
      //* status = #draft
      const goalInstance = new Instance('DemoQuestionnaire');
      goalInstance.instanceOf = 'Questionnaire';
      goalInstance.usage = 'Definition';
      goalInstance.title = 'My Demo Questionnaire';
      goalInstance.description = "My Demo Questionnaire's description";
      const statusDraft = new AssignmentRule('status');
      statusDraft.value = new FshCode('draft');
      const nameDemo = new AssignmentRule('name');
      nameDemo.value = new FshCode('DemoQuestionnaire');
      goalInstance.rules.push(statusDraft, nameDemo);
      const exported = exportInstance(goalInstance);
      expect(exported.title).toMatch('My Demo Questionnaire');
      expect(exported.description).toMatch("My Demo Questionnaire's description");
    });

    it("should not populate title and description when specified for instances that aren't #definition", () => {
      // Instance: DemoQuestionnaire
      // InstanceOf: Questionnaire
      // Usage: #example
      // Title: "My Demo Questionnaire"
      // Description: "My Demo Questionnaire's description"
      //* name = "DemoQuestionnaire"
      //* status = #draft
      const goalInstance = new Instance('DemoQuestionnaire');
      goalInstance.instanceOf = 'Questionnaire';
      goalInstance.usage = 'Example';
      goalInstance.title = 'My Demo Questionnaire';
      goalInstance.description = "My Demo Questionnaire's description";
      const statusDraft = new AssignmentRule('status');
      statusDraft.value = new FshCode('draft');
      const nameDemo = new AssignmentRule('name');
      nameDemo.value = new FshCode('DemoQuestionnaire');
      goalInstance.rules.push(statusDraft, nameDemo);
      const exported = exportInstance(goalInstance);
      expect(exported.title).toBeUndefined();
      expect(exported.description).toBeUndefined();
    });

    it("should not populate title and description for instances that don't have title or description (like Patient)", () => {
      // Instance: JustAPatient
      // InstanceOf: Patient
      // Usage: #definition
      // Title: "Just a Patient"
      // Description: "This is just a patient"
      const goalInstance = new Instance('JustAPatient');
      goalInstance.instanceOf = 'Patient';
      goalInstance.usage = 'Definition';
      goalInstance.title = 'Just a Patient';
      goalInstance.description = 'This is just a patient';
      const exported = exportInstance(goalInstance);
      expect(exported.title).toBeUndefined();
      expect(exported.description).toBeUndefined();
    });
  });

  describe('#fishForMetadata', () => {
    let fisherSpy: jest.SpyInstance;
    beforeEach(() => {
      fisherSpy = jest.spyOn(fisher, 'fishForMetadata');
    });

    afterEach(() => {
      fisherSpy.mockReset();
    });

    it('should use the passed in fisher to fish metadata for instances', () => {
      expect(exporter.fishForMetadata('some-item')).toBeUndefined();
      expect(fisherSpy).toHaveBeenCalledWith('some-item', Type.Instance);
    });
  });

  describe('#fishForMetadatas', () => {
    let fisherSpy: jest.SpyInstance;
    beforeEach(() => {
      fisherSpy = jest.spyOn(fisher, 'fishForMetadatas');
    });

    afterEach(() => {
      fisherSpy.mockReset();
    });

    it('should use the passed in fisher to fish metadatas for instances', () => {
      expect(exporter.fishForMetadatas('some-item')).toBeEmpty();
      expect(fisherSpy).toHaveBeenCalledWith('some-item', Type.Instance);
    });
  });
});

describe('InstanceExporter R5', () => {
  let defs: TestFHIRDefinitions;
  let doc: FSHDocument;
  let sdExporter: StructureDefinitionExporter;
  let exporter: InstanceExporter;
  let exportInstance: (instance: Instance) => InstanceDefinition;

  beforeAll(async () => {
    defs = await getTestFHIRDefinitions(false, testDefsPath('r5-definitions'));
  });

  beforeEach(() => {
    doc = new FSHDocument('fileName');
    const input = new FSHTank([doc], minimalConfig);
    const pkg = new Package(input.config);
    const fisher = new TestFisher(input, defs, pkg);
    sdExporter = new StructureDefinitionExporter(input, pkg, fisher);
    exporter = new InstanceExporter(input, pkg, fisher);
    exportInstance = (instance: Instance) => {
      sdExporter.export();
      return exporter.exportInstance(instance);
    };
  });

  describe('#exportInstance', () => {
    beforeEach(() => {
      loggerSpy.reset();
    });

    // Assignment on CodeableReference
    it('should set the reference child element when assigning a Reference directly to a CodeableReference', () => {
      const condition = new Instance('TestCondition');
      condition.instanceOf = 'Condition';
      const assignedIdRule = new AssignmentRule('id');
      assignedIdRule.value = 'condition-id';
      condition.rules.push(assignedIdRule);

      const carePlan = new Instance('TestCarePlan');
      carePlan.instanceOf = 'CarePlan';
      const assignedRefRule = new AssignmentRule('addresses');
      assignedRefRule.value = new FshReference('TestCondition');
      carePlan.rules.push(assignedRefRule);

      doc.instances.set(condition.name, condition);
      doc.instances.set(carePlan.name, carePlan);
      const exported = exportInstance(carePlan);
      expect(exported.addresses[0]).toEqual({
        reference: {
          reference: 'Condition/condition-id'
        }
      });
    });

    it('should set the concept child element when assigning a code directly to a CodeableReference', () => {
      const carePlan = new Instance('TestCarePlan');
      carePlan.instanceOf = 'CarePlan';
      const assignedRefRule = new AssignmentRule('addresses');
      assignedRefRule.value = new FshCode('foo');
      carePlan.rules.push(assignedRefRule);

      doc.instances.set(carePlan.name, carePlan);
      const exported = exportInstance(carePlan);
      expect(exported.addresses[0]).toEqual({
        concept: {
          coding: [{ code: 'foo' }]
        }
      });
    });

    it('should set both reference and concept when assigning directly to a CodeableReference', () => {
      const condition = new Instance('TestCondition');
      condition.instanceOf = 'Condition';
      const assignedIdRule = new AssignmentRule('id');
      assignedIdRule.value = 'condition-id';
      condition.rules.push(assignedIdRule);

      const carePlan = new Instance('TestCarePlan');
      carePlan.instanceOf = 'CarePlan';
      const assignedRefRule = new AssignmentRule('addresses');
      assignedRefRule.value = new FshReference('TestCondition');
      const assignedConceptRule = new AssignmentRule('addresses');
      assignedConceptRule.value = new FshCode('foo');
      carePlan.rules.push(assignedRefRule, assignedConceptRule);

      doc.instances.set(condition.name, condition);
      doc.instances.set(carePlan.name, carePlan);
      const exported = exportInstance(carePlan);
      expect(exported.addresses[0]).toEqual({
        reference: { reference: 'Condition/condition-id' },
        concept: {
          coding: [{ code: 'foo' }]
        }
      });
    });

    it('should set both concept and reference when assigning directly to a CodeableReference', () => {
      const condition = new Instance('TestCondition');
      condition.instanceOf = 'Condition';
      const assignedIdRule = new AssignmentRule('id');
      assignedIdRule.value = 'condition-id';
      condition.rules.push(assignedIdRule);

      const carePlan = new Instance('TestCarePlan');
      carePlan.instanceOf = 'CarePlan';
      const assignedConceptRule = new AssignmentRule('addresses');
      assignedConceptRule.value = new FshCode('foo');
      const assignedRefRule = new AssignmentRule('addresses');
      assignedRefRule.value = new FshReference('TestCondition');
      carePlan.rules.push(assignedConceptRule, assignedRefRule);

      doc.instances.set(condition.name, condition);
      doc.instances.set(carePlan.name, carePlan);
      const exported = exportInstance(carePlan);
      expect(exported.addresses[0]).toEqual({
        reference: { reference: 'Condition/condition-id' },
        concept: {
          coding: [{ code: 'foo' }]
        }
      });
    });

    // Assigning References

    it('should assign a reference while resolving the Instance being referred to on a CodeableReference', () => {
      const condition = new Instance('TestCondition');
      condition.instanceOf = 'Condition';
      const assignedIdRule = new AssignmentRule('id');
      assignedIdRule.value = 'condition-id';
      condition.rules.push(assignedIdRule);

      const carePlan = new Instance('TestCarePlan');
      carePlan.instanceOf = 'CarePlan';
      const assignedRefRule = new AssignmentRule('addresses.reference');
      assignedRefRule.value = new FshReference('TestCondition');
      carePlan.rules.push(assignedRefRule);

      doc.instances.set(condition.name, condition);
      doc.instances.set(carePlan.name, carePlan);
      const exported = exportInstance(carePlan);
      expect(exported.addresses[0].reference).toEqual({
        reference: 'Condition/condition-id'
      });
    });

    it('should log an error when an invalid reference is assigned on a CodeableReference', () => {
      const patient = new Instance('TestPatient');
      patient.instanceOf = 'Patient';

      const carePlan = new Instance('TestCarePlan');
      carePlan.instanceOf = 'CarePlan';
      const assignedRefRule = new AssignmentRule('addresses.reference');
      assignedRefRule.value = new FshReference('TestPatient');
      carePlan.rules.push(assignedRefRule);

      doc.instances.set(patient.name, patient);
      doc.instances.set(carePlan.name, carePlan);
      const exported = exportInstance(carePlan);
      expect(exported.addresses).toBeUndefined();
      expect(loggerSpy.getMessageAtIndex(0, 'error')).toMatch(
        /The type "Reference\(Patient\)" does not match any of the allowed types\D*/s
      );
    });
  });
});
