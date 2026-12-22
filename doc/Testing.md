# Testing

## Running tests

Before running make sure to compile tests with `compile` or `watch` scripts.

To run tests on theia run:

`npm run test`

This will run all CI enabled tests.

If you want to run all tests for a particular Theia extension, execute the following command from the root:

`npx lerna run test --scope @theia/extension-name`

Add the following npm script to the `package.json` of the desired Theia extension, if you would like to enable the watch mode for the tests.

```json
  "test:watch": "theiaext test:watch"
```

After editing the `package.json` you can run the tests in watch mode with:

`npx lerna run test:watch --scope @theia/extension-name`

### Debugging a test file

1. Open the repository root in VS Code and compile the package you want to test.
   For example, run `npx lerna run compile --scope @theia/request`.
2. Open a test file such as `dev-packages/request/src/proxy.spec.ts` and set a breakpoint inside a test.
3. With the test file active, select `Run Mocha Tests` in the Run and Debug view and press `F5`.

The [launch configuration](../.vscode/launch.json) matches compiled files by name.
For `proxy.spec.ts`, Mocha runs all files matching `**/proxy.spec.js`, even in other packages.

### Running selected tests

To run just the first test in `proxy.spec.ts`, change its `it(...)` to `it.only(...)`.
Recompile and rerun the file. Remove `.only` and recompile before committing.

Mocha's `--grep` option matches a regular expression against each test's full title, including suite names.
From the repository root, the following command selects the loopback tests in `proxy.spec.ts`.

```sh
npx mocha --config configs/mocharc.yml dev-packages/request/lib/proxy.spec.js --grep "loopback"
```

## Test directory structure

The test directory structure is as follows:

- `src/node/foo.ts`: Code to be tested.
- `src/node/foo.spec.ts`: Unit tests for foo.ts.
- `src/node/test/test-helper.ts`: Any mocks, fixture or utility test code
 goes here.
- `src/node/foo.slow-spec.ts`: Any slow running tests such as integration
 tests should be labeled as such so that they can be excluded.
- `src/browser/foo.ui-spec.ts`: UI tests.
- `test-resources`: Any resources needed for the tests like configuration
 files or scripts.
- `test-resources/ui`: Resources for UI testing.
- `test-resources/slow`: Resources for slow running tests.

## Publishing

### Published test files

Unit tests named as `foo.spec.ts` will be published since they're also for
documentation purposes.

### Unpublished

- `*ui-spec.ts`
- `*slow-spec.ts`
- `test-resources`
