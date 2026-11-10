import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Coordinator.js is a QML `.pragma library` shared by every Panel instance in
// the shell process. Load the same source in Node with the pragma stripped;
// every call returns a fresh instance, i.e. a fresh shell process.
export function loadCoordinator() {
  const source = readFileSync(new URL('../../Coordinator.js', import.meta.url), 'utf8')
    .replace(/^\.pragma library\s*$/m, '');
  const context = vm.createContext({});
  vm.runInContext(source, context);
  return context;
}
