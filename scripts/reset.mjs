import { execFileSync } from 'node:child_process'
if (!process.argv.includes('--discard-demo'))
  throw Error(
    'This deletes the local DeployForge database, images and local backups. Use npm run reset -- --discard-demo for a disposable demo only.'
  )
execFileSync('docker', ['compose', '-p', 'deployforge', 'down', '--volumes', '--remove-orphans'], {
  stdio: 'inherit',
})
