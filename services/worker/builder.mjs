// Standard input is the only input. No project code or package scripts run during compilation.
import { stripTypeScriptTypes } from 'node:module'
let input = ''
for await (const part of process.stdin) {
  input += part
  if (input.length > 8192) process.exit(1)
}
process.stdout.write(stripTypeScriptTypes(input))
