![GitHub Workflow Status](https://img.shields.io/github/actions/workflow/status/fhir/sushi/ci-workflow.yml?branch=master)
![npm](https://img.shields.io/npm/v/fsh-sushi)

# SUSHI

SUSHI (aka "SUSHI Unshortens Short Hand Inputs") is a reference implementation command-line interpreter/compiler for FHIR Shorthand (FSH).

FHIR Shorthand (FSH) is a specially-designed language for defining the content of FHIR Implementation Guides (IG). It is simple and compact, with tools to produce Fast Healthcare Interoperability Resources (FHIR) profiles, extensions and implementation guides (IG). Because it is a language, written in text statements, FHIR Shorthand encourages distributed, team-based development using conventional source code control tools such as GitHub.

For more information about the evolving FSH syntax see the [FHIR Shorthand Reference Manual](https://build.fhir.org/ig/HL7/fhir-shorthand/).

## FHIR Foundation Project Statement

* Maintainers: This project is maintained by the HL7 community.
* Issues / Discussion: For SUSHI issues, such as bug reports, comments, suggestions, questions, and feature requests, visit [SUSHI GitHub Issues](https://github.com/FHIR/sushi/issues). For discussion of FHIR Shorthand and its associated projects, visit the FHIR Community Chat @ https://chat.fhir.org. The [#shorthand stream](https://chat.fhir.org/#narrow/stream/215610-shorthand) is used for all FHIR Shorthand questions and discussion.
* License: All contributions to this project will be released under the Apache 2.0 License, and a copy of this license can be found in [LICENSE](LICENSE).
* Contribution Policy: The SUSHI Contribution Policy can be found in [CONTRIBUTING.md](CONTRIBUTING.md).
* Security Information: The SUSHI Security Information can be found in [SECURITY.md](SECURITY.md).
* Compliance Information: SUSHI supports creating Implementation Guides for FHIR R4, FHIR R4B, and FHIR R5. While SUSHI performs basic validation to help users author FSH that will produce valid FHIR artifacts, it is not intended to be a full-featured validator. For example, SUSHI does validate paths and cardinalities, but does not validate author-provided FHIRPath expressions, terminological compliance, or slice membership. Authors are encouraged to use a full-featured validator, such as the one found in the IG Publisher, to test their final FHIR outputs. The SUSHI source code includes a comprehensive suite of unit tests to test SUSHI's own behavior and compliance with FHIR, which can be found in the [test](test) directory.

# SUSHI User Instructions

## Installation for SUSHI Users

SUSHI requires [Node.js](https://nodejs.org/) 22.x starting at 22.22.2, 24.x starting at 24.15.0, or 26.0.0 and above.

Once Node.js is installed, run the following command to install or update SUSHI:

```sh
$ npm install -g fsh-sushi
```

After installation, the `sushi` commandline will be available on your path:

```text
$ sushi help

Usage: sushi [options] [command]

Options:
  -v, --version                                        print SUSHI version
  -h, --help                                           display help for command

Commands:
  build [options] [path-to-fsh-project]                build a SUSHI project
  init [options] [name]                                initialize a SUSHI project
  update-dependencies [options] [path-to-fsh-project]  update FHIR packages in project configuration
  help [command]                                       display help for command
```

To build a SUSHI project, use the `build` command:

```text
$ sushi build --help

Usage: sushi build [options] [path-to-fsh-project]

build a SUSHI project

Arguments:
  path-to-fsh-project      path to your FSH project (default: ".")

Options:
  -l, --log-level <level>  specify the level of log messages (default: "info") (choices: "error", "warn", "info", "debug")
  -o, --out <out>          the path to the output folder (default: "fsh-generated")
  -p, --preprocessed       output FSH produced by preprocessing steps
  -r, --require-latest     exit with error if this is not the latest version of SUSHI (default: false)
  -s, --snapshot           generate snapshot in Structure Definition output (default: false)
  -c, --config <config>    override elements in sushi-config.yaml (supported: 'version', 'status', 'releaselabel') (eg: --config status:draft)
  -h, --help               display help for command
```

See the [SUSHI documentation](https://fshschool.org/docs/sushi/) for detailed information on using SUSHI.

## IG Generation

SUSHI supports publishing implementation guides via the new template-based IG Publisher. The template-based publisher is still being developed by the FHIR community. See the [Guidance for HL7 IG Creation](https://build.fhir.org/ig/FHIR/ig-guidance/) for more details.

Based on the inputs in FSH files, **sushi-config.yaml**, and the IG project directory, SUSHI populates the output directory. See the [documentation on IG Project with SUSHI](https://fshschool.org/docs/sushi/project/#ig-projects) for more information on using SUSHI to generate IGs.

# SUSHI Developer Instructions

## Intro to SUSHI Development

To learn more about SUSHI, watch the Knowledge Sharing Sessions for [Developing FSH Tools](https://vimeo.com/990594228/056b5c075f) (view the slides [here](https://confluence.hl7.org/display/FHIR/FSH+Knowledge+Sharing+Sessions?preview=/256509612/256514908/KSS%203%20-%20Developing%20FSH%20Tools.pdf)) and [Developing SUSHI](https://vimeo.com/1001309394/2d69558341) (view the slides [here](https://confluence.hl7.org/display/FHIR/FSH+Knowledge+Sharing+Sessions?preview=/256509612/256517402/KSS%204%20-%20Developing%20SUSHI.pdf)).
These sessions provide a technical overview of the codebase and summarize key concepts for developers.

## Installation for Developers

SUSHI is a [TypeScript](https://www.typescriptlang.org/) project. For development, use the latest Node.js 22 release, as CI does for linting.

Once Node.js is installed, run the following command from this project's root folder:

```sh
$ npm install
```

## NPM tasks

The following NPM tasks are useful in development:

| Task                     | Description                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| **build**                | compiles `src/**/*.ts` files to `dist/**/*.js` files using the TypeScript compiler (tsc)        |
| **build:watch**          | similar to _build_ but automatically builds when changes are detected in src files              |
| **build:grammar**        | builds the ANTLR grammar from 'antlr/src/main/antlr' to 'src/import/generated'                  |
| **prepare:antlr-types**  | regenerates the local copy of the ANTLR runtime declarations                                    |
| **typecheck:tests**      | type-checks the test suite without emitting files                                               |
| **test**                 | runs all unit tests using Jest                                                                  |
| **test:watch**           | similar to _test_, but automatically runs affected tests when changes are detected in src files |
| **lint**                 | compiles SUSHI, type-checks the tests, and runs ESLint                                         |
| **lint:fix**             | fixes lint errors when automatic fixes are available for them                                   |
| **prettier**             | checks all src files to ensure they follow project formatting conventions                       |
| **prettier:fix**         | fixes prettier errors by rewriting files using project formatting conventions                   |
| **check**                | runs all the checks performed as part of ci (test, lint, prettier)                              |
| **regression**           | runs regression against repositories found by FSHFinder                                         |
| **regression:last-year** | runs regression against repositories found by FSHFinder updated in the last 365 days            |


To run any of these tasks, use `npm run`. For example:

```sh
$ npm run check
```

### ANTLR runtime declarations

SUSHI uses TypeScript’s `NodeNext` module mode to resolve package exports and emit CommonJS. The
`antlr4` 4.13.2 package marks its `.d.ts` files as ES modules, but those files use extensionless
relative imports. TypeScript cannot resolve those imports under Node’s ESM rules.

[ANTLR issue #4218](https://github.com/antlr/antlr4/issues/4218) reports the original
`NodeNext` resolution problem. [Issue #4882](https://github.com/antlr/antlr4/issues/4882)
describes the missing exports SUSHI encountered. ANTLR merged
[PR #4826](https://github.com/antlr/antlr4/pull/4826) to add explicit `.js` and `index.js`
paths to the declarations. Version 4.13.2 does not include that fix.

`npm install` runs the build through the `prepare` hook. Both `npm run build` and
`npm run build:watch` first run `dev/prepareAntlrTypes.mjs`, which copies the installed runtime
declarations to the ignored `build/antlr-types/` directory and marks that copy as CommonJS.
The `antlr4` path in `tsconfig.json` points TypeScript at the copy. The emitted JavaScript still
loads the installed `antlr4` package. The script leaves `node_modules` and the generated FSH
parser untouched.

If you skipped install scripts or deleted the build directory, run `npm run prepare:antlr-types`
before using the editor or invoking TypeScript directly. Jest uses isolated transpilation with
this module mode, so `npm run lint` also runs `npm run typecheck:tests` to check types across files.

When upgrading to an ANTLR release that includes PR #4826, remove the `antlr4` path mapping
and run `npm run build` and `npm run check`. Once both pass with the upstream declarations,
remove the copy script, its npm task and the two prebuild hooks.

## Regression

The `regression/cli.ts` script can be used to run regression on a set of repos. It's default command, `run` supports the following options:

```
Options:
  -a, --a <version>      Baseline version of SUSHI. Can be an NPM version number or tag, "gh:branch" to use a GitHub branch, or "local" to use the local code with
                         ts-node. (default: "gh:master")
  -b, --b <version>      Version of SUSHI under test. Can be an NPM version number or tag, "gh:branch" to use a GitHub branch, or "local" to use the local code with
                         ts-node. (default: "local")
  -l, --lookback <days>  The number of days to lookback in FSHFinder repositories (based on last updated date).
  -c, --count <number>   The maximum number of FSHFinder repositories to test (most recent first).
  -r, --repo <repos...>  One or more repos to test, each specified as a Github {org}/{repo}#{branch} (e.g., HL7/fhir-mCODE-ig#master). This option is not
                         compatible with the lookback, count, or file options.
  -f, --file <file>      A text file for which each line is a GitHub {org}/{repo}#{branch} to test (e.g., HL7/fhir-mCODE-ig#master). This is mostly used for legacy
                         purposes and is not compatible with the lookback, count, or repo arguments.
  -o, --output <folder>  The folder to write regression data to (default: "regression/output")
  -h, --help             display help for command
```

You can run it via ts-node:

```sh
$ ts-node regression/cli.ts run -a 3.0.0 -b local -c 50
```

You can also run it via npm by adding `--` followed by the arguments you wish to pass:

```sh
$ npm run regression -- -l 30 -c 50
```

Another example specifying just two specific repositories to run regression on:

```sh
$ npm run regression -- --repo HL7/fhir-mCODE-ig#master HL7/davinci-crd#master
```

The regression script first installs the `-a` and `-b` SUSHIs to temporary folders (except for `local`, in which case it runs `npm install` on the local SUSHI). Then for each of the relevant repositories, it does the following:

1. Downloads the repo source from GitHub, creating two copies (for the base version of SUSHI and the version under test)
2. Runs the base version of SUSHI against one copy of the repo
3. Runs the version of SUSHI under test against the other copy of the repo
4. Compares the results and generates a report of the differences

When the script is complete, it will generate and launch a top-level index file with links to the reports and logs for each repo.

## Recommended Development Environment

For the best experience, developers should use [Visual Studio Code](https://code.visualstudio.com/) with the following plugins:

- [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint)
- [Prettier - Code formatter](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode)
  - Consider configuring the formatOnSave feature in VS Code settings:
    ```json
    "[typescript]": {
        "editor.formatOnSave": true
    }
    ```
- [vscode-language-fsh](https://marketplace.visualstudio.com/items?itemName=MITRE-Health.vscode-language-fsh)

# License

Copyright 2019-2025 Health Level Seven International

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
