import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

test('Dockerfile の pnpm イメージのタグが packageManager の版と一致する', () => {
  const dockerfile = fs.readFileSync(path.resolve('Dockerfile'), 'utf8')
  const packageJson = JSON.parse(
    fs.readFileSync(path.resolve('package.json'), 'utf8')
  ) as { packageManager?: string }

  const imageVersion =
    /^FROM ghcr\.io\/pnpm\/pnpm:(\d+\.\d+\.\d+)-alpine AS pnpm$/m.exec(
      dockerfile
    )?.[1]
  const packageManagerVersion = /^pnpm@(\d+\.\d+\.\d+)/.exec(
    packageJson.packageManager ?? ''
  )?.[1]

  assert.ok(imageVersion, 'pnpm image tag not found in Dockerfile')
  assert.ok(packageManagerVersion, 'pnpm version not found in packageManager')
  assert.equal(imageVersion, packageManagerVersion)
}).catch((error: unknown) => {
  throw error
})
