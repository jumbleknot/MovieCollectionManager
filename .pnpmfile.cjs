// @ag-ui/client and @ag-ui/proto 1.0.5 made zod a PEER dependency, so each copy takes the zod of the
// package installing it. CopilotKit's packages have zod 3, so they got a second @ag-ui/client: its
// classes are not assignable to the app's, and in the browser its zod 3 engine probes
// `new Function("")`, which the strict CSP reports (feature 089). Both import only `zod/v4` or no zod,
// so they run on the app's copy. This turns zod back into a plain dependency, on the app's range.
//
// Why a hook: an override or a packageExtensions entry cannot do it, because pnpm resolves the peer
// first (measured, pnpm 12.25.1). Renovate passes --ignore-pnpmfile unless its `allowScripts` is on.
// Keep the range equal to frontend/mcm-app's own zod range so they stay one copy.
const APP_ZOD = '^4.4.3';
const AG_UI = new Set(['@ag-ui/client', '@ag-ui/proto']);

module.exports = {
  hooks: {
    readPackage(pkg) {
      if (AG_UI.has(pkg.name) && pkg.peerDependencies?.zod) {
        delete pkg.peerDependencies.zod;
        pkg.dependencies = { ...pkg.dependencies, zod: APP_ZOD };
      }
      return pkg;
    },
  },
};
