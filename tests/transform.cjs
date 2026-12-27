const ts = require('typescript')
module.exports = {
  process(input) {
    return {
      code: ts.transpileModule(input, {
        compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext },
      }).outputText,
    }
  },
}
