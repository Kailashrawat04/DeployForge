import ts from 'typescript-eslint'
export default [{ignores:['**/.next/**','**/node_modules/**','**/next-env.d.ts']}, {files:['**/*.{ts,tsx,mjs,js}'],languageOptions:{parser:ts.parser},plugins:{'@typescript-eslint':ts.plugin},rules:{'no-debugger':'error','no-dupe-keys':'error','no-unreachable':'error','@typescript-eslint/no-unused-vars':['error',{argsIgnorePattern:'^_',caughtErrors:'none'}]}}]
