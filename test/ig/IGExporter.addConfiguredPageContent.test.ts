import fs from 'fs-extra';
import path from 'path';
import { createTempDir } from '../testhelpers/createTempDir';
import { cloneDeep } from 'lodash';
import { IGExporter } from '../../src/ig';
import { Package } from '../../src/export';
import { loggerSpy } from '../testhelpers/loggerSpy';
import { FHIRDefinitions } from '../../src/fhirdefs';
import { Configuration } from '../../src/fshtypes';
import { minimalConfig } from '../utils/minimalConfig';
import { getTestFHIRDefinitions } from '../testhelpers';

describe('IGExporter', () => {
  describe('#configured-pagecontent', () => {
    let tempOut: string;
    let config: Configuration;
    let defs: FHIRDefinitions;
    const outputFileSyncSpy = jest.spyOn(fs, 'outputFileSync');

    beforeAll(async () => {
      defs = await getTestFHIRDefinitions();
    });

    beforeEach(() => {
      tempOut = createTempDir();
      config = cloneDeep(minimalConfig);
      config.pages = [
        { nameUrl: 'index.md', title: 'Example Home' },
        {
          nameUrl: 'examples.xml',
          title: 'Examples Overview',
          page: [{ nameUrl: 'simpleExamples.xml' }]
        },
        { nameUrl: 'generated.md', title: 'A generated page that does not exist yet' }
      ];
      loggerSpy.reset();
    });

    it('should not copy configured page content files', () => {
      const pkg = new Package(config);
      const igDataPath = path.resolve(__dirname, 'fixtures', 'customized-ig-with-pagecontent');
      const exporter = new IGExporter(pkg, defs, igDataPath); // Current tank configuration
      exporter.initIG();
      exporter.addConfiguredPageContent();
      const pageContentPath = path.join(tempOut, 'input', 'pagecontent');
      expect(fs.existsSync(pageContentPath)).toBeFalsy();
      expect(outputFileSyncSpy).not.toHaveBeenCalled();
      expect(loggerSpy.getAllMessages()).toHaveLength(0); // No error logged for specifying generated.md, which doesn't exist yet
    });
  });
});
