import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = new Map([
  // ['apps/web/src/test/example.test.ts :: suite > test', { owner: 'team', reason: 'tracked issue and cause' }],
]);

export default class TestBaselineReporter {
  onTestRunEnd(modules, unhandledErrors, reason) {
    let failures = 0;
    for (const module of modules) {
      const file = relative(root, module.moduleId).replaceAll('\\', '/');
      for (const test of module.children.allTests('failed')) {
        const name = `${file} :: ${test.fullName}`;
        const known = baseline.get(name);
        console.error(known ? `baseline-fail ${name} (${known.owner}, ${known.reason})` : `regression ${name}`);
        failures += 1;
      }
      for (const suite of [module, ...module.children.allSuites()]) {
        for (const error of suite.errors()) {
          console.error(`regression ${file} :: ${error.message}`);
          failures += 1;
        }
      }
    }
    for (const error of unhandledErrors) {
      console.error(`regression Vitest runtime :: ${error.message}`);
      failures += 1;
    }
    if (reason !== 'passed' && failures === 0) console.error(`regression Vitest run :: ${reason}`);
  }
}
